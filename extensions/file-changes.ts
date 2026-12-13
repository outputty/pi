/**
 * Keeps file changes on the `edit` and `write` tools, where each change shows as a diff, path rules load and review
 * sees it.
 *
 * In 131 build runs, builders made 89% of their file writes through bash (`python`, `sed -i`, heredocs). A fresh
 * builder spent 81 calls patching files by Python with a rule against it in its prompt. The scripts did two jobs
 * `edit` could not: the same change in many places, and replacing a block without quoting it. So `edit` gains
 * `replaceAll` and a `from`/`to` range, and a `bash` command that writes a file outside `tmp/` is refused with the
 * `edit` call to use instead.
 *
 * @example
 * edit({ path: "src/a.ts", edits: [{ oldText: "as never", newText: "as any", replaceAll: true }] })
 * edit({ path: "src/a.ts", edits: [{ from: "function old(", to: "\n}\n", newText: "" }] })
 */
import { createEditToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";

/** One change as a builder writes it: an exact replacement, every occurrence of one, or a block between two marks. */
export interface FileEdit {
  oldText?: string;
  newText: string;
  replaceAll?: boolean;
  from?: string;
  to?: string;
}

/** One exact, unique replacement, the only shape the built-in `edit` applies. */
export interface ExactEdit {
  oldText: string;
  newText: string;
}

const SCRATCH = [
  /(?:^|\/)tmp\//,
  /^\/private\/tmp\//,
  /^\/var\/folders\//,
  /^\/dev\//,
  /^"?\$\{?TMPDIR/,
  /\/outputty-builders$/,
];
const INTERPRETER = /\b(python3?|node|ruby|perl|bun|deno)\b/;
const SCRIPT_WRITE =
  /open\([^)]*,\s*f?["'](w|a|w\+|a\+|r\+|wb|ab)["']|\.write_(text|bytes)\(|writeFileSync|appendFileSync|writeFile\(|createWriteStream|File\.write/;
const MARK = String.fromCharCode(0);

/**
 * Returns each edit as an exact replacement the built-in `edit` applies to `content`.
 *
 * Args:
 *   content: the file's text with its line endings as LF and no byte-order mark, as the built-in matches it.
 *   edits: the edits the builder sent.
 *
 * Raises: when a range's `from` is missing or repeated, or its `to` is missing after it.
 *
 * Examples:
 *   expandEdits("a.b a.b", [{ oldText: "a.b", newText: "c", replaceAll: true }]) -> [{ oldText: "a.b a.b", newText: "c c" }]
 */
export function expandEdits(content: string, edits: FileEdit[]): ExactEdit[] {
  return edits.map((edit) => expandEdit(content, edit));
}

function expandEdit(content: string, edit: FileEdit): ExactEdit {
  // A range names where its block starts and ends, so the builder quotes none of it.
  if (edit.from !== undefined) return rangeEdit(content, edit.from, edit.to, edit.newText);
  // Without a range, the old text is the only way to say what changes.
  if (edit.oldText === undefined) throw new Error("an edit needs oldText, or from and to");
  // A plain edit goes on as sent: the built-in refuses a missing or repeated match with its own message.
  if (!edit.replaceAll) return { oldText: edit.oldText, newText: edit.newText };
  return everyOccurrence(content, edit.oldText, edit.newText);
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

/**
 * Names the file a shell command writes outside scratch space, or returns undefined when it writes none.
 *
 * A write is a redirect (`>`, `>>`, `&>`), `tee`, `sed -i` or `perl -i`, or a `python`, `node`, `ruby`, `perl`,
 * `bun` or `deno` script that opens a file to write. Scratch space is `tmp/`, `/tmp`, `$TMPDIR` and `/dev`.
 *
 * Examples:
 *   fileWriteIn("cat > src/a.ts <<'EOF'\nx\nEOF") -> "src/a.ts"
 *   fileWriteIn("pnpm vitest run > tmp/vitest.log 2>&1") -> undefined
 */
export function fileWriteIn(command: string): string | undefined {
  const { shell, scripts } = splitHeredocs(command);
  const { text, quoted } = maskQuotes(shell);
  const target = (raw: string) => unmask(raw, quoted);
  for (const match of text.matchAll(/(?<![=\-<])(?:\d|&)?>>?(?![&=])\s*([^\s;|&()<>]+)/g)) {
    const path = target(match[1]);
    // A redirect into scratch space or a device keeps the repo as it was.
    if (!isScratch(path)) return path;
  }
  for (const match of text.matchAll(/\btee\s+(?:-a\s+)?([^\s;|&]+)/g)) {
    const path = target(match[1]);
    // tee into scratch space keeps the repo as it was.
    if (!isScratch(path)) return path;
  }
  for (const match of text.matchAll(
    /(?:\bsed\s+(?:-[a-zA-Z]*\s+)*(?:-i|--in-place)\b|\bperl\s+-[a-zA-Z]*i)([^;|&\n<>]*)/g,
  )) {
    const files = inPlaceFiles(match[1]);
    // An in-place edit of scratch files only keeps the repo as it was.
    if (files.length > 0 && files.every(isScratch)) continue;
    return files.find((path) => !isScratch(path)) ?? "a file, in place";
  }
  for (const script of [...scripts, ...inlineScripts(text, quoted)]) {
    // A script that never opens a file to write is a read.
    if (!SCRIPT_WRITE.test(script)) continue;
    const paths = pathLiterals(script);
    // A script whose every path is scratch space writes only scratch files.
    if (paths.length > 0 && paths.every(isScratch)) continue;
    return paths.find((path) => !isScratch(path)) ?? "a file, from a script";
  }
  return undefined;
}

/** The files an in-place sed or perl names: its words that are neither options nor quoted scripts. */
function inPlaceFiles(rest: string): string[] {
  return rest
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "" && !word.startsWith("-") && !word.includes(MARK));
}

/** The command with each heredoc body taken out, and the bodies fed to an interpreter. */
function splitHeredocs(command: string): { shell: string; scripts: string[] } {
  const lines = command.split("\n");
  const shell: string[] = [];
  const scripts: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    shell.push(line);
    const tag = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(line)?.[2];
    if (!tag) continue;
    const end = lines.findIndex((each, at) => at > index && each.trim() === tag);
    const body = lines.slice(index + 1, end < 0 ? lines.length : end).join("\n");
    if (INTERPRETER.test(line)) scripts.push(body);
    index = end < 0 ? lines.length : end;
  }
  return { shell: shell.join("\n"), scripts };
}

/** The text with each quoted string replaced by a numbered mark, and the strings by mark. */
function maskQuotes(text: string): { text: string; quoted: string[] } {
  const quoted: string[] = [];
  const masked = text.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (whole) => MARK + (quoted.push(whole) - 1) + MARK);
  return { text: masked, quoted };
}

function unmask(raw: string, quoted: string[]): string {
  return raw.replace(new RegExp(MARK + "(\\d+)" + MARK, "g"), (_, at) => quoted[Number(at)].slice(1, -1));
}

/** The scripts given inline to an interpreter with `-c` or `-e`. */
function inlineScripts(text: string, quoted: string[]): string[] {
  const inline = new RegExp(
    "\\b(?:python3?|node|ruby|perl|bun|deno)\\b[^;|&\\n]*?\\s-[a-zA-Z]*[ce]\\s+" + MARK + "(\\d+)" + MARK,
    "g",
  );
  return [...text.matchAll(inline)].map((match) => quoted[Number(match[1])].slice(1, -1));
}

/** The string literals in a script that look like file paths. */
function pathLiterals(script: string): string[] {
  const paths: string[] = [];
  for (const match of script.matchAll(/(["'])([^"'\n]+?)\1/g))
    if (/^[\w.$~{}-]*\/[\w./$~{}-]*$|^[\w.-]+\.[a-z]{1,5}$/.test(match[2])) paths.push(match[2]);
  return paths;
}

function isScratch(path: string): boolean {
  return SCRATCH.some((pattern) => pattern.test(path));
}

/** The message that refuses a bash write and names the `edit` call to use. */
export function refusalFor(path: string): string {
  return (
    "Refused: this command writes " +
    path +
    " through bash. Change files with edit, so the diff shows, path rules load and review sees it: " +
    "one edit call per file with every change in edits; replaceAll: true for the same change in many places; " +
    "from and to to replace a block without quoting it; write for a new file; for many files, one codemode " +
    "script that calls tools.edit once per file. Commands that write only under tmp/ run as before."
  );
}

const editSchema = Type.Object({
  path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
  edits: Type.Array(
    Type.Object({
      oldText: Type.Optional(
        Type.String({ description: "Exact text to replace, unique in the file unless replaceAll is true." }),
      ),
      newText: Type.String({ description: "Replacement text." }),
      replaceAll: Type.Optional(
        Type.Boolean({ description: "Replace every occurrence of oldText, for the same change in many places." }),
      ),
      from: Type.Optional(
        Type.String({
          description:
            "In place of oldText: the start of a block to replace, unique in the file, so the block is not quoted.",
        }),
      ),
      to: Type.Optional(
        Type.String({ description: "The end of that block: the first match after from; the block runs through it." }),
      ),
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

/** Gives `edit` replaceAll and from/to, and refuses a bash command that writes a file outside scratch space. */
export default function orchestrateFileChanges(pi: ExtensionAPI): void {
  const builtIn = createEditToolDefinition(process.cwd());
  pi.registerTool({
    ...builtIn,
    description:
      "Edit a single file. Each edit replaces exact oldText (unique in the file), every occurrence of oldText with replaceAll, or the block from from through the first to after it. Put every change to one file in one call.",
    parameters: editSchema,
    promptSnippet:
      "Change files with exact replacements, every occurrence at once, or a block named by its start and end",
    promptGuidelines: [
      "Change a file with edit, never through bash: put every change to one file in one call.",
      "For the same change in many places, use one edit with replaceAll: true; to replace a block, give from and to instead of quoting it.",
    ],
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const needsText = params.edits.some((edit: FileEdit) => edit.replaceAll || edit.from !== undefined);
      const content = needsText ? matchableText(ctx.cwd, params.path) : "";
      const edits = expandEdits(content, params.edits);
      return createEditToolDefinition(ctx.cwd).execute(toolCallId, { path: params.path, edits }, signal, onUpdate, ctx);
    },
  } as typeof builtIn);
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash") return;
    const path = fileWriteIn(String((event.input as { command?: unknown }).command ?? ""));
    // A command that writes no file outside scratch space runs as sent.
    if (path === undefined) return;
    return { block: true, reason: refusalFor(path) };
  });
}
