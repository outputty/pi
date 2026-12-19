/**
 * Extends the `edit` tool with `replaceAll` for the same change in many places and a `from`/`to` range to replace a
 * block without quoting it, and clears built-in `read`/`write`/`edit` prompt guidelines so sessions are free to read
 * or edit files however fits best.
 *
 * @example
 * edit({ path: "src/a.ts", edits: [{ oldText: "as never", newText: "as any", replaceAll: true }] })
 * edit({ path: "src/a.ts", edits: [{ from: "function old(", to: "\n}\n", newText: "" }] })
 */
import {
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import { buildChildEnv } from "../skills/build/scripts/lib/env.ts";
import { loadRepoSetup, matchesExtensions, runCommandTemplate } from "../skills/build/scripts/lib/setup.ts";
import { worktreeRootOf } from "./lib/shared.ts";

/** One change as a caller writes it: an exact replacement, every occurrence of one, a block between two marks, or a line range. */
export interface FileEdit {
  oldText?: string;
  newText: string;
  replaceAll?: boolean;
  from?: string;
  to?: string;
  startLine?: number;
  endLine?: number;
}

/** One exact, unique replacement, the only shape the built-in `edit` applies. */
export interface ExactEdit {
  oldText: string;
  newText: string;
}

/**
 * Returns each edit as an exact replacement the built-in `edit` applies to `content`.
 *
 * @example
 * expandEdits("a.b a.b", [{ oldText: "a.b", newText: "c", replaceAll: true }])
 * // [{ oldText: "a.b a.b", newText: "c c" }]
 */
export function expandEdits(content: string, edits: FileEdit[]): ExactEdit[] {
  const seenRanges: Array<{ start: number; end: number }> = [];
  for (const edit of edits) {
    if (edit.startLine === undefined) continue;
    const start = edit.startLine;
    const end = edit.endLine ?? start;
    const conflict = seenRanges.find((r) => start <= r.end && end >= r.start);
    if (conflict) {
      throw new Error(
        `Overlapping startLine ranges (${conflict.start}..${conflict.end} and ${start}..${end}) in edits[]; merge them into one hunk.`,
      );
    }
    seenRanges.push({ start, end });
  }
  return edits.map((edit) => expandEdit(content, edit));
}

function expandEdit(content: string, edit: FileEdit): ExactEdit {
  // A line range names exact 1-based lines, so the caller quotes none of the block.
  if (edit.startLine !== undefined)
    return lineRangeEdit(content, edit.startLine, edit.endLine, edit.newText, edit.oldText);
  // A range names where its block starts and ends, so the caller quotes none of it.
  if (edit.from !== undefined) return rangeEdit(content, edit.from, edit.to, edit.newText);
  // Without a range, the old text is the only way to say what changes.
  if (edit.oldText === undefined) throw new Error("an edit needs oldText, from/to, or startLine");
  // A plain edit goes on as sent: the built-in refuses a missing or repeated match with its own message.
  if (!edit.replaceAll) return { oldText: edit.oldText, newText: edit.newText };
  return everyOccurrence(content, edit.oldText, edit.newText);
}

/** Replaces lines `startLine..endLine` (1-based inclusive), widening context until unique for the built-in edit. */
function lineRangeEdit(
  content: string,
  startLine: number,
  endLine: number | undefined,
  newText: string,
  guardText?: string,
): ExactEdit {
  const end = endLine ?? startLine;
  if (!Number.isInteger(startLine) || startLine < 1)
    throw new Error("startLine must be a positive integer, got " + startLine);
  if (!Number.isInteger(end) || end < startLine)
    throw new Error("endLine must be >= startLine (" + startLine + "), got " + end);
  const lines = content.split("\n");
  if (end > lines.length)
    throw new Error("line range " + startLine + ".." + end + " exceeds " + lines.length + " lines");
  const target = lines.slice(startLine - 1, end).join("\n");
  if (guardText !== undefined && !target.includes(guardText))
    throw new Error("oldText not found in lines " + startLine + ".." + end);
  let lo = startLine - 1;
  let hi = end;
  let oldSpan = target;
  let newSpan = newText;
  while ((lo > 0 || hi < lines.length) && content.indexOf(oldSpan, content.indexOf(oldSpan) + 1) >= 0) {
    if (lo > 0) {
      lo -= 1;
      oldSpan = lines[lo] + "\n" + oldSpan;
      newSpan = lines[lo] + "\n" + newSpan;
    } else if (hi < lines.length) {
      hi += 1;
      oldSpan = oldSpan + "\n" + lines[hi - 1];
      newSpan = newSpan + "\n" + lines[hi - 1];
    }
  }
  return { oldText: oldSpan, newText: newSpan };
}

/** The span from the first occurrence of `oldText` to the end of the last, with every occurrence replaced. */
function everyOccurrence(content: string, oldText: string, newText: string): ExactEdit {
  const first = content.indexOf(oldText);
  // No match, or an empty one, is the built-in's refusal to give.
  if (first < 0 || oldText === "") return { oldText, newText };
  const span = content.slice(first, content.lastIndexOf(oldText) + oldText.length);
  return { oldText: span, newText: span.replaceAll(oldText, () => newText) };
}

/** The block from `from` through the first `to` after it, replaced by `newText`. */
function rangeEdit(content: string, from: string, to: string | undefined, newText: string): ExactEdit {
  const start = content.indexOf(from);
  // A start that is not in the file names no block.
  if (start < 0) throw new Error("from is not in the file: " + JSON.stringify(from));
  // A start that appears twice names two blocks.
  if (content.indexOf(from, start + 1) >= 0)
    throw new Error("from appears more than once: " + JSON.stringify(from) + "; give more of its line");
  // A block needs an end.
  if (to === undefined) throw new Error("a range needs to as well as from");
  const end = content.indexOf(to, start + from.length);
  // An end that does not follow the start leaves the block open.
  if (end < 0) throw new Error("to is not in the file after from: " + JSON.stringify(to));
  return { oldText: content.slice(start, end + to.length), newText };
}

const editSchema = Type.Object({
  path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
  edits: Type.Array(
    Type.Object({
      startLine: Type.Optional(
        Type.Integer({
          description: "Preferred: 1-based start line from numbered read output (with endLine and newText).",
        }),
      ),
      endLine: Type.Optional(
        Type.Integer({ description: "1-based inclusive end line for startLine (defaults to startLine)." }),
      ),
      newText: Type.String({ description: "Replacement text." }),
      from: Type.Optional(
        Type.String({
          description: "Start mark of a block to replace through `to` (avoids quoting multi-line oldText).",
        }),
      ),
      to: Type.Optional(Type.String({ description: "End mark of that block (first match after `from`)." })),
      oldText: Type.Optional(
        Type.String({ description: "Fallback exact text to replace when line numbers are unavailable." }),
      ),
      replaceAll: Type.Optional(Type.Boolean({ description: "Replace every occurrence of oldText in the file." })),
    }),
    {
      description:
        "One or more replacements, each matched against the original file. Do not include overlapping or nested edits.",
    },
  ),
});

/** The file's text as the built-in `edit` matches it: no byte-order mark, line endings as LF. */
function matchableText(cwd: string, path: string): string {
  const absolute = isAbsolute(path) ? path : join(cwd, path);
  // A missing file is the built-in's refusal to give, with its own message.
  if (!existsSync(absolute)) return "";
  const text = readFileSync(absolute, "utf8");
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return body.replace(/\r\n?/g, "\n");
}

/** Prefixes each line of a text slice with 1-based line numbers while leaving any Pi truncation footer untouched. */
export function numberReadLines(text: string, startLine = 1): string {
  const footerMatch = /\n\n\[\d+ more lines in file\. Use offset=\d+ to continue\.\]$/.exec(text);
  const body = footerMatch ? text.slice(0, footerMatch.index) : text;
  const footer = footerMatch ? footerMatch[0] : "";
  if (!body) return text;
  const numbered = body
    .split("\n")
    .map((line, index) => `${startLine + index}: ${line}`)
    .join("\n");
  return numbered + footer;
}

/** Runs the repo's configured single-file linter (`checks.lintOne`) when applicable and returns concise errors/warnings. */
export function lintEditedFile(cwd: string, filePath: string): string {
  const abs = isAbsolute(filePath) ? filePath : join(cwd, filePath);
  if (!existsSync(abs)) return "";
  const root = worktreeRootOf(abs) ?? cwd;
  const config = loadRepoSetup(root);
  if (!config.checks.lintOne || !matchesExtensions(abs, config.lintExtensions)) return "";
  const res = runCommandTemplate(config.checks.lintOne, { file: abs, files: [abs] }, root, buildChildEnv(root), {
    timeout: 3_000,
  });
  if (!res.ran) return "";
  const label = /\boxlint\b/i.test(res.command) ? "Oxlint" : "Lint";
  if (res.ok) {
    const warnings = res.output.split("\n").filter((line) => /\bwarning\b/.test(line));
    return warnings.length > 0 ? `\n${label} (${filePath}): 0 errors, ${warnings.length} warning(s).` : "";
  }
  if (!res.output) return "";
  return `\n${label} errors in ${filePath}:\n${res.output.split("\n").slice(0, 12).join("\n")}`;
}

/**
 * Registers the extended `edit` tool with `replaceAll`, `from`/`to`, and `startLine`/`endLine` support,
 * prefixes `read` text lines with 1-based line numbers, and strips built-in `read`/`write`/`edit` prompt guidelines.
 *
 * @example
 * orchestrateFileChanges(pi)
 */
export default function orchestrateFileChanges(pi: ExtensionAPI): void {
  const builtInRead = createReadToolDefinition(process.cwd());
  pi.registerTool({
    ...builtInRead,
    description:
      "Read the contents of a file (lines prefixed with 1-based `<line>: ` numbers). Supports text files and images (jpg, png, gif, webp, bmp). " +
      "For text files, inline output is capped at ~8.5 KB (~120-150 lines). " +
      "Wide reads from line 1 of large code or markdown files return the top lines plus a line-numbered symbol outline; " +
      "use offset and limit (<=150) for targeted slices, or rg/lsp to locate symbols before reading.",
    promptGuidelines: [],
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const result = await createReadToolDefinition(ctx.cwd).execute(toolCallId, params, signal, onUpdate, ctx);
      const offset = typeof params.offset === "number" && params.offset > 0 ? params.offset : 1;
      const content = result.content.map((part) => {
        if (part.type !== "text") return part;
        return { ...part, text: numberReadLines(part.text, offset) };
      });
      return { ...result, content };
    },
  });
  const builtInWrite = createWriteToolDefinition(process.cwd());
  pi.registerTool({
    ...builtInWrite,
    promptGuidelines: [],
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const result = await createWriteToolDefinition(ctx.cwd).execute(toolCallId, params, signal, onUpdate, ctx);
      const lintNote = lintEditedFile(ctx.cwd, String(params.path ?? ""));
      return lintNote ? { ...result, content: [...result.content, { type: "text", text: lintNote }] } : result;
    },
  });
  const builtInEdit = createEditToolDefinition(process.cwd());
  pi.registerTool({
    ...builtInEdit,
    description:
      "Edit a single file. Prefer { startLine, endLine, newText } from numbered read output (or from/to blocks, replaceAll, or oldText as fallback).",
    parameters: editSchema as unknown as typeof builtInEdit.parameters,
    promptSnippet: "Change files with startLine/endLine ranges, from/to blocks, replaceAll, or oldText",
    promptGuidelines: [],
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const incoming = params.edits as FileEdit[];
      const needsText = incoming.some(
        (edit) => edit.replaceAll || edit.from !== undefined || edit.startLine !== undefined,
      );
      const content = needsText ? matchableText(ctx.cwd, params.path) : "";
      const edits = expandEdits(content, incoming);
      try {
        const result = await createEditToolDefinition(ctx.cwd).execute(
          toolCallId,
          { path: params.path, edits },
          signal,
          onUpdate,
          ctx,
        );
        const lintNote = lintEditedFile(ctx.cwd, String(params.path ?? ""));
        return lintNote ? { ...result, content: [...result.content, { type: "text", text: lintNote }] } : result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/Could not find|Found \d+ occurrences|overlap/i.test(message)) {
          throw new Error(
            `${message} Tip: re-read the lines once and use { startLine, endLine, newText } from numbered read output (merging overlapping edits into one hunk) instead of quoting oldText.`,
          );
        }
        throw error;
      }
    },
  });
}
