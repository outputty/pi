/**
 * Manages session compaction:
 * 1. Auto-compacts a settled session past a token cap (`.pi/setup.json` `limits.compactAtTokens`, `OUTPUTTY_CONTEXT_CAP`,
 *    or 750k) when no background subagents or open blocking questions are pending.
 * 2. Provides `compact_session` for intentional compaction with automatic wake-up.
 * 3. Bounds serialized compaction payloads when `provider === "antigravity"` or `.pi/setup.json` sets
 *    `limits.compactPromptMaxBytes`.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadRepoSetup } from "../skills/build/scripts/lib/setup.ts";
import { hasBlockingQuestions, isSubagentChild, truncateUtf8HeadTail, utf8Bytes } from "./lib/shared.ts";

const DEFAULT_CAP = 750_000;
export const AUTO_COMPACT_COOLDOWN_MS = 120_000;
export const ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES = 155_000;

const MAX_PREVIOUS_SUMMARY_BYTES = 8_000;
const PROMPT_TEMPLATE_OVERHEAD_BYTES = 6_000;
const MIN_CONVERSATION_BUDGET_BYTES = 16_000;
const EMBEDDED_SKILL_TAG = /<skill\b([^>]*)>[\s\S]*?<\/skill>/g;

export interface CompactPreparationLike {
  messagesToSummarize: unknown[];
  turnPrefixMessages: unknown[];
  previousSummary?: string;
}

export const COMPACT_SESSION_TOOL = "compact_session" as const;
export const COMPACT_RESUME_TYPE = "outputty-compact-resume" as const;

const DEFAULT_COMPACT_INSTRUCTIONS =
  "Keep the entire summary concise (under 6 KB). Preserve only the active feature branch, remaining ticket queue, open PRs, worktree paths, active todo tree state, and the next ticket to start. Drop implementation details, file lists, and diffs of already-merged tickets.";

const AUTO_COMPACT_INSTRUCTIONS =
  "Keep the entire summary concise (under 6 KB). Preserve only the active ticket, branch, worktree path, open PRs, current failing/passing state, and immediate next step. Drop implementation details and file lists of already-merged tickets.";

const DEFAULT_RESUME_PROMPT = "Session compacted. Continue with the next step now.";
const BENIGN_COMPACT_ERRORS = /Nothing to compact|Already compacted/i;

export const shouldCompactSession = (
  env: Record<string, string | undefined>,
  ctx?: Partial<ExtensionContext>,
): boolean => !isSubagentChild(ctx, env);

export function hasRunningSubagents(branchEntries: readonly unknown[] | undefined): boolean {
  if (!Array.isArray(branchEntries)) return false;
  const running = new Set<string>();
  for (const raw of branchEntries) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as { type?: unknown; customType?: unknown; data?: { id?: unknown; status?: unknown } };
    if (entry.type !== "custom" || entry.customType !== "subagents:record") continue;
    const id = typeof entry.data?.id === "string" ? entry.data.id : undefined;
    if (!id) continue;
    if (entry.data?.status === "running") running.add(id);
    else running.delete(id);
  }
  return running.size > 0;
}

export function getContextCap(env: Record<string, string | undefined>, cwd?: string): number {
  const configured = cwd ? loadRepoSetup(cwd)?.limits?.compactAtTokens : undefined;
  if (typeof configured === "number" && Number.isSafeInteger(configured) && configured > 0) return configured;
  const raw = env.OUTPUTTY_CONTEXT_CAP;
  if (raw === undefined) return DEFAULT_CAP;
  const cap = Number(raw);
  if (!Number.isSafeInteger(cap) || cap <= 0)
    throw new Error("OUTPUTTY_CONTEXT_CAP must be a positive whole number of tokens, got " + raw);
  return cap;
}

export function isOverCap(tokens: number | null, contextWindow: number, cap: number): boolean {
  if (tokens === null || contextWindow <= cap) return false;
  return tokens > cap;
}

function collapseEmbeddedSkills(text: string): string {
  return text.replace(EMBEDDED_SKILL_TAG, (whole, attrs: string) => {
    if (whole.length <= 600) return whole;
    const name = /\bname="([^"]+)"/.exec(attrs)?.[1];
    return name
      ? `<skill name="${name}">[skill instructions omitted]</skill>`
      : "<skill>[skill instructions omitted]</skill>";
  });
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      block && typeof block === "object" && (block as { type?: unknown }).type === "text"
        ? (block as { text?: unknown }).text
        : undefined,
    )
    .filter((text): text is string => typeof text === "string")
    .join("\n");
}

function shrinkTextContent(content: unknown, maxBytes: number, stripSkills: boolean): unknown {
  const transform = (raw: string) => truncateUtf8HeadTail(stripSkills ? collapseEmbeddedSkills(raw) : raw, maxBytes);
  if (typeof content === "string") return transform(content);
  if (!Array.isArray(content)) return content;
  return content.map((block) => {
    if (!block || typeof block !== "object") return block;
    const typed = block as { type?: unknown; text?: unknown };
    return typed.type === "text" && typeof typed.text === "string" ? { ...typed, text: transform(typed.text) } : block;
  });
}

function shrinkValue(value: unknown, maxBytes: number): unknown {
  if (typeof value === "string") return truncateUtf8HeadTail(value, maxBytes);
  if (value === null || typeof value !== "object") return value;
  const serialized = JSON.stringify(value);
  return utf8Bytes(serialized) <= maxBytes ? value : truncateUtf8HeadTail(serialized, maxBytes);
}

function shrinkMessage(message: unknown): unknown {
  if (!message || typeof message !== "object") return message;
  const typed = message as Record<string, unknown>;
  switch (typed.role) {
    case "user":
    case "custom":
      return { ...typed, content: shrinkTextContent(typed.content, 1_200, true) };
    case "bashExecution":
      return {
        ...typed,
        command: typeof typed.command === "string" ? truncateUtf8HeadTail(typed.command, 160) : typed.command,
        output: typeof typed.output === "string" ? truncateUtf8HeadTail(typed.output, 240) : typed.output,
      };
    case "branchSummary":
    case "compactionSummary":
      return {
        ...typed,
        summary: typeof typed.summary === "string" ? truncateUtf8HeadTail(typed.summary, 1_200) : typed.summary,
      };
    case "toolResult":
      return { ...typed, content: shrinkTextContent(typed.content, 240, false) };
    case "assistant": {
      if (!Array.isArray(typed.content)) return message;
      const content = typed.content
        .filter((block) => !(block && typeof block === "object" && (block as { type?: unknown }).type === "thinking"))
        .map((block) => {
          if (!block || typeof block !== "object") return block;
          const item = block as Record<string, unknown>;
          if (item.type === "text" && typeof item.text === "string") {
            return { ...item, text: truncateUtf8HeadTail(item.text, 800) };
          }
          if (item.type === "toolCall" && item.arguments && typeof item.arguments === "object") {
            const shrunk: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(item.arguments as Record<string, unknown>).slice(0, 8)) {
              shrunk[k] = shrinkValue(v, 140);
            }
            return { ...item, arguments: shrunk };
          }
          return block;
        });
      return { ...typed, content };
    }
    default:
      return message;
  }
}

/** Estimates UTF-8 bytes a message contributes to a compaction prompt. */
export function estimateSerializedMessageBytes(message: unknown): number {
  if (!message || typeof message !== "object") return 0;
  const typed = message as Record<string, unknown>;
  if (typed.role === "assistant" && Array.isArray(typed.content)) {
    const visible = typed.content.filter(
      (block) => !(block && typeof block === "object" && (block as { type?: unknown }).type === "thinking"),
    );
    return utf8Bytes(JSON.stringify({ role: "assistant", content: visible })) + 16;
  }
  return utf8Bytes(JSON.stringify(message)) + 16;
}

function estimateTotalBytes(messages: readonly unknown[]): number {
  return messages.reduce<number>((sum, msg) => sum + estimateSerializedMessageBytes(msg), 0);
}

/** Shrinks bulky messages and keeps the initial user prompt + newest messages within `maxBytes`. */
export function fitMessagesToByteBudget(messages: readonly unknown[], maxBytes: number): unknown[] {
  if (messages.length === 0 || estimateTotalBytes(messages) <= maxBytes) return [...messages];
  const shrunk = messages.map(shrinkMessage);
  if (estimateTotalBytes(shrunk) <= maxBytes) return shrunk;

  const firstUserIndex = shrunk.findIndex(
    (msg) => msg && typeof msg === "object" && (msg as { role?: unknown }).role === "user",
  );
  const head: unknown[] = [];
  let remaining = maxBytes;
  if (firstUserIndex >= 0) {
    const headBudget = Math.min(3_000, Math.floor(maxBytes * 0.15));
    const boundedHead = {
      ...(shrunk[firstUserIndex] as Record<string, unknown>),
      content: truncateUtf8HeadTail(
        extractTextContent((shrunk[firstUserIndex] as { content?: unknown }).content),
        Math.max(256, headBudget - 64),
      ),
    };
    const headBytes = estimateSerializedMessageBytes(boundedHead);
    if (headBytes < remaining) {
      head.push(boundedHead);
      remaining -= headBytes;
    }
  }

  remaining = Math.max(0, remaining - 180);
  const tail: unknown[] = [];
  const startBoundary = firstUserIndex >= 0 ? firstUserIndex + 1 : 0;
  for (let i = shrunk.length - 1; i >= startBoundary; i--) {
    const candidate = shrunk[i];
    const size = estimateSerializedMessageBytes(candidate);
    if (size <= remaining) {
      tail.unshift(candidate);
      remaining -= size;
      continue;
    }
    if (tail.length === 0 && remaining > 128) {
      const rawText = extractTextContent((candidate as { content?: unknown })?.content);
      if (rawText) {
        tail.unshift({ role: "user", content: truncateUtf8HeadTail(rawText, remaining - 48), timestamp: Date.now() });
      }
    }
    break;
  }

  const omitted = shrunk.length - head.length - tail.length;
  const notice =
    omitted > 0
      ? [
          {
            role: "user",
            content: `[... ${omitted} earlier messages omitted to fit compaction byte budget ...]`,
            timestamp: Date.now(),
          },
        ]
      : [];
  return [...head, ...notice, ...tail];
}

export interface FittedCompactionPreparation extends CompactPreparationLike {
  changed: boolean;
}

/** Pure query returning bounded compaction preparation slices without mutating the input object. */
export function buildCompactionPreparation(
  preparation: CompactPreparationLike,
  customInstructions?: string,
  maxPromptBytes: number = ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
): FittedCompactionPreparation {
  let changed = false;
  let previousSummary = preparation.previousSummary;
  if (typeof previousSummary === "string" && utf8Bytes(previousSummary) > MAX_PREVIOUS_SUMMARY_BYTES) {
    previousSummary = truncateUtf8HeadTail(previousSummary, MAX_PREVIOUS_SUMMARY_BYTES);
    changed = true;
  }
  const overhead =
    PROMPT_TEMPLATE_OVERHEAD_BYTES + utf8Bytes(customInstructions ?? "") + utf8Bytes(previousSummary ?? "");
  const budget = Math.max(MIN_CONVERSATION_BUDGET_BYTES, maxPromptBytes - overhead);

  const messagesToSummarize =
    Array.isArray(preparation.messagesToSummarize) && estimateTotalBytes(preparation.messagesToSummarize) > budget
      ? ((changed = true), fitMessagesToByteBudget(preparation.messagesToSummarize, budget))
      : [...(preparation.messagesToSummarize ?? [])];

  const turnPrefixMessages =
    Array.isArray(preparation.turnPrefixMessages) && estimateTotalBytes(preparation.turnPrefixMessages) > budget
      ? ((changed = true), fitMessagesToByteBudget(preparation.turnPrefixMessages, budget))
      : [...(preparation.turnPrefixMessages ?? [])];

  return { changed, previousSummary, messagesToSummarize, turnPrefixMessages };
}

/** Command mutating `target` in place with a precomputed `FittedCompactionPreparation` (`void`). */
export function applyCompactionPreparation(target: CompactPreparationLike, fitted: FittedCompactionPreparation): void {
  if (!fitted.changed) return;
  if (fitted.previousSummary !== undefined) target.previousSummary = fitted.previousSummary;
  if (Array.isArray(target.messagesToSummarize)) {
    target.messagesToSummarize.splice(0, target.messagesToSummarize.length, ...fitted.messagesToSummarize);
  }
  if (Array.isArray(target.turnPrefixMessages)) {
    target.turnPrefixMessages.splice(0, target.turnPrefixMessages.length, ...fitted.turnPrefixMessages);
  }
}

function notifyCompactionFailure(ctx: ExtensionContext, label: string, error: Error, isDisposed: () => boolean): void {
  if (isDisposed()) return;
  try {
    ctx.ui.notify(`outputty: compacting ${label} failed: ${error.message}`, "error");
  } catch (notifyError) {
    if (notifyError instanceof Error && notifyError.message.includes("ctx is stale")) return;
    throw notifyError;
  }
}

function wakeAfterCompaction(pi: ExtensionAPI, content: string, isDisposed: () => boolean): void {
  if (isDisposed() || typeof pi.sendMessage !== "function") return;
  pi.sendMessage({ customType: COMPACT_RESUME_TYPE, content, display: false }, { triggerTurn: true });
}

/** CQRS context-cap service split strictly into read-only `queries` and void-returning `commands`. */
function createContextCapService(env: Record<string, string | undefined>, fallbackCap: number, now: () => number) {
  let disposed = false;
  let pendingCompaction: { customInstructions: string; resumePrompt: string } | null = null;
  let autoCompacting = false;
  let lastAutoCompactAt = 0;

  return {
    queries: {
      isDisposed: () => disposed,
      pendingCompaction: () => pendingCompaction,
      compactPromptMaxBytes(ctx: { cwd?: string; model?: { provider?: string } } | undefined): number | undefined {
        const configuredMax = ctx?.cwd ? loadRepoSetup(ctx.cwd)?.limits?.compactPromptMaxBytes : undefined;
        if (typeof configuredMax === "number") return configuredMax;
        return ctx?.model?.provider === "antigravity" ? ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES : undefined;
      },
      evaluateAutoCompact(ctx: ExtensionContext): { run: boolean; cap: number } {
        const cap = ctx?.cwd ? getContextCap(env, ctx.cwd) : fallbackCap;
        if (autoCompacting || hasBlockingQuestions(ctx?.cwd)) return { run: false, cap };
        const usage = ctx.getContextUsage();
        if (!usage || !isOverCap(usage.tokens, usage.contextWindow, cap)) return { run: false, cap };
        const branch = (ctx as { sessionManager?: { getBranch?: () => unknown[] } }).sessionManager?.getBranch?.();
        if ((usage.tokens ?? 0) < cap * 2 && hasRunningSubagents(branch)) return { run: false, cap };
        const elapsed = lastAutoCompactAt > 0 ? now() - lastAutoCompactAt : Number.POSITIVE_INFINITY;
        if (elapsed < AUTO_COMPACT_COOLDOWN_MS && (usage.tokens ?? 0) < cap * 2) return { run: false, cap };
        return { run: true, cap };
      },
    },
    commands: {
      resetSession() {
        pendingCompaction = null;
        autoCompacting = false;
        lastAutoCompactAt = 0;
      },
      dispose() {
        disposed = true;
        pendingCompaction = null;
        autoCompacting = false;
      },
      schedulePending(customInstructions: string, resumePrompt: string) {
        pendingCompaction = { customInstructions, resumePrompt };
      },
      clearPending() {
        pendingCompaction = null;
      },
      setAutoCompacting(active: boolean) {
        autoCompacting = active;
      },
      recordAutoCompactCompleted() {
        autoCompacting = false;
        lastAutoCompactAt = now();
      },
    },
  };
}

/** Compacts sessions past the token cap and enforces payload limits when configured. */
export default function orchestrateContextCap(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
  now: () => number = () => Date.now(),
): void {
  if (!shouldCompactSession(env)) return;
  const fallbackCap = getContextCap(env);
  const { queries, commands } = createContextCapService(env, fallbackCap, now);

  if (typeof pi.registerTool === "function") {
    pi.registerTool({
      name: COMPACT_SESSION_TOOL,
      label: "Compact Session",
      description:
        "Schedule session compaction at the end of the current turn and automatically resume once compaction completes. Call before starting work on a new ticket.",
      promptSnippet: "Compact the session before starting a new ticket (not between stack layers)",
      parameters: Type.Object({
        reason: Type.Optional(Type.String({ description: "Short reason, e.g. 'Starting ticket #42'" })),
        instructions: Type.Optional(Type.String({ description: "Optional compaction focus instructions" })),
        resumePrompt: Type.Optional(Type.String({ description: "Optional follow-up instruction after compaction" })),
      }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const cap = getContextCap(env, ctx?.cwd);
        const tokens = ctx?.getContextUsage?.()?.tokens ?? null;
        const threshold = Math.floor(cap * 0.5);
        if (tokens !== null && tokens < threshold) {
          return {
            content: [
              {
                type: "text",
                text: `Session is already compact (${tokens} / ${cap} tokens, below ${threshold}). Continue directly without ending your turn.`,
              },
            ],
            details: { scheduled: false, alreadyCompact: true, tokens },
          };
        }
        const reason = typeof params.reason === "string" && params.reason.trim() ? params.reason.trim() : undefined;
        const instructions =
          typeof params.instructions === "string" && params.instructions.trim()
            ? params.instructions.trim()
            : DEFAULT_COMPACT_INSTRUCTIONS;
        const resumePrompt =
          typeof params.resumePrompt === "string" && params.resumePrompt.trim()
            ? params.resumePrompt.trim()
            : reason
              ? `Session compacted (${reason}). Continue now.`
              : DEFAULT_RESUME_PROMPT;
        commands.schedulePending(reason ? `${reason}. ${instructions}` : instructions, resumePrompt);
        return {
          content: [
            {
              type: "text",
              text: "Session compaction scheduled for turn settle. End your turn now without further tool calls; compaction will run and wake you automatically.",
            },
          ],
          details: { scheduled: true, reason: reason ?? null },
        };
      },
    });
  }

  pi.on("session_start", () => commands.resetSession());

  pi.on("session_before_compact", (event, ctx) => {
    const maxBytes = queries.compactPromptMaxBytes(ctx);
    if (!maxBytes) return;
    const fitted = buildCompactionPreparation(event.preparation, event.customInstructions, maxBytes);
    applyCompactionPreparation(event.preparation, fitted);
  });

  pi.on("session_shutdown", () => commands.dispose());

  pi.on("agent_settled", async (_event, ctx) => {
    if (queries.isDisposed() || isSubagentChild(ctx, env)) return;

    const pending = queries.pendingCompaction();
    if (pending) {
      commands.clearPending();
      ctx.compact({
        customInstructions: pending.customInstructions,
        onComplete: () => wakeAfterCompaction(pi, pending.resumePrompt, queries.isDisposed),
        onError: (error) => {
          if (BENIGN_COMPACT_ERRORS.test(error.message)) {
            wakeAfterCompaction(pi, `${pending.resumePrompt} (Already compact: ${error.message}.)`, queries.isDisposed);
            return;
          }
          notifyCompactionFailure(ctx, "for next step", error, queries.isDisposed);
          wakeAfterCompaction(pi, `${pending.resumePrompt} (Compaction failed: ${error.message}.)`, queries.isDisposed);
        },
      });
      return;
    }

    const decision = queries.evaluateAutoCompact(ctx);
    if (!decision.run) return;
    commands.setAutoCompacting(true);
    ctx.compact({
      customInstructions: AUTO_COMPACT_INSTRUCTIONS,
      onComplete: () => commands.recordAutoCompactCompleted(),
      onError: (error) => {
        commands.setAutoCompacting(false);
        notifyCompactionFailure(ctx, `past ${decision.cap} tokens`, error, queries.isDisposed);
      },
    });
  });
}
