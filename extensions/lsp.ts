/**
 * Gives every session an `lsp` tool that navigates TypeScript code by symbol name: where a symbol is declared,
 * every reference, implementations, callers and callees, its type, and a file's declarations.
 *
 * Agents left with `rg` and `sed` read code as text; the language server answers what calls what. The tool takes a
 * symbol's name, never a line and column, and asks the repo's own TypeScript 7 server (`tsc --lsp`), started on the
 * first call and kept for the session.
 *
 * The same server checks each TypeScript file an `edit` or `write` changes, and the files that import it, and the tool's
 * result ends with the errors the change added, else the ones left, else that there are none. In 131 build runs builders called `lsp` once and ran the whole typecheck 524 times to learn
 * what an edit broke; the server answers for one file in milliseconds.
 *
 * A `bash` search for one symbol, such as `rg -n 'stateFor\\(' src`, ends with where the symbol is declared and its
 * signature, the read that usually follows the search.
 *
 * @example
 * lsp({ action: "refs", file: "src/engine.ts", name: "stateFor" })
 * // src/claims.ts:2:23
 * // src/layer.ts:2:22
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { cdTargetOf, searchedDir, searchedSymbols } from "./symbol-searches.ts";
import { type Diagnostic, TypeScriptServer } from "./typescript-server.ts";

const ACTIONS = ["find", "symbols", "def", "refs", "impls", "hover", "callers", "callees"] as const;
type Action = (typeof ACTIONS)[number];

export interface LspInput {
  action: Action;
  file?: string;
  name?: string;
  worktree?: string;
}

/** A resolved git worktree/repo root and repo-relative TypeScript file path. */
export interface CheckedTarget {
  repo: string;
  file: string;
}

interface Position {
  line: number;
  character: number;
}
interface Range {
  start: Position;
}
interface Location {
  uri?: string;
  targetUri?: string;
  range?: Range;
  targetSelectionRange?: Range;
}
interface DocumentSymbol {
  name: string;
  selectionRange: Range;
  children?: DocumentSymbol[];
}
interface CallHierarchyItem {
  name: string;
  uri: string;
  selectionRange: Range;
}

const TYPESCRIPT_FILES = ["*.ts", "*.tsx", "*.mts", "*.cts"];
const SERVED_EXTENSION = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Returns `file:line:column`, 1-based and relative to the repo, for a uri and a range. */
function placeOf(repo: string, uri: string, range: Range): string {
  return relative(repo, fileURLToPath(uri)) + ":" + (range.start.line + 1) + ":" + (range.start.character + 1);
}

/** Returns one place per location, sorted, or `(none)`. */
function listPlaces(repo: string, locations: Location[]): string {
  const places = locations.map((location) =>
    placeOf(repo, (location.uri ?? location.targetUri)!, (location.range ?? location.targetSelectionRange)!),
  );
  return places.length ? [...new Set(places)].sort().join("\n") : "(none)";
}

/** Returns every symbol of a document tree, depth first. */
function flattenSymbols(symbols: DocumentSymbol[]): DocumentSymbol[] {
  return symbols.flatMap((symbol) => [symbol, ...flattenSymbols(symbol.children ?? [])]);
}

/** Returns the repo's TypeScript files that mention `name` as a whole word, so the server sees them. */
function filesMentioning(repo: string, name: string): string[] {
  const search = spawnSync("git", ["grep", "-l", "-w", "-F", "-e", name, "--", ...TYPESCRIPT_FILES], {
    cwd: repo,
    encoding: "utf8",
  });
  return search.stdout.split("\n").filter(Boolean);
}

/** Returns one TypeScript file of the project, preferring src/, so a workspace search has a project loaded. */
function anchorFile(repo: string): string {
  const files = spawnSync("git", ["ls-files", "--", ...TYPESCRIPT_FILES], { cwd: repo, encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean);
  const anchor = files.find((file) => file.startsWith("src/")) ?? files[0];
  // A repo with no tracked TypeScript file has no project for the server to load.
  if (!anchor) throw new Error("lsp found no tracked TypeScript file in " + repo);
  return anchor;
}

/** Answers one lookup against a running server. */
class Lookup {
  private readonly server: TypeScriptServer;

  constructor(server: TypeScriptServer) {
    this.server = server;
  }

  async run(input: LspInput): Promise<string> {
    if (input.action === "find") return this.find(required(input.name, "name"));
    if (input.action === "symbols") {
      const file = assertServedFile(required(input.file, "file"));
      return this.symbols(file);
    }
    const name = required(input.name, "name");
    if (input.file) {
      const file = assertServedFile(input.file);
      return this.runInFile(input.action, file, name);
    }
    const locations = await this.declarationLocations(name);
    if (input.action === "def") return listPlaces(this.server.repo, locations);
    const files = [
      ...new Set(
        locations
          .map((location) => relative(this.server.repo, fileURLToPath((location.uri ?? location.targetUri)!)))
          .filter((file) => SERVED_EXTENSION.test(file)),
      ),
    ];
    if (files.length === 0) throw new Error("lsp found no declaration of '" + name + "'; pass file to resolve a use");
    if (files.length === 1) return this.runInFile(input.action, files[0], name);
    const results: string[] = [];
    for (const file of files) {
      const output = await this.runInFile(input.action, file, name);
      if (output === "(none)") continue;
      if (input.action === "hover") results.push(file + ":\n" + output);
      else results.push(...output.split("\n"));
    }
    if (results.length === 0) return "(none)";
    return input.action === "hover" ? results.join("\n\n") : [...new Set(results)].sort().join("\n");
  }

  private async runInFile(action: Exclude<Action, "find" | "symbols">, file: string, name: string): Promise<string> {
    if (action === "refs") return this.refs(file, name);
    if (action === "def") return this.locations("textDocument/definition", file, name, true);
    if (action === "impls") return this.locations("textDocument/implementation", file, name, false);
    if (action === "hover") return this.hover(file, name);
    return this.calls(action, file, name);
  }

  private async declarationLocations(name: string): Promise<Location[]> {
    this.server.open(anchorFile(this.server.repo));
    const hits = ((await this.server.request("workspace/symbol", { query: name })) ?? []) as {
      name: string;
      location: Location;
    }[];
    return hits
      .filter((hit) => hit.name === name && inRepo(this.server.repo, hit.location.uri!))
      .slice(0, MAX_DECLARATIONS)
      .map((hit) => hit.location);
  }

  private async find(query: string): Promise<string> {
    this.server.open(anchorFile(this.server.repo));
    const hits = ((await this.server.request("workspace/symbol", { query })) ?? []) as {
      name: string;
      location: Location;
    }[];
    const lines = hits.map((hit) => listPlaces(this.server.repo, [hit.location]) + "  " + hit.name);
    return lines.length ? lines.sort().join("\n") : "(none)";
  }

  /** Returns each declaration in the repo named exactly `name`, at most three, as `file:line:column  type`. */
  async declarations(name: string): Promise<string[]> {
    const locations = await this.declarationLocations(name);
    const lines: string[] = [];
    for (const location of locations)
      lines.push(listPlaces(this.server.repo, [location]) + "  " + (await this.typeOf(location, name)));
    return lines;
  }

  /** Returns the first line of the type the server shows for `name` at the declaration that starts at `location`. */
  private async typeOf(location: Location, name: string): Promise<string> {
    const file = relative(this.server.repo, fileURLToPath(location.uri!));
    const textDocument = { uri: this.server.open(file) };
    const position = nameAfter(join(this.server.repo, file), name, location.range!.start);
    const result = (await this.server.request("textDocument/hover", { textDocument, position })) as {
      contents?: { value: string } | string;
    } | null;
    const contents = result?.contents;
    const text = typeof contents === "string" ? contents : (contents?.value ?? "");
    const code = text.match(/```\w*\n([\s\S]*?)```/)?.[1] ?? text;
    return code.replace(/\s+/g, " ").trim().slice(0, MAX_TYPE);
  }

  private async symbols(file: string): Promise<string> {
    const uri = this.server.open(file);
    const tree = ((await this.server.request("textDocument/documentSymbol", { textDocument: { uri } })) ??
      []) as DocumentSymbol[];
    const lines: string[] = [];
    const walk = (symbols: DocumentSymbol[], depth: number) =>
      symbols.forEach((symbol) => {
        lines.push("  ".repeat(depth) + (symbol.selectionRange.start.line + 1) + "  " + symbol.name);
        walk(symbol.children ?? [], depth + 1);
      });
    walk(tree, 0);
    return lines.join("\n") || "(none)";
  }

  private async refs(file: string, name: string): Promise<string> {
    // The server reports references only in files it has open, tests included, so open every file naming it.
    for (const mention of filesMentioning(this.server.repo, name)) this.server.open(mention);
    const params = { ...(await this.at(file, name, false)), context: { includeDeclaration: false } };
    return listPlaces(
      this.server.repo,
      ((await this.server.request("textDocument/references", params)) ?? []) as Location[],
    );
  }

  private async locations(method: string, file: string, name: string, firstUse: boolean): Promise<string> {
    const result = (await this.server.request(method, await this.at(file, name, firstUse))) ?? [];
    return listPlaces(this.server.repo, [result].flat() as Location[]);
  }

  private async hover(file: string, name: string): Promise<string> {
    const result = (await this.server.request("textDocument/hover", await this.at(file, name, false))) as {
      contents?: { value: string } | string;
    } | null;
    const contents = result?.contents;
    if (!contents) return "(none)";
    return typeof contents === "string" ? contents : contents.value;
  }

  private async calls(action: "callers" | "callees", file: string, name: string): Promise<string> {
    // Callers live in other files, which the server reads only once they are open.
    if (action === "callers") for (const mention of filesMentioning(this.server.repo, name)) this.server.open(mention);
    const items = ((await this.server.request("textDocument/prepareCallHierarchy", await this.at(file, name, false))) ??
      []) as CallHierarchyItem[];
    const method = action === "callers" ? "callHierarchy/incomingCalls" : "callHierarchy/outgoingCalls";
    const lines: string[] = [];
    for (const item of items) {
      const calls = ((await this.server.request(method, { item })) ?? []) as {
        from?: CallHierarchyItem;
        to?: CallHierarchyItem;
      }[];
      for (const call of calls) {
        const other = (call.from ?? call.to)!;
        lines.push(placeOf(this.server.repo, other.uri, other.selectionRange) + "  " + other.name);
      }
    }
    return lines.length ? [...new Set(lines)].sort().join("\n") : "(none)";
  }

  /** Returns the request position of `name` in `file`: its first declaration, else (or for a definition) its first use. */
  private async at(file: string, name: string, firstUse: boolean) {
    const uri = this.server.open(file);
    const textDocument = { uri };
    const tree = ((await this.server.request("textDocument/documentSymbol", { textDocument })) ??
      []) as DocumentSymbol[];
    const declared = flattenSymbols(tree).find((symbol) => symbol.name === name);
    if (declared && !firstUse) return { textDocument, position: declared.selectionRange.start };
    return { textDocument, position: firstUseOf(this.server.repo, file, name) };
  }
}

/** Returns the position of `name` at or after `start` in `path`, where a declaration's keywords come first. */
function nameAfter(path: string, name: string, start: Position): Position {
  const word = new RegExp("\\b" + name.replace(/[$]/g, "\\$&") + "\\b", "g");
  const lines = readFileSync(path, "utf8").split("\n");
  for (let line = start.line; line < lines.length; line++) {
    word.lastIndex = line === start.line ? start.character : 0;
    const found = word.exec(lines[line]);
    if (found) return { line, character: found.index };
  }
  return start;
}

/** Returns whether a uri is a file of the repo's own, outside node_modules. */
function inRepo(repo: string, uri: string): boolean {
  const file = relative(repo, fileURLToPath(uri));
  return !file.startsWith("..") && !file.split("/").includes("node_modules");
}

/**
 * Returns the line a text search's result ends with: where each symbol it searched for is declared, and its type.
 *
 * Examples:
 *   searchReport(new Map([["stateFor", ["src/engine.ts:1:17  function stateFor(name: string): string"]]])) ->
 *     "lsp: stateFor is declared at src/engine.ts:1:17  function stateFor(name: string): string\n…"
 */
export function searchReport(declared: Map<string, string[]>): string | undefined {
  const lines: string[] = [];
  let firstName: string | undefined;
  for (const [name, places] of declared) {
    // A name with no declaration in the repo is a string, a log line or a library's symbol.
    if (places.length === 0) continue;
    if (!firstName) firstName = name;
    if (places.length === 1) lines.push("lsp: " + name + " is declared at " + places[0]);
    else lines.push("lsp: " + name + " is declared at:", ...places);
  }
  // Nothing declared means the search was for text, which rg answers alone.
  if (lines.length === 0) return undefined;
  const example = firstName ? ` (e.g. lsp({ action: "refs", name: "${firstName}" }))` : "";
  return [
    ...lines,
    "lsp refs, callers and hover give a symbol's uses, callers and type without another search" + example + ".",
  ].join("\n");
}

/** Returns the position of the first code line in `file` under `repo` that names `name`. */
function firstUseOf(repo: string, file: string, name: string): Position {
  const path = join(repo, file);
  const word = new RegExp("\\b" + name.replace(/[$]/g, "\\$&") + "\\b");
  const lines = readFileSync(path, "utf8").split("\n");
  const line = lines.findIndex((text) => !/^\s*(\/\/|\/\*|\*)/.test(text) && word.test(text));
  // The name must appear in the file the caller pointed at; anything else is a wrong file or a typo.
  if (line < 0) throw new Error("no '" + name + "' in " + file);
  return { line, character: lines[line].search(word) };
}

const MAX_DECLARATIONS = 3;
const MAX_TYPE = 200;
const CHECKED_FILE = /\.(ts|tsx|mts|cts)$/;
const MAX_REPORTED = 20;

/**
 * Returns the diagnostics in `after` that `before` does not hold, matched by code and message so moved lines match.
 *
 * Examples:
 *   newDiagnostics([], [{ code: 2322, message: "Type 'string'…", range }]) -> [that diagnostic]
 */
export function newDiagnostics(before: Diagnostic[], after: Diagnostic[]): Diagnostic[] {
  const left = new Map<string, number>();
  const keyOf = (diagnostic: Diagnostic) => diagnostic.code + " " + diagnostic.message;
  for (const diagnostic of before) left.set(keyOf(diagnostic), (left.get(keyOf(diagnostic)) ?? 0) + 1);
  return after.filter((diagnostic) => {
    const count = left.get(keyOf(diagnostic)) ?? 0;
    // A diagnostic the file already had before the change is not the change's.
    if (count === 0) return true;
    left.set(keyOf(diagnostic), count - 1);
    return false;
  });
}

/** Returns the errors among a file's diagnostics, leaving out warnings and hints. */
export function errorsOf(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.severity === undefined || diagnostic.severity === 1);
}

/**
 * Returns the line a changed file's result ends with: where TypeScript stands on the file and the files that import
 * it, the new errors first, else the ones that remain.
 *
 * Examples:
 *   diagnosticReport("src/engine.ts", 4, [{ file: "src/layer.ts", diagnostic }], [...]) ->
 *     "TypeScript after this change, in src/engine.ts and the 4 files that import it: 1 new error.\nsrc/layer.ts:4 TS2345 …"
 */
export function diagnosticReport(file: string, importers: number, fresh: Located[], remaining: Located[]): string {
  const where =
    "TypeScript after this change, in " +
    file +
    " and the " +
    importers +
    " file" +
    (importers === 1 ? " that imports" : "s that import") +
    " it: ";
  const lineOf = (each: Located) =>
    each.file +
    ":" +
    (each.diagnostic.range.start.line + 1) +
    " TS" +
    each.diagnostic.code +
    " " +
    each.diagnostic.message.split("\n")[0];
  const listed = (items: Located[]) => [
    ...items.slice(0, MAX_REPORTED).map(lineOf),
    ...(items.length > MAX_REPORTED ? ["(" + (items.length - MAX_REPORTED) + " more)"] : []),
  ];
  // New errors are what this change broke, so they come first and alone.
  if (fresh.length > 0)
    return [where + fresh.length + " new error" + (fresh.length === 1 ? "." : "s."), ...listed(fresh)].join("\n");
  // With nothing new, the errors still open are the work left.
  if (remaining.length > 0)
    return [where + "no new errors; " + remaining.length + " remain.", ...listed(remaining)].join("\n");
  return where + "no errors.";
}

/** A diagnostic and the repo-relative file it is in. */
export interface Located {
  file: string;
  diagnostic: Diagnostic;
}

/** Returns the repo's TypeScript files that import `file`, at most `MAX_IMPORTERS`, so a changed signature shows where it breaks without stalling hub-file edits. */
export const MAX_IMPORTERS = 12;
export const DIAGNOSTIC_BUDGET_MS = 4_000;

function importersOf(repo: string, file: string): string[] {
  const module = file.replace(/^.*\//, "").replace(/\.(ts|tsx|mts|cts)$/, "");
  const pattern = "from ['\"][^'\"]*/" + module.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + "(\\.[cm]?[jt]sx?)?['\"]";
  const search = spawnSync("git", ["grep", "-l", "-E", "-e", pattern, "--", ...TYPESCRIPT_FILES], {
    cwd: repo,
    encoding: "utf8",
  });
  return search.stdout
    .split("\n")
    .filter((each) => each && each !== file)
    .slice(0, MAX_IMPORTERS);
}

/** Collects diagnostics concurrently for `files` under a wall-clock budget so a slow LSP never stalls an edit. */
export async function collectDiagnosticsWithinBudget(
  repo: string,
  files: string[],
  fetchDiagnostics: (file: string) => Promise<Diagnostic[]>,
  budgetMs = DIAGNOSTIC_BUDGET_MS,
): Promise<{ errors: Map<string, Diagnostic[]>; timedOut: boolean }> {
  const errors = new Map<string, Diagnostic[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const work = Promise.all(
    files.map(async (each) => {
      if (!existsSync(join(repo, each))) {
        errors.set(each, []);
        return;
      }
      const list = await fetchDiagnostics(each).catch(() => [] as Diagnostic[]);
      if (!timedOut) errors.set(each, errorsOf(list));
    }),
  );
  const timeout = new Promise<void>((resolveTimeout) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolveTimeout();
    }, budgetMs);
    timer.unref?.();
  });
  await Promise.race([work, timeout]);
  if (timer) clearTimeout(timer);
  return { errors, timedOut };
}

const MAX_SERVERS = 3;

/**
 * Walks up from `targetPath` to the nearest git checkout or worktree root (`.git` directory or worktree pointer file),
 * or returns undefined when none exists.
 */
export function worktreeRootOf(targetPath: string): string | undefined {
  let dir =
    existsSync(targetPath) && statSync(targetPath).isDirectory() ? resolve(targetPath) : dirname(resolve(targetPath));
  while (true) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Resolves the worktree/repo root and repo-relative TypeScript file an `edit` or `write` changes, or undefined for
 * any other call or non-project file.
 *
 * Handles inline builds where the session stays in `.worktrees/build-loop` while editing absolute paths inside a
 * sibling `.worktrees/ticket-<n>` worktree.
 */
export function checkedTarget(cwd: string, toolName: string, input: { path?: unknown }): CheckedTarget | undefined {
  // Only edit and write change files; every other tool leaves them as they were.
  if (toolName !== "edit" && toolName !== "write") return undefined;
  const raw = String(input.path ?? "");
  if (!raw) return undefined;
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
  const repo = worktreeRootOf(abs) ?? cwd;
  const file = relative(repo, abs);
  // The server checks TypeScript files inside the repo/worktree; scratch files under tmp/ or node_modules are skipped.
  if (
    !CHECKED_FILE.test(file) ||
    file.startsWith("..") ||
    file.startsWith("tmp/") ||
    file.split("/").includes("node_modules")
  ) {
    return undefined;
  }
  return { repo, file };
}

/** Ensures `file` is a TypeScript or JavaScript source file served by `tsc --lsp`. */
function assertServedFile(file: string): string {
  // tsc --lsp answers TypeScript and JavaScript; another language needs its own server, or rg.
  if (!SERVED_EXTENSION.test(file))
    throw new Error("lsp answers TypeScript and JavaScript files only; " + file + " needs its language's server or rg");
  return file;
}

/**
 * Resolves the target worktree/repo root and normalized repo-relative `file` for an `lsp` tool call.
 *
 * Accepts repo-relative paths (in `cwd` or `input.worktree`) as well as absolute or `../` sibling-worktree paths.
 * When a build-loop session has an `activeWorktree` from recent edits or `cd` commands and no explicit `worktree` or
 * absolute path is given, routes relative and name-only calls to that active worktree so stale `build-loop` checkouts
 * never mask ticket files.
 */
export function resolveLspTarget(
  cwd: string,
  input: LspInput,
  activeWorktree?: string,
): { repo: string; input: LspInput } {
  const useActive =
    !input.worktree &&
    Boolean(activeWorktree) &&
    activeWorktree !== cwd &&
    existsSync(activeWorktree!) &&
    (basename(cwd) === "build-loop" ||
      (Boolean(input.file) &&
        !isAbsolute(input.file!) &&
        !input.file!.startsWith("..") &&
        !existsSync(join(cwd, input.file!)) &&
        existsSync(join(activeWorktree!, input.file!))));
  const baseRepo = input.worktree ? resolve(cwd, input.worktree) : useActive ? activeWorktree! : cwd;
  if (!input.file) {
    const repo = input.worktree ? (worktreeRootOf(baseRepo) ?? baseRepo) : baseRepo;
    return { repo, input };
  }
  const abs = isAbsolute(input.file) ? resolve(input.file) : resolve(baseRepo, input.file);
  const repo =
    isAbsolute(input.file) || input.file.startsWith("..") || input.worktree
      ? (worktreeRootOf(abs) ?? baseRepo)
      : baseRepo;
  const file = relative(repo, abs);
  return { repo, input: { ...input, file } };
}

/** Returns a required input, or raises naming it. */
function required(value: string | undefined, field: string): string {
  // symbols needs file; every other action needs name.
  if (!value) throw new Error("lsp needs " + field + " for this action");
  return value;
}

/** Registers the `lsp` tool and stops each session's servers when it ends. */
export default function orchestrateLsp(pi: ExtensionAPI): void {
  const servers = new Map<string, Promise<TypeScriptServer>>();
  const before = new Map<string, { repo: string; files: string[]; errors: Map<string, Diagnostic[]> }>();
  const diagCache = new Map<string, { gen: number; files: Map<string, { text: string; errors: Diagnostic[] }> }>();
  const repoGen = new Map<string, number>();
  const genOf = (repo: string) => repoGen.get(repo) ?? 0;
  const bumpGen = (repo: string) => {
    const next = genOf(repo) + 1;
    repoGen.set(repo, next);
    return next;
  };
  const readDiskText = (repo: string, file: string): string | undefined => {
    const full = join(repo, file);
    if (!existsSync(full)) return undefined;
    try {
      return readFileSync(full, "utf8");
    } catch {
      return undefined;
    }
  };
  const READ_ONLY_BASH =
    /^\s*(?:rg|grep|git\s+(?:status|diff|log|show|grep|branch|rev-parse)|ls|cat|head|tail|find|wc)\b/;
  let activeWorktree: string | undefined;
  const rememberWorktree = (repo: string, cwd: string) => {
    if (repo !== cwd && existsSync(repo)) activeWorktree = repo;
  };
  const stopServer = (entry: Promise<TypeScriptServer>) => {
    void entry.then(
      (server) => server.stop(),
      () => undefined,
    );
  };
  const evictStaleServers = (keepRepo: string) => {
    const activeRepos = new Set<string>([keepRepo]);
    for (const pending of before.values()) activeRepos.add(pending.repo);
    for (const [repo, entry] of [...servers]) {
      if (!activeRepos.has(repo) && !existsSync(repo)) {
        servers.delete(repo);
        stopServer(entry);
      }
    }
    while (servers.size > MAX_SERVERS) {
      const oldest = [...servers.keys()].find((repo) => !activeRepos.has(repo));
      if (!oldest) break;
      const entry = servers.get(oldest)!;
      servers.delete(oldest);
      stopServer(entry);
    }
  };
  const serverFor = (repo: string) => {
    const existing = servers.get(repo);
    if (existing) {
      servers.delete(repo);
      servers.set(repo, existing);
      return existing;
    }
    // A start that fails is forgotten, so the next call starts again once the repo has its tsc.
    const started = TypeScriptServer.start(repo).catch((error: Error) => {
      if (servers.get(repo) === started) servers.delete(repo);
      throw error;
    });
    servers.set(repo, started);
    evictStaleServers(repo);
    return started;
  };
  pi.registerTool({
    name: "lsp",
    label: "LSP",
    description:
      "Navigates TypeScript and JavaScript code by symbol name through the repo's TypeScript 7 server (~100-200ms); other languages need their own server or rg: find a declaration by name, a file's symbols, a symbol's definition, references, implementations, callers, callees and type. `file` is optional for def/refs/impls/hover/callers/callees when the symbol is declared in the repo. Results are file:line:column, 1-based.",
    promptSnippet: "Navigate TypeScript code by symbol name (refs, callers, def, hover, find, symbols; file optional)",
    promptGuidelines: [
      'Use lsp, not rg or grep, to find where a TypeScript symbol is declared (find, def), what uses it (refs, callers), what it calls (callees), what implements it (impls), its type (hover) and a file\'s declarations (symbols). You can call lsp({ action: "refs", name: "myFn" }) or lsp({ action: "callers", name: "myFn" }) directly without knowing the file; pass file only for symbols or local disambiguation, and never pass a line or column. In another worktree, pass worktree or an absolute file path (or omit after editing/cd-ing into that worktree).',
      "Trust what lsp returns: read only the lines it points to rather than searching again. Use rg for strings, logs, docs, config, regexes, and non-TypeScript files.",
    ],
    parameters: Type.Object({
      action: Type.Union(
        ACTIONS.map((action) => Type.Literal(action)),
        {
          description:
            "find: declarations matching name across the repo. symbols: file's declarations. def, refs, impls, hover, callers, callees: of symbol name (file optional when declared in repo)",
        },
      ),
      file: Type.Optional(
        Type.String({
          description:
            "Optional repo-relative or absolute path to a file that declares or uses the symbol (required only for symbols)",
        }),
      ),
      name: Type.Optional(Type.String({ description: "The symbol's name, such as stateFor; the query for find" })),
      worktree: Type.Optional(
        Type.String({
          description:
            "Worktree or repo directory to query when outside the session's cwd (optional when file is absolute or after working in that worktree)",
        }),
      ),
    }),
    execute: async (_id, rawInput: LspInput, _signal, _onUpdate, ctx) => {
      const { repo, input } = resolveLspTarget(ctx.cwd, rawInput, activeWorktree);
      rememberWorktree(repo, ctx.cwd);
      const text = await new Lookup(await serverFor(repo)).run(input);
      return { content: [{ type: "text", text }], details: {} };
    },
  });
  // Before the change runs, the errors in the file and its importers are what the change is measured against.
  pi.on("tool_call", async (event, ctx) => {
    const target = checkedTarget(ctx.cwd, event.toolName, event.input as { path?: unknown });
    if (!target) return;
    rememberWorktree(target.repo, ctx.cwd);
    const files = [target.file, ...importersOf(target.repo, target.file)];
    const currentGen = genOf(target.repo);
    const cachedRepo = diagCache.get(target.repo);
    const errors = new Map<string, Diagnostic[]>();
    const uncached: string[] = [];
    if (cachedRepo && cachedRepo.gen === currentGen) {
      for (const each of files) {
        const hit = cachedRepo.files.get(each);
        const disk = hit ? readDiskText(target.repo, each) : undefined;
        if (hit && disk !== undefined && hit.text === disk) errors.set(each, hit.errors);
        else uncached.push(each);
      }
    } else {
      uncached.push(...files);
    }
    if (uncached.length > 0) {
      const server = await serverFor(target.repo).catch(() => undefined);
      // A repo without TypeScript 7's tsc has no server; the edit goes on unchecked.
      if (!server) return;
      const fetched = await collectDiagnosticsWithinBudget(target.repo, uncached, (each) => server.diagnostics(each));
      for (const [each, list] of fetched.errors) errors.set(each, list);
      if (fetched.timedOut && !errors.has(target.file)) return;
    }
    const checkedFiles = files.filter((each) => errors.has(each));
    before.set(event.toolCallId, { repo: target.repo, files: checkedFiles, errors });
  });
  // A text search for a symbol ends with where the symbol is declared and its type, the read that usually follows.
  const answerSearch = async (event: { input: Record<string, unknown>; isError: boolean }, cwd: string) => {
    const command = String(event.input.command ?? "");
    const movedDir = cdTargetOf(command, cwd);
    if (movedDir) {
      const movedRepo = worktreeRootOf(movedDir);
      if (movedRepo) rememberWorktree(movedRepo, cwd);
    }
    const names = searchedSymbols(command);
    // A search for no single symbol, or one that failed, is left as it came back.
    if (names.length === 0 || event.isError) return undefined;
    const searchDir = searchedDir(command, cwd);
    const repo = worktreeRootOf(searchDir) ?? (existsSync(searchDir) ? searchDir : cwd);
    rememberWorktree(repo, cwd);
    const server = await serverFor(repo).catch(() => undefined);
    // A repo without TypeScript 7's tsc has no server to ask.
    if (!server) return undefined;
    const lookup = new Lookup(server);
    const declared = new Map<string, string[]>();
    for (const name of names) declared.set(name, await lookup.declarations(name));
    return searchReport(declared);
  };
  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName === "bash") {
      const command = String((event.input as { command?: unknown })?.command ?? "");
      if (!READ_ONLY_BASH.test(command)) {
        const movedDir = cdTargetOf(command, ctx.cwd) ?? ctx.cwd;
        const repo = worktreeRootOf(movedDir) ?? ctx.cwd;
        bumpGen(repo);
      }
      const report = await answerSearch(event, ctx.cwd);
      return report ? { content: [...event.content, { type: "text", text: report }] } : undefined;
    }
    if (event.toolName === "codemode") {
      bumpGen(ctx.cwd);
      return undefined;
    }
    const was = before.get(event.toolCallId);
    before.delete(event.toolCallId);
    // A call measured before it ran, that changed its file, is the one to report on.
    if (!was || event.isError) return;
    const server = await serverFor(was.repo);
    const nextGen = bumpGen(was.repo);
    const { errors: afterErrors, timedOut } = await collectDiagnosticsWithinBudget(was.repo, was.files, (each) =>
      server.diagnostics(each),
    );
    if (timedOut && !afterErrors.has(was.files[0])) return;
    let cachedRepo = diagCache.get(was.repo);
    if (!cachedRepo || cachedRepo.gen !== nextGen) {
      cachedRepo = { gen: nextGen, files: new Map() };
      diagCache.set(was.repo, cachedRepo);
    }
    for (const [each, list] of afterErrors) {
      const disk = readDiskText(was.repo, each);
      if (disk !== undefined) cachedRepo.files.set(each, { text: disk, errors: list });
    }
    const checkedFiles = was.files.filter((each) => afterErrors.has(each));
    const fresh: Located[] = [];
    const remaining: Located[] = [];
    for (const each of checkedFiles) {
      const now = afterErrors.get(each) ?? [];
      for (const diagnostic of newDiagnostics(was.errors.get(each) ?? [], now)) fresh.push({ file: each, diagnostic });
      for (const diagnostic of now) remaining.push({ file: each, diagnostic });
    }
    const report = diagnosticReport(checkedFiles[0], checkedFiles.length - 1, fresh, remaining);
    return { content: [...event.content, { type: "text", text: report }] };
  });
  pi.on("session_shutdown", async () => {
    for (const entry of servers.values()) {
      await entry.then(
        (server) => server.stop(),
        () => undefined,
      );
    }
    servers.clear();
  });
}
