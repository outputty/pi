/**
 * Keeps `bash`, `codemode`, and `read` tool results inline within `limits.toolOutputMaxBytes` (default 8.5 KB),
 * saves overflowing `bash`/`codemode` outputs to disk while preserving failure indicators from the cut middle,
 * and emits non-blocking cumulative read-budget warnings.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRepoSetup } from "../skills/build/scripts/lib/setup.ts";
import { sliceUtf8Head, sliceUtf8Tail, utf8Bytes } from "./lib/shared.ts";

export const MAX_BYTES = 8_500;
export const READ_BUDGET_WARN_BYTES = 350_000;
const READ_BUDGET_STEP_BYTES = 100_000;
const READ_FOOTER_RESERVE = 180;
const FAILURE_EXCERPT_RATIO = 0.22;
const PI_READ_FOOTER = /\n\n\[\d+ more lines in file\. Use offset=\d+ to continue\.\]$/;
const FAILURE_LINE =
  /^\s*(FAIL\b|❯|×|✘|ERROR\b|AssertionError\b|TypeError:|ReferenceError:|SyntaxError:|Error:|.*error TS\d+:)/;
const OUTPUT_DIR = join(tmpdir(), "pi-bash-output");

function extractFailureExcerpt(middleLines: string[], maxBytes: number): string[] {
  if (maxBytes <= 80 || middleLines.length === 0) return [];
  const picked: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const line of middleLines) {
    if (!FAILURE_LINE.test(line)) continue;
    const clipped = sliceUtf8Head(line, 240);
    if (seen.has(clipped)) continue;
    const cost = utf8Bytes(clipped) + 1;
    if (used + cost > maxBytes) break;
    seen.add(clipped);
    picked.push(clipped);
    used += cost;
  }
  return picked;
}

function trimMiddleByBytes(
  text: string,
  maxBytes: number,
  noteFor: (cutLines: number, cutBytes: number) => string,
  includeFailures = false,
): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const lines = text.split("\n");
  const usable = Math.max(400, maxBytes - 240);
  const headBudget = Math.floor(usable * 0.22);
  const failureBudget = includeFailures ? Math.floor(usable * FAILURE_EXCERPT_RATIO) : 0;
  const tailBudget = Math.max(200, usable - headBudget - failureBudget);

  const head: string[] = [];
  let headUsed = 0;
  for (const line of lines) {
    const cost = utf8Bytes(line) + 1;
    if (headUsed + cost > headBudget) break;
    head.push(line);
    headUsed += cost;
  }

  const tail: string[] = [];
  let tailUsed = 0;
  for (let index = lines.length - 1; index >= head.length; index -= 1) {
    const line = lines[index];
    const cost = utf8Bytes(line) + 1;
    if (tailUsed + cost > tailBudget) break;
    tail.unshift(line);
    tailUsed += cost;
  }

  if (head.length === 0 && tail.length === 0) {
    const note = noteFor(lines.length, utf8Bytes(text));
    const available = Math.max(200, maxBytes - utf8Bytes(note) - 4);
    const left = sliceUtf8Head(text, Math.floor(available * 0.25));
    const right = sliceUtf8Tail(text, available - utf8Bytes(left));
    return `${left}\n${note}\n${right}`;
  }

  const middleLines = lines.slice(head.length, lines.length - tail.length);
  const failures = includeFailures ? extractFailureExcerpt(middleLines, failureBudget) : [];

  if (includeFailures) {
    const failureUsed = failures.reduce((sum, line) => sum + utf8Bytes(line) + 1, 0);
    const extraTailBudget = failureBudget - failureUsed - (failures.length > 0 ? 32 : 0);
    let extraUsed = 0;
    for (let index = lines.length - tail.length - 1; index >= head.length; index -= 1) {
      const line = lines[index];
      const cost = utf8Bytes(line) + 1;
      if (extraUsed + cost > extraTailBudget) break;
      tail.unshift(line);
      tailUsed += cost;
      extraUsed += cost;
    }
  }

  const note = noteFor(
    Math.max(0, lines.length - head.length - tail.length),
    Math.max(0, utf8Bytes(text) - headUsed - tailUsed),
  );
  const middleParts = failures.length > 0 ? [note, "[Failures from cut middle:]", ...failures] : [note];
  const candidate = [...head, ...middleParts, ...tail].join("\n");
  if (utf8Bytes(candidate) <= maxBytes) return candidate;
  const fallback = [...head, note, ...tail].join("\n");
  return utf8Bytes(fallback) <= maxBytes ? fallback : sliceUtf8Tail(fallback, maxBytes);
}

/** Cuts `bash` or `codemode` output in the middle when exceeding `maxBytes`, naming `savedPath` and surfacing failure lines. */
export function cutOutput(text: string, savedPath?: string, maxBytes: number = MAX_BYTES): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const hint = savedPath
    ? `full output saved to ${savedPath} - read or rg it instead of rerunning`
    : "rerun with a filter, such as | rg <pattern> or | tail -n <k>, for the lines you need";
  return trimMiddleByBytes(
    text,
    maxBytes,
    (cutLines, cutBytes) => `[${cutLines} lines (${cutBytes} bytes) cut; ${hint}]`,
    true,
  );
}

/** Returns `read` output capped at `maxBytes` with an `offset=` / `limit=120` paging hint. */
export function cutReadOutput(text: string, offset = 1, maxBytes: number = MAX_BYTES): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const cleaned = text.replace(PI_READ_FOOTER, "");
  const lines = cleaned.split("\n");
  const budget = Math.max(200, maxBytes - READ_FOOTER_RESERVE);
  const kept: string[] = [];
  let used = 0;

  for (const line of lines) {
    const cost = utf8Bytes(line) + (kept.length > 0 ? 1 : 0);
    if (used + cost > budget) break;
    kept.push(line);
    used += cost;
  }

  const startOffset = Math.max(1, offset);
  if (kept.length === 0) {
    return `${sliceUtf8Head(lines[0], budget)}\n\n[Truncated line ${startOffset} (${maxBytes} B inline cap). Use offset=${startOffset + 1}, limit=120 for the next slice.]`;
  }
  return `${kept.join("\n")}\n\n[Truncated at ${kept.length} lines (${maxBytes} B inline cap). Use offset=${startOffset + kept.length}, limit=120 for the next slice.]`;
}

/** Appends a non-blocking session read-budget warning while staying within `maxBytes`. */
export function appendReadBudgetNote(text: string, cumulativeBytes: number, maxBytes: number = MAX_BYTES): string {
  const note =
    `[Context budget: ~${Math.round(cumulativeBytes / 1_000)} KB read this session; high read volume can trigger server compaction. ` +
    "Prefer rg -n, lsp, narrow offset/limit (<=120), or editing what you already read.]";
  const combined = `${text}\n\n${note}`;
  if (utf8Bytes(combined) <= maxBytes) return combined;
  const available = Math.max(100, maxBytes - utf8Bytes(note) - 2);
  return `${sliceUtf8Head(text, available)}\n\n${note}`;
}

/** CQRS bash-output service split strictly into read-only `queries` and void-returning `commands`. */
function createBashOutputService() {
  let cumulativeReadBytes = 0;
  let nextBudgetWarnAt = READ_BUDGET_WARN_BYTES;
  let cachedCwd: string | undefined;
  let cachedMaxBytes = MAX_BYTES;

  return {
    queries: {
      maxBytesFor(cwd?: string): number {
        const target = cwd || process.cwd();
        if (target === cachedCwd) return cachedMaxBytes;
        const configured = loadRepoSetup(target)?.limits?.toolOutputMaxBytes;
        return typeof configured === "number" && configured >= 512 ? configured : MAX_BYTES;
      },
      shouldRefreshLimit: (cwd?: string): boolean => (cwd || process.cwd()) !== cachedCwd,
      cumulativeReadBytes: () => cumulativeReadBytes,
      shouldWarnBudget: () => cumulativeReadBytes >= nextBudgetWarnAt,
    },
    commands: {
      refreshMaxBytes(cwd?: string) {
        const target = cwd || process.cwd();
        cachedCwd = target;
        const configured = loadRepoSetup(target)?.limits?.toolOutputMaxBytes;
        cachedMaxBytes = typeof configured === "number" && configured >= 512 ? configured : MAX_BYTES;
      },
      resetReadBudget(cwd?: string) {
        cumulativeReadBytes = 0;
        nextBudgetWarnAt = READ_BUDGET_WARN_BYTES;
        cachedCwd = undefined;
        if (cwd) {
          cachedCwd = cwd;
          const configured = loadRepoSetup(cwd)?.limits?.toolOutputMaxBytes;
          cachedMaxBytes = typeof configured === "number" && configured >= 512 ? configured : MAX_BYTES;
        }
      },
      saveOverflowLog(path: string, text: string) {
        mkdirSync(OUTPUT_DIR, { recursive: true });
        writeFileSync(path, text, "utf8");
      },
      recordReadBytes(bytes: number) {
        cumulativeReadBytes += bytes;
      },
      advanceBudgetThreshold() {
        while (nextBudgetWarnAt <= cumulativeReadBytes) nextBudgetWarnAt += READ_BUDGET_STEP_BYTES;
      },
    },
  };
}

/** Registers the inline byte cap and cumulative read-budget warnings. */
export default function orchestrateBashOutput(pi: ExtensionAPI): void {
  const { queries, commands } = createBashOutputService();

  pi.on("session_start", (_ev, ctx) => commands.resetReadBudget(ctx?.cwd));
  pi.on("session_compact", (_ev, ctx) => commands.resetReadBudget(ctx?.cwd));

  pi.on("tool_result", async (event, ctx) => {
    if (queries.shouldRefreshLimit(ctx?.cwd)) commands.refreshMaxBytes(ctx?.cwd);
    const maxBytes = queries.maxBytesFor(ctx?.cwd);

    if (event.toolName === "bash" || event.toolName === "codemode") {
      const content = event.content.map((part) => {
        if (part.type !== "text" || utf8Bytes(part.text) <= maxBytes) return part;
        const savedPath = join(OUTPUT_DIR, `${randomUUID()}.log`);
        commands.saveOverflowLog(savedPath, part.text);
        return { ...part, text: cutOutput(part.text, savedPath, maxBytes) };
      });
      return { content };
    }

    if (event.toolName === "read") {
      const input = (event.input ?? {}) as { offset?: unknown };
      const offset = typeof input.offset === "number" && input.offset > 0 ? input.offset : 1;
      let changed = false;
      let addedBytes = 0;
      const content = event.content.map((part) => {
        if (part.type !== "text") return part;
        const next = cutReadOutput(part.text, offset, maxBytes);
        if (next !== part.text) changed = true;
        addedBytes += utf8Bytes(next);
        return { ...part, text: next };
      });
      commands.recordReadBytes(addedBytes);

      if (queries.shouldWarnBudget()) {
        commands.advanceBudgetThreshold();
        const total = queries.cumulativeReadBytes();
        for (let i = content.length - 1; i >= 0; i -= 1) {
          const part = content[i];
          if (part.type !== "text") continue;
          content[i] = { ...part, text: appendReadBudgetNote(part.text, total, maxBytes) };
          changed = true;
          break;
        }
      }
      return changed ? { content } : undefined;
    }

    return undefined;
  });
}
