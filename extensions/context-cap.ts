import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation, truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadRepoSetup, type RepoSetup } from "../skills/build/scripts/lib/setup.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "./lib/deps.ts";
import { headBytes, isSubagentChild, utf8Bytes } from "./lib/shared.ts";

type Env = Record<string, string | undefined>;
export const AUTO_COMPACT_COOLDOWN_MS = 120_000;
export const ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES = 155_000;
export const COMPACT_SESSION_TOOL = "compact_session" as const;
export const COMPACT_RESUME_TYPE = "outputty-compact-resume" as const;
const RULE = "Keep summary <6KB: active ticket/branch/worktree, PRs, todo/check state, next step; drop merged diffs.";
const OMIT = "[skill instructions omitted]";
const trim = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const reply = (text: string, details: object) => ({ content: [{ type: "text" as const, text }], details });
const opt = (description: string) => Type.Optional(Type.String({ description }));
export interface CompactPreparationLike {
  messagesToSummarize: unknown[];
  turnPrefixMessages: unknown[];
  previousSummary?: string;
}
export const shouldCompactSession = (env: Env, ctx?: Partial<ExtensionContext>): boolean => !isSubagentChild(ctx, env);
export const isOverCap = (t: number | null, w: number, cap: number): boolean => t !== null && w > cap && t > cap;
export function getContextCap(env: Env, cwd?: string, setup?: RepoSetup): number {
  const c = (setup ?? (cwd ? loadRepoSetup(cwd) : undefined))?.limits?.compactAtTokens;
  if (typeof c === "number" && Number.isSafeInteger(c) && c > 0) return c;
  const cap = env.OUTPUTTY_CONTEXT_CAP === undefined ? 350_000 : Number(env.OUTPUTTY_CONTEXT_CAP);
  if (!Number.isSafeInteger(cap) || cap <= 0) throw new Error("Must be a positive whole number: " + cap);
  return cap;
}
function clipHeadTail(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const body = Math.max(64, maxBytes - 21);
  const hb = Math.min(8_000, Math.floor(body * 0.25));
  const h = truncateHead(text, { maxLines: Number.MAX_SAFE_INTEGER, maxBytes: hb });
  const t = truncateTail(text, { maxLines: Number.MAX_SAFE_INTEGER, maxBytes: body - hb }).content;
  return `${h.firstLineExceedsLimit ? headBytes(text, hb) : h.content}\n[... truncated ...]\n${t}`;
}
function fitList(msgs: unknown[], budget: number): boolean {
  if (!Array.isArray(msgs) || !msgs.length) return false;
  const s = serializeConversation(convertToLlm(msgs as Parameters<typeof convertToLlm>[0]));
  if (utf8Bytes(s) <= budget) return false;
  const slim = s.replace(/<skill\b([^>]*)>[\s\S]*?<\/skill>/g, (w, a: string) =>
    w.length <= 600 ? w : `<skill${a.match(/\bname="[^"]+"/)?.[0]?.replace(/^/, " ") ?? ""}>${OMIT}</skill>`,
  );
  const content = clipHeadTail(slim, Math.max(256, budget - 16));
  return (msgs.splice(0, msgs.length, { role: "user", content, timestamp: Date.now() }), true);
}
export function fitCompactionPreparation(p: CompactPreparationLike, c?: string, max = 155_000): boolean {
  const prev = typeof p.previousSummary === "string" && utf8Bytes(p.previousSummary) > 8_000;
  if (prev) p.previousSummary = clipHeadTail(p.previousSummary!, 8_000);
  const b = Math.min(max, Math.max(16_000, max - 6_000 - utf8Bytes(c ?? "") - utf8Bytes(p.previousSummary ?? "")));
  return [prev, fitList(p.messagesToSummarize, b), fitList(p.turnPrefixMessages, b)].some(Boolean);
}

export function attachCompaction(pi: ExtensionAPI, deps: OutputtyDeps): void {
  if (!shouldCompactSession(deps.env)) return;
  const cap0 = getContextCap(deps.env);
  const cfg = (ctx?: Partial<ExtensionContext>) => (ctx?.cwd ? deps.config.load(ctx.cwd) : undefined);
  const capFor = (ctx?: Partial<ExtensionContext>) => (ctx?.cwd ? getContextCap(deps.env, ctx.cwd, cfg(ctx)) : cap0);
  const s = { disposed: false, auto: false, lastAt: 0, pending: null as { instr: string; resume: string } | null };
  const notify = (ctx: ExtensionContext, label: string, err: Error) => {
    try {
      if (!s.disposed) ctx.ui.notify(`outputty: compacting ${label} failed: ${err.message}`, "error");
    } catch (e) {
      if (!(e instanceof Error && e.message.includes("ctx is stale"))) throw e;
    }
  };
  const run = (ctx: ExtensionContext, customInstructions: string, done: (err?: Error) => void) => {
    const end = (err?: Error) => (deps.bus.emit(OUTPUTTY_EVENTS.COMPACT_DONE, {}), done(err));
    try {
      ctx.compact({ customInstructions, onComplete: () => end(), onError: end });
    } catch (err) {
      end(err as Error);
    }
  };
  pi.registerTool?.({
    name: COMPACT_SESSION_TOOL,
    label: "Compact Session",
    description: "Schedule session compaction at turn settle and auto-resume. Call before starting a new ticket.",
    promptSnippet: "Compact the session before starting a new ticket (not between stack layers)",
    parameters: Type.Object({ reason: opt("Reason"), instructions: opt("Focus"), resumePrompt: opt("Follow-up") }),
    async execute(_id, p, _s, _u, ctx) {
      if (isSubagentChild(ctx, deps.env)) return reply("Subagents cannot compact.", { error: "subagent_disallowed" });
      const cap = capFor(ctx);
      const u = ctx?.getContextUsage?.();
      const thr = Math.min(Math.floor(cap / 2), u?.contextWindow ? Math.floor(u.contextWindow * 0.65) : cap);
      const t = u?.tokens ?? null;
      if (t !== null && t < thr) return reply("Compact.", { scheduled: false, alreadyCompact: true, tokens: t });
      const r = trim(p.reason);
      const instr = (r ? `${r}. ` : "") + (trim(p.instructions) ?? RULE);
      s.pending = { instr, resume: trim(p.resumePrompt) ?? `Session compacted${r ? ` (${r})` : ""}. Continue now.` };
      deps.bus.emit(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, { reason: r ?? null });
      return reply("Compaction scheduled for turn settle.", { scheduled: true, reason: r ?? null });
    },
  });
  pi.on("session_start", () => void ((s.pending = null), (s.auto = false), (s.lastAt = 0)));
  pi.on("session_shutdown", () => void ((s.disposed = true), (s.pending = null), (s.auto = false)));
  pi.on("session_before_compact", (ev, ctx) => {
    const m = cfg(ctx)?.limits?.compactPromptMaxBytes ?? (ctx?.model?.provider === "antigravity" ? 155_000 : 0);
    if (typeof m === "number" && m) fitCompactionPreparation(ev.preparation, ev.customInstructions, m);
  });
  pi.on("agent_settled", (_ev, ctx) => {
    if (s.disposed || isSubagentChild(ctx, deps.env)) return;
    if (s.pending) {
      const [j] = [s.pending, (s.pending = null)];
      return run(ctx, j.instr, (err) => {
        const ok = err && /Nothing to compact|Already compacted/i.test(err.message);
        if (err && !ok) notify(ctx, "for next step", err);
        const c = err ? `${j.resume} (${ok ? "Already compact" : "Compaction failed"}: ${err.message}.)` : j.resume;
        if (!s.disposed)
          pi.sendMessage?.({ customType: COMPACT_RESUME_TYPE, content: c, display: false }, { triggerTurn: true });
      });
    }
    const cap = capFor(ctx);
    const u = !s.auto ? ctx.getContextUsage() : undefined;
    if (!u || !isOverCap(u.tokens, u.contextWindow, cap)) return;
    if (u.tokens! < cap * 2 && (deps.subagents.hasActive() || (s.lastAt && deps.now() - s.lastAt < 120_000))) return;
    s.auto = true;
    run(ctx, RULE, (err) => ((s.auto = false), (s.lastAt = deps.now()), err && notify(ctx, `past ${cap}`, err)));
  });
}
