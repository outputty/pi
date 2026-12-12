#!/usr/bin/env node
/**
 * Runs the repo's whole gate at one commit, in a throwaway worktree, and tells new failures from ones the base prints.
 *
 * Usage: node gate.mjs --base <ref> [--sha <commit>] [--gate "<command>"]
 *
 * The gate is --gate, else `pnpm check` when package.json has a check script; the commit is --sha, else HEAD. A pass is
 * recorded in the repo's git directory, so `layer.mjs merge` reuses it while the PR's head is that commit. Exits 1 on a
 * new failure; its output is in tmp/gate-<sha>.log.
 *
 * Why it exists: PR #2258 merged into a feature branch with its head failing a doc example, no builder or review had run
 * the gate on that head, and every later build started red.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gateAt, gateCommand } from "./lib/gate.mjs";
import { print, run } from "./lib/shell.mjs";

const { values } = parseArgs({
  options: { base: { type: "string" }, sha: { type: "string" }, gate: { type: "string" } },
});
if (!values.base) throw new Error('usage: gate.mjs --base <ref> [--sha <commit>] [--gate "<command>"]');
const root = run("git", ["rev-parse", "--show-toplevel"]).trim();
mkdirSync(join(root, "tmp"), { recursive: true });
const result = gateAt({ root, sha: values.sha ?? "HEAD", base: values.base, command: gateCommand(root, values.gate) });
print(result);
if (result.verdict === "fail") process.exitCode = 1;
