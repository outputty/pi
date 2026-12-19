/** Resolves repo Node/bin PATH, git worktree excludes, coding-bar files, and test paths in one pass. */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const CODING_BAR_CANDIDATES = ["code.md", "principles.md", "AGENTS.md", "prd.md", "trd.md", "glossary.md"];

/** Parses `[major, minor, patch]` from a Node version string or dirname like `v26.15.0`. */
function parseSemver(text) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(text || "").trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** Compares two `[major, minor, patch]` tuples descending (higher version first). */
function compareSemverDesc(leftVersion, rightVersion) {
  for (let idx = 0; idx < 3; idx++) {
    if (leftVersion[idx] !== rightVersion[idx]) return rightVersion[idx] - leftVersion[idx];
  }
  return 0;
}

/** Returns the minimum required Node major version from `.nvmrc` or `package.json` `engines.node`, else `null`. */
export function requiredNodeMajor(repoRoot) {
  const nvmrcPath = join(repoRoot, ".nvmrc");
  if (existsSync(nvmrcPath)) {
    const raw = readFileSync(nvmrcPath, "utf8").trim();
    const parsed = parseSemver(raw);
    if (parsed) return { major: parsed[0], exactPrefix: raw.replace(/^v/, "") };
  }
  const pkgPath = join(repoRoot, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const engine = pkg?.engines?.node;
    const match = /(?:>=|\^|~)?\s*v?(\d+)/.exec(String(engine ?? ""));
    return match ? { major: Number(match[1]), exactPrefix: null } : null;
  } catch {
    return null;
  }
}

/** Lists installed Node `bin` directories under nvm/mise sorted newest-first. */
function installedNodeBins(homeDir) {
  const bases = [
    join(homeDir, ".nvm", "versions", "node"),
    join(homeDir, ".local", "share", "mise", "installs", "node"),
  ];
  const entries = [];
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

/**
 * Returns the Node `bin` directory matching the repo's `.nvmrc` / `engines.node` requirement, or `null` when none
 * is found.
 *
 * @example
 * resolveNodeBin("/repo") // "/home/user/.nvm/versions/node/v26.15.0/bin"
 */
export function resolveNodeBin(repoRoot, homeDir = homedir()) {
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

/**
 * Returns a child-process `env` object with `<repoRoot>/node_modules/.bin` and any resolved `.nvmrc`/`engines.node`
 * binary directory prepended cleanly onto `PATH`.
 *
 * @example
 * buildChildEnv("/repo", process.env)
 */
export function buildChildEnv(repoRoot, baseEnv = process.env, homeDir = homedir()) {
  const root = resolve(repoRoot);
  const localBin = join(root, "node_modules", ".bin");
  const nodeBin = resolveNodeBin(root, homeDir);
  const existing = String(baseEnv.PATH || "")
    .split(":")
    .filter(Boolean);
  const prefix = [existsSync(localBin) ? localBin : null, nodeBin].filter(Boolean);
  const merged = [...prefix, ...existing.filter((dir) => !prefix.includes(dir))];
  return { ...baseEnv, PATH: merged.join(":") };
}

/**
 * Adds `entry` to the worktree's `info/exclude` file if absent so symlinked `node_modules` stays clean in `git status`.
 *
 * @example
 * excludeWorktreePath("/repo/.worktrees/ticket-1", "node_modules")
 */
export function excludeWorktreePath(worktreeRoot, entry) {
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
export function detectCodingBar(repoRoot) {
  const root = resolve(repoRoot);
  return CODING_BAR_CANDIDATES.filter((file) => existsSync(join(root, file)));
}

/** Extracts Vitest project names and top-level `__tests__` directories so commands avoid `No test files found`. */
export function discoverTestLayout(repoRoot) {
  const root = resolve(repoRoot);
  const projects = [];
  for (const cfg of ["vitest.config.ts", "vitest.config.mts", "vitest.config.js"]) {
    const full = join(root, cfg);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, "utf8");
    for (const match of text.matchAll(/\bname:\s*["']([^"']+)["']/g)) {
      if (!projects.includes(match[1])) projects.push(match[1]);
    }
  }
  const testsRoot = join(root, "__tests__");
  const dirs = [];
  if (existsSync(testsRoot)) {
    for (const entry of readdirSync(testsRoot, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      dirs.push(entry.isDirectory() ? `__tests__/${entry.name}/` : `__tests__/${entry.name}`);
    }
  }
  return { projects, dirs };
}
