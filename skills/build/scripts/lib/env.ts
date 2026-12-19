/** Resolves repo runtime/bin PATH, git worktree excludes, coding-bar files, and test paths in one pass. */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { discoverDefaultTestDirs, discoverVitestProjects, loadRepoSetup, type RepoSetup } from "./setup.ts";

function parseSemver(text: string): [number, number, number] | null {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(text || "").trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareSemverDesc(leftVersion: [number, number, number], rightVersion: [number, number, number]): number {
  for (let idx = 0; idx < 3; idx++) {
    if (leftVersion[idx] !== rightVersion[idx]) return rightVersion[idx] - leftVersion[idx];
  }
  return 0;
}

/** Returns the minimum required Node major version from `.nvmrc` or `package.json` `engines.node`, else `null`. */
export function requiredNodeMajor(repoRoot: string): { major: number; exactPrefix: string | null } | null {
  const nvmrcPath = join(repoRoot, ".nvmrc");
  if (existsSync(nvmrcPath)) {
    const raw = readFileSync(nvmrcPath, "utf8").trim();
    const parsed = parseSemver(raw);
    if (parsed) return { major: parsed[0], exactPrefix: raw.replace(/^v/, "") };
  }
  const pkgPath = join(repoRoot, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { engines?: { node?: string } };
    const engine = pkg?.engines?.node;
    const match = /(?:>=|\^|~)?\s*v?(\d+)/.exec(String(engine ?? ""));
    return match ? { major: Number(match[1]), exactPrefix: null } : null;
  } catch {
    return null;
  }
}

function installedNodeBins(homeDir: string) {
  const bases = [
    join(homeDir, ".nvm", "versions", "node"),
    join(homeDir, ".local", "share", "mise", "installs", "node"),
  ];
  const entries: Array<{ name: string; semver: [number, number, number]; bin: string }> = [];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const semver = parseSemver(name);
      const bin = join(base, name, "bin");
      if (semver && existsSync(join(bin, "node"))) entries.push({ name: name.replace(/^v/, ""), semver, bin });
    }
  }
  return entries.sort((leftEntry, rightEntry) => compareSemverDesc(leftEntry.semver, rightEntry.semver));
}

/** Returns the Node `bin` directory matching the repo's `.nvmrc` / `engines.node` requirement, or `null` when none is found. */
export function resolveNodeBin(repoRoot: string, homeDir = homedir()): string | null {
  const req = requiredNodeMajor(resolve(repoRoot));
  if (!req) return null;
  const bins = installedNodeBins(homeDir);
  if (req.exactPrefix) {
    const prefixMatch = bins.find(
      (entry) => entry.name === req.exactPrefix || entry.name.startsWith(req.exactPrefix + "."),
    );
    if (prefixMatch) return prefixMatch.bin;
  }
  const majorMatch = bins.find((entry) => entry.semver[0] >= req.major);
  return majorMatch ? majorMatch.bin : null;
}

function resolvePnpmDir(homeDir: string): string | null {
  const candidates = [
    join(homeDir, ".local", "share", "pnpm"),
    "/usr/lib/node_modules/corepack/shims",
    "/usr/local/lib/node_modules/corepack/shims",
  ];
  return candidates.find((dir) => existsSync(join(dir, "pnpm"))) ?? null;
}

/** Returns a child-process `env` object with `<repoRoot>/node_modules/.bin`, `.nvmrc` Node `bin`, and `pnpm` shims prepended onto `PATH`. */
export function buildChildEnv(
  repoRoot: string,
  baseEnv: Record<string, string | undefined> = process.env,
  homeDir = homedir(),
  config: RepoSetup = loadRepoSetup(repoRoot),
): Record<string, string | undefined> {
  const root = resolve(repoRoot);
  const pathPrepend = (config?.env?.pathPrepend ?? ["node_modules/.bin"])
    .map((dir) => resolve(root, dir))
    .filter((dir) => existsSync(dir));
  const nodeBin = config?.env?.node === false ? null : resolveNodeBin(root, homeDir);
  const pnpmDir = nodeBin && existsSync(join(nodeBin, "pnpm")) ? null : resolvePnpmDir(homeDir);
  const existing = String(baseEnv.PATH || "")
    .split(":")
    .filter(Boolean);
  const prefix = [...pathPrepend, ...(nodeBin ? [nodeBin] : []), ...(pnpmDir ? [pnpmDir] : [])];
  const merged = [...prefix, ...existing.filter((dir) => !prefix.includes(dir))];
  return { ...baseEnv, PATH: merged.join(":") };
}

/** Adds `entry` to the worktree's `info/exclude` file if absent so symlinked `node_modules` stays clean in `git status`. */
export function excludeWorktreePath(worktreeRoot: string, entry: string): void {
  const excludeRel = execFileSync("git", ["rev-parse", "--git-path", "info/exclude"], {
    cwd: worktreeRoot,
    encoding: "utf8",
  }).trim();
  const excludePath = resolve(worktreeRoot, excludeRel);
  mkdirSync(dirname(excludePath), { recursive: true });
  const current = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  const lines = current.split("\n").map((line) => line.trim());
  if (lines.includes(entry)) return;
  const separator = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
  appendFileSync(excludePath, separator + entry + "\n");
}

/** Lists existing coding-bar and spec files in `repoRoot` so builders/reviewers never hit ENOENT guessing `code.md`. */
export function detectCodingBar(repoRoot: string, config: RepoSetup = loadRepoSetup(repoRoot)): string[] {
  const root = resolve(repoRoot);
  const candidates = config?.codingBar ?? ["code.md", "principles.md", "AGENTS.md", "prd.md", "trd.md", "glossary.md"];
  return candidates.filter((file) => existsSync(join(root, file)));
}

/** Extracts configured or discovered test projects and directories so commands avoid missing paths. */
export function discoverTestLayout(
  repoRoot: string,
  config: RepoSetup = loadRepoSetup(repoRoot),
): { projects: string[]; dirs: string[] } {
  const root = resolve(repoRoot);
  const projects = [...new Set([...(config?.test?.projects ?? []), ...discoverVitestProjects(root)])];
  const dirs =
    config?.source === "config" && config?.test?.roots?.length ? config.test.roots : discoverDefaultTestDirs(root);
  return { projects, dirs };
}
