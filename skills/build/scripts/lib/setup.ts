import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse, quote } from "shell-quote";
export const DEFAULT_TS_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SHELL_META = /[|&;<>()`$]/;
const RESERVED = new Set(["rules", "oracleMaxRulings"]);
const ALIAS_STR =
  "reviewer-neon:reviewerHeavy builderFast:builder-fast builder:build planner:plan researcher:research proto:prototype classifier:classify oracle:autoReplan";
const ALIASES: Record<string, string> = Object.fromEntries(ALIAS_STR.split(" ").map((p) => p.split(":")));
type S = string;
type Dict = Record<S, any>;
type Env = Record<S, S | undefined>;
type Limits = {
  compactAtTokens?: number;
  compactPromptMaxBytes?: number;
  toolOutputMaxBytes?: number;
  reviewerMaxTurns?: number;
  workerMaxTurns?: number;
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
export function readJsonOptional(path: S): Dict | null {
  try {
    const p = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
    return isObj(p) ? p : null;
  } catch {
    return null;
  }
}
const arr = (): S[] => [];
function defaultSetup() {
  const a = { source: "defaults" as "defaults" | "config", ecosystem: "unknown", worktree: { link: ["node_modules"] } };
  const b = { env: { pathPrepend: ["node_modules/.bin"], node: true }, sourceRoots: ["src/"], docsRoots: arr() };
  const c = { codingBar: arr(), test: { roots: arr(), projects: arr(), extraArgs: arr() }, lintExtensions: arr() };
  const lsp: false | LspConfig = { enabled: true, extensions: [...DEFAULT_TS_EXTENSIONS], languageIds: {} };
  const d = { typecheckExtensions: arr(), checks: {} as Dict, lsp, limits: {} as Limits };
  const e = { models: { thinking: {} } as { thinking: Record<S, S>; [role: S]: any } };
  const f = { agents: { rules: arr() } as { rules: S[]; oracleMaxRulings?: number; [role: S]: any } };
  const g = { skills: { coding: arr(), review: ".pi/skills/review/SKILL.md" } };
  return Object.assign(a, b, c, d, e, f, g);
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
export function loadRepoSetup(repoRoot = process.cwd()): RepoSetup {
  const [root, d] = [resolve(repoRoot), defaultSetup()];
  const base = readJsonOptional(join(root, ".pi/setup.json"));
  const local = readJsonOptional(resolveLocalSetupPath(root));
  if (!base && !local) return d;
  const raw = { ...base, ...local };
  const sub = (k: S) => ({ ...obj(base?.[k]), ...obj(local?.[k]) });
  const [wt, env, test, rawLim, skills, checks] = "worktree env test limits skills checks".split(" ").map(sub);
  if (checks.typecheck !== undefined) checks.typecheck = strs(checks.typecheck);
  Object.assign(d, { source: "config", ecosystem: str(raw.ecosystem) ?? d.ecosystem, checks });
  d.worktree.link = ps(wt.link, d.worktree.link);
  const node = env.node !== undefined ? Boolean(env.node) : d.env.node;
  d.env = { pathPrepend: ps(env.pathPrepend, d.env.pathPrepend), node };
  if (raw.sourceRoots !== undefined) d.sourceRoots = strs(raw.sourceRoots, ["."]);
  for (const k of ["docsRoots", "codingBar", "lintExtensions", "typecheckExtensions"] as const) d[k] = ps(raw[k], d[k]);
  for (const k of ["roots", "projects", "extraArgs"] as const) d.test[k] = ps(test[k], d.test[k]);
  for (const k of [
    "compactAtTokens",
    "compactPromptMaxBytes",
    "toolOutputMaxBytes",
    "reviewerMaxTurns",
    "workerMaxTurns",
  ] as const) {
    const v = posNum(rawLim[k]);
    if (v !== undefined) d.limits[k] = v;
  }
  const [bL, lL, locLsp] = [obj(base?.lsp), obj(local?.lsp), local?.lsp];
  const off = (locLsp ?? base?.lsp) === false || lL.enabled === false || (locLsp === undefined && bL.enabled === false);
  const cmd = lL.command !== undefined ? strs(lL.command) : bL.command !== undefined ? strs(bL.command) : undefined;
  const extensions = ps(lL.extensions ?? bL.extensions, (d.lsp as LspConfig).extensions);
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
  d.skills = { coding: ps(skills.coding, d.skills.coding), review: str(skills.review) ?? d.skills.review };
  return d;
}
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
export function resolveAgentConfig(setup: RepoSetup | undefined, role: S) {
  const [models, agents] = [setup?.models ?? { thinking: {} }, setup?.agents ?? { rules: [] }];
  const aliases = ALIASES[role] ? [role, ALIASES[role]] : [role];
  const entry = (aliases.map((k) => agents[k]).find(isObj) ?? {}) as AgentRoleConfig;
  const model = entry.model ?? aliases.map((k) => models[k]).find(Boolean);
  const thinking = entry.thinking ?? aliases.map((k) => models.thinking?.[k]).find(Boolean);
  const rules = [...(agents.rules ?? []), ...(entry.rules ?? [])];
  return { ...(model && { model }), ...(thinking && { thinking }), rules };
}
export const matchesExtensions = (filePath: S, exts?: readonly S[]): boolean =>
  !exts?.length || exts.some((e) => String(filePath).toLowerCase().endsWith(e.toLowerCase()));
type Tpl = S | S[] | undefined;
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
