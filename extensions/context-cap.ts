import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation, truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadRepoSetup, type RepoSetup } from "../skills/build/scripts/lib/setup.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "./lib/deps.ts";
import { headBytes, isSubagentChild, utf8Bytes } from "./lib/shared.ts";

type Env = Record<string, string | undefined>;
type P = { instr: string; resume: string } | null;
export const AUTO_COMPACT_COOLDOWN_MS = 120_000;
/** Past `cap * HARD_CAP_FACTOR` tokens, auto-compaction ignores active subagents and a post-success cooldown. */
export const HARD_CAP_FACTOR = 1.4;
export const AUTO_COMPACT_RESUME = (cap: number) => `Auto-compacted past ${cap} tokens mid-run. Continue now.`;
export const ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES = 155_000;
export const COMPACT_SESSION_TOOL = "compact_session" as const;
export const COMPACT_RESUME_TYPE = "outputty-compact-resume" as const;
const RULE =
  "Keep summary <6KB: active ticket/branch/worktree, feature base & GO-AHEAD/STOP merge mode, PRs, todo/check state, next step; drop merged diffs.";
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
function shrinkMsg(msg: any, cap: number): any {
  if (!msg || typeof msg !== "object") return msg;
  const slimSkill = (s: string) =>
    s.replace(/<skill\b([^>]*)>[\s\S]*?<\/skill>/g, (w, a: string) =>
      w.length <= 600 ? w : `<skill${a.match(/\bname="[^"]+"/)?.[0]?.replace(/^/, " ") ?? ""}>${OMIT}</skill>`,
    );
  if (typeof msg.content === "string") {
    const next = clipHeadTail(slimSkill(msg.content), cap);
    return next === msg.content ? msg : { ...msg, content: next };
  }
  if (!Array.isArray(msg.content)) return msg;
  const content = msg.content.map((p: any) =>
    p?.type === "text" && typeof p.text === "string" ? { ...p, text: clipHeadTail(slimSkill(p.text), cap) } : p,
  );
  return { ...msg, content };
}
function fitList(msgs: unknown[], budget: number): boolean {
  if (!Array.isArray(msgs) || !msgs.length) return false;
  const sizeOf = (xs: unknown[]) =>
    utf8Bytes(serializeConversation(convertToLlm(xs as Parameters<typeof convertToLlm>[0])));
  if (sizeOf(msgs) <= budget) return false;
  // Pass 1: shrink oversized individual messages while preserving conversation structure.
  for (const cap of [6_000, 1_800]) {
    const shrunk = msgs.map((m) => shrinkMsg(m, cap));
    if (sizeOf(shrunk) <= budget) return (msgs.splice(0, msgs.length, ...shrunk), true);
    if (cap === 1_800) {
      // Pass 2: keep the first user turn + newest messages that fit, noting omitted middle count.
      const first = shrunk[0];
      const kept: unknown[] = [];
      for (let i = shrunk.length - 1; i >= 1; i--) {
        const cand = [
          first,
          { role: "user", content: `[${i - 1} earlier messages omitted for compaction budget]`, timestamp: Date.now() },
          shrunk[i],
          ...kept,
        ];
        if (sizeOf(cand) <= budget) kept.unshift(shrunk[i]);
        else break;
      }
      if (kept.length) {
        const omitted = shrunk.length - 1 - kept.length;
        const out =
          omitted > 0
            ? [
                first,
                {
                  role: "user",
                  content: `[${omitted} middle messages omitted for compaction budget]`,
                  timestamp: Date.now(),
                },
                ...kept,
              ]
            : [first, ...kept];
        return (msgs.splice(0, msgs.length, ...out), true);
      }
    }
  }
  // Pass 3: hard serialized head/tail fallback when even single messages exceed budget.
  const s = serializeConversation(convertToLlm(msgs as Parameters<typeof convertToLlm>[0]));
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
  const s = { disposed: false, auto: false, lastAt: 0, failed: false, pending: null as P };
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
      if (t !== null && t < thr)
        return reply("Already compact. Continue directly without ending your turn.", {
          scheduled: false,
          alreadyCompact: true,
          tokens: t,
        });
      const r = trim(p.reason);
      const instr = (r ? `${r}. ` : "") + (trim(p.instructions) ?? RULE);
      s.pending = { instr, resume: trim(p.resumePrompt) ?? `Session compacted${r ? ` (${r})` : ""}. Continue now.` };
      deps.bus.emit(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, { reason: r ?? null });
      return reply("Compaction scheduled for turn settle. End your turn now — you will be resumed automatically.", {
        scheduled: true,
        reason: r ?? null,
      });
    },
  });
  /**
   * Compacts once usage passes the cap. `resume` is set on `turn_end`: Pi's manual compaction aborts the
   * run (after that turn's tool results are persisted), so a hidden message wakes the next turn.
   */
  const autoCompact = (ctx: ExtensionContext, resume: boolean) => {
    if (s.disposed || s.auto || s.pending) return;
    const cap = capFor(ctx);
    const u = ctx.getContextUsage?.();
    if (!u || !isOverCap(u.tokens, u.contextWindow, cap)) return;
    const hard = u.tokens! >= cap * HARD_CAP_FACTOR;
    const cooling = s.lastAt > 0 && deps.now() - s.lastAt < AUTO_COMPACT_COOLDOWN_MS;
    if ((cooling && (s.failed || !hard)) || (!hard && deps.subagents.hasActive())) return;
    s.auto = true;
    if (resume) deps.bus.emit(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, { reason: "auto-cap" });
    run(ctx, RULE, (err) => {
      const ok = Boolean(err && /Nothing to compact|Already compacted/i.test(err.message));
      Object.assign(s, { auto: false, lastAt: deps.now(), failed: Boolean(err && !ok) });
      if (err && !ok) notify(ctx, `past ${cap}`, err);
      if (!resume || s.disposed) return;
      const c = `${AUTO_COMPACT_RESUME(cap)}${err ? ` (${ok ? "Already compact" : "Compaction failed"}: ${err.message}.)` : ""}`;
      pi.sendMessage?.({ customType: COMPACT_RESUME_TYPE, content: c, display: false }, { triggerTurn: true });
    });
  };
  pi.on("session_start", () => void Object.assign(s, { pending: null, auto: false, lastAt: 0, failed: false }));
  pi.on("session_shutdown", () => void ((s.disposed = true), (s.pending = null), (s.auto = false)));
  pi.on("session_before_compact", (ev, ctx) => {
    const m = cfg(ctx)?.limits?.compactPromptMaxBytes ?? (ctx?.model?.provider === "antigravity" ? 155_000 : 0);
    if (typeof m === "number" && m) fitCompactionPreparation(ev.preparation, ev.customInstructions, m);
  });
  pi.on("turn_end", (ev, ctx) => {
    // Long tool chains never settle: compact between turns, only when another turn is due anyway.
    if (ev.outcome !== "completed" || !ev.toolResults?.length || isSubagentChild(ctx, deps.env)) return;
    autoCompact(ctx, true);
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
    autoCompact(ctx, false);
  });
}
