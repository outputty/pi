import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { notifyOrchestratorFor } from "../cli/lib/notify.ts";

function setupFakeHerdr(dir: string, agents: unknown[]) {
  const binDir = join(dir, "bin");
  const logPath = join(dir, "herdr-calls.jsonl");
  mkdirSync(binDir, { recursive: true });
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");
if (args[0] === "agent" && args[1] === "list") {
  process.stdout.write(JSON.stringify({ result: { agents: ${JSON.stringify(agents)} } }));
}
`;
  const herdrPath = join(binDir, "herdr");
  writeFileSync(herdrPath, script, "utf8");
  chmodSync(herdrPath, 0o755);
  return { binDir, logPath };
}

test("notifyOrchestratorFor resolves unnamed orchestrator via orchestrator.json paneId, renames, and avoids self-prompting", () => {
  const dir = mkdtempSync(join(tmpdir(), "notify-orch-"));
  const repo = join(dir, "laygo");
  const wt = join(repo, ".worktrees", "ticket-3381");
  try {
    mkdirSync(repo, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "hi\n");
    execFileSync("git", ["add", "README.md"], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
    execFileSync("git", ["worktree", "add", "-q", "-b", "ticket-3381", wt], { cwd: repo });

    const commonDir = join(repo, ".git");
    mkdirSync(join(commonDir, "outputty-feed"), { recursive: true });
    writeFileSync(
      join(commonDir, "outputty-feed", "orchestrator.json"),
      JSON.stringify({ name: "laygo-orchestrator", paneId: "w1:p8", workspaceId: "w1" }),
    );

    const { binDir, logPath } = setupFakeHerdr(dir, [
      { name: "<unnamed>", pane_id: "w1:p8", workspace_id: "w1", cwd: repo },
      { name: "laygo-builder-1", pane_id: "w1:pE1", workspace_id: "w1", cwd: wt },
    ]);

    const prevEnv = { ...process.env };
    try {
      process.env.PATH = `${binDir}:${prevEnv.PATH ?? ""}`;
      process.env.HERDR_ENV = "1";
      process.env.HERDR_WORKSPACE_ID = "w1";
      process.env.HERDR_PANE_ID = "w1:pE1";

      assert.equal(notifyOrchestratorFor(wt, "READY #3381 PR #3405 merged into feature/consistency-pass."), true);
      const calls = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      assert.deepEqual(calls, [
        ["agent", "list"],
        ["agent", "rename", "w1:p8", "laygo-orchestrator"],
        ["agent", "prompt", "w1:p8", "READY #3381 PR #3405 merged into feature/consistency-pass."],
      ]);

      // Never self-prompt when called from the orchestrator pane itself.
      process.env.HERDR_PANE_ID = "w1:p8";
      assert.equal(notifyOrchestratorFor(repo, "READY #1 PR #2 merged."), false);
    } finally {
      process.env = prevEnv;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
