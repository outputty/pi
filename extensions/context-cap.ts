/**
 * Manages session compaction in three ways:
 * 1. Auto-compacts a settled session past a token cap (default 750k or `OUTPUTTY_CONTEXT_CAP`), so long-lived sessions
 *    never re-read 450-600k tokens per turn.
 * 2. Provides `compact_session` and enforces compaction before starting a new ticket (never between stack layers of
 *    the same ticket) so sequential multi-ticket builds start each new ticket with a clean context.
 * 3. Bounds serialized compaction payloads on `antigravity` via `session_before_compact` so summarization prompts
 *    never exceed Antigravity ACP's 180,000-byte single-request limit.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const DEFAULT_CAP = 750_000;
/** Minimum gap between automatic over-cap compactions unless context exceeds `2 * cap`, preventing compaction storms on reviewer bursts. */
export const AUTO_COMPACT_COOLDOWN_MS = 120_000;

/**
 * Total byte ceiling for a single `antigravity` compaction request's conversation + instructions + previous summary.
 *
 * Leaves ~25 KB of guaranteed headroom below Antigravity ACP's 180,000-byte single-request cap for
 * Pi's summarization system/user prompt templates and ACP framing.
 */
export const ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES = 155_000;

const MAX_PREVIOUS_SUMMARY_BYTES = 8_000;
const PROMPT_TEMPLATE_OVERHEAD_BYTES = 6_000;
const MIN_CONVERSATION_BUDGET_BYTES = 16_000;
const PI_TOOL_RESULT_MAX_CHARS = 2_000;
const EMBEDDED_SKILL_TAG = /<skill\b([^>]*)>[\s\S]*?<\/skill>/g;

/** Minimal shape of `CompactionPreparation` mutated in place by `fitCompactionPreparation`. */
export interface CompactPreparationLike {
  messagesToSummarize: unknown[];
  turnPrefixMessages: unknown[];
  previousSummary?: string;
}

interface ShrinkLimits {
  maxArgChars: number;
  maxResultChars: number;
  maxProseChars: number;
  maxArrayItems: number;
}

/** Tool name registered for agent-initiated session compaction at turn settle. */
export const COMPACT_SESSION_TOOL = "compact_session" as const;

/** Custom message type sent to resume the session after `compact_session` completes. */
export const COMPACT_RESUME_TYPE = "outputty-compact-resume" as const;

const DEFAULT_COMPACT_INSTRUCTIONS =
  "Keep the entire summary concise (under 6 KB). Preserve only the active feature branch, remaining ticket queue, open PRs, worktree paths, active todo tree state, and the next ticket to start. Drop implementation details, file lists, and diffs of already-merged tickets.";

const AUTO_COMPACT_INSTRUCTIONS =
  "Keep the entire summary concise (under 6 KB). Preserve only the active ticket, branch, worktree path, open PRs, current failing/passing state, and immediate next step. Drop implementation details and file lists of already-merged tickets.";

const DEFAULT_RESUME_PROMPT = "Session compacted. Continue with the next ticket or step now.";

const BENIGN_COMPACT_ERRORS = /Nothing to compact|Already compacted/i;

/** Parsed target of a `build/scripts/unwrap.mjs` invocation. */
export interface UnwrapTarget {
  ticket: string;
  isLayer: boolean;
}

interface PendingCompaction {
  customInstructions: string;
  resumePrompt: string;
}

/**
 * Returns whether the current process should manage session compaction.
 *
 * One-shot subagent children (`PI_SUBAGENT_CHILD=1`) tear down right after settling, so compacting them wastes an LLM
 * call and races with session disposal.
 *
 * @example
 * shouldCompactSession({ PI_SUBAGENT_CHILD: "1" }) // false
 * shouldCompactSession({}) // true
 */
export function shouldCompactSession(env: Record<string, string | undefined>): boolean {
  return env.PI_SUBAGENT_CHILD !== "1";
}

/**
 * Returns whether any background subagent (`subagents:record` custom entry) is still in `running` state on the
 * active session branch, so auto-compaction defers until parallel reviewers finish and never swallows wakeups.
 */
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

/**
 * Returns the cap in tokens from `OUTPUTTY_CONTEXT_CAP`, else 750k.
 *
 * @example
 * getContextCap({}) // 750000
 */
export function getContextCap(env: Record<string, string | undefined>): number {
  const raw = env.OUTPUTTY_CONTEXT_CAP;
  if (raw === undefined) return DEFAULT_CAP;
  const cap = Number(raw);
  // A cap that is not a positive whole number would compact on every settle or never.
  if (!Number.isSafeInteger(cap) || cap <= 0)
    throw new Error("OUTPUTTY_CONTEXT_CAP must be a positive whole number of tokens, got " + raw);
  return cap;
}

/**
 * Returns whether a context of `tokens` in a window of `contextWindow` is past `cap`.
 *
 * @example
 * isOverCap(800_000, 1_000_000, 750_000) // true
 */
export function isOverCap(tokens: number | null, contextWindow: number, cap: number): boolean {
  // Right after a compaction pi does not know the size yet; the next settle measures it.
  if (tokens === null) return false;
  // A window no larger than the cap already compacts at pi's own threshold.
  if (contextWindow <= cap) return false;
  return tokens > cap;
}

/**
 * Extracts the ticket number and whether `--layer` is present from a shell or codemode invocation of `unwrap.mjs`.
 *
 * New tickets require a fresh compaction boundary, while subsequent layers of the same ticket (`--layer <k>`) share
 * the ticket's context and must not trigger compaction.
 *
 * @example
 * parseUnwrapCommand("node ../build/scripts/unwrap.mjs 42 --base feature/x") // { ticket: "42", isLayer: false }
 * parseUnwrapCommand("node ../build/scripts/unwrap.mjs 42 --base feature/x --layer 2 --no-claim") // { ticket: "42", isLayer: true }
 */
export function parseUnwrapCommand(source: unknown): UnwrapTarget | null {
  if (typeof source !== "string") return null;
  const match = /\bunwrap\.mjs\b([^\n;&|)]*)/.exec(source);
  if (!match) return null;
  const args = match[1];
  const ticketMatch = /[\s,"'](?:#)?(\d+)\b/.exec(args);
  if (!ticketMatch) return null;
  return {
    ticket: ticketMatch[1],
    isLayer: /[\s,"']--layer(?:\s|=|"|'|$)/.test(args),
  };
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Slices `text` from the start so the UTF-8 byte length is at most `maxBytes` without splitting surrogate pairs. */
function sliceUtf8Head(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (utf8Bytes(text.slice(0, mid)) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  let end = low;
  if (end > 0 && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
  return text.slice(0, end);
}

/** Slices `text` from the end so the UTF-8 byte length is at most `maxBytes` without splitting surrogate pairs. */
function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (utf8Bytes(text.slice(mid)) <= maxBytes) high = mid;
    else low = mid + 1;
  }
  let start = low;
  if (start < text.length && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start++;
  return text.slice(start);
}

/** Truncates `text` to at most `maxChars` keeping head and tail context so errors and verdicts at the end survive. */
function truncateHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const marker = "\n[... truncated ...]\n";
  if (maxChars <= marker.length + 16) return text.slice(0, Math.max(0, maxChars));
  const keep = maxChars - marker.length;
  const head = Math.ceil(keep * 0.65);
  const tail = keep - head;
  return `${text.slice(0, head)}${marker}${text.slice(text.length - tail)}`;
}

/** Truncates `text` strictly within `maxBytes` UTF-8 bytes, keeping head and tail context. */
function truncateUtf8HeadTail(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const marker = "\n[... truncated ...]\n";
  const markerBytes = utf8Bytes(marker);
  if (maxBytes <= markerBytes + 16) return sliceUtf8Head(text, maxBytes);
  const keep = maxBytes - markerBytes;
  const headBytes = Math.ceil(keep * 0.65);
  const tailBytes = keep - headBytes;
  return `${sliceUtf8Head(text, headBytes)}${marker}${sliceUtf8Tail(text, tailBytes)}`;
}

/** Collapses large `<skill ...>...</skill>` expansions in user turns into compact stubs while preserving user args. */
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
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.join("\n");
}

function shrinkArgValue(value: unknown, limits: ShrinkLimits, depth = 0): unknown {
  if (typeof value === "string") return truncateHeadTail(value, limits.maxArgChars);
  if (value === null || typeof value !== "object") return value;
  if (depth >= 2) return truncateHeadTail(JSON.stringify(value), limits.maxArgChars);
  if (Array.isArray(value)) {
    const kept = value.slice(0, limits.maxArrayItems).map((item) => shrinkArgValue(item, limits, depth + 1));
    if (value.length > limits.maxArrayItems) kept.push(`... (+${value.length - limits.maxArrayItems} items)`);
    return kept;
  }
  const shrunk: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>);
  for (const [key, entryValue] of entries.slice(0, 12)) {
    shrunk[key] = shrinkArgValue(entryValue, limits, depth + 1);
  }
  if (entries.length > 12) shrunk._omittedKeys = entries.length - 12;
  return shrunk;
}

function shrinkTextContent(content: unknown, maxChars: number, stripSkills: boolean): unknown {
  const transform = (raw: string) => truncateHeadTail(stripSkills ? collapseEmbeddedSkills(raw) : raw, maxChars);
  if (typeof content === "string") return transform(content);
  if (!Array.isArray(content)) return content;
  return content.map((block) => {
    if (!block || typeof block !== "object") return block;
    const typed = block as { type?: unknown; text?: unknown };
    if (typed.type === "text" && typeof typed.text === "string") {
      return { ...typed, text: transform(typed.text) };
    }
    return block;
  });
}

function shrinkMessage(message: unknown, limits: ShrinkLimits): unknown {
  if (!message || typeof message !== "object") return message;
  const typed = message as Record<string, unknown>;
  const role = typed.role;
  if (role === "user" || role === "custom") {
    return { ...typed, content: shrinkTextContent(typed.content, limits.maxProseChars, true) };
  }
  if (role === "bashExecution") {
    return {
      ...typed,
      command: typeof typed.command === "string" ? truncateHeadTail(typed.command, limits.maxArgChars) : typed.command,
      output: typeof typed.output === "string" ? truncateHeadTail(typed.output, limits.maxResultChars) : typed.output,
    };
  }
  if (role === "branchSummary" || role === "compactionSummary") {
    return {
      ...typed,
      summary:
        typeof typed.summary === "string" ? truncateHeadTail(typed.summary, limits.maxProseChars) : typed.summary,
    };
  }
  if (role === "toolResult") {
    return { ...typed, content: shrinkTextContent(typed.content, limits.maxResultChars, false) };
  }
  if (role === "assistant" && Array.isArray(typed.content)) {
    const content = typed.content
      .filter((block) => !(block && typeof block === "object" && (block as { type?: unknown }).type === "thinking"))
      .map((block) => {
        if (!block || typeof block !== "object") return block;
        const item = block as Record<string, unknown>;
        if (item.type === "text" && typeof item.text === "string") {
          return { ...item, text: truncateHeadTail(item.text, limits.maxProseChars) };
        }
        if (item.type === "toolCall") {
          return { ...item, arguments: shrinkArgValue(item.arguments ?? {}, limits) };
        }
        return block;
      });
    return { ...typed, content };
  }
  return message;
}

/** Estimates the UTF-8 byte size `serializeConversation(convertToLlm([message]))` will produce. */
export function estimateSerializedMessageBytes(message: unknown): number {
  if (!message || typeof message !== "object") return 0;
  const typed = message as Record<string, unknown>;
  const role = typed.role;
  if (role === "user" || role === "custom") {
    const text = extractTextContent(typed.content);
    return text ? utf8Bytes(`[User]: ${text}`) + 4 : 0;
  }
  if (role === "bashExecution") {
    const cmd = typeof typed.command === "string" ? typed.command : "";
    const out = typeof typed.output === "string" ? typed.output : "";
    return utf8Bytes(`[User]: Ran \`${cmd}\`\n${out}`) + 32;
  }
  if (role === "branchSummary" || role === "compactionSummary") {
    const summary = typeof typed.summary === "string" ? typed.summary : "";
    return summary ? utf8Bytes(`[User]: ${summary}`) + 64 : 0;
  }
  if (role === "toolResult") {
    const text = extractTextContent(typed.content);
    if (!text) return 0;
    const bounded =
      text.length > PI_TOOL_RESULT_MAX_CHARS ? text.slice(0, PI_TOOL_RESULT_MAX_CHARS) + "\n\n[... truncated]" : text;
    return utf8Bytes(`[Tool result]: ${bounded}`) + 8;
  }
  if (role === "assistant" && Array.isArray(typed.content)) {
    let total = 0;
    const text = extractTextContent(typed.content);
    if (text) total += utf8Bytes(`[Assistant]: ${text}`) + 4;
    const toolCalls: string[] = [];
    for (const block of typed.content) {
      if (!block || typeof block !== "object") continue;
      const item = block as { type?: unknown; name?: unknown; arguments?: unknown };
      if (item.type !== "toolCall") continue;
      const args =
        item.arguments && typeof item.arguments === "object" ? (item.arguments as Record<string, unknown>) : {};
      const argsStr = Object.entries(args)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(", ");
      toolCalls.push(`${String(item.name ?? "tool")}(${argsStr})`);
    }
    if (toolCalls.length > 0) total += utf8Bytes(`[Assistant tool calls]: ${toolCalls.join("; ")}`) + 4;
    return total;
  }
  return 0;
}

function estimateTotalBytes(messages: readonly unknown[]): number {
  let total = 0;
  for (const message of messages) total += estimateSerializedMessageBytes(message);
  return total;
}

/**
 * Fits a list of compaction messages within `maxBytes` of serialized conversation text.
 *
 * Applies progressively tighter shrinking of bulky tool-call arguments, tool results, and embedded skill blocks before
 * falling back to retaining the initial user prompt plus the newest messages that fit in budget.
 *
 * @example
 * fitMessagesToByteBudget([{ role: "user", content: "hello" }], 10_000) // unchanged
 */
export function fitMessagesToByteBudget(messages: readonly unknown[], maxBytes: number): unknown[] {
  if (messages.length === 0 || estimateTotalBytes(messages) <= maxBytes) return [...messages];

  const passes: ShrinkLimits[] = [
    { maxArgChars: 240, maxResultChars: 500, maxProseChars: 2400, maxArrayItems: 6 },
    { maxArgChars: 120, maxResultChars: 180, maxProseChars: 1000, maxArrayItems: 4 },
    { maxArgChars: 72, maxResultChars: 96, maxProseChars: 500, maxArrayItems: 3 },
  ];

  let current: unknown[] = [...messages];
  for (const limits of passes) {
    current = messages.map((message) => shrinkMessage(message, limits));
    if (estimateTotalBytes(current) <= maxBytes) return current;
  }

  // Still over budget on a very long session: preserve the first user turn (bounded) plus the newest messages that fit.
  const firstUserIndex = current.findIndex(
    (message) => message && typeof message === "object" && (message as { role?: unknown }).role === "user",
  );
  const head: unknown[] = [];
  let remaining = maxBytes;
  if (firstUserIndex >= 0) {
    const headBudget = Math.min(3_000, Math.floor(maxBytes * 0.15));
    const rawText = extractTextContent((current[firstUserIndex] as { content?: unknown }).content);
    const boundedHead = {
      ...(current[firstUserIndex] as Record<string, unknown>),
      content: truncateUtf8HeadTail(rawText, Math.max(256, headBudget - 32)),
    };
    const headBytes = estimateSerializedMessageBytes(boundedHead);
    if (headBytes < remaining) {
      head.push(boundedHead);
      remaining -= headBytes;
    }
  }

  const noticeReserve = 128;
  remaining = Math.max(0, remaining - noticeReserve);
  const tail: unknown[] = [];
  const startBoundary = firstUserIndex >= 0 ? firstUserIndex + 1 : 0;
  for (let index = current.length - 1; index >= startBoundary; index--) {
    const candidate = current[index];
    const size = estimateSerializedMessageBytes(candidate);
    if (size <= remaining) {
      tail.unshift(candidate);
      remaining -= size;
      continue;
    }
    if (tail.length === 0 && remaining > 128) {
      const rawText = extractTextContent((candidate as { content?: unknown })?.content);
      if (rawText) {
        tail.unshift({
          role: "user",
          content: truncateUtf8HeadTail(rawText, remaining - 32),
          timestamp: Date.now(),
        });
      }
    }
    break;
  }

  const omitted = current.length - head.length - tail.length;
  const notice =
    omitted > 0
      ? [
          {
            role: "user",
            content: `[... ${omitted} earlier messages omitted to fit the compaction byte budget; file operations remain tracked in full ...]`,
            timestamp: Date.now(),
          },
        ]
      : [];
  return [...head, ...notice, ...tail];
}

/**
 * Bounds a `CompactionPreparation`'s messages and previous summary in place so the resulting summarization request
 * stays strictly below `maxPromptBytes` (Antigravity ACP's 180,000-byte single-request limit).
 *
 * Returns true when any message list or previous summary was trimmed.
 *
 * @example
 * fitCompactionPreparation(preparation, "Keep feature branch name")
 */
export function fitCompactionPreparation(
  preparation: CompactPreparationLike,
  customInstructions?: string,
  maxPromptBytes: number = ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
): boolean {
  let changed = false;
  if (
    typeof preparation.previousSummary === "string" &&
    utf8Bytes(preparation.previousSummary) > MAX_PREVIOUS_SUMMARY_BYTES
  ) {
    preparation.previousSummary = truncateUtf8HeadTail(preparation.previousSummary, MAX_PREVIOUS_SUMMARY_BYTES);
    changed = true;
  }
  const overhead =
    PROMPT_TEMPLATE_OVERHEAD_BYTES + utf8Bytes(customInstructions ?? "") + utf8Bytes(preparation.previousSummary ?? "");
  const budget = Math.max(MIN_CONVERSATION_BUDGET_BYTES, maxPromptBytes - overhead);

  if (Array.isArray(preparation.messagesToSummarize) && estimateTotalBytes(preparation.messagesToSummarize) > budget) {
    const fitted = fitMessagesToByteBudget(preparation.messagesToSummarize, budget);
    preparation.messagesToSummarize.splice(0, preparation.messagesToSummarize.length, ...fitted);
    changed = true;
  }
  if (Array.isArray(preparation.turnPrefixMessages) && estimateTotalBytes(preparation.turnPrefixMessages) > budget) {
    const fitted = fitMessagesToByteBudget(preparation.turnPrefixMessages, budget);
    preparation.turnPrefixMessages.splice(0, preparation.turnPrefixMessages.length, ...fitted);
    changed = true;
  }
  return changed;
}

/** Reports a compaction failure unless the session already shut down or was replaced before the error arrived. */
function notifyCompactionFailure(ctx: ExtensionContext, label: string, error: Error, isDisposed: () => boolean): void {
  if (isDisposed()) return;
  try {
    ctx.ui.notify(`outputty: compacting ${label} failed: ${error.message}`, "error");
  } catch (notifyError) {
    // Pi invalidates ctx getters on reload or session replacement; ignore stale-ctx errors from late callbacks.
    if (notifyError instanceof Error && notifyError.message.includes("ctx is stale")) return;
    throw notifyError;
  }
}

/** Sends a hidden follow-up message that wakes the agent after compaction finishes. */
function wakeAfterCompaction(pi: ExtensionAPI, content: string, isDisposed: () => boolean): void {
  if (isDisposed()) return;
  if (typeof pi.sendMessage !== "function") return;
  pi.sendMessage({ customType: COMPACT_RESUME_TYPE, content, display: false }, { triggerTurn: true });
}

/** Builds the refusal reason when a build session tries to unwrap a new ticket without compacting first. */
function buildTicketCompactRefusal(nextTicket: string, previousTicket: string): string {
  return (
    `Refused: compact the session before starting new ticket #${nextTicket} (after #${previousTicket}). ` +
    `Call ${COMPACT_SESSION_TOOL}({ reason: "Starting ticket #${nextTicket}", resumePrompt: "Continue unwrapping and building ticket #${nextTicket}." }) ` +
    "and end your turn without further tool calls; compaction will run immediately and resume you automatically. " +
    "(New stack layers of the same ticket using --layer do not need compaction.)"
  );
}

/** Compacts sessions past the token cap and enforces compaction between distinct tickets. */
export default function orchestrateContextCap(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
  now: () => number = () => Date.now(),
): void {
  if (!shouldCompactSession(env)) return;
  const cap = getContextCap(env);
  let disposed = false;
  let pendingCompaction: PendingCompaction | null = null;
  let autoCompacting = false;
  let lastAutoCompactAt = 0;
  let lastUnwrappedTicket: string | null = null;
  let compactedSinceTicket = false;

  if (typeof pi.registerTool === "function") {
    pi.registerTool({
      name: COMPACT_SESSION_TOOL,
      label: "Compact Session",
      description:
        "Schedule session compaction at the end of the current turn and automatically resume once compaction completes. Call before starting work on a new ticket (never between stack layers of the same ticket).",
      promptSnippet: "Compact the session before starting a new ticket (not between stack layers)",
      parameters: Type.Object({
        reason: Type.Optional(Type.String({ description: "Short reason, e.g. 'Starting ticket #42'" })),
        instructions: Type.Optional(
          Type.String({ description: "Optional compaction focus instructions for what to preserve" }),
        ),
        resumePrompt: Type.Optional(
          Type.String({ description: "Optional follow-up instruction delivered right after compaction finishes" }),
        ),
      }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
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
        pendingCompaction = {
          customInstructions: reason ? `${reason}. ${instructions}` : instructions,
          resumePrompt,
        };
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

  pi.on("session_start", () => {
    pendingCompaction = null;
    autoCompacting = false;
    lastAutoCompactAt = 0;
    lastUnwrappedTicket = null;
    compactedSinceTicket = false;
  });

  pi.on("session_before_compact", (event, ctx) => {
    if (ctx.model?.provider !== "antigravity") return;
    fitCompactionPreparation(event.preparation, event.customInstructions);
  });

  pi.on("session_compact", () => {
    compactedSinceTicket = true;
  });

  pi.on("session_shutdown", () => {
    disposed = true;
    pendingCompaction = null;
    autoCompacting = false;
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash" && event.toolName !== "codemode") return;
    const input = (event.input ?? {}) as Record<string, unknown>;
    const source = event.toolName === "bash" ? input.command : input.code;
    const target = parseUnwrapCommand(source);
    if (!target || target.isLayer) return;
    const tokens = ctx?.getContextUsage?.()?.tokens ?? null;
    if (
      lastUnwrappedTicket !== null &&
      lastUnwrappedTicket !== target.ticket &&
      !compactedSinceTicket &&
      (tokens === null || tokens >= Math.floor(cap * 0.5))
    ) {
      return { block: true, reason: buildTicketCompactRefusal(target.ticket, lastUnwrappedTicket) };
    }
    lastUnwrappedTicket = target.ticket;
    compactedSinceTicket = false;
  });

  pi.on("agent_settled", async (_event, ctx) => {
    if (disposed) return;

    if (pendingCompaction) {
      const request = pendingCompaction;
      pendingCompaction = null;
      ctx.compact({
        customInstructions: request.customInstructions,
        onComplete: () => {
          compactedSinceTicket = true;
          wakeAfterCompaction(pi, request.resumePrompt, () => disposed);
        },
        onError: (error) => {
          if (BENIGN_COMPACT_ERRORS.test(error.message)) {
            compactedSinceTicket = true;
            wakeAfterCompaction(
              pi,
              `${request.resumePrompt} (Session was already compact: ${error.message}.)`,
              () => disposed,
            );
            return;
          }
          notifyCompactionFailure(ctx, "for next ticket", error, () => disposed);
          wakeAfterCompaction(
            pi,
            `${request.resumePrompt} (Compaction failed: ${error.message}; continue carefully.)`,
            () => disposed,
          );
        },
      });
      return;
    }

    if (autoCompacting) return;
    const usage = ctx.getContextUsage();
    if (!usage || !isOverCap(usage.tokens, usage.contextWindow, cap)) return;
    // Defer auto-compaction while background reviewers/subagents are running so wakeups are not lost mid-round.
    const branch = (ctx as { sessionManager?: { getBranch?: () => unknown[] } }).sessionManager?.getBranch?.();
    if ((usage.tokens ?? 0) < cap * 2 && hasRunningSubagents(branch)) return;
    // Prevent double/triple compaction storms when parallel subagent notifications settle back-to-back.
    const elapsed = lastAutoCompactAt > 0 ? now() - lastAutoCompactAt : Number.POSITIVE_INFINITY;
    if (elapsed < AUTO_COMPACT_COOLDOWN_MS && (usage.tokens ?? 0) < cap * 2) return;
    autoCompacting = true;
    ctx.compact({
      customInstructions: AUTO_COMPACT_INSTRUCTIONS,
      onComplete: () => {
        autoCompacting = false;
        lastAutoCompactAt = now();
      },
      onError: (error) => {
        autoCompacting = false;
        lastAutoCompactAt = now();
        notifyCompactionFailure(ctx, `past ${cap} tokens`, error, () => disposed);
      },
    });
  });
}
