/**
 * Live mid-work progress updates (`respond` tool) for main agents and in-process background subagents.
 *
 * Registers the `respond` tool and `outputty-agent-update` custom transcript renderer so agents and
 * `@tintinweb/pi-subagents` workers can post concise updates to the user's chat without ending their turn.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { Type } from "typebox";

export const RESPOND_TOOL_NAME = "respond" as const;
export const AGENT_UPDATE_ENTRY_TYPE = "outputty-agent-update" as const;

export interface AgentUpdateData {
  sender: string;
  message: string;
  taskId?: string | number;
  timestamp: number;
}

interface ParentRespondBridge {
  sessionId: string;
  sessionFile?: string;
  emitAgentUpdate(data: AgentUpdateData): void;
}

interface GlobalRespondRegistry {
  bySessionFile: Map<string, ParentRespondBridge>;
  activeForeground?: ParentRespondBridge;
}

const REGISTRY_SYMBOL = Symbol.for("outputty.pi.respondBridge");

function getRegistry(): GlobalRespondRegistry {
  const holder = globalThis as Record<symbol, GlobalRespondRegistry | undefined>;
  let registry = holder[REGISTRY_SYMBOL];
  if (!registry) {
    registry = { bySessionFile: new Map() };
    holder[REGISTRY_SYMBOL] = registry;
  }
  return registry;
}

export function clearRespondBridgeForTest(): void {
  const registry = getRegistry();
  registry.bySessionFile.clear();
  registry.activeForeground = undefined;
}

function sanitize(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
}

type SessionManagerLike = {
  getSessionId?: () => string;
  getSessionFile?: () => string | undefined;
  getSessionName?: () => string | undefined;
  getHeader?: () => { parentSession?: string } | null | undefined;
};

function sessionIdOf(ctx: Partial<ExtensionContext> | undefined): string {
  const mgr = ctx?.sessionManager as SessionManagerLike | undefined;
  return mgr?.getSessionId?.() ?? "";
}

function parentSessionFileOf(ctx: Partial<ExtensionContext> | undefined): string | undefined {
  const mgr = ctx?.sessionManager as SessionManagerLike | undefined;
  const parent = mgr?.getHeader?.()?.parentSession;
  return typeof parent === "string" && parent.trim().length > 0 ? parent : undefined;
}

function sessionLabelOf(ctx: Partial<ExtensionContext> | undefined, fallback = "agent"): string {
  const mgr = ctx?.sessionManager as SessionManagerLike | undefined;
  const raw = mgr?.getSessionName?.();
  return typeof raw === "string" && raw.trim().length > 0 ? sanitize(raw) : fallback;
}

function resolveParentBridge(
  ctx: Partial<ExtensionContext> | undefined,
  ownSessionId: string,
): ParentRespondBridge | undefined {
  const registry = getRegistry();
  const parentFile = parentSessionFileOf(ctx);
  if (parentFile) {
    const exact = registry.bySessionFile.get(parentFile);
    if (exact && exact.sessionId !== ownSessionId) return exact;
  }
  if (ctx?.hasUI === false && registry.activeForeground && registry.activeForeground.sessionId !== ownSessionId) {
    return registry.activeForeground;
  }
  return undefined;
}

function singleLine(text: string): Component {
  return {
    render: () => [text],
    invalidate: () => {},
  };
}

const RespondParamsSchema = Type.Object({
  message: Type.String({
    description: "Concise progress update, finding, or response shown live to the user while you keep working",
  }),
  label: Type.Optional(
    Type.String({ description: "Optional short sender label (defaults to the current agent or subagent name)" }),
  ),
  taskId: Type.Optional(
    Type.Union([Type.String(), Type.Integer()], {
      description: "Optional todo item id this update relates to",
    }),
  ),
});

const RESPOND_PROMPT_GUIDELINES = [
  "Use `respond` to send concise live progress updates, findings, or direct replies to the user while you keep working without ending your turn.",
  "Both main agents and background subagents (`reviewer`, `oracle`, `scout`) can call `respond`; pass `taskId` when an update relates to a specific todo item.",
];

/** CQRS respond bridge service split strictly into read-only `queries` and void-returning `commands`. */
function createRespondService(pi: ExtensionAPI) {
  let ownBridge: ParentRespondBridge | undefined;

  return {
    queries: {
      buildPayload(
        rawParams: { message?: string; label?: string; taskId?: string | number },
        ctx: Partial<ExtensionContext> | undefined,
      ): { error?: string; payload?: AgentUpdateData; targetBridge?: ParentRespondBridge } {
        const message = typeof rawParams.message === "string" ? rawParams.message.trim() : "";
        if (!message) return { error: "Error: message required for respond" };
        const id = sessionIdOf(ctx);
        const targetBridge = resolveParentBridge(ctx, id);
        const defaultSender = targetBridge ? sessionLabelOf(ctx, "subagent") : sessionLabelOf(ctx, "agent");
        const sender =
          typeof rawParams.label === "string" && rawParams.label.trim() ? sanitize(rawParams.label) : defaultSender;
        return {
          targetBridge,
          payload: {
            sender,
            message,
            ...(rawParams.taskId !== undefined ? { taskId: rawParams.taskId } : {}),
            timestamp: Date.now(),
          },
        };
      },
    },
    commands: {
      registerForeground(ctx: ExtensionContext) {
        if (!ctx.hasUI) return;
        const mgr = ctx.sessionManager as SessionManagerLike | undefined;
        const sessionId = sessionIdOf(ctx);
        const sessionFile = mgr?.getSessionFile?.();
        const registry = getRegistry();
        if (ownBridge?.sessionFile && registry.bySessionFile.get(ownBridge.sessionFile) === ownBridge) {
          registry.bySessionFile.delete(ownBridge.sessionFile);
        }
        ownBridge = {
          sessionId,
          sessionFile,
          emitAgentUpdate(data: AgentUpdateData) {
            if (typeof pi.appendEntry === "function") pi.appendEntry(AGENT_UPDATE_ENTRY_TYPE, data);
          },
        };
        if (sessionFile) registry.bySessionFile.set(sessionFile, ownBridge);
        registry.activeForeground = ownBridge;
      },
      shutdownForeground() {
        if (!ownBridge) return;
        const registry = getRegistry();
        if (ownBridge.sessionFile && registry.bySessionFile.get(ownBridge.sessionFile) === ownBridge) {
          registry.bySessionFile.delete(ownBridge.sessionFile);
        }
        if (registry.activeForeground === ownBridge) {
          registry.activeForeground = [...registry.bySessionFile.values()].at(-1);
        }
        ownBridge = undefined;
      },
      emitUpdate(payload: AgentUpdateData, targetBridge?: ParentRespondBridge) {
        if (targetBridge) targetBridge.emitAgentUpdate(payload);
        else if (typeof pi.appendEntry === "function") pi.appendEntry(AGENT_UPDATE_ENTRY_TYPE, payload);
      },
    },
  };
}

export default function respondExtension(pi: ExtensionAPI): void {
  const { queries, commands } = createRespondService(pi);

  pi.on("session_start", async (_event, ctx) => commands.registerForeground(ctx));
  pi.on("session_tree", async (_event, ctx) => commands.registerForeground(ctx));
  pi.on("session_shutdown", async () => commands.shutdownForeground());

  if (typeof pi.registerEntryRenderer === "function") {
    pi.registerEntryRenderer<AgentUpdateData>(AGENT_UPDATE_ENTRY_TYPE, (entry, _options, theme: Theme) => {
      const data = entry.data;
      const sender = sanitize(data?.sender || "agent");
      const taskSuffix = data?.taskId !== undefined ? theme.fg("dim", ` #${data.taskId}`) : "";
      const body = sanitize(data?.message || "");
      return singleLine(`${theme.fg("accent", theme.bold(sender))}${taskSuffix}${theme.fg("dim", " · ")}${body}`);
    });
  }

  pi.registerTool({
    name: RESPOND_TOOL_NAME,
    label: "Respond",
    description:
      "Send a live progress update, finding, or response directly to the user in the chat while continuing to work without ending your turn. Works from both main agents and background subagents (reviewers, oracle, scouts).",
    promptSnippet: "Send a live progress update or response to the user while continuing to work",
    promptGuidelines: RESPOND_PROMPT_GUIDELINES,
    parameters: RespondParamsSchema,

    async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
      const res = queries.buildPayload(
        rawParams as { message?: string; label?: string; taskId?: string | number },
        ctx,
      );
      if (res.error || !res.payload) {
        return { content: [{ type: "text", text: res.error ?? "Error: message required for respond" }], details: {} };
      }
      commands.emitUpdate(res.payload, res.targetBridge);
      const tag = res.payload.taskId !== undefined ? ` (#${res.payload.taskId})` : "";
      return {
        content: [{ type: "text", text: `Sent update as ${res.payload.sender}${tag}.` }],
        details: res.payload,
      };
    },

    renderCall(args, theme) {
      const params = args as { label?: string; message?: string };
      const who = params.label ? ` ${theme.fg("accent", sanitize(params.label))}` : "";
      const preview = params.message ? ` ${theme.fg("dim", sanitize(params.message).slice(0, 72))}` : "";
      return singleLine(`${theme.fg("toolTitle", theme.bold("respond"))}${who}${preview}`);
    },

    renderResult(result, _opts, theme, context) {
      const text = result.content?.[0]?.type === "text" ? result.content[0].text : "";
      const color = context?.isError ? "error" : "dim";
      return singleLine(theme.fg(color, text || "sent"));
    },
  });
}
