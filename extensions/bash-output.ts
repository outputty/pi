/**
 * Cuts a long `bash` output to its first and last lines, so a model reads what a command printed in one result
 * instead of paging through a saved copy.
 *
 * Antigravity saves a long tool result to a file, and a Neon builder read one such file in four chunks after
 * `git branch -vv` printed every branch in the repo. Outputs of up to 200 lines pass unchanged.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MAX_LINES = 200;
const HEAD_LINES = 20;
const TAIL_LINES = 40;

/**
 * Returns a command's output with its middle cut when it runs past 200 lines, naming how many lines went.
 *
 * @example
 * cutOutput(lines(500)) // first 20 lines, "[440 lines cut: ...]", last 40 lines
 */
export function cutOutput(text: string): string {
  const lines = text.split("\n");
  // A short output costs one read already, so it passes unchanged.
  if (lines.length <= MAX_LINES) return text;
  const cut = lines.length - HEAD_LINES - TAIL_LINES;
  const note = `[${cut} lines cut: rerun with a filter, such as | rg <pattern> or | tail -n <k>, for the lines you need]`;
  return [...lines.slice(0, HEAD_LINES), note, ...lines.slice(-TAIL_LINES)].join("\n");
}

/** Registers the cut on every `bash` result. */
export default function orchestrateBashOutput(pi: ExtensionAPI): void {
  pi.on("tool_result", async (event) => {
    if (event.toolName !== "bash") return;
    const content = event.content.map((part) =>
      part.type === "text" ? { ...part, text: cutOutput(part.text) } : part,
    );
    return { content };
  });
}
