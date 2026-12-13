/**
 * Asks a model to put every change to a file into one `edit` call, by refusing the second edit in a row of the same
 * file once.
 *
 * A Neon builder made 55 of its 94 edit calls with one block each and edited one file in four calls, a turn of
 * 6-7 s each. The refusal names the file; the next edit of it, which carries the remaining changes, runs. An edit
 * that follows a failed edit of the same file is a retry and runs.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The last tool call this session made: its tool, the file an edit named, and whether it failed. */
interface LastCall {
  toolName: string;
  path?: string;
  failed: boolean;
}

/**
 * Tells why an edit of `path` is refused, or undefined when it runs.
 *
 * @example
 * refusalFor({ toolName: "edit", path: "a.ts", failed: false }, "a.ts", undefined) // "You edited a.ts in your last call..."
 */
export function refusalFor(
  last: LastCall | undefined,
  path: string,
  refusedPath: string | undefined,
): string | undefined {
  // Only a second edit in a row of the same file splits one change across calls.
  if (last?.toolName !== "edit" || last.path !== path) return undefined;
  // A retry after a failed edit fixes that call, so it runs.
  if (last.failed) return undefined;
  // The edit refused once already carries the remaining changes, so it runs.
  if (refusedPath === path) return undefined;
  return (
    "You edited " +
    path +
    " in your last call. Put every remaining change to it into this one edit call, as several entries of edits, and send it again."
  );
}

/** Registers the refusal on `edit` calls and records each call's tool, file and outcome. */
export default function orchestrateOneEditPerFile(pi: ExtensionAPI): void {
  let last: LastCall | undefined;
  let refusedPath: string | undefined;
  pi.on("tool_call", async (event) => {
    const path = event.toolName === "edit" ? String((event.input as { path?: unknown }).path ?? "") : undefined;
    const reason = path === undefined ? undefined : refusalFor(last, path, refusedPath);
    refusedPath = reason ? path : undefined;
    last = { toolName: event.toolName, path, failed: Boolean(reason) };
    if (reason) return { block: true, reason };
  });
  pi.on("tool_result", async (event) => {
    if (last && event.toolName === last.toolName) last.failed = Boolean(event.isError);
  });
}
