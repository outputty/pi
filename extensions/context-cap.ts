/**
 * Compacts a session once it settles with more context than a cap, so a long-lived session such as a build
 * coordinator re-reads at most about the cap on each turn.
 *
 * pi compacts only near the model's window: on a 1M-token model a build coordinator re-read 450-600k tokens on each
 * of 1,167 turns in one day. The cap is 200k tokens, or `OUTPUTTY_CONTEXT_CAP`. A model whose window is at or
 * under the cap keeps pi's own threshold.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const DEFAULT_CAP = 200_000;

/**
 * Returns whether the current process should auto-compact past the context cap.
 *
 * One-shot subagent children (`PI_SUBAGENT_CHILD=1`) settle right before tearing down, so compacting them on
 * `agent_settled` wastes an LLM call and races with session disposal.
 *
 * @example
 * shouldCompactSession({ PI_SUBAGENT_CHILD: "1" }) // false
 * shouldCompactSession({}) // true
 */
export function shouldCompactSession(env: Record<string, string | undefined>): boolean {
  return env.PI_SUBAGENT_CHILD !== "1";
}

/** Returns the cap in tokens from `OUTPUTTY_CONTEXT_CAP`, else 200k. */
export function getContextCap(env: Record<string, string | undefined>): number {
  const raw = env.OUTPUTTY_CONTEXT_CAP;
  if (raw === undefined) return DEFAULT_CAP;
  const cap = Number(raw);
  // A cap that is not a positive whole number would compact on every settle or never.
  if (!Number.isSafeInteger(cap) || cap <= 0)
    throw new Error("OUTPUTTY_CONTEXT_CAP must be a positive whole number of tokens, got " + raw);
  return cap;
}

/** Returns whether a context of `tokens` in a window of `contextWindow` is past `cap`. */
export function isOverCap(tokens: number | null, contextWindow: number, cap: number): boolean {
  // Right after a compaction pi does not know the size yet; the next settle measures it.
  if (tokens === null) return false;
  // A window no larger than the cap already compacts at pi's own threshold.
  if (contextWindow <= cap) return false;
  return tokens > cap;
}

/** Reports a compaction failure unless the session already shut down or was replaced before the error arrived. */
function notifyCompactionFailure(ctx: ExtensionContext, cap: number, error: Error, isDisposed: () => boolean): void {
  if (isDisposed()) return;
  try {
    ctx.ui.notify("outputty: compacting past " + cap + " tokens failed: " + error.message, "error");
  } catch (notifyError) {
    // Pi invalidates ctx getters on reload or session replacement; ignore stale-ctx errors from late callbacks.
    if (notifyError instanceof Error && notifyError.message.includes("ctx is stale")) return;
    throw notifyError;
  }
}

/** Compacts each settled session whose context is past the cap. */
export default function orchestrateContextCap(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!shouldCompactSession(env)) return;
  const cap = getContextCap(env);
  let disposed = false;
  pi.on("session_shutdown", () => {
    disposed = true;
  });
  pi.on("agent_settled", async (_event, ctx) => {
    if (disposed) return;
    const usage = ctx.getContextUsage();
    if (!usage || !isOverCap(usage.tokens, usage.contextWindow, cap)) return;
    ctx.compact({
      onError: (error) => notifyCompactionFailure(ctx, cap, error, () => disposed),
    });
  });
}
