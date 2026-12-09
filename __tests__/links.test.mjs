import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const EXTENSION = join(ROOT, "extensions/links.ts");

// Starts the real pi with only this extension, in its own agent folder, and lets it answer one RPC call.
function startPi(agentDir) {
  return spawnSync("pi", ["--mode", "rpc", "--no-session", "--no-extensions", "-e", EXTENSION], {
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    input: JSON.stringify({ type: "get_commands" }) + "\n",
    encoding: "utf8",
    timeout: 60_000,
  });
}

describe("pi links outputty's rules into its agent folder when it loads the package", () => {
  test("a fresh agent folder gets AGENTS.md, rules/typescript.md, rules.json and pi-goal.json linked into the package", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-links-"));
    startPi(agentDir);
    assert.equal(readlinkSync(join(agentDir, "AGENTS.md")), join(ROOT, "system/rules.md"));
    assert.equal(readlinkSync(join(agentDir, "rules/typescript.md")), join(ROOT, "templates/rules/typescript.md"));
    assert.equal(readlinkSync(join(agentDir, "rules.json")), join(ROOT, "templates/rules.json"));
    assert.equal(readlinkSync(join(agentDir, "pi-goal.json")), join(ROOT, "templates/pi-goal.json"));
    const goalSettings = JSON.parse(readFileSync(join(agentDir, "pi-goal.json"), "utf8"));
    assert.equal(goalSettings.continuationLimits.automaticTurns, null);
  });

  test("an AGENTS.md the user wrote stays as it is, and the other links are still made", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-links-"));
    writeFileSync(join(agentDir, "AGENTS.md"), "# mine\n");
    startPi(agentDir);
    assert.equal(readFileSync(join(agentDir, "AGENTS.md"), "utf8"), "# mine\n");
    assert.equal(readlinkSync(join(agentDir, "rules.json")), join(ROOT, "templates/rules.json"));
  });
});
