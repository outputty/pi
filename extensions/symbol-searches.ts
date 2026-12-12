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
    .map(patternOf)
    .map((pattern) => symbolIn(pattern ?? ""))
    .filter((name): name is string => name !== undefined);
  return [...new Set(names)].slice(0, MAX_SYMBOLS);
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

/** The pattern of an `rg`, `grep` or `git grep` command, or undefined for any other command. */
function patternOf(words: string[]): string | undefined {
  const start = words[0] === "git" && words[1] === "grep" ? 2 : SEARCHES.has(words[0]) ? 1 : -1;
  // Only a text search has a pattern to answer.
  if (start < 0) return undefined;
  for (let at = start; at < words.length; at++) {
    const word = words[at];
    // -e and -- name the pattern outright.
    if (word === "-e" || word === "--regexp" || word === "--") return words[at + 1];
    if (word.startsWith("--regexp=")) return word.slice("--regexp=".length);
    // An option that takes a value skips that value too.
    if (VALUE_OPTIONS.has(word)) at++;
    if (word.startsWith("-")) continue;
    return word;
  }
  return undefined;
}

/** The identifier a pattern searches for, with word bounds and a call's parenthesis taken off, or undefined. */
function symbolIn(pattern: string): string | undefined {
  const bare = pattern.replace(/^\\b/, "").replace(/(\\b|\\?\(|\\s\*\\\(|\\s\*\()$/, "");
  // A pattern with any other regex or text in it searches for more than one symbol.
  if (!/^[A-Za-z_$][\w$]{2,}$/.test(bare)) return undefined;
  return bare;
}
