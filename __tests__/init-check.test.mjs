import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

const CHECK = resolve(import.meta.dirname, "../skills/init/scripts/check.mjs");

// Runs the real script against its own agent folder; the machine checks run the real pi, herdr and claude.
function check(agentDir, ...args) {
  const output = execFileSync("node", [CHECK, ...args], {
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    encoding: "utf8",
    timeout: 120_000,
  });
  return JSON.parse(output);
}

describe("init's check script reports pi's config and adds only what is missing", () => {
  test("an empty agent folder misses every entry, and --write adds them all", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-check-"));
    assert.ok(check(agentDir).config.every((entry) => entry.state === "missing"));
    const after = check(agentDir, "--write");
    assert.ok(after.config.every((entry) => entry.state === "ok"));
    const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
    assert.equal(auth["claude-bridge"].env.CLAUDE_CODE_SAFE_MODE, "1");
    const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    assert.equal(settings.hideThinkingBlock, false);
    assert.equal(settings.hideToolActivity, true);
    const subagentConfig = JSON.parse(readFileSync(join(agentDir, "extensions", "subagent", "config.json"), "utf8"));
    assert.equal(subagentConfig.maxSubagentDepth, 3);
    for (const machine of after.machine) assert.equal(typeof machine.fix, "string", machine.check);
  });

  test("a value the user set differently is reported and kept, and the file it sits in is backed up", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-check-"));
    const auth = { other: { type: "oauth" }, "claude-bridge": { type: "oauth" } };
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify(auth));
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ hideThinkingBlock: true, hideToolActivity: false }),
    );
    mkdirSync(join(agentDir, "extensions", "subagent"), { recursive: true });
    writeFileSync(join(agentDir, "extensions", "subagent", "config.json"), JSON.stringify({ maxSubagentDepth: 4 }));
    const after = check(agentDir, "--write");
    assert.equal(after.config.find((entry) => entry.key === "claude-bridge.type").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "hideThinkingBlock").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "hideToolActivity").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "maxSubagentDepth").state, "differs");
    const written = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
    assert.equal(written["claude-bridge"].type, "oauth");
    assert.equal(written["claude-bridge"].env.CLAUDE_CODE_SAFE_MODE, "1");
    assert.deepEqual(written.other, { type: "oauth" });
    assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "auth.json.bak"), "utf8")), auth);
    const writtenSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    assert.equal(writtenSettings.hideThinkingBlock, true);
    assert.equal(writtenSettings.hideToolActivity, false);
    const writtenSubagent = JSON.parse(readFileSync(join(agentDir, "extensions", "subagent", "config.json"), "utf8"));
    assert.equal(writtenSubagent.maxSubagentDepth, 4);
  });
});
