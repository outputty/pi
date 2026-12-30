import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import picomatch from "picomatch";
import { parse, quote } from "shell-quote";
import { globSync } from "tinyglobby";
import { readJsonOptional } from "./fs.ts";

export { readJsonOptional };

export const DEFAULT_TS_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SHELL_META = /[|&;<>()`$]/;
const RESERVED = new Set(["rules", "oracleMaxRulings"]);
const ALIAS_STR =
  "reviewer-neon:reviewerHeavy builderFast:builder-fast builder:build planner:plan researcher:research scout:researcher proto:prototype classifier:classify oracle:autoReplan";
const ALIASES: Record<string, string> = Object.fromEntries(ALIAS_STR.split(" ").map((p) => p.split(":")));
type S = string;
type Dict = Record<S, any>;
type Env = Record<S, S | undefined>;
type Limits = { compactAtTokens?: number; compactPromptMaxBytes?: number; toolOutputMaxBytes?: number };
export type ComplexityThresholds = {
  hotspot: { cyclomatic: number; cognitive: number; nesting: number; loc: number };
  delta: { cyclomaticDelta: number; cognitiveDelta: number; nestingDelta: number; locDelta: number };
};
export const DEFAULT_COMPLEXITY_THRESHOLDS: ComplexityThresholds = {
  hotspot: { cyclomatic: 15, cognitive: 20, nesting: 4, loc: 80 },
  delta: { cyclomaticDelta: 5, cognitiveDelta: 8, nestingDelta: 2, locDelta: 30 },
};
export type AgentRoleConfig = { model?: S; thinking?: S; rules?: S[] };
export type LspConfig = { enabled: boolean; command?: S[]; extensions: S[]; languageIds: Record<S, S> };
export type RepoConfigPort = { load(cwd?: S): RepoSetup; invalidate(cwd?: S): void };
const isObj = (v: unknown): v is Dict => Boolean(v && typeof v === "object" && !Array.isArray(v));
const obj = (v: unknown): Dict => (isObj(v) ? v : {});
const str = (v: unknown): S | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const posNum = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
const nonNegInt = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);
const strs = (v: unknown, fb: S[] = []): S[] =>
  Array.isArray(v) ? v.filter((x): x is S => Boolean(str(x))) : str(v) ? [str(v)!] : fb;
const ps = (v: unknown, fb: S[]) => (v !== undefined ? strs(v) : fb);
const arr = (): S[] => [];
const withLintCmd = (cmd: S) => ({ lint: `${cmd} {files}`, lintOne: `${cmd} {file}` });
const LOCK_HINTS: ReadonlyArray<[S, S]> = [
  ["pnpm-lock.yaml", "corepack pnpm install --prefer-offline (drop --frozen-lockfile if ERR_PNPM_OUTDATED_LOCKFILE)"],
  ["package-lock.json", "npm ci --prefer-offline"],
  ["yarn.lock", "yarn install --frozen-lockfile"],
];

/**
 * Discovers non-review skill markdown files under `.pi/skills/` in `root`.
 *
 * @example
 * const codingSkills = discoverRepoCodingSkills(process.cwd());
 */
export function discoverRepoCodingSkills(root: S): S[] {
  try {
    return globSync(".pi/skills/*/SKILL.md", {
      cwd: root,
      dot: true,
      onlyFiles: true,
    })
      .filter((p) => !/\.pi\/skills\/review(?:-[^/]+)?\/SKILL\.md$/.test(p))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Detects default ecosystem, checks, and LSP settings for a repository root.
 *
 * @example
 * const defaults = detectRepoDefaults(process.cwd());
 */
export function detectRepoDefaults(repoRoot: S): Dict {
  const root = resolve(repoRoot);
  const has = (...names: S[]) => names.some((n) => existsSync(join(root, n)));
  const coding = discoverRepoCodingSkills(root);
  const base: Dict = {
    source: "defaults" as "defaults" | "config",
    ecosystem: "unknown",
    worktree: { link: arr() },
    env: { pathPrepend: arr(), node: false },
    sourceRoots: has("src") ? ["src/"] : ["."],
    docsRoots: arr(),
    codingBar: arr(),
    test: { roots: arr(), projects: arr(), extraArgs: arr() },
    lintExtensions: arr(),
    typecheckExtensions: arr(),
    checks: {} as Dict,
    lsp: false as false | LspConfig,
    limits: {} as Limits,
    models: { thinking: {} } as { thinking: Record<S, S>; [role: S]: any },
    agents: { rules: arr() } as { rules: S[]; oracleMaxRulings?: number; [role: S]: any },
    skills: { coding },
  };
  if (has("package.json", ".nvmrc", "tsconfig.json", "tsconfig.test.json", "node_modules")) {
    const hasBin = (t: S) => has(`node_modules/.bin/${t}`);
    const tsconfigs = ["tsconfig.json", "tsconfig.test.json"].filter((n) => has(n));
    const pkgTest = String(readJsonOptional(join(root, "package.json"))?.scripts?.test ?? "");
    const checks: Dict = {};
    if (hasBin("prettier")) checks.format = "prettier --write --ignore-unknown {files}";
    if (hasBin("oxlint"))
      Object.assign(checks, withLintCmd("oxlint --report-unused-disable-directives-severity=error"));
    else if (hasBin("eslint")) Object.assign(checks, withLintCmd("eslint"));
    const tc = hasBin("tsrs") ? "tsrs" : hasBin("tsc") ? "tsc" : "";
    if (tc) checks.typecheck = (tsconfigs.length ? tsconfigs : ["tsconfig.json"]).map((c) => `${tc} --noEmit -p ${c}`);
    if (hasBin("vitest")) {
      checks.testTargeted = "vitest run --reporter=dot {tests}";
      checks.testRelated = "vitest related {changedFiles} --run --reporter=dot";
    } else if (hasBin("jest")) checks.testTargeted = "jest {tests}";
    else if (pkgTest.includes("node --test")) checks.testTargeted = "node --test {tests}";
    const hint = LOCK_HINTS.find(([f]) => has(f))?.[1];
    if (hint) checks.bootstrapHint = hint;
    return Object.assign(base, {
      ecosystem: tsconfigs.length ? "typescript" : "javascript",
      worktree: { link: ["node_modules"] },
      env: { pathPrepend: ["node_modules/.bin"], node: true },
      lintExtensions: [...DEFAULT_TS_EXTENSIONS],
      typecheckExtensions: [...DEFAULT_TS_EXTENSIONS.slice(0, 4)],
      checks,
      lsp: { enabled: true, extensions: [...DEFAULT_TS_EXTENSIONS], languageIds: {} } as LspConfig,
    });
  }
  if (has("pyproject.toml", "pytest.ini", "setup.py", "requirements.txt")) {
    const hasBin = (t: S) => [".venv/bin", "venv/bin"].some((d) => existsSync(join(root, d, t)));
    const checks: Dict = {
      ...(hasBin("ruff") && { format: "ruff format {files}", ...withLintCmd("ruff check") }),
      ...(hasBin("pyright") ? { typecheck: ["pyright"] } : hasBin("mypy") ? { typecheck: ["mypy ."] } : {}),
      ...(hasBin("pytest") && { testTargeted: "pytest -q {tests}", testRelated: "pytest -q" }),
    };
    return Object.assign(base, {
      ecosystem: "python",
      worktree: { link: [".venv", "venv"].filter((d) => has(d)) },
      env: { pathPrepend: [".venv/bin", "venv/bin"], node: false },
      lintExtensions: [".py", ".pyi"],
      typecheckExtensions: [".py", ".pyi"],
      checks,
    });
  }
  if (has("go.mod")) {
    return Object.assign(base, {
      ecosystem: "go",
      sourceRoots: ["."],
      lintExtensions: [".go"],
      typecheckExtensions: [".go"],
      checks: {
        format: "gofmt -w {files}",
        lint: "go vet ./...",
        testTargeted: "go test {tests}",
        testRelated: "go test ./...",
      },
    });
  }
  if (has("Cargo.toml")) {
    return Object.assign(base, {
      ecosystem: "rust",
      worktree: { link: ["target"] },
      lintExtensions: [".rs"],
      typecheckExtensions: [".rs"],
      checks: {
        format: "rustfmt {files}",
        lint: "cargo clippy --all-targets",
        typecheck: ["cargo check --all-targets"],
        testTargeted: "cargo test {tests}",
        testRelated: "cargo test",
      },
    });
  }
  return Object.assign(base, {
    worktree: { link: ["node_modules"] },
    env: { pathPrepend: ["node_modules/.bin"], node: true },
    lsp: { enabled: true, extensions: [...DEFAULT_TS_EXTENSIONS], languageIds: {} } as LspConfig,
  });
}

/** Builds baseline repository setup defaults before merging `.pi/setup.json` overrides. */
function defaultSetup(repoRoot?: S) {
  const a = { source: "defaults" as "defaults" | "config", ecosystem: "unknown", worktree: { link: ["node_modules"] } };
  const b = { env: { pathPrepend: ["node_modules/.bin"], node: true }, sourceRoots: ["src/"], docsRoots: arr() };
  const c = { codingBar: arr(), test: { roots: arr(), projects: arr(), extraArgs: arr() }, lintExtensions: arr() };
  const lsp: false | LspConfig = { enabled: true, extensions: [...DEFAULT_TS_EXTENSIONS], languageIds: {} };
  const d = { typecheckExtensions: arr(), checks: {} as Dict, lsp, limits: {} as Limits };
  const e = { models: { thinking: {} } as { thinking: Record<S, S>; [role: S]: any } };
  const f = { agents: { rules: arr() } as { rules: S[]; oracleMaxRulings?: number; [role: S]: any } };
  const g = {
    skills: { coding: arr() },
    complexity: {
      hotspot: { ...DEFAULT_COMPLEXITY_THRESHOLDS.hotspot },
      delta: { ...DEFAULT_COMPLEXITY_THRESHOLDS.delta },
    } as ComplexityThresholds,
  };
  const fallback = Object.assign(a, b, c, d, e, f, g);
  return repoRoot ? (Object.assign(fallback, detectRepoDefaults(repoRoot)) as typeof fallback) : fallback;
}

export type RepoSetup = ReturnType<typeof defaultSetup>;

function mergeMap<T>(base: Dict, local: Dict, fn: (k: S, b: any, l: any) => T | undefined): Record<S, T> {
  const out: Record<S, T> = {};
  for (const k of new Set([...Object.keys(base), ...Object.keys(local)])) {
    const v = fn(k, base[k], local[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function resolveLocalSetupPath(root: S): S {
  const direct = join(root, ".pi/setup.local.json");
  if (existsSync(direct)) return direct;
  try {
    const dotGit = join(root, ".git");
    if (!existsSync(dotGit) || statSync(dotGit).isDirectory()) return direct;
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
    if (!m) return direct;
    const gitDir = resolve(root, m[1].trim());
    const cf = join(gitDir, "commondir");
    const common = existsSync(cf) ? resolve(gitDir, readFileSync(cf, "utf8").trim()) : gitDir;
    const shared = join(dirname(common), ".pi/setup.local.json");
    return existsSync(shared) ? shared : direct;
  } catch {
    return direct;
  }
}

/** Merges `.pi/setup.json` and `.pi/setup.local.json` complexity overrides over defaults. */
function applyComplexityConfig(
  setup: RepoSetup,
  base: Dict | null | undefined,
  local: Dict | null | undefined,
): RepoSetup {
  const [bC, lC] = [obj(base?.complexity), obj(local?.complexity)];
  const mergeThresholds = <T extends Record<S, number>>(def: T, subKey: S): T => {
    const out = { ...def };
    const [bSub, lSub] = [obj(bC[subKey]), obj(lC[subKey])];
    for (const k of Object.keys(def) as Array<keyof T & S>) {
      const val = posNum(lSub[k] ?? lC[k] ?? bSub[k] ?? bC[k]);
      if (val !== undefined) out[k] = val as T[typeof k];
    }
    return out;
  };
  setup.complexity = {
    hotspot: mergeThresholds(DEFAULT_COMPLEXITY_THRESHOLDS.hotspot, "hotspot"),
    delta: mergeThresholds(DEFAULT_COMPLEXITY_THRESHOLDS.delta, "delta"),
  };
  return setup;
}

/**
 * Loads `.pi/setup.json` and `.pi/setup.local.json` merged over detected repository defaults.
 *
 * @example
 * const setup = loadRepoSetup(process.cwd());
 */
export function loadRepoSetup(repoRoot = process.cwd()): RepoSetup {
  const root = resolve(repoRoot);
  const d = defaultSetup(root);
  const base = readJsonOptional(join(root, ".pi/setup.json"));
  const local = readJsonOptional(resolveLocalSetupPath(root));
  if (!base && !local) return d;
  const raw = { ...base, ...local };
  const sub = (k: S) => ({ ...obj(base?.[k]), ...obj(local?.[k]) });
  const [wt, env, test, rawLim, skills] = "worktree env test limits skills".split(" ").map(sub);
  const hasExplicitChecks = base?.checks !== undefined || local?.checks !== undefined;
  const checks = hasExplicitChecks ? sub("checks") : { ...d.checks };
  if (checks.typecheck !== undefined) checks.typecheck = strs(checks.typecheck);
  Object.assign(d, { source: "config", ecosystem: str(raw.ecosystem) ?? d.ecosystem, checks });
  d.worktree.link = ps(wt.link, d.worktree.link);
  const node = env.node !== undefined ? Boolean(env.node) : d.env.node;
  d.env = { pathPrepend: ps(env.pathPrepend, d.env.pathPrepend), node };
  if (raw.sourceRoots !== undefined) d.sourceRoots = strs(raw.sourceRoots, ["."]);
  for (const k of ["docsRoots", "codingBar", "lintExtensions", "typecheckExtensions"] as const) d[k] = ps(raw[k], d[k]);
  for (const k of ["roots", "projects", "extraArgs"] as const) d.test[k] = ps(test[k], d.test[k]);
  for (const k of ["compactAtTokens", "compactPromptMaxBytes", "toolOutputMaxBytes"] as const) {
    const v = posNum(rawLim[k]);
    if (v !== undefined) d.limits[k] = v;
  }
  const [bL, lL, locLsp] = [obj(base?.lsp), obj(local?.lsp), local?.lsp];
  const explicitLsp = base?.lsp !== undefined || locLsp !== undefined;
  const off =
    (locLsp ?? base?.lsp) === false ||
    lL.enabled === false ||
    (locLsp === undefined && bL.enabled === false) ||
    (!explicitLsp && d.lsp === false);
  const cmd = lL.command !== undefined ? strs(lL.command) : bL.command !== undefined ? strs(bL.command) : undefined;
  const defExts = d.lsp ? d.lsp.extensions : [...DEFAULT_TS_EXTENSIONS];
  const extensions = ps(lL.extensions ?? bL.extensions, defExts);
  const languageIds = { ...obj(bL.languageIds), ...obj(lL.languageIds) };
  d.lsp = off ? false : { enabled: true, ...(cmd?.length && { command: cmd }), extensions, languageIds };
  const [bM, lM, bA, lA] = [obj(base?.models), obj(local?.models), obj(base?.agents), obj(local?.agents)];
  const thinking = mergeMap(obj(bM.thinking), obj(lM.thinking), (_k, b, l) => str(l ?? b));
  d.models = { thinking, ...mergeMap(bM, lM, (k, b, l) => (k === "thinking" ? undefined : str(l ?? b))) };
  const maxR = nonNegInt(lA.oracleMaxRulings ?? bA.oracleMaxRulings);
  const roles = mergeMap(bA, lA, (k, bv, lv) => {
    if (RESERVED.has(k)) return undefined;
    const [b, l] = [obj(bv), obj(lv)];
    const [model, th, rules] = [str(l.model ?? b.model), str(l.thinking ?? b.thinking), strs(l.rules ?? b.rules)];
    return { ...(model && { model }), ...(th && { thinking: th }), ...(rules.length && { rules }) };
  });
  d.agents = { rules: strs(lA.rules ?? bA.rules), ...(maxR !== undefined && { oracleMaxRulings: maxR }), ...roles };
  d.skills = { coding: ps(skills.coding, d.skills.coding) };
  return applyComplexityConfig(d, base, local);
}

/**
 * Creates a file-stat-cached port for loading repository setup configuration.
 *
 * @example
 * const config = createRepoConfigPort();
 * const setup = config.load(process.cwd());
 */
export function createRepoConfigPort(): RepoConfigPort {
  const cache = new Map<S, { sig: S; value: RepoSetup }>();
  const sigOf = (p: S) => {
    try {
      const s = statSync(p);
      return `${s.mtimeMs}:${s.size}`;
    } catch {
      return "-";
    }
  };
  return {
    load(cwd = process.cwd()) {
      const root = resolve(cwd);
      const sig = `${sigOf(join(root, ".pi/setup.json"))}|${sigOf(resolveLocalSetupPath(root))}`;
      const hit = cache.get(root);
      if (hit?.sig === sig) return hit.value;
      const value = loadRepoSetup(root);
      cache.set(root, { sig, value });
      return value;
    },
    invalidate: (cwd) => (cwd === undefined ? cache.clear() : void cache.delete(resolve(cwd))),
  };
}

/**
 * Resolves model, thinking level, and rules for an agent role from repository setup.
 *
 * @example
 * const cfg = resolveAgentConfig(loadRepoSetup(), "reviewer");
 */
export function resolveAgentConfig(setup: RepoSetup | undefined, role: S) {
  const [models, agents] = [setup?.models ?? { thinking: {} }, setup?.agents ?? { rules: [] }];
  const aliases = ALIASES[role] ? [role, ALIASES[role]] : [role];
  const entry = (aliases.map((k) => agents[k]).find(isObj) ?? {}) as AgentRoleConfig;
  const model = entry.model ?? aliases.map((k) => models[k]).find(Boolean);
  const thinking = entry.thinking ?? aliases.map((k) => models.thinking?.[k]).find(Boolean);
  const rules = [...(agents.rules ?? []), ...(entry.rules ?? [])];
  return { ...(model && { model }), ...(thinking && { thinking }), rules };
}

/**
 * Matches a file path against extension suffixes or glob patterns using `picomatch`.
 *
 * @example
 * matchesExtensions("src/app.ts", [".ts", ".tsx"]);
 */
export function matchesExtensions(filePath: S, exts?: readonly S[]): boolean {
  if (!exts?.length) return true;
  const patterns = exts.map((ext) => (ext.includes("*") ? ext : `**/*${ext.startsWith(".") ? ext : `.${ext}`}`));
  return picomatch.isMatch(filePath, patterns, { nocase: true, dot: true });
}

type Tpl = S | S[] | undefined;

/**
 * Renders and executes a configured command template with placeholder substitution.
 *
 * @example
 * runCommandTemplate("prettier --check {files}", { files: ["src/index.ts"] }, process.cwd());
 */
export function runCommandTemplate(tpl: Tpl, vars: Dict = {}, cwd = "", env: Env = process.env, ex: Dict = {}) {
  const empty = { ran: false, missing: false, ok: true, output: "", command: "" };
  if (!tpl) return empty;
  const cwd0 = cwd || process.cwd();
  const opts = { cwd: cwd0, env, encoding: "utf8" as const, ...(ex.timeout && { timeout: ex.timeout }) };
  const exec = (cmd: S, args: S[], command: S) => {
    const r = spawnSync(cmd, args, opts);
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
      return { ran: false, missing: true, ok: false, output: `Command not found: ${cmd}`, command };
    const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
    return { ran: true, missing: false, ok: r.status === 0, output, command };
  };
  const sub = (s: S, q: boolean) =>
    s.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, k: S) => {
      const v = vars[k];
      if (q) return Array.isArray(v) ? quote(v.map(String)) : v != null ? quote([String(v)]) : "";
      return Array.isArray(v) ? v.join(" ") : String(v ?? "");
    });
  if (typeof tpl === "string" && SHELL_META.test(tpl)) {
    const rendered = sub(tpl, true).trim();
    return rendered ? exec("sh", ["-c", rendered], rendered) : empty;
  }
  const parseTok = (t: any) => (typeof t === "string" ? [t] : "op" in t && t.op === "glob" ? [t.pattern] : []);
  const tokens = Array.isArray(tpl) ? tpl.map(String) : parse(String(tpl)).flatMap(parseTok);
  const argv = tokens.flatMap((tok) => {
    const m = /^\{([a-zA-Z0-9_]+)\}$/.exec(tok);
    if (!m) return [sub(tok, false)];
    const v = vars[m[1]];
    return Array.isArray(v) ? v.map(String) : v != null && String(v).length > 0 ? [String(v)] : [];
  });
  return argv.length ? exec(argv[0], argv.slice(1), argv.join(" ")) : empty;
}
