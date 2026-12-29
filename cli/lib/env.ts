import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { coerce, rcompare, type SemVer } from "semver";
import { globSync } from "tinyglobby";
import { readJsonOptional } from "./fs.ts";
import { discoverRepoCodingSkills, loadRepoSetup, type RepoSetup } from "./setup.ts";

export { discoverRepoCodingSkills };

type Env = Record<string, string | undefined>;
const DEFAULT_BAR = ["code.md", "principles.md", "AGENTS.md", "prd.md", "trd.md", "glossary.md"];
const OUTPUTTY_BIN = join(dirname(fileURLToPath(import.meta.url)), "../../bin");

/**
 * Extracts Vitest project names from repository `vitest.config.*` files.
 *
 * @example
 * const projects = discoverVitestProjects(process.cwd());
 */
export function discoverVitestProjects(root: string): string[] {
  const out = new Set<string>();
  for (const cfg of ["vitest.config.ts", "vitest.config.mts", "vitest.config.js"]) {
    const p = join(root, cfg);
    if (existsSync(p)) for (const m of readFileSync(p, "utf8").matchAll(/\bname:\s*["']([^"']+)["']/g)) out.add(m[1]);
  }
  return [...out];
}

/**
 * Discovers top-level entries inside `__tests__/`, `tests/`, and `test/` using `tinyglobby`.
 *
 * @example
 * const dirs = discoverDefaultTestDirs(process.cwd());
 */
export function discoverDefaultTestDirs(root: string): string[] {
  const dirs: string[] = [];
  for (const d of ["__tests__", "tests", "test"]) {
    if (!existsSync(join(root, d))) continue;
    const ents = globSync(`${d}/*`, { cwd: root, onlyFiles: false, expandDirectories: false }).sort((left, right) =>
      left.localeCompare(right),
    );
    dirs.push(...ents);
  }
  return dirs;
}

/**
 * Reads the required Node major version from `.nvmrc` or `package.json` `engines.node`.
 *
 * @example
 * const req = requiredNodeMajor(process.cwd());
 */
export function requiredNodeMajor(repoRoot: string): { major: number; exactPrefix: string | null } | null {
  const nvmrc = join(repoRoot, ".nvmrc");
  if (existsSync(nvmrc)) {
    const raw = readFileSync(nvmrc, "utf8").trim();
    const p = coerce(raw);
    if (p) return { major: p.major, exactPrefix: raw.replace(/^v/, "") };
  }
  const p = coerce(String(readJsonOptional(join(repoRoot, "package.json"))?.engines?.node ?? ""));
  return p ? { major: p.major, exactPrefix: null } : null;
}

/**
 * Resolves the matching Node binary directory from nvm or mise installs for `repoRoot`.
 *
 * @example
 * const bin = resolveNodeBin(process.cwd());
 */
export function resolveNodeBin(repoRoot: string, home = homedir()): string | null {
  const req = requiredNodeMajor(resolve(repoRoot));
  if (!req) return null;
  const bins: Array<{ name: string; sv: SemVer; bin: string }> = [];
  for (const base of [join(home, ".nvm/versions/node"), join(home, ".local/share/mise/installs/node")]) {
    if (!existsSync(base)) continue;
    for (const n of readdirSync(base)) {
      const [sv, bin] = [coerce(n), join(base, n, "bin")];
      if (sv && existsSync(join(bin, "node"))) bins.push({ name: n.replace(/^v/, ""), sv, bin });
    }
  }
  bins.sort((left, right) => rcompare(left.sv, right.sv));
  const pre = req.exactPrefix;
  const exact = pre && bins.find((e) => e.name === pre || e.name.startsWith(`${pre}.`));
  return (exact || bins.find((e) => e.sv.major >= req.major))?.bin ?? null;
}

/**
 * Resolves `nodeBin` and `runtimeBin` PATH prefix for a repository setup.
 *
 * @example
 * const bins = resolveRuntimeBins(process.cwd(), loadRepoSetup());
 */
export function resolveRuntimeBins(root: string, cfg: RepoSetup) {
  const nodeBin = cfg.env.node === false ? null : resolveNodeBin(root);
  const pre = cfg.env.pathPrepend.map((d) => join(root, d)).filter((d) => existsSync(d));
  const dirs = [...new Set([...pre, ...(nodeBin ? [nodeBin] : [])])];
  return { nodeBin, runtimeBin: dirs.length ? dirs.join(":") : null };
}

/**
 * True when `<root>/node_modules` is a symlink, e.g. a worktree sharing the main checkout's install.
 *
 * @example
 * if (hasSymlinkedNodeModules(worktreeRoot)) console.log("shared");
 */
export function hasSymlinkedNodeModules(root: string): boolean {
  try {
    return lstatSync(join(resolve(root), "node_modules")).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Child env for repo commands: repo bins on PATH, `CI=true`, and pnpm's `verifyDepsBeforeRun` off. That check
 * reinstalls before a script whenever it distrusts `node_modules` (always for a worktree's symlinked one):
 * without a TTY it fails, and under `CI` it purges the shared install through the symlink.
 *
 * @example
 * const env = buildChildEnv(process.cwd());
 */
export function buildChildEnv(dir: string, base: Env = process.env, home = homedir(), cfg = loadRepoSetup(dir)): Env {
  const root = resolve(dir);
  const rawPre = cfg?.env?.pathPrepend ?? ["node_modules/.bin"];
  const pre = rawPre.map((d) => resolve(root, d)).filter((d) => existsSync(d));
  const nodeBin = cfg?.env?.node === false ? null : resolveNodeBin(root, home);
  const s = "/node_modules/corepack/shims";
  const pDirs = [join(home, ".local/share/pnpm"), `/usr/lib${s}`, `/usr/local/lib${s}`];
  const pnpm = nodeBin && existsSync(join(nodeBin, "pnpm")) ? null : pDirs.find((d) => existsSync(join(d, "pnpm")));
  const outputtyBin = existsSync(join(OUTPUTTY_BIN, "outputty")) ? OUTPUTTY_BIN : null;
  const prefix = [
    ...pre,
    ...(nodeBin ? [nodeBin] : []),
    ...(pnpm ? [pnpm] : []),
    ...(outputtyBin ? [outputtyBin] : []),
  ];
  const rest = String(base.PATH || "").split(":");
  return {
    ...base,
    CI: base.CI ?? "true",
    pnpm_config_verify_deps_before_run: base.pnpm_config_verify_deps_before_run ?? "false",
    PATH: [...prefix, ...rest.filter((d) => d && !prefix.includes(d))].join(":"),
  };
}

/**
 * Appends `entry` to a worktree's `.git/info/exclude` if not already present.
 *
 * @example
 * excludeWorktreePath(worktreeDir, "node_modules");
 */
export function excludeWorktreePath(wtRoot: string, entry: string): void {
  const o = { cwd: wtRoot, encoding: "utf8" as const };
  const p = resolve(wtRoot, execFileSync("git", ["rev-parse", "--git-path", "info/exclude"], o).trim());
  mkdirSync(dirname(p), { recursive: true });
  const cur = existsSync(p) ? readFileSync(p, "utf8") : "";
  const nl = cur && !cur.endsWith("\n") ? "\n" : "";
  if (!cur.split("\n").some((l) => l.trim() === entry)) appendFileSync(p, `${nl}${entry}\n`);
}

/**
 * Returns existing coding-bar spec files in `root`.
 *
 * @example
 * const bar = detectCodingBar(process.cwd());
 */
export const detectCodingBar = (root: string, cfg = loadRepoSetup(root)): string[] =>
  (cfg?.codingBar?.length ? cfg.codingBar : DEFAULT_BAR).filter((f) => existsSync(join(resolve(root), f)));

/**
 * Discovers Vitest projects and test directories for a repository.
 *
 * @example
 * const layout = discoverTestLayout(process.cwd());
 */
export function discoverTestLayout(repoRoot: string, cfg = loadRepoSetup(repoRoot)) {
  const root = resolve(repoRoot);
  return {
    projects: [...new Set([...(cfg?.test?.projects ?? []), ...discoverVitestProjects(root)])],
    dirs: cfg?.source === "config" && cfg?.test?.roots?.length ? cfg.test.roots : discoverDefaultTestDirs(root),
  };
}
