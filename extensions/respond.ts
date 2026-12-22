import type { EventBus, ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Text, TruncatedText } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { OUTPUTTY_EVENTS, type OutputtyDeps, type RespondPayload } from "./lib/deps.ts";
import { extractText, parentSessionFileOf } from "./lib/shared.ts";
export const RESPOND_TOOL_NAME = "respond" as const;
export const AGENT_UPDATE_ENTRY_TYPE = "outputty-agent-update" as const;
export type AgentUpdateData = Pick<RespondPayload, "sender" | "message" | "taskId" | "timestamp">;
type RespondEnvelope = RespondPayload & { handled?: boolean; fallback?: boolean };
const foregroundByBus = new WeakMap<EventBus, symbol[]>();
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim() : "");
const flat = (s: unknown) => clean(s).replace(/\r?\n+/g, " ");
const txt = (text: string) => [{ type: "text" as const, text }];
const trunc = (s: string) => new TruncatedText(s, 0, 0);
const mk = (sender: string, message: string, timestamp: number, taskId?: string | number): AgentUpdateData =>
  taskId !== undefined ? { sender, message, taskId, timestamp } : { sender, message, timestamp };
export function attachRespond(pi: ExtensionAPI, deps: OutputtyDeps): void {
  let [token, unsub]: [symbol, (() => void) | undefined] = [Symbol("respond"), undefined];
  const teardown = () => void (unsub?.(), (unsub = undefined));
  const subscribe = (_e: unknown, ctx: ExtensionContext) => {
    teardown();
    if (!ctx?.hasUI) return;
    const [ownId, ownFile] = [ctx.sessionManager?.getSessionId?.() ?? "", ctx.sessionManager?.getSessionFile?.()];
    const stack = foregroundByBus.get(deps.respondBus) ?? [];
    foregroundByBus.set(deps.respondBus, (stack.push(token), stack));
    const off = deps.respondBus.on(OUTPUTTY_EVENTS.RESPOND, (raw) => {
      const p = raw as RespondEnvelope | undefined;
      if (!p || typeof p.message !== "string") return;
      const ok = Boolean(ownFile && p.parentSession === ownFile);
      const same = Boolean(ownId && p.sourceSessionId === ownId);
      const allowFallback = Boolean(p.fallback && !p.handled && !same && stack.at(-1) === token);
      if (!ok && !allowFallback && (p.parentSession || same || stack.at(-1) !== token)) return;
      pi.appendEntry?.(AGENT_UPDATE_ENTRY_TYPE, ((p.handled = true), mk(p.sender, p.message, p.timestamp, p.taskId)));
    });
    unsub = () => void (off(), stack.splice(stack.indexOf(token), 1));
  };
  pi.on("session_start", subscribe);
  pi.on("session_tree", subscribe);
  pi.on("session_shutdown", teardown);
  pi.registerEntryRenderer?.<AgentUpdateData>(AGENT_UPDATE_ENTRY_TYPE, ({ data: d }, _o, t: Theme) => {
    const pre = `${t.fg("accent", t.bold(flat(d?.sender || "agent")))}${d?.taskId !== undefined ? t.fg("dim", ` #${d.taskId}`) : ""}`;
    return new Text(`${pre}${t.fg("dim", " · ")}${flat(d?.message || "")}`, 0, 0);
  });
  pi.registerTool({
    name: RESPOND_TOOL_NAME,
    label: "Respond",
    description: "Send a live progress update, finding, or response without ending your turn (main or subagent).",
    promptSnippet: "Send a live progress update or response to the user while continuing to work",
    promptGuidelines: ["Use `respond` for concise live progress updates while working; pass `taskId` for a todo."],
    parameters: Type.Object({
      message: Type.String({ description: "Concise live update, finding, or response shown to the user" }),
      label: Type.Optional(Type.String({ description: "Optional sender label (defaults to agent name)" })),
      taskId: Type.Optional(Type.Union([Type.String(), Type.Integer()], { description: "Optional todo item id" })),
    }),
    async execute(_id, { message: m, label, taskId }, _s, _u, ctx) {
      const msg = typeof m === "string" ? m.trim() : "";
      if (!msg) return { content: txt("Error: message required for respond"), details: {}, isError: true };
      const mgr = ctx?.sessionManager;
      const sender = clean(label) || clean(mgr?.getSessionName?.()) || (ctx?.hasUI === false ? "subagent" : "agent");
      const data = mk(sender, msg, deps.now(), taskId);
      const env: RespondEnvelope = { ...data, sourceSessionId: mgr?.getSessionId?.() ?? "" };
      const ps = ctx?.hasUI ? "" : parentSessionFileOf(ctx);
      if (!ctx?.hasUI) {
        deps.respondBus.emit(OUTPUTTY_EVENTS.RESPOND, Object.assign(env, ps && { parentSession: ps }));
        // Depth-2 subagents have a headless parent session without UI; fall back to the active foreground UI session.
        if (!env.handled && ps) {
          env.fallback = true;
          deps.respondBus.emit(OUTPUTTY_EVENTS.RESPOND, env);
        }
      }
      if (!env.handled) pi.appendEntry?.(AGENT_UPDATE_ENTRY_TYPE, data);
      const note = `Sent update as ${sender}${taskId !== undefined ? ` (#${taskId})` : ""}${!env.handled && ctx?.hasUI === false ? " (no parent UI bridge)" : ""}.`;
      return { content: txt(note), details: data };
    },
    renderCall: (a, t) =>
      trunc(
        `${t.fg("toolTitle", t.bold("respond"))}${a.label ? ` ${t.fg("accent", flat(a.label))}` : ""}${a.message ? ` ${t.fg("dim", flat(a.message).slice(0, 72))}` : ""}`,
      ),
    renderResult: (r, _o, t, c) => trunc(t.fg(c?.isError ? "error" : "dim", flat(extractText(r.content) || "sent"))),
  });
}
