/** Repo-configured LSP navigation (`lsp` tool), speculative TypeScript pre-edit checking (`edit`/`write`), and non-TS post-edit diagnostics. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Type } from "typebox";
import { API, DiagnosticCategory, type Project, type Snapshot } from "typescript/async";
import { createFileSystemLayer } from "typescript/fs";
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node";
import * as setup from "../cli/lib/setup.ts";
import type { LspConnection, LspDiagnostic, LspPort, OutputtyDeps } from "./lib/deps.ts";
import { escRe, withTimeout, worktreeRootOf } from "./lib/shared.ts";

export { worktreeRootOf };
export type { LspDiagnostic as Diagnostic };
export const MAX_IMPORTERS = 12;
export const DIAGNOSTIC_BUDGET_MS = 4_000;
const ACTIONS = ["find", "symbols", "def", "refs", "impls", "hover", "callers", "callees"] as const;
export type LspInput = { action: (typeof ACTIONS)[number]; file?: string; name?: string; worktree?: string };
export type CheckedTarget = { repo: string; file: string };
export type Located = { file: string; diagnostic: LspDiagnostic };
type R = { start: { line: number; character: number } };
type Loc = { uri?: string; targetUri?: string; range?: R; targetSelectionRange?: R };
type Sym = { name: string; uri?: string; selectionRange: R; children?: Sym[] };
type DiagFn = (file: string) => Promise<LspDiagnostic[]>;

const TS_GLOBS = ["*.ts", "*.tsx", "*.mts", "*.cts"];
const CHECKED_FILE = /\.(ts|tsx|mts|cts)$/;
const LANG_SPEC =
  ".ts:typescript .tsx:typescriptreact .mts:typescript .cts:typescript .js:javascript .jsx:javascriptreact .mjs:javascript .cjs:javascript .py:python .pyi:python .go:go .rs:rust";
const LANG_IDS: Record<string, string> = Object.fromEntries(LANG_SPEC.split(" ").map((p) => p.split(":")));
const ts7LookupCache = new Map<string, string | null>();
const fail = (msg: string): never => {
  throw new Error(msg);
};
const runOut = (c: string, a: string[], cwd: string) => spawnSync(c, a, { cwd, encoding: "utf8" }).stdout ?? "";
const gitLines = (repo: string, args: string[]) => runOut("git", args, repo).split("\n").filter(Boolean);
const globsFor = (exts: string[]) => (exts.length ? exts.map((e) => (e.startsWith("*") ? e : `*${e}`)) : TS_GLOBS);
const isInRepo = (f: string) => !f.startsWith("..") && !f.split("/").includes("node_modules");
const sortUniq = (xs: string[]) => (xs.length ? [...new Set(xs)].sort().join("\n") : "(none)");
const need = (v: string | undefined, k: string) => v || fail(`lsp needs ${k} for this action`);
const placeOf = (repo: string, uri?: string, r?: R) =>
  uri && r ? [`${relative(repo, fileURLToPath(uri))}:${r.start.line + 1}:${r.start.character + 1}`] : [];
const listPlaces = (repo: string, locs: Loc[]) =>
  sortUniq(locs.flatMap((l) => placeOf(repo, l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange)));
const walk = (ns: Sym[], p = ""): string[] =>
  ns.flatMap((s) => [`${p}${s.selectionRange.start.line + 1}  ${s.name}`, ...walk(s.children ?? [], `${p}  `)]);

export function typescript7For(repo: string): string {
  const key = `${repo}\0${process.env.PATH ?? ""}`;
  const cached = ts7LookupCache.get(key);
  if (cached) return cached;
  const ok = (t: string) => /^Version 7\./.test(runOut(t, ["--version"], repo));
  const found = [join(repo, "node_modules/.bin/tsc"), "tsc"].find(ok);
  if (found) return (ts7LookupCache.set(key, found), found);
  return fail(`lsp needs TypeScript 7's tsc in ${repo}/node_modules/.bin or on PATH; run npm install -g typescript@7`);
}

export const createLspPort = (): LspPort => ({
  async start(repo, opts = {}) {
    let cmd = opts.command?.length ? [...opts.command] : [typescript7For(repo), "--lsp", "--stdio"];
    if (cmd[0] === "tsc") {
      const localTsc = join(repo, "node_modules/.bin/tsc");
      if (existsSync(localTsc)) cmd[0] = localTsc;
    }
    const child = spawn(cmd[0], cmd.slice(1), { cwd: repo, stdio: ["pipe", "pipe", "ignore"] });
    const conn = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
    const sent = new Map<string, { version: number; text: string }>();
    let spawnErr: Error | undefined;
    const onExit = () => void child.kill();
    const cleanup = () => (process.off("exit", onExit), conn.dispose());
    const stop = () => (cleanup(), onExit());
    process.once("exit", onExit);
    (conn.onRequest(() => null), conn.onError(() => undefined), conn.listen());
    child.once("error", (e) => ((spawnErr = e), stop())).once("exit", cleanup);
    const notify = (m: string, p: unknown) => void Promise.try(() => conn.sendNotification(m, p)).catch(() => {});
    const request = <T = unknown>(m: string, p: unknown, ms = 20_000): Promise<T> =>
      withTimeout(conn.sendRequest<T>(m, p), ms, () => new Error(`lsp request timed out after ${ms}ms: ${m}`));
    const uriOf = (f: string) => pathToFileURL(join(repo, f)).href;
    const syncDocument = (f: string) => {
      const [text, last] = [readFileSync(join(repo, f), "utf8"), sent.get(f)];
      if (last?.text === text) return;
      const [version, uri, ext] = [(last?.version ?? 0) + 1, uriOf(f), extname(f).toLowerCase()];
      sent.set(f, { version, text });
      const languageId = opts.languageIds?.[ext] ?? LANG_IDS[ext] ?? "plaintext";
      if (last) notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
      else notify("textDocument/didOpen", { textDocument: { uri, languageId, version, text } });
    };
    const hover = { contentFormat: ["markdown", "plaintext"] };
    const textDocument = { documentSymbol: { hierarchicalDocumentSymbolSupport: true }, diagnostic: {}, hover };
    const init = { processId: process.pid, rootUri: pathToFileURL(repo).href, capabilities: { textDocument } };
    await request("initialize", init, 12_000).catch((e) => (stop(), Promise.reject(spawnErr ?? e)));
    notify("initialized", {});
    const diagnostics = async (f: string) => {
      syncDocument(f);
      const p = { textDocument: { uri: uriOf(f) } };
      return (await request<{ items?: LspDiagnostic[] } | null>("textDocument/diagnostic", p))?.items ?? [];
    };
    return { repo, uriOf, syncDocument, request, diagnostics, stop };
  },
});

const lspProfileFor = (repo: string, load = setup.loadRepoSetup): setup.LspConfig => {
  const raw = load(repo).lsp;
  if (raw === false) return { enabled: false, extensions: [], languageIds: {} };
  const c = raw && typeof raw === "object" ? raw : undefined;
  const extensions = c?.extensions?.length ? c.extensions : [...setup.DEFAULT_TS_EXTENSIONS];
  return { enabled: true, command: c?.command, extensions, languageIds: c?.languageIds ?? {} };
};
const firstUseOf = (repo: string, file: string, name: string) => {
  const word = new RegExp(`(?<![\\w$])${escRe(name)}(?![\\w$])`);
  const lines = readFileSync(join(repo, file), "utf8").split("\n");
  const line = lines.findIndex((t) => !/^\s*(\/\/|\/\*|\*)/.test(t) && word.test(t));
  return line < 0 ? fail(`no '${name}' in ${file}`) : { line, character: lines[line].search(word) };
};
export function newDiagnostics(before: LspDiagnostic[], after: LspDiagnostic[]): LspDiagnostic[] {
  const left = new Map<string, number>();
  const k = (d: LspDiagnostic) => `${d.code} ${d.message}`;
  before.forEach((d) => left.set(k(d), (left.get(k(d)) ?? 0) + 1));
  return after.filter((d) => (left.get(k(d)) ?? 0) === 0 || (left.set(k(d), left.get(k(d))! - 1), false));
}
export const errorsOf = (ds: LspDiagnostic[]) => ds.filter((d) => d.severity === undefined || d.severity === 1);
export function diagnosticReport(file: string, n: number, fresh: Located[], rem: Located[], label = "TypeScript") {
  const where = `${label} after this change, in ${file} and the ${n} file${n === 1 ? " that imports" : "s that import"} it: `;
  const t = (d: LspDiagnostic) => (d.code == null ? "" : label === "TypeScript" ? ` TS${d.code}` : ` [${d.code}]`);
  const ln = (f: string, d: LspDiagnostic) => `${f}:${d.range.start.line + 1}${t(d)} ${d.message.split("\n")[0]}`;
  const show = (h: string, xs: Located[]) => {
    const more = xs.length > 20 ? [`(${xs.length - 20} more)`] : [];
    return [h, ...xs.slice(0, 20).map((x) => ln(x.file, x.diagnostic)), ...more].join("\n");
  };
  if (fresh.length) return show(`${where}${fresh.length} new error${fresh.length === 1 ? "." : "s."}`, fresh);
  return rem.length ? show(`${where}no new errors; ${rem.length} remain.`, rem) : `${where}no errors.`;
}
export async function collectDiagnosticsWithinBudget(repo: string, files: string[], fn: DiagFn, ms = 4_000) {
  const errors = new Map<string, LspDiagnostic[]>();
  let timedOut = false;
  const run = async (f: string) => {
    const ds = existsSync(join(repo, f)) ? await fn(f).catch(() => [] as LspDiagnostic[]) : [];
    if (!timedOut) errors.set(f, errorsOf(ds));
  };
  await withTimeout(Promise.all(files.map(run)), ms, () => ((timedOut = true), []));
  return { errors, timedOut };
}
export function checkedTarget(cwd: string, tool: string, input: { path?: unknown }, load = setup.loadRepoSetup) {
  const raw = tool === "edit" || tool === "write" ? String(input.path ?? "") : "";
  if (!raw) return undefined;
  const abs = resolve(cwd, raw);
  const repo = worktreeRootOf(abs) ?? cwd;
  const [file, p] = [relative(repo, abs), lspProfileFor(repo, load)];
  const ok = p.enabled && (p.command ? setup.matchesExtensions(file, p.extensions) : CHECKED_FILE.test(file));
  return ok && isInRepo(file) && !file.startsWith("tmp/") ? { repo, file } : undefined;
}
export function resolveLspTarget(cwd: string, input: LspInput) {
  const base = input.worktree ? resolve(cwd, input.worktree) : cwd;
  if (!input.file) return { repo: input.worktree ? (worktreeRootOf(base) ?? base) : base, input };
  const abs = resolve(base, input.file);
  const repo =
    isAbsolute(input.file) || input.file.startsWith("..") || input.worktree ? (worktreeRootOf(abs) ?? base) : base;
  return { repo, input: { ...input, file: relative(repo, abs) } };
}

async function lookupSymbol(server: LspConnection, { extensions: exts }: setup.LspConfig, input: LspInput) {
  const { repo, request: req, syncDocument: sync, uriOf } = server;
  const td = (f: string) => ({ textDocument: { uri: uriOf(f) } });
  const docSyms = async (f: string) => (sync(f), (await req<Sym[] | null>("textDocument/documentSymbol", td(f))) ?? []);
  const wsSyms = async (query: string) => {
    const files = gitLines(repo, ["ls-files", "--", ...globsFor(exts)]);
    const anchor = files.find((f) => f.startsWith("src/")) ?? files[0];
    sync(anchor ?? fail(`lsp found no tracked source file matching ${exts.join(", ")} in ${repo}`));
    return (await req<Array<{ name: string; location: Loc }> | null>("workspace/symbol", { query })) ?? [];
  };
  const flat = (s: Sym[]): Sym[] => s.flatMap((x) => [x, ...flat(x.children ?? [])]);
  const at = async (f: string, name: string, first: boolean) => {
    const decl = flat(await docSyms(f)).find((s) => s.name === name);
    return { ...td(f), position: decl && !first ? decl.selectionRange.start : firstUseOf(repo, f, name) };
  };
  const run = async (act: Exclude<LspInput["action"], "find" | "symbols">, f: string, name: string) => {
    if (act === "refs" || act === "callers")
      gitLines(repo, ["grep", "-l", "-w", "-F", "-e", name, "--", ...globsFor(exts)]).forEach(sync);
    const pos = await at(f, name, act === "def");
    if (act === "refs" || act === "def" || act === "impls") {
      const m = act === "refs" ? "references" : act === "def" ? "definition" : "implementation";
      const p = act === "refs" ? { ...pos, context: { includeDeclaration: false } } : pos;
      return listPlaces(repo, [(await req<Loc | Loc[] | null>(`textDocument/${m}`, p)) ?? []].flat());
    }
    if (act === "hover") {
      const c = (await req<{ contents?: { value: string } | string } | null>("textDocument/hover", pos))?.contents;
      return !c ? "(none)" : typeof c === "string" ? c : c.value;
    }
    const items = (await req<Sym[] | null>("textDocument/prepareCallHierarchy", pos)) ?? [];
    const m = `callHierarchy/${act === "callers" ? "incoming" : "outgoing"}Calls`;
    const edges = await Promise.all(items.map((item) => req<Array<{ from?: Sym; to?: Sym }> | null>(m, { item })));
    const fmt = (o?: Sym) => placeOf(repo, o?.uri, o?.selectionRange).map((p) => `${p}  ${o!.name}`);
    return sortUniq(edges.flatMap((e) => (e ?? []).flatMap((c) => fmt(c.from ?? c.to))));
  };
  const act = input.action;
  if (act === "find")
    return sortUniq(
      (await wsSyms(need(input.name, "name"))).map((h) => `${listPlaces(repo, [h.location])}  ${h.name}`),
    );
  if (act === "symbols") return walk(await docSyms(need(input.file, "file"))).join("\n") || "(none)";
  const name = need(input.name, "name");
  if (input.file) return run(act, input.file, name);
  const rel = (u: string) => relative(repo, fileURLToPath(u));
  const hits = (await wsSyms(name)).filter((h) => h.name === name && h.location.uri && isInRepo(rel(h.location.uri)));
  const found = hits.slice(0, 3).map((h) => h.location);
  if (act === "def") return listPlaces(repo, found);
  const toFile = (l: Loc) => ((l.uri ?? l.targetUri) ? [rel((l.uri ?? l.targetUri)!)] : []);
  const files = [...new Set(found.flatMap(toFile).filter((f) => setup.matchesExtensions(f, exts)))];
  if (!files.length) fail(`lsp found no declaration of '${name}'; pass file to resolve a use`);
  if (files.length === 1) return run(act, files[0], name);
  const outs = await Promise.all(files.map(async (f) => [f, await run(act, f, name)] as const));
  const res = outs.flatMap(([f, o]) => (o === "(none)" ? [] : act === "hover" ? [`${f}:\n${o}`] : o.split("\n")));
  return !res.length ? "(none)" : act === "hover" ? res.join("\n\n") : sortUniq(res);
}

/**
 * Resolves symbol-level parent callers for changed functions using one shared LSP session.
 *
 * @example
 * const callers = await resolveCallersViaLsp(process.cwd(), [{ file: "cli/build/complexity.ts", name: "analyzeComplexity" }]);
 */
export async function resolveCallersViaLsp(
  repo: string,
  targets: ReadonlyArray<{ file: string; name: string }>,
): Promise<Record<string, string[]>> {
  const profile = lspProfileFor(repo);
  if (!profile.enabled || targets.length === 0) return {};
  let server: LspConnection | undefined;
  try {
    server = await createLspPort().start(repo, profile);
    const out: Record<string, string[]> = {};
    for (const target of targets) {
      const symbolName = target.name.split(".").pop() ?? target.name;
      const raw = await lookupSymbol(server, profile, { action: "callers", file: target.file, name: symbolName }).catch(
        () => "(none)",
      );
      out[`${target.file}#${target.name}`] = raw === "(none)" ? [] : raw.split("\n").filter(Boolean);
    }
    return out;
  } catch {
    return {};
  } finally {
    server?.stop();
  }
}

export function attachLsp(pi: ExtensionAPI, deps: OutputtyDeps): void {
  const servers = new Map<string, Promise<LspConnection>>();
  const apis = new Map<string, Promise<API<true>>>();
  const before = new Map<string, { repo: string; files: string[]; errors: Map<string, LspDiagnostic[]> }>();
  const load = (repo: string) => deps.config.load(repo);
  const stopServer = (entry: Promise<LspConnection>) => entry.then((server) => server.stop()).catch(() => undefined);
  const stopApi = (entry: Promise<API<true>> | undefined) =>
    entry
      ? withTimeout(
          entry.then((api) => api[Symbol.asyncDispose]()),
          1_000,
          () => undefined,
        ).catch(() => undefined)
      : Promise.resolve();
  const isTypeScriptProfile = (profile: setup.LspConfig) =>
    !profile.command?.length || basename(profile.command[0]) === "tsc";

  const ensureServer = async (repo: string, profile = lspProfileFor(repo, load)): Promise<LspConnection> => {
    if (!profile.enabled) fail("lsp is disabled for this repo in .pi/setup.json");
    const existing = servers.get(repo);
    if (existing) return (servers.delete(repo), servers.set(repo, existing), existing);
    const started: Promise<LspConnection> = deps.lsp
      .start(repo, profile)
      .catch((err) => (servers.get(repo) === started && servers.delete(repo), Promise.reject(err)));
    servers.set(repo, started);
    const active = new Set([repo, ...[...before.values()].map((entry) => entry.repo)]);
    const drop = (key: string) => {
      void stopApi(apis.get(key));
      apis.delete(key);
      void stopServer(servers.get(key)!);
      servers.delete(key);
    };
    for (const key of [...servers.keys()]) if (!active.has(key) && !existsSync(key)) drop(key);
    for (const key of [...servers.keys()]) if (servers.size > 4 && !active.has(key)) drop(key);
    return started;
  };

  const ensureApi = async (repo: string, profile: setup.LspConfig): Promise<API<true> | undefined> => {
    const existing = apis.get(repo);
    if (existing) return existing.catch(() => undefined);
    const started = (async () => {
      const server = await ensureServer(repo, profile);
      const session = await server.request<{ pipe?: string } | null>("custom/initializeAPISession", {});
      if (!session?.pipe) fail("tsc --lsp did not return an API session pipe");
      return API.fromLSPConnection({ pipe: session.pipe });
    })().catch((err) => {
      if (apis.get(repo) === started) apis.delete(repo);
      return Promise.reject(err);
    });
    apis.set(repo, started);
    return started.catch(() => undefined);
  };

  const diagOf = async (repo: string, files: string[]) => {
    const server = await ensureServer(repo).catch(() => undefined);
    if (!server) return undefined;
    const { errors, timedOut } = await collectDiagnosticsWithinBudget(repo, files, (file) => server.diagnostics(file));
    return timedOut && !errors.has(files[0]) ? undefined : errors;
  };

  const speculativeTsCheck = async (
    repo: string,
    profile: setup.LspConfig,
    relTarget: string,
    proposed: string,
    importers: string[],
  ): Promise<Located[]> => {
    const api = await ensureApi(repo, profile);
    if (!api) return [];
    const absTarget = join(repo, relTarget);
    const existsOnDisk = existsSync(absTarget);
    const existingImporters = importers.map((file) => join(repo, file)).filter((abs) => existsSync(abs));
    const existingFiles = existsOnDisk ? [absTarget, ...existingImporters] : existingImporters;
    const run = async (): Promise<Located[]> => {
      await using rawBase = await api.getCurrentLanguageServerSnapshot(
        existingFiles.length ? { openFiles: existingFiles } : undefined,
      );
      await using overlaidBase = existingFiles.length
        ? await rawBase.update({
            fileSystem: createFileSystemLayer(existingFiles.map((abs) => [abs, readFileSync(abs, "utf8")])),
            ensurePrograms: true,
          })
        : undefined;
      const base = overlaidBase ?? rawBase;
      const baseErrors = existingFiles.length
        ? await collectSnapshotDiagnostics(repo, api, base, existingFiles)
        : new Map<string, LspDiagnostic[]>();
      await using spec = await base.update({
        fileSystem: createFileSystemLayer([[absTarget, proposed]]),
        openFiles: existsOnDisk ? undefined : [absTarget],
        ensurePrograms: true,
      });
      const specErrors = await collectSnapshotDiagnostics(repo, api, spec, [absTarget, ...existingImporters]);
      return [relTarget, ...importers].flatMap((file) =>
        newDiagnostics(baseErrors.get(file) ?? [], specErrors.get(file) ?? []).map((diagnostic) => ({
          file,
          diagnostic,
        })),
      );
    };
    return withTimeout(run(), DIAGNOSTIC_BUDGET_MS, () => [] as Located[]).catch(() => []);
  };

  const opt = (description: string) => Type.Optional(Type.String({ description }));
  const lits = ACTIONS.map((a) => Type.Literal(a));
  pi.registerTool({
    name: "lsp",
    label: "LSP",
    description:
      "Navigate symbols via repo LSP (TS 7 default; .pi/setup.json or rg for others). 1-based file:line:col.",
    promptSnippet: "Navigate code by symbol name via repo LSP (refs, callers, def, hover, find, symbols)",
    promptGuidelines: [
      'Use lsp (not rg/grep) for symbols in LSP languages: find/def, refs/callers, callees, impls, hover, symbols. Call lsp({ action: "refs", name: "myFn" }) without file when declared in repo; pass worktree or absolute file for another worktree.',
      "Trust lsp results and read only pointed lines; use rg for strings, logs, docs, config, regexes, and non-LSP files.",
    ],
    parameters: Type.Object({
      action: Type.Union(lits, { description: ACTIONS.join(", ") }),
      file: opt("Repo-relative or absolute file path (required only for symbols)"),
      name: opt("Symbol name or find query"),
      worktree: opt("Worktree or repo directory outside cwd (optional when file is absolute)"),
    }),
    execute: async (_id, raw, _s, _u, ctx) => {
      const { repo, input } = resolveLspTarget(ctx.cwd, raw as LspInput);
      const p = lspProfileFor(repo, load);
      if (!p.enabled) fail("lsp is disabled for this repo in .pi/setup.json");
      const label = p.command ? p.extensions.join(", ") : "TypeScript and JavaScript";
      if (input.file && !setup.matchesExtensions(input.file, p.extensions))
        fail(`lsp answers ${label} files only; ${input.file} needs its language's server or rg`);
      const text = await lookupSymbol(await ensureServer(repo, p), p, input);
      return { content: [{ type: "text", text }], details: {} };
    },
  });
  pi.on("tool_call", async (ev, ctx) => {
    const rawInput = (ev.input ?? {}) as Record<string, unknown>;
    const target = checkedTarget(ctx.cwd, ev.toolName, rawInput, load);
    if (!target) return;
    const pat = `from ['"][^'"]*/${escRe(target.file.replace(/^.*\//, "").replace(CHECKED_FILE, ""))}(\\.[cm]?[jt]sx?)?['"]`;
    const importers = gitLines(target.repo, ["grep", "-l", "-E", "-e", pat, "--", ...TS_GLOBS])
      .filter((file) => file !== target.file)
      .slice(0, MAX_IMPORTERS);
    const profile = lspProfileFor(target.repo, load);
    if (isTypeScriptProfile(profile)) {
      const proposed = proposedFileContent(join(target.repo, target.file), ev.toolName, rawInput);
      if (proposed === undefined) return;
      const fresh = await speculativeTsCheck(target.repo, profile, target.file, proposed, importers);
      if (!fresh.length) return;
      const report = diagnosticReport(target.file, importers.length, fresh, [], "TypeScript");
      return { block: true, reason: `Blocked ${ev.toolName} to ${target.file} — ${report}` };
    }
    const files = [target.file, ...importers];
    const errors = await diagOf(target.repo, files);
    if (errors)
      before.set(ev.toolCallId, { repo: target.repo, files: files.filter((file) => errors.has(file)), errors });
  });
  pi.on("tool_result", async (ev, ctx) => {
    if (ev.toolName === "bash" && !ev.isError && !ev.parentToolCallId && ctx?.cwd) {
      const cmd = String((ev.input as { command?: unknown })?.command ?? "").trim();
      const m = /^(?:rg|grep)\s+(?:-[A-Za-z0-9]+\s+)*["']?([A-Za-z_$][A-Za-z0-9_$]{2,})["']?(?:\s|$)/.exec(cmd);
      const repo = m ? worktreeRootOf(ctx.cwd) : undefined;
      if (m && repo && lspProfileFor(repo, load).enabled && /[A-Z_]/.test(m[1])) {
        const note = `\n[LSP hint: for symbol '${m[1]}', prefer lsp({ action: "refs"|"def"|"callers", name: "${m[1]}" }) over rg/grep.]`;
        return { content: [...ev.content, { type: "text", text: note }] };
      }
      return;
    }
    const [was] = [before.get(ev.toolCallId), before.delete(ev.toolCallId)];
    const after = !was || ev.isError ? undefined : await diagOf(was.repo, was.files);
    if (!was || !after) return;
    const checked = was.files.filter((file) => after.has(file));
    const toLoc = (file: string) => (diagnostic: LspDiagnostic) => ({ file, diagnostic });
    const fresh = checked.flatMap((file) =>
      newDiagnostics(was.errors.get(file) ?? [], after.get(file) ?? []).map(toLoc(file)),
    );
    const rem = checked.flatMap((file) => (after.get(file) ?? []).map(toLoc(file)));
    const text = diagnosticReport(checked[0], checked.length - 1, fresh, rem, "LSP");
    return { content: [...ev.content, { type: "text", text }] };
  });
  pi.on("session_shutdown", async () => {
    await Promise.all([...apis.values()].map(stopApi));
    await Promise.all([...servers.values()].map(stopServer));
    (apis.clear(), servers.clear(), before.clear());
  });
}

function proposedFileContent(absPath: string, toolName: string, input: Record<string, unknown>): string | undefined {
  if (toolName === "write") return typeof input.content === "string" ? input.content : undefined;
  if (toolName !== "edit" || !existsSync(absPath)) return undefined;
  const edits = Array.isArray(input.edits)
    ? input.edits
    : typeof input.oldText === "string" && typeof input.newText === "string"
      ? [{ oldText: input.oldText, newText: input.newText }]
      : [];
  if (!edits.length) return undefined;
  let text = readFileSync(absPath, "utf8");
  for (const entry of edits) {
    if (!entry || typeof entry.oldText !== "string" || typeof entry.newText !== "string") return undefined;
    const index = text.indexOf(entry.oldText);
    if (index < 0) return undefined;
    text = text.slice(0, index) + entry.newText + text.slice(index + entry.oldText.length);
  }
  return text;
}

async function collectSnapshotDiagnostics(
  repo: string,
  api: API<true>,
  snapshot: Snapshot,
  absFiles: string[],
): Promise<Map<string, LspDiagnostic[]>> {
  const byProject = new Map<string, { project: Project; files: string[] }>();
  for (const abs of absFiles) {
    const project = await snapshot.getDefaultProjectForFile(abs);
    if (!project) continue;
    const group = byProject.get(project.id) ?? { project, files: [] };
    group.files.push(abs);
    byProject.set(project.id, group);
  }
  const errors = new Map<string, LspDiagnostic[]>();
  for (const { project, files } of byProject.values()) {
    let syntacticPromise: ReturnType<Project["program"]["getSyntacticDiagnostics"]>;
    let semanticPromise: ReturnType<Project["program"]["getSemanticDiagnostics"]>;
    {
      using _batch = api.batchContext();
      syntacticPromise = project.program.getSyntacticDiagnostics(files);
      semanticPromise = project.program.getSemanticDiagnostics(files);
    }
    const [syntactic, semantic] = await Promise.all([syntacticPromise, semanticPromise]);
    for (const diag of [...syntactic, ...semantic]) {
      if (diag.category !== DiagnosticCategory.Error || !diag.fileName) continue;
      const rel = relative(repo, diag.fileName);
      const list = errors.get(rel) ?? [];
      list.push({
        range: { start: { line: diag.startPosition?.line ?? 0, character: diag.startPosition?.character ?? 0 } },
        code: diag.code,
        severity: 1,
        message: diag.text,
      });
      errors.set(rel, list);
    }
  }
  return errors;
}
