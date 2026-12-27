import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { orchestrateInitCheck } from "../cli/init/check.ts";
import { inspectGitignore, inspectRepoSetup } from "../cli/init/detect.ts";

const ROOT = resolve(import.meta.dirname, "..");

describe("init's check script reports machine and pi config cleanly without hardcoding models", () => {
  test("an empty agent folder reports all missing entries, --write creates them with 0600, and second --write does not overwrite .bak", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-check-"));
    const repoDir = mkdtempSync(join(tmpdir(), "outputty-repo-"));
    try {
      mkdirSync(join(repoDir, ".pi"), { recursive: true });
      writeFileSync(
        join(repoDir, ".pi", "setup.json"),
        JSON.stringify({ models: { builder: "openai/gpt-5", reviewer: "anthropic/claude-sonnet" } }),
      );

      const runner = (_cmd, args) => {
        if (args[0] === "list") return "npm:@outputty/pi\n";
        if (args[0] === "integration") return "pi: current (/home/user/.pi/agent)\n";
        if (args[0] === "--list-models") return "openai    gpt-5   ready\nanthropic claude-haiku\n";
        return "";
      };

      const before = orchestrateInitCheck({ agentDir, cwd: repoDir, runner });
      assert.ok(before.config.every((entry) => entry.state === "missing"));
      assert.deepEqual(
        before.machine.map((m) => [m.check, m.ok]),
        [
          ["pi package @outputty/pi", true],
          ["herdr pi integration", true],
          ["model openai/gpt-5", true],
          ["model anthropic/claude-sonnet", false],
        ],
      );

      const after = orchestrateInitCheck({ write: true, agentDir, cwd: repoDir, runner });
      assert.ok(after.config.every((entry) => entry.state === "ok"));
      assert.equal(statSync(join(agentDir, "auth.json")).mode & 0o777, 0o600);
      const subagents = JSON.parse(readFileSync(join(agentDir, "subagents.json"), "utf8"));
      assert.equal(subagents.workflowsEnabled, false);
      assert.equal(subagents.backgroundByDefault, true);
      assert.equal(subagents.widgetMode, "all");

      // With no models in .pi/setup.json, no fixed model check is forced.
      const vanillaDir = mkdtempSync(join(tmpdir(), "outputty-vanilla-"));
      try {
        mkdirSync(join(vanillaDir, ".pi"), { recursive: true });
        writeFileSync(join(vanillaDir, ".pi", "setup.json"), JSON.stringify({ models: {} }));
        const vanilla = orchestrateInitCheck({ agentDir, cwd: vanillaDir, runner });
        assert.deepEqual(
          vanilla.machine.map((m) => m.check),
          ["pi package @outputty/pi", "herdr pi integration"],
        );
      } finally {
        rmSync(vanillaDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("user-modified values are kept, existing files backed up once, and repeating --write preserves .bak", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-check-diff-"));
    try {
      const auth = { other: { type: "oauth" }, "claude-bridge": { type: "oauth" } };
      writeFileSync(join(agentDir, "auth.json"), JSON.stringify(auth));
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ hideThinkingBlock: true }));
      const customSubagents = { maxSubagentDepth: 3, defaultJoinMode: "async" };
      writeFileSync(join(agentDir, "subagents.json"), JSON.stringify(customSubagents));

      const runner = () => "";
      const after = orchestrateInitCheck({ write: true, agentDir, cwd: ROOT, runner });
      assert.equal(after.config.find((entry) => entry.key === "claude-bridge.type")?.state, "differs");
      assert.equal(after.config.find((entry) => entry.key === "hideThinkingBlock")?.state, "differs");
      assert.equal(
        after.config.find((entry) => entry.key === "hideToolActivity"),
        undefined,
      );

      // Invalid JSON in settings.json must throw instead of silently wiping the user's file.
      const brokenDir = mkdtempSync(join(tmpdir(), "outputty-check-badjson-"));
      try {
        writeFileSync(join(brokenDir, "settings.json"), '{"defaultModel":"x/y",}');
        assert.throws(
          () => orchestrateInitCheck({ write: true, agentDir: brokenDir, cwd: ROOT, runner }),
          /Invalid JSON/,
        );
        assert.equal(readFileSync(join(brokenDir, "settings.json"), "utf8"), '{"defaultModel":"x/y",}');
      } finally {
        rmSync(brokenDir, { recursive: true, force: true });
      }

      const writtenAuth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
      assert.equal(writtenAuth["claude-bridge"].type, "oauth");
      assert.equal(writtenAuth["claude-bridge"].env.CLAUDE_CODE_SAFE_MODE, "1");
      assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "auth.json.bak"), "utf8")), auth);
      // settings.json already had hideThinkingBlock (its only managed key), so it was left untouched with no .bak.
      assert.equal(existsSync(join(agentDir, "settings.json.bak")), false);

      // Second --write sees nothing missing so existing .bak snapshots remain untouched.
      writeFileSync(join(agentDir, "auth.json.bak"), "sentinel");
      orchestrateInitCheck({ write: true, agentDir, cwd: ROOT, runner });
      assert.equal(readFileSync(join(agentDir, "auth.json.bak"), "utf8"), "sentinel");
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test("detect reports setup.local, pre-commit hook, models/agents/limits, and gitignore gaps", () => {
    const repoDir = mkdtempSync(join(tmpdir(), "outputty-detect-"));
    try {
      mkdirSync(join(repoDir, ".pi"), { recursive: true });
      mkdirSync(join(repoDir, ".githooks"), { recursive: true });
      writeFileSync(join(repoDir, "package.json"), JSON.stringify({ name: "app" }));
      writeFileSync(
        join(repoDir, ".pi", "setup.json"),
        JSON.stringify({
          models: { builder: "openai/gpt-5" },
          agents: { rules: ["Check inputs"], oracleMaxRulings: 2 },
          limits: { toolOutputMaxBytes: 12000 },
        }),
      );
      writeFileSync(
        join(repoDir, ".pi", "setup.local.json"),
        JSON.stringify({ models: { planner: "anthropic/claude-opus" } }),
      );
      writeFileSync(join(repoDir, ".githooks", "pre-commit"), "#!/bin/sh\nexit 0\n");
      writeFileSync(join(repoDir, ".gitignore"), "plans/\n.pi/setup.json\n");

      const report = inspectRepoSetup(repoDir);
      assert.equal(report.hasConfig, true);
      assert.equal(report.hasSetupLocal, true);
      assert.equal(report.hasPreCommitHook, true);
      assert.deepEqual(report.configuredModels, ["openai/gpt-5", "anthropic/claude-opus"]);
      assert.equal(report.agents.oracleMaxRulings, 2);
      assert.deepEqual(report.agents.rules, ["Check inputs"]);
      assert.equal(report.limits.toolOutputMaxBytes, 12000);
      assert.deepEqual(report.gitignore.missingIgnore, [".worktrees/", "tmp/", ".pi/setup.local.json"]);
      assert.deepEqual(report.gitignore.unwantedIgnores, [".pi/setup.json"]);
      assert.deepEqual(inspectGitignore(mkdtempSync(join(tmpdir(), "no-gi-"))).exists, false);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
