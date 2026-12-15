import { resolve } from "node:path";

/**
 * Names the TypeScript symbols a shell command searches for, so the search's result can say where each is declared.
 *
 * In 131 build runs builders searched for identifiers with rg 987 times and called `lsp` once; each search was
 * usually followed by a read of the declaration it found.
 *
 * Examples:
 *   searchedSymbols('rg -n "stateFor" src') -> ["stateFor"]
 *   searchedSymbols("rg -n 'refusedHandleOf\\(' src; grep -rn Store src") -> ["refusedHandleOf", "Store"]
 *   searchedSymbols("rg -n 'TODO|FIXME'") -> []
 */
export function searchedSymbols(command: string): string[] {
  const names = segmentsOf(command)
    .map((segment) => parseSearchSegment(segment)?.pattern)
    .flatMap((pattern) => symbolsIn(pattern ?? ""));
  return [...new Set(names)].slice(0, MAX_SYMBOLS);
}

/**
 * Returns the static directory targeted by a leading `cd <dir>` or `git -C <dir>` in a shell command,
 * or undefined when the command stays in `cwd`.
 *
 * Examples:
 *   cdTargetOf("cd /repo/.worktrees/t1 && pnpm test", "/repo/.worktrees/build-loop") -> "/repo/.worktrees/t1"
 *   cdTargetOf("git -C /repo/.worktrees/t1 status", "/repo/.worktrees/build-loop") -> "/repo/.worktrees/t1"
 *   cdTargetOf("pnpm test", "/repo") -> undefined
 */
export function cdTargetOf(command: string, cwd: string): string | undefined {
  let currentDir = cwd;
  let moved = false;
  for (const words of segmentsOf(command)) {
    if (words[0] === "cd" && words[1] && words[1] !== "-" && isStaticPath(words[1])) {
      currentDir = resolve(currentDir, words[1]);
      moved = true;
      continue;
    }
    if (words[0] === "git") {
      for (let at = 1; at < words.length - 1; at++) {
        if (words[at] === "-C" && isStaticPath(words[at + 1])) {
          currentDir = resolve(currentDir, words[at + 1]);
          moved = true;
          break;
        }
        if (!words[at].startsWith("-")) break;
      }
    }
  }
  return moved ? currentDir : undefined;
}

/**
 * Returns the directory a shell search command targets, accounting for leading `cd <dir>`, `git -C <dir> grep`,
 * or an explicit search path argument, falling back to `cwd`.
 *
 * Examples:
 *   searchedDir("cd /repo/.worktrees/t1 && rg -n stateFor src", "/repo/.worktrees/build-loop") -> "/repo/.worktrees/t1/src"
 *   searchedDir("git -C /repo/.worktrees/t1 grep stateFor", "/repo/.worktrees/build-loop") -> "/repo/.worktrees/t1"
 *   searchedDir("rg -n stateFor /repo/.worktrees/t1/src", "/repo/.worktrees/build-loop") -> "/repo/.worktrees/t1/src"
 */
export function searchedDir(command: string, cwd: string): string {
  let currentDir = cwd;
  for (const words of segmentsOf(command)) {
    if (words[0] === "cd" && words[1] && words[1] !== "-" && isStaticPath(words[1])) {
      currentDir = resolve(currentDir, words[1]);
      continue;
    }
    const parsed = parseSearchSegment(words);
    if (!parsed) continue;
    const base = parsed.dir && isStaticPath(parsed.dir) ? resolve(currentDir, parsed.dir) : currentDir;
    if (parsed.targetPath && isStaticPath(parsed.targetPath)) return resolve(base, parsed.targetPath);
    return base;
  }
  return currentDir;
}

function isStaticPath(value: string): boolean {
  return !value.startsWith("$") && !value.startsWith("~") && !/[*?[\]]/.test(value);
}

const MAX_SYMBOLS = 3;
const SEARCHES = new Set(["rg", "grep", "egrep"]);
const VALUE_OPTIONS = new Set([
  "-g",
  "--glob",
  "-t",
  "--type",
  "-T",
  "--type-not",
  "-A",
  "-B",
  "-C",
  "-m",
  "--max-count",
  "-M",
  "--max-columns",
  "-d",
  "--max-depth",
  "--include",
  "--exclude",
]);

/** The command's simple commands, each as its words, split at `;`, `&`, `|` and newlines outside quotes. */
function segmentsOf(command: string): string[][] {
  const segments: string[][] = [[]];
  let word = "";
  let quote = "";
  let started = false;
  const endWord = () => {
    if (started) segments.at(-1)!.push(word);
    word = "";
    started = false;
  };
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = "";
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (/[;&|\n]/.test(char)) {
      endWord();
      if (segments.at(-1)!.length > 0) segments.push([]);
      continue;
    }
    if (/\s/.test(char)) {
      endWord();
      continue;
    }
    word += char;
    started = true;
  }
  endWord();
  return segments;
}

/** Returns the index after `grep` and any `-C <dir>` for `git [-C <dir>] grep`, else undefined. */
function gitGrepOffset(words: string[]): { start: number; dir?: string } | undefined {
  if (words[0] !== "git") return undefined;
  let at = 1;
  let dir: string | undefined;
  while (at < words.length) {
    if (words[at] === "-C" && words[at + 1]) {
      dir = words[at + 1];
      at += 2;
      continue;
    }
    if (words[at] === "grep") return { start: at + 1, dir };
    return undefined;
  }
  return undefined;
}

/** Extracts the search pattern, optional `git -C` dir, and first path argument from an `rg`, `grep`, or `git grep` command. */
function parseSearchSegment(words: string[]): { pattern?: string; dir?: string; targetPath?: string } | undefined {
  const gitGrep = gitGrepOffset(words);
  const start = gitGrep ? gitGrep.start : SEARCHES.has(words[0]) ? 1 : -1;
  // Only a text search has a pattern to answer.
  if (start < 0) return undefined;
  let pattern: string | undefined;
  let targetPath: string | undefined;
  let afterDoubleDash = false;
  for (let at = start; at < words.length; at++) {
    const word = words[at];
    if (!afterDoubleDash && word === "--") {
      afterDoubleDash = true;
      continue;
    }
    // -e and --regexp name the pattern outright.
    if (!afterDoubleDash && (word === "-e" || word === "--regexp")) {
      if (pattern === undefined) pattern = words[at + 1];
      at++;
      continue;
    }
    if (!afterDoubleDash && word.startsWith("--regexp=")) {
      if (pattern === undefined) pattern = word.slice("--regexp=".length);
      continue;
    }
    // An option that takes a value skips that value too.
    if (!afterDoubleDash && VALUE_OPTIONS.has(word)) {
      at++;
      continue;
    }
    if (!afterDoubleDash && word.startsWith("-")) continue;
    if (pattern === undefined) {
      pattern = word;
    } else if (targetPath === undefined) {
      targetPath = word;
      break;
    }
  }
  return { pattern, dir: gitGrep?.dir, targetPath };
}

const IDENTIFIER = /^[A-Za-z_$][\w$]{2,}$/;

/**
 * Extracts TypeScript identifier(s) a search pattern targets: either one bare symbol (with optional word bounds or
 * call parenthesis) or a simple alternation of mixed-case/lowercase identifiers such as `foo|bar` or `\b(foo|bar)\b`.
 */
function symbolsIn(pattern: string): string[] {
  const unwrapped = pattern
    .replace(/^\\b/, "")
    .replace(/(\\b|\\?\(|\\s\*\\\(|\\s\*\()$/, "")
    .replace(/^\(([^()]+)\)$/, "$1");
  if (!unwrapped) return [];
  if (!unwrapped.includes("|")) return IDENTIFIER.test(unwrapped) ? [unwrapped] : [];
  const parts = unwrapped.split("|").map((part) => part.replace(/^\\b|\\b$/g, ""));
  // All-uppercase alternations like TODO|FIXME are comment tags, not TypeScript symbol lookups.
  if (parts.length > 8 || parts.some((part) => !IDENTIFIER.test(part) || !/[a-z]/.test(part))) return [];
  return parts.slice(0, MAX_SYMBOLS);
}
