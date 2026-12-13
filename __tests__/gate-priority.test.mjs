import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const LOCK = join(ROOT, "skills/build/scripts/lib/lock.mjs");

test("a subagent's test run waits while a merge gate runs, and other commands do not", async () => {
  // pi marks a subagent with PI_SUBAGENT_RUN_ID; the extension reads it when it loads.
  process.env.PI_SUBAGENT_RUN_ID = "test-run";
  const { default: orchestrateGatePriority, isHeavy } = await import("../extensions/gate-priority.ts");
  const repo = mkdtempSync(join(tmpdir(), "gate-priority-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const lock = join(repo, ".git", "outputty-merge.lock");
  // pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handler.
  const handlers = {};
  orchestrateGatePriority({ on: (event, handler) => (handlers[event] = handler) });
  const bash = (command) => handlers.tool_call({ toolName: "bash", input: { command } }, { cwd: repo });
  // Another worktree's merge gate holds the lock for 2 seconds.
  const gate = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { withLock } from ${JSON.stringify(LOCK)}; withLock(${JSON.stringify(lock)}, () => { const end = Date.now() + 2000; while (Date.now() < end); })`,
    ],
    { stdio: "ignore" },
  );
  while (!existsSync(join(lock, "pid"))) await new Promise((done) => setTimeout(done, 20));

  const quick = Date.now();
  await bash("git status --short");
  const quickMs = Date.now() - quick;
  const held = Date.now();
  await bash("pnpm vitest run __tests__/a.test.ts");
  const heldMs = Date.now() - held;

  // Six builders and their gates at once slowed a 2-minute gate to 4-13 minutes.
  assert.ok(quickMs < 500, "git status ran at once");
  assert.ok(heldMs >= 1000, "the test run waited for the gate");
  assert.equal(gate.exitCode ?? 0, 0);
  assert.equal(isHeavy("node layer.mjs merge 2330"), false);
  assert.equal(isHeavy("pnpm typecheck"), true);
});
