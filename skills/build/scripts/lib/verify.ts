/** Tracks per-HEAD verification receipts and shared check/rg-zero helpers across build, review-prep, and merge. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runCommandTemplate } from "./setup.ts";

export interface VerifyReceipt {
  head: string;
  at?: string;
  ok?: boolean;
  linted?: boolean;
  typechecked?: boolean;
  tested?: boolean;
  tests?: string[];
  rgZeroOk?: boolean;
  rgZeroPassed?: string[];
  rgZeroFailed?: Array<{ pattern: string; output: string }>;
}

/** Returns the current git `HEAD` commit SHA, or `null` when the repo has no commits yet. */
export function headShaOf(repoRoot: string): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: resolve(repoRoot),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

/** Returns `<git-dir>/outputty-verify.json` for `repoRoot`, or `null` outside a git repo. */
export function receiptPathFor(repoRoot: string): string | null {
  try {
    const gitDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-dir"], {
      cwd: resolve(repoRoot),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return join(gitDir, "outputty-verify.json");
  } catch {
    return null;
  }
}

/** Reads the latest verification receipt for `repoRoot`, or `null` when absent/unreadable. */
export function readReceipt(repoRoot: string): VerifyReceipt | null {
  const path = receiptPathFor(repoRoot);
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as VerifyReceipt;
  } catch {
    return null;
  }
}

/** Merges `patch` into `<git-dir>/outputty-verify.json` keyed by current `HEAD` SHA. */
export function updateReceipt(repoRoot: string, patch: Partial<VerifyReceipt>): VerifyReceipt | null {
  const head = headShaOf(repoRoot);
  const path = receiptPathFor(repoRoot);
  if (!head || !path) return null;
  const existing = readReceipt(repoRoot);
  const base: VerifyReceipt = existing?.head === head ? existing : { head };
  const next: VerifyReceipt = { ...base, ...patch, head, at: new Date().toISOString() };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
  return next;
}

/** Runs one or more configured check command templates and collects results cleanly. */
export function runChecks(
  templates: string | string[] | undefined,
  vars: Record<string, unknown>,
  cwd: string,
  env: Record<string, string | undefined>,
) {
  const list = Array.isArray(templates) ? templates : templates ? [templates] : [];
  const results = [];
  for (const cmd of list) {
    const res = runCommandTemplate(cmd, vars, cwd, env);
    if (res.ran) results.push(res);
  }
  return {
    ranAny: results.length > 0,
    ok: results.every((r) => r.ok),
    results,
    output: results
      .map((r) => r.output)
      .filter(Boolean)
      .join("\n"),
  };
}

function resolveRgCommand(): string | null {
  const piRg = join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "bin", "rg");
  const probe = spawnSync("rg", ["--version"], { encoding: "utf8" });
  if (!probe.error) return "rg";
  if (existsSync(piRg)) return piRg;
  return null;
}

/** Runs `rg -n <pattern> <searchDirs...>` (falling back to `grep -rnE`) and reports passed vs matching patterns. */
export function runRgZeroChecks(
  repoRoot: string,
  patterns: readonly string[] | undefined,
  searchDir: string | readonly string[] = "src/",
) {
  const root = resolve(repoRoot);
  const passed: string[] = [];
  const failed: Array<{ pattern: string; output: string }> = [];
  if (!patterns || patterns.length === 0) return { ok: true, passed, failed };
  const rawDirs = Array.isArray(searchDir) ? searchDir : [searchDir];
  const existingTargets = rawDirs.filter((dir) => existsSync(join(root, dir)));
  const targets = existingTargets.length > 0 ? existingTargets : ["."];
  const rgBin = resolveRgCommand();
  for (const pattern of patterns) {
    const res = rgBin
      ? spawnSync(rgBin, ["-n", pattern, ...targets], { cwd: root, encoding: "utf8" })
      : spawnSync("grep", ["-rnE", pattern, ...targets], { cwd: root, encoding: "utf8" });
    if (res.status === 1) {
      passed.push(pattern);
      continue;
    }
    const output = (res.stdout || res.stderr || res.error?.message || "").trim();
    failed.push({ pattern, output: output.split("\n").slice(0, 15).join("\n") });
  }
  return { ok: failed.length === 0, passed, failed };
}
