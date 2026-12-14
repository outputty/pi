/**
 * Keeps `bash`, `codemode`, `read`, and `bg_wait` tool results inline under Antigravity's ~10 KB truncation threshold,
 * saves cut `bash`/`codemode` outputs to disk so models read or grep them instead of rerunning, preserves failure
 * indicators from cut test output, and inlines completed child output on `bg_wait`.
 *
 * Antigravity saves any tool result past ~10 KB to an external `output.txt` file and returns zero inline lines,
 * forcing serial retry reads. Keeping outputs within `MAX_BYTES` (8.5 KB) with clear continuation hints preserves
 * single-turn reads and keeps failures and verdicts visible.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Byte ceiling kept safely below Antigravity's ~10 KB external-file cutoff (with headroom for MCP framing). */
export const MAX_BYTES = 8_500;
const READ_FOOTER_RESERVE = 160;
const FAILURE_EXCERPT_RATIO = 0.22;
const PI_READ_FOOTER = /\n\n\[\d+ more lines in file\. Use offset=\d+ to continue\.\]$/;
const WAIT_RESULT_LINE = /^Result \[([^\]]+)\]: (.+)$/gm;
const FAILURE_LINE =
  /^\s*(FAIL\b|❯|×|✘|ERROR\b|AssertionError\b|TypeError:|ReferenceError:|SyntaxError:|Error:|.*error TS\d+:)/;
const OUTPUT_DIR = join(tmpdir(), "pi-bash-output");

/** Returns the UTF-8 byte length of `text`. */
function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Slices `text` from the start to fit within `maxBytes` without splitting a UTF-8 code point. */
function sliceHeadBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (byteLength(text) <= maxBytes) return text;
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && byteLength(text.slice(0, end)) > maxBytes) end -= Math.max(1, Math.floor((end * 1) / 10));
  while (end < text.length && byteLength(text.slice(0, end + 1)) <= maxBytes) end += 1;
  return text.slice(0, end);
}

/** Slices `text` from the end to fit within `maxBytes` without splitting a UTF-8 code point. */
function sliceTailBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (byteLength(text) <= maxBytes) return text;
  let start = Math.max(0, text.length - maxBytes);
  while (start < text.length && byteLength(text.slice(start)) > maxBytes) {
    start += Math.max(1, Math.floor(((text.length - start) * 1) / 10));
  }
  while (start > 0 && byteLength(text.slice(start - 1)) <= maxBytes) start -= 1;
  return text.slice(start);
}

/** Extracts bounded test- and error-indicator lines from a cut middle slice so failures are never hidden. */
function extractFailureExcerpt(middleLines: string[], maxBytes: number): string[] {
  if (maxBytes <= 80 || middleLines.length === 0) return [];
  const picked: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const line of middleLines) {
    if (!FAILURE_LINE.test(line)) continue;
    const clipped = sliceHeadBytes(line, 240);
    if (seen.has(clipped)) continue;
    const cost = byteLength(clipped) + 1;
    if (used + cost > maxBytes) break;
    seen.add(clipped);
    picked.push(clipped);
    used += cost;
  }
  return picked;
}

/** Trims `text` to `maxBytes`, keeping head, failure indicators from the cut middle, and tail lines. */
function trimMiddleByBytes(
  text: string,
  maxBytes: number,
  noteFor: (cutLines: number, cutBytes: number) => string,
  includeFailures = false,
): string {
  if (byteLength(text) <= maxBytes) return text;
  const lines = text.split("\n");
  const reserve = 240;
  const usable = Math.max(400, maxBytes - reserve);
  const headBudget = Math.floor(usable * 0.22);
  const failureBudget = includeFailures ? Math.floor(usable * FAILURE_EXCERPT_RATIO) : 0;
  const tailBudget = Math.max(200, usable - headBudget - failureBudget);

  const head: string[] = [];
  let headUsed = 0;
  for (const line of lines) {
    const cost = byteLength(line) + 1;
    if (headUsed + cost > headBudget) break;
    head.push(line);
    headUsed += cost;
  }

  const tail: string[] = [];
  let tailUsed = 0;
  for (let index = lines.length - 1; index >= head.length; index -= 1) {
    const line = lines[index];
    const cost = byteLength(line) + 1;
    if (tailUsed + cost > tailBudget) break;
    tail.unshift(line);
    tailUsed += cost;
  }

  // A single huge line (such as minified JSON) cannot fit whole; keep its head and tail bytes.
  if (head.length === 0 && tail.length === 0) {
    const note = noteFor(lines.length, byteLength(text));
    const available = Math.max(200, maxBytes - byteLength(note) - 4);
    const left = sliceHeadBytes(text, Math.floor(available * 0.25));
    const right = sliceTailBytes(text, available - byteLength(left));
    return `${left}\n${note}\n${right}`;
  }

  const middleLines = lines.slice(head.length, lines.length - tail.length);
  const failures = includeFailures ? extractFailureExcerpt(middleLines, failureBudget) : [];

  // Reclaim unused failure budget for extra tail lines so summaries and verdicts stay complete.
  if (includeFailures) {
    const failureUsed = failures.reduce((sum, line) => sum + byteLength(line) + 1, 0);
    const extraTailBudget = failureBudget - failureUsed - (failures.length > 0 ? 32 : 0);
    let extraUsed = 0;
    for (let index = lines.length - tail.length - 1; index >= head.length; index -= 1) {
      const line = lines[index];
      const cost = byteLength(line) + 1;
      if (extraUsed + cost > extraTailBudget) break;
      tail.unshift(line);
      tailUsed += cost;
      extraUsed += cost;
    }
  }

  const cutLines = Math.max(0, lines.length - head.length - tail.length);
  const cutBytes = Math.max(0, byteLength(text) - headUsed - tailUsed);
  const note = noteFor(cutLines, cutBytes);
  const middleParts = failures.length > 0 ? [note, "[Failures from cut middle:]", ...failures] : [note];
  const candidate = [...head, ...middleParts, ...tail].join("\n");
  if (byteLength(candidate) <= maxBytes) return candidate;
  const fallback = [...head, note, ...tail].join("\n");
  if (byteLength(fallback) <= maxBytes) return fallback;
  return sliceTailBytes(fallback, maxBytes);
}

/** Returns a fresh temp path for saving a full tool output that exceeds `MAX_BYTES`. */
function buildOutputPath(): string {
  return join(OUTPUT_DIR, `${randomUUID()}.log`);
}

/** Writes a full tool output to `filePath` so the agent can read or grep it instead of rerunning. */
function saveFullOutput(filePath: string, text: string): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(filePath, text, "utf8");
}

/**
 * Returns a `bash` or `codemode` output cut in the middle when it exceeds `MAX_BYTES`, naming `savedPath` when the
 * full output was persisted and surfacing failure-indicator lines from the cut middle.
 *
 * @example
 * cutOutput(bigOutput, "/tmp/pi-bash-output/abc.log") // head, failure excerpt, cut note with path, tail <= MAX_BYTES
 */
export function cutOutput(text: string, savedPath?: string): string {
  if (byteLength(text) <= MAX_BYTES) return text;
  const hint = savedPath
    ? `full output saved to ${savedPath} - read or rg it instead of rerunning`
    : "rerun with a filter, such as | rg <pattern> or | tail -n <k>, for the lines you need";
  return trimMiddleByBytes(
    text,
    MAX_BYTES,
    (cutLines, cutBytes) => `[${cutLines} lines (${cutBytes} bytes) cut; ${hint}]`,
    true,
  );
}

/**
 * Returns a `read` output capped at `MAX_BYTES` with an `offset=` continuation hint so Antigravity delivers it inline.
 *
 * @example
 * cutReadOutput(bigFileText, 1) // first lines under 7.5 KB + "[Truncated ... Use offset=N to continue.]"
 */
export function cutReadOutput(text: string, offset = 1): string {
  if (byteLength(text) <= MAX_BYTES) return text;
  const cleaned = text.replace(PI_READ_FOOTER, "");
  const lines = cleaned.split("\n");
  const budget = MAX_BYTES - READ_FOOTER_RESERVE;
  const kept: string[] = [];
  let used = 0;

  for (const line of lines) {
    const cost = byteLength(line) + (kept.length > 0 ? 1 : 0);
    if (used + cost > budget) break;
    kept.push(line);
    used += cost;
  }

  if (kept.length === 0) {
    const startOffset = Math.max(1, offset);
    const slice = sliceHeadBytes(lines[0], budget);
    return `${slice}\n\n[Truncated line ${startOffset} to keep read inline. Use offset=${startOffset + 1} to continue.]`;
  }

  const nextOffset = Math.max(1, offset) + kept.length;
  return `${kept.join("\n")}\n\n[Truncated to keep read inline (${kept.length} lines shown). Use offset=${nextOffset} to continue.]`;
}

/** Extracts text parts from a Pi session message content field. */
function messageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: string; text?: string } => Boolean(part && typeof part === "object"))
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("\n")
    .trim();
}

/** Reads the last non-empty assistant text from a Pi session JSONL file. */
function lastAssistantFromSession(sessionPath: string): string | undefined {
  if (!existsSync(sessionPath)) return undefined;
  const lines = readFileSync(sessionPath, "utf8").trim().split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line) continue;
    let parsed: { type?: string; message?: { role?: string; content?: unknown } };
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed.type !== "message" || parsed.message?.role !== "assistant") continue;
    const text = messageText(parsed.message.content);
    if (text) return text;
  }
  return undefined;
}

/**
 * Extracts a completed subagent child's final output text from a pi-subagents archive, replay, or result JSON file.
 *
 * @example
 * readChildOutput("/tmp/pi-subagents/output-archives/abc.json") // "Findings...\nVERDICT: PASS"
 */
export function readChildOutput(resultPath: string): string | undefined {
  if (!resultPath || !existsSync(resultPath)) return undefined;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(readFileSync(resultPath, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }

  if (Array.isArray(data.entries)) {
    const parts: string[] = [];
    for (const entry of data.entries as Array<{ path?: unknown }>) {
      if (typeof entry?.path !== "string" || !existsSync(entry.path)) continue;
      const text = entry.path.endsWith(".jsonl")
        ? lastAssistantFromSession(entry.path)
        : readFileSync(entry.path, "utf8").trim();
      if (text) parts.push(text);
    }
    if (parts.length > 0) return parts.join("\n\n");
  }

  const completion = data.completion as { archivePath?: unknown; results?: Array<Record<string, unknown>> } | undefined;
  if (typeof completion?.archivePath === "string" && completion.archivePath !== resultPath) {
    const nested = readChildOutput(completion.archivePath);
    if (nested) return nested;
  }

  const results = Array.isArray(data.results)
    ? (data.results as Array<Record<string, unknown>>)
    : Array.isArray(completion?.results)
      ? completion.results
      : [];
  const outputs = results
    .map((item) => item.finalOutput ?? item.output ?? item.error)
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim());
  if (outputs.length > 0) return outputs.join("\n\n");

  return typeof data.summary === "string" && data.summary.trim() ? data.summary.trim() : undefined;
}

/**
 * Appends completed child output inline onto a `bg_wait` result while keeping the total under `MAX_BYTES` with the
 * tail (verdict/ruling line) preserved.
 *
 * @example
 * expandWaitResult('Waited 2m...\nResult [abc]: /tmp/abc.json') // includes child's findings and VERDICT line
 */
export function expandWaitResult(text: string): string {
  const sections: string[] = [];
  for (const match of text.matchAll(WAIT_RESULT_LINE)) {
    const runId = match[1];
    const resultPath = match[2].trim();
    const output = readChildOutput(resultPath);
    if (output) sections.push(`--- Output [${runId}] ---\n${output}`);
  }
  if (sections.length === 0) return text;
  const combined = `${text}\n\n${sections.join("\n\n")}`;
  if (byteLength(combined) <= MAX_BYTES) return combined;
  return trimMiddleByBytes(
    combined,
    MAX_BYTES,
    (cutLines, cutBytes) => `[${cutLines} lines (${cutBytes} bytes) of middle child output omitted; tail kept]`,
  );
}

/** Registers the inline byte cap on `bash`, `codemode`, and `read`, and output inlining on `bg_wait`. */
export default function orchestrateBashOutput(pi: ExtensionAPI): void {
  pi.on("tool_result", async (event) => {
    if (event.toolName === "bash" || event.toolName === "codemode") {
      const content = event.content.map((part) => {
        if (part.type !== "text") return part;
        if (byteLength(part.text) <= MAX_BYTES) return part;
        const savedPath = buildOutputPath();
        saveFullOutput(savedPath, part.text);
        return { ...part, text: cutOutput(part.text, savedPath) };
      });
      return { content };
    }

    if (event.toolName === "read") {
      const input = (event.input ?? {}) as { offset?: unknown };
      const offset = typeof input.offset === "number" && input.offset > 0 ? input.offset : 1;
      let changed = false;
      const content = event.content.map((part) => {
        if (part.type !== "text") return part;
        const next = cutReadOutput(part.text, offset);
        if (next !== part.text) changed = true;
        return { ...part, text: next };
      });
      return changed ? { content } : undefined;
    }

    if (event.toolName === "bg_wait") {
      let changed = false;
      const content = event.content.map((part) => {
        if (part.type !== "text") return part;
        const next = expandWaitResult(part.text);
        if (next !== part.text) changed = true;
        return { ...part, text: next };
      });
      return changed ? { content } : undefined;
    }

    return undefined;
  });
}
