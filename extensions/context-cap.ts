/**
 * Manages session compaction in two ways:
 * 1. Auto-compacts a settled session past a token cap (default 200k or `OUTPUTTY_CONTEXT_CAP`), so long-lived sessions
 *    never re-read 450-600k tokens per turn.
 * 2. Provides `compact_session` and enforces compaction before starting a new ticket (never between stack layers of
 *    the same ticket) so sequential multi-ticket builds start each new ticket with a clean context.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const DEFAULT_CAP = 200_000;

/** Tool name registered for agent-initiated session compaction at turn settle. */
export const COMPACT_SESSION_TOOL = "compact_session" as const;

/** Custom message type sent to resume the session after `compact_session` completes. */
export const COMPACT_RESUME_TYPE = "outputty-compact-resume" as const;

const DEFAULT_COMPACT_INSTRUCTIONS =
  "Preserve the active feature branch, remaining ticket queue, open PRs, worktree paths, active todo tree state, and the next ticket to start. Summarize completed ticket details concisely.";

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
 * Returns the cap in tokens from `OUTPUTTY_CONTEXT_CAP`, else 200k.
 *
 * @example
 * getContextCap({}) // 200000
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
 * isOverCap(250_000, 1_000_000, 200_000) // true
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
): void {
  if (!shouldCompactSession(env)) return;
  const cap = getContextCap(env);
  let disposed = false;
  let pendingCompaction: PendingCompaction | null = null;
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
      async execute(_toolCallId, params) {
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
    lastUnwrappedTicket = null;
    compactedSinceTicket = false;
  });

  pi.on("session_compact", () => {
    compactedSinceTicket = true;
  });

  pi.on("session_shutdown", () => {
    disposed = true;
    pendingCompaction = null;
  });

  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash" && event.toolName !== "codemode") return;
    const input = (event.input ?? {}) as Record<string, unknown>;
    const source = event.toolName === "bash" ? input.command : input.code;
    const target = parseUnwrapCommand(source);
    if (!target || target.isLayer) return;
    if (lastUnwrappedTicket !== null && lastUnwrappedTicket !== target.ticket && !compactedSinceTicket) {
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

    const usage = ctx.getContextUsage();
    if (!usage || !isOverCap(usage.tokens, usage.contextWindow, cap)) return;
    ctx.compact({
      onError: (error) => notifyCompactionFailure(ctx, `past ${cap} tokens`, error, () => disposed),
    });
  });
}
