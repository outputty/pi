/** Tracks per-HEAD verification receipts and shared negative-grep checks across build, review-prep, and merge. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Returns the current git `HEAD` commit SHA, or `null` when the repo has no commits yet. */
export function headShaOf(repoRoot) {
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
export function receiptPathFor(repoRoot) {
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
export function readReceipt(repoRoot) {
  const path = receiptPathFor(repoRoot);
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Merges `patch` into `<git-dir>/outputty-verify.json` keyed by current `HEAD` SHA.
 *
 * Resets prior fields whenever `HEAD` advances so a stale verification from an earlier commit never carries over.
 *
 * @example
 * updateReceipt("/repo", { typechecked: true, linted: true })
 */
export function updateReceipt(repoRoot, patch) {
  const head = headShaOf(repoRoot);
  const path = receiptPathFor(repoRoot);
  if (!head || !path) return null;
  const existing = readReceipt(repoRoot);
  const base = existing?.head === head ? existing : { head };
  const next = { ...base, ...patch, head, at: new Date().toISOString() };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
  return next;
}

/** Runs `rg -n <pattern> <searchDir>` for each pattern and reports passed vs matching patterns. */
export function runRgZeroChecks(repoRoot, patterns, searchDir = "src/") {
  const root = resolve(repoRoot);
  const passed = [];
  const failed = [];
  if (!patterns || patterns.length === 0) return { ok: true, passed, failed };
  const target = existsSync(join(root, searchDir)) ? searchDir : ".";
  for (const pattern of patterns) {
    const res = spawnSync("rg", ["-n", pattern, target], { cwd: root, encoding: "utf8" });
    if (res.status === 1) {
      passed.push(pattern);
      continue;
    }
    const output = (res.stdout || res.stderr || "").trim();
    failed.push({ pattern, output: output.split("\n").slice(0, 15).join("\n") });
  }
  return { ok: failed.length === 0, passed, failed };
}
