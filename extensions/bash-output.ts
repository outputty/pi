/**
 * Keeps `bash`, `codemode`, `read`, and `bg_wait` tool results inline under Antigravity's ~10 KB truncation threshold,
 * returns a compact line-numbered symbol outline on wide large-file reads, warns before sessions hit Antigravity's
 * ~700 KB server-side compaction cliff, saves cut `bash`/`codemode` outputs to disk, preserves failure indicators from
 * cut test output, and inlines completed child output on `bg_wait`.
 *
 * Antigravity saves any tool result past ~10 KB to an external `output.txt` file and returns zero inline lines,
 * forcing serial retry reads. Keeping outputs within `MAX_BYTES` (8.5 KB) with outline-first large reads prevents
 * linear paging loops and checkpoint amnesia.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/** Byte ceiling kept safely below Antigravity's ~10 KB external-file cutoff (with headroom for MCP framing). */
export const MAX_BYTES = 8_500;
/** Cumulative read-output byte mark where the extension appends a non-blocking compaction-budget warning. */
export const READ_BUDGET_WARN_BYTES = 350_000;
const READ_BUDGET_STEP_BYTES = 100_000;
const READ_FOOTER_RESERVE = 180;
const WIDE_READ_LINE_LIMIT = 150;
const OUTLINE_HEAD_LINES = 50;
const OUTLINE_HEAD_MAX_BYTES = 2_400;
const MIN_OUTLINE_ENTRIES = 4;
const MAX_OUTLINE_SOURCE_BYTES = 2 * 1024 * 1024;
const FAILURE_EXCERPT_RATIO = 0.22;
const PI_READ_FOOTER = /\n\n\[\d+ more lines in file\. Use offset=\d+ to continue\.\]$/;
const WAIT_RESULT_LINE = /^Result \[([^\]]+)\]: (.+)$/gm;
const FAILURE_LINE =
  /^\s*(FAIL\b|❯|×|✘|ERROR\b|AssertionError\b|TypeError:|ReferenceError:|SyntaxError:|Error:|.*error TS\d+:)/;
const KEYWORD_BLOCK = /^(if|for|while|switch|catch|return|throw|new|await|typeof|delete|void|yield|case|default)\b/;
const CODE_DECLARATIONS = [
  /^(export\s+)?(default\s+)?(declare\s+)?(abstract\s+)?(async\s+)?(function|class|interface|type|enum|namespace)\s+[\w$]+/,
  /^(export\s+)?(const|let|var)\s+[\w$]+\s*(=|:)/,
  /^(public|private|protected|static|override|abstract|async|get|set)(\s+(public|private|protected|static|override|abstract|async|get|set))*\s+[\w$]+\s*(<[^>{}]*>)?\s*\(/,
  /^(async\s+)?[a-zA-Z_$][\w$]*\s*(<[^>{}]*>)?\s*\([^)]*\)\s*(:\s*[^={]+)?\s*\{/,
  /^(async\s+)?def\s+[\w$]+/,
  /^func\s+/,
  /^(pub(\([^)]*\))?\s+)?(async\s+)?(fn|struct|enum|trait|impl|mod)\s+/,
];
const OUTPUT_DIR = join(tmpdir(), "pi-bash-output");

interface OutlineEntry {
  line: number;
  indent: number;
  summary: string;
}

/** Options controlling whether `cutReadOutput` renders an outline or a raw line slice. */
export interface CutReadOptions {
  limit?: number;
  filePath?: string;
  sourceText?: string;
}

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

/** Returns whether `filePath` is a markdown document, whose outline is its headings outside fenced blocks. */
function isMarkdownPath(filePath?: string): boolean {
  return typeof filePath === "string" && /\.(md|mdx|markdown)$/i.test(filePath);
}

/** Extracts line-numbered declarations or markdown headings from `lines` starting at 1-based `startLine`. */
function extractFileOutline(lines: string[], startLine: number, isMarkdown: boolean): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  let inFence = false;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex];
    const trimmed = rawLine.trim();
    if (isMarkdown && /^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (lineIndex < startLine - 1) continue;
    if (isMarkdown) {
      if (!inFence && /^#{1,3}\s+\S/.test(trimmed)) {
        entries.push({ line: lineIndex + 1, indent: 0, summary: trimmed });
      }
      continue;
    }
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent > 4) continue;
    if (KEYWORD_BLOCK.test(trimmed)) continue;
    if (indent > 0 && /^(const|let|var)\s+/.test(trimmed)) continue;
    if (!CODE_DECLARATIONS.some((pattern) => pattern.test(trimmed))) continue;
    entries.push({ line: lineIndex + 1, indent, summary: trimmed.replace(/\s+/g, " ") });
  }
  return entries;
}

/** Formats an outline entry capped at `maxSummaryChars` characters. */
function formatOutlineEntry(entry: OutlineEntry, maxSummaryChars: number): string {
  const clipped =
    entry.summary.length <= maxSummaryChars ? entry.summary : `${entry.summary.slice(0, maxSummaryChars - 1)}…`;
  return `L${entry.line}: ${clipped}`;
}

/** Packs `entries` into `maxBytes`, tightening entry width, then prioritizing top-level entries, then head+tail. */
function fitOutlineEntries(entries: OutlineEntry[], maxBytes: number): { lines: string[]; omitted: number } {
  for (const width of [88, 64]) {
    const formatted = entries.map((entry) => formatOutlineEntry(entry, width));
    if (byteLength(formatted.join("\n")) <= maxBytes) return { lines: formatted, omitted: 0 };
  }

  const topLevel = entries.filter((entry) => entry.indent === 0);
  if (topLevel.length >= MIN_OUTLINE_ENTRIES && topLevel.length < entries.length) {
    const formatted = topLevel.map((entry) => formatOutlineEntry(entry, 64));
    if (byteLength(formatted.join("\n")) <= maxBytes) {
      return { lines: formatted, omitted: entries.length - topLevel.length };
    }
  }

  const source = topLevel.length >= MIN_OUTLINE_ENTRIES ? topLevel : entries;
  const formatted = source.map((entry) => formatOutlineEntry(entry, 64));
  const noteReserve = 96;
  const budget = Math.max(200, maxBytes - noteReserve);
  const headBudget = Math.floor(budget * 0.65);
  const tailBudget = budget - headBudget;

  const head: string[] = [];
  let headUsed = 0;
  for (const line of formatted) {
    const cost = byteLength(line) + 1;
    if (headUsed + cost > headBudget) break;
    head.push(line);
    headUsed += cost;
  }

  const tail: string[] = [];
  let tailUsed = 0;
  for (let index = formatted.length - 1; index >= head.length; index -= 1) {
    const line = formatted[index];
    const cost = byteLength(line) + 1;
    if (tailUsed + cost > tailBudget) break;
    tail.unshift(line);
    tailUsed += cost;
  }

  const omitted = entries.length - head.length - tail.length;
  const middle = `[... ${omitted} outline entries omitted; use rg -n or lsp to locate specific symbols]`;
  return { lines: [...head, middle, ...tail], omitted };
}

/**
 * Builds a head-plus-outline view of a large code or markdown file under `MAX_BYTES`, or returns `undefined` when the
 * file lacks enough declarations or headings to outline meaningfully.
 *
 * @example
 * buildReadOutline(largeTsSource, "src/engine.ts") // top lines + "L54: function ..." + targeted jump hint
 */
export function buildReadOutline(sourceText: string, filePath?: string): string | undefined {
  const lines = sourceText.split("\n");
  const headLines: string[] = [];
  let headBytes = 0;
  for (let lineIndex = 0; lineIndex < Math.min(OUTLINE_HEAD_LINES, lines.length); lineIndex += 1) {
    const line = lines[lineIndex];
    const cost = byteLength(line) + (headLines.length > 0 ? 1 : 0);
    if (headBytes + cost > OUTLINE_HEAD_MAX_BYTES) break;
    headLines.push(line);
    headBytes += cost;
  }
  if (headLines.length === 0) return undefined;

  const startOutlineLine = headLines.length + 1;
  const entries = extractFileOutline(lines, startOutlineLine, isMarkdownPath(filePath));
  if (entries.length < MIN_OUTLINE_ENTRIES) return undefined;

  const footer =
    "[File exceeds 8.5 KB inline cap. Jump directly with read({ path, offset: <line>, limit: 120 }), or use rg -n / lsp.]";
  const headerPrefix = `[Outline of lines ${startOutlineLine}-${lines.length} (${lines.length} lines total`;
  const outlineBudget = MAX_BYTES - headBytes - byteLength(footer) - byteLength(headerPrefix) - 64;
  if (outlineBudget < 300) return undefined;

  const { lines: outlineLines, omitted } = fitOutlineEntries(entries, outlineBudget);
  const headerSuffix = omitted > 0 ? `, ${omitted} entries omitted):]` : "):]";
  const candidate = [headLines.join("\n"), "", `${headerPrefix}${headerSuffix}`, ...outlineLines, "", footer].join(
    "\n",
  );
  if (byteLength(candidate) <= MAX_BYTES) return candidate;
  return sliceHeadBytes(candidate, MAX_BYTES);
}

/**
 * Returns a `read` output capped at `MAX_BYTES`: wide reads from line 1 of large code or markdown files return a top
 * preview plus a compact line-numbered outline; targeted slices and non-code files return exact lines with an
 * `offset=` / `limit=120` hint.
 *
 * @example
 * cutReadOutput(bigFileText, 10) // targeted lines under 8.5 KB + "[Truncated ... Use offset=N, limit=120 ...]"
 */
export function cutReadOutput(text: string, offset = 1, options: CutReadOptions = {}): string {
  if (byteLength(text) <= MAX_BYTES) return text;
  const cleaned = text.replace(PI_READ_FOOTER, "");
  const isWideStart = offset <= 1 && (options.limit === undefined || options.limit > WIDE_READ_LINE_LIMIT);
  if (isWideStart) {
    const outline = buildReadOutline(options.sourceText ?? cleaned, options.filePath);
    if (outline) return outline;
  }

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
    return `${slice}\n\n[Truncated line ${startOffset} (${MAX_BYTES} B inline cap). Use offset=${startOffset + 1}, limit=120 for the next slice.]`;
  }

  const nextOffset = Math.max(1, offset) + kept.length;
  return `${kept.join("\n")}\n\n[Truncated at ${kept.length} lines (${MAX_BYTES} B inline cap). Use offset=${nextOffset}, limit=120 for the next slice.]`;
}

/**
 * Appends a non-blocking session read-budget warning to `text` while keeping the combined result within `MAX_BYTES`.
 *
 * @example
 * appendReadBudgetNote("const x = 1;", 360_000) // "const x = 1;\n\n[Context budget: ~360 KB read ...]"
 */
export function appendReadBudgetNote(text: string, cumulativeBytes: number): string {
  const approxKb = Math.round(cumulativeBytes / 1_000);
  const note =
    `[Context budget: ~${approxKb} KB read this session; ~700 KB triggers server compaction that drops earlier reads. ` +
    "Prefer rg -n, lsp, narrow offset/limit (<=120), or editing what you already read.]";
  const combined = `${text}\n\n${note}`;
  if (byteLength(combined) <= MAX_BYTES) return combined;
  const available = Math.max(100, MAX_BYTES - byteLength(note) - 2);
  return `${sliceHeadBytes(text, available)}\n\n${note}`;
}

/** Reads the full source file from disk for outlining when it exists and stays within `MAX_OUTLINE_SOURCE_BYTES`. */
function readFullSourceIfSmall(cwd: string, rawPath: unknown): string | undefined {
  if (typeof rawPath !== "string" || !rawPath.trim()) return undefined;
  const normalized = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
  const resolved = isAbsolute(normalized) ? normalized : resolve(cwd, normalized);
  if (!existsSync(resolved)) return undefined;
  const stats = statSync(resolved);
  if (!stats.isFile() || stats.size > MAX_OUTLINE_SOURCE_BYTES) return undefined;
  return readFileSync(resolved, "utf8");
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

/** Registers the inline byte cap, outline-first large reads, read-budget warnings, and `bg_wait` inlining. */
export default function orchestrateBashOutput(pi: ExtensionAPI): void {
  let cumulativeReadBytes = 0;
  let nextBudgetWarnAt = READ_BUDGET_WARN_BYTES;

  const resetReadBudget = () => {
    cumulativeReadBytes = 0;
    nextBudgetWarnAt = READ_BUDGET_WARN_BYTES;
  };
  pi.on("session_start", resetReadBudget);
  pi.on("session_compact", resetReadBudget);

  pi.on("tool_result", async (event, ctx) => {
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
      const input = (event.input ?? {}) as { path?: unknown; offset?: unknown; limit?: unknown };
      const offset = typeof input.offset === "number" && input.offset > 0 ? input.offset : 1;
      const limit = typeof input.limit === "number" && input.limit > 0 ? input.limit : undefined;
      const filePath = typeof input.path === "string" ? input.path : undefined;
      const isWideStart = offset <= 1 && (limit === undefined || limit > WIDE_READ_LINE_LIMIT);
      const hasOverflow = event.content.some((part) => part.type === "text" && byteLength(part.text) > MAX_BYTES);
      const sourceText =
        isWideStart && hasOverflow ? readFullSourceIfSmall(ctx?.cwd ?? process.cwd(), input.path) : undefined;

      let changed = false;
      const content = event.content.map((part) => {
        if (part.type !== "text") return part;
        const next = cutReadOutput(part.text, offset, { limit, filePath, sourceText });
        if (next !== part.text) changed = true;
        cumulativeReadBytes += byteLength(next);
        return { ...part, text: next };
      });

      if (cumulativeReadBytes >= nextBudgetWarnAt) {
        while (nextBudgetWarnAt <= cumulativeReadBytes) nextBudgetWarnAt += READ_BUDGET_STEP_BYTES;
        for (let partIndex = content.length - 1; partIndex >= 0; partIndex -= 1) {
          const part = content[partIndex];
          if (part.type !== "text") continue;
          content[partIndex] = { ...part, text: appendReadBudgetNote(part.text, cumulativeReadBytes) };
          changed = true;
          break;
        }
      }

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
