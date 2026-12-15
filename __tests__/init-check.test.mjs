import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    const subagents = JSON.parse(readFileSync(join(agentDir, "subagents.json"), "utf8"));
    assert.deepEqual(subagents, {
      backgroundByDefault: true,
      defaultJoinMode: "smart",
      workflowsEnabled: false,
      schedulingEnabled: false,
      maxSubagentDepth: 1,
      toolDescriptionMode: "compact",
      fallbackSubagent: "none",
      widgetMode: "off",
    });
    const antigravity = JSON.parse(readFileSync(join(agentDir, "antigravity-acp-provider/config.json"), "utf8"));
    assert.deepEqual(antigravity, {
      toolActivity: "full",
      disabledTools: [
        "view_file",
        "write_to_file",
        "replace_file_content",
        "multi_replace_file_content",
        "read_file",
        "write_file",
      ],
    });
    for (const machine of after.machine) assert.equal(typeof machine.fix, "string", machine.check);
    assert.deepEqual(
      after.machine.map((entry) => entry.check),
      [
        "pi package @outputty/pi",
        "herdr pi integration",
        "model antigravity-acp/gemini-4-neon",
        "model antigravity-acp/gemini-4-hydrogen",
      ],
    );
  });

  test("a value the user set differently is reported and kept, and the file it sits in is backed up", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-check-"));
    const auth = { other: { type: "oauth" }, "claude-bridge": { type: "oauth" } };
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify(auth));
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ hideThinkingBlock: true, hideToolActivity: false }),
    );
    const customSubagents = { maxSubagentDepth: 2, defaultJoinMode: "async" };
    writeFileSync(join(agentDir, "subagents.json"), JSON.stringify(customSubagents));
    const after = check(agentDir, "--write");
    assert.equal(after.config.find((entry) => entry.key === "claude-bridge.type").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "hideThinkingBlock").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "hideToolActivity").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "maxSubagentDepth").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "defaultJoinMode").state, "differs");
    assert.equal(after.config.find((entry) => entry.key === "backgroundByDefault").state, "ok");
    assert.equal(after.config.find((entry) => entry.key === "toolActivity").state, "ok");
    assert.equal(after.config.find((entry) => entry.key === "disabledTools").state, "ok");
    const written = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
    assert.equal(written["claude-bridge"].type, "oauth");
    assert.equal(written["claude-bridge"].env.CLAUDE_CODE_SAFE_MODE, "1");
    assert.deepEqual(written.other, { type: "oauth" });
    assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "auth.json.bak"), "utf8")), auth);
    const writtenSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    assert.equal(writtenSettings.hideThinkingBlock, true);
    assert.equal(writtenSettings.hideToolActivity, false);
    const writtenSubagents = JSON.parse(readFileSync(join(agentDir, "subagents.json"), "utf8"));
    assert.equal(writtenSubagents.maxSubagentDepth, 2);
    assert.equal(writtenSubagents.defaultJoinMode, "async");
    assert.equal(writtenSubagents.backgroundByDefault, true);
    assert.equal(writtenSubagents.workflowsEnabled, false);
    assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "subagents.json.bak"), "utf8")), customSubagents);
  });
});
