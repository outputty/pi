import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import orchestrateSubagentTools, {
  applyDefaultSubagentDepth,
  DEFAULT_REVIEW_SUBAGENT_DEPTH,
  hasConfiguredMaxSubagentDepth,
} from "../extensions/subagents.ts";
import { validateWorkflowScript } from "../node_modules/pi-subagents/src/workflows/scripted-workflow.js";

const HUNKS_SCRIPT = resolve(import.meta.dirname, "../skills/create-review-skill/references/hunks.mjs");
const FANOUT_SCRIPT = resolve(import.meta.dirname, "../skills/create-review-skill/references/fanout.js");

test("applyDefaultSubagentDepth sets PI_SUBAGENT_MAX_DEPTH=3 only when unconfigured", () => {
  const emptyDir = mkdtempSync(join(tmpdir(), "outputty-subagents-empty-"));
  const freshEnv = {};
  assert.equal(hasConfiguredMaxSubagentDepth(emptyDir, freshEnv), false);
  applyDefaultSubagentDepth(emptyDir, freshEnv);
  assert.equal(freshEnv.PI_SUBAGENT_MAX_DEPTH, String(DEFAULT_REVIEW_SUBAGENT_DEPTH));

  // Explicit env value wins and stays unchanged.
  const envConfigured = { PI_SUBAGENT_MAX_DEPTH: "5" };
  assert.equal(hasConfiguredMaxSubagentDepth(emptyDir, envConfigured), true);
  applyDefaultSubagentDepth(emptyDir, envConfigured);
  assert.equal(envConfigured.PI_SUBAGENT_MAX_DEPTH, "5");

  // Explicit extensions/subagent/config.json value wins and leaves env unset.
  const configuredDir = mkdtempSync(join(tmpdir(), "outputty-subagents-cfg-"));
  mkdirSync(join(configuredDir, "extensions", "subagent"), { recursive: true });
  writeFileSync(join(configuredDir, "extensions", "subagent", "config.json"), JSON.stringify({ maxSubagentDepth: 4 }));
  const envWithConfig = {};
  assert.equal(hasConfiguredMaxSubagentDepth(configuredDir, envWithConfig), true);
  applyDefaultSubagentDepth(configuredDir, envWithConfig);
  assert.equal(envWithConfig.PI_SUBAGENT_MAX_DEPTH, undefined);
});

test("orchestrateSubagentTools activates missing subagent tools in top-level sessions and skips child sessions", async () => {
  const handlers = {};
  let active = ["read", "bash"];
  const fakePi = {
    on: (event, handler) => (handlers[event] = handler),
    getAllTools: () => [{ name: "read" }, { name: "bash" }, { name: "subagent" }, { name: "bg_wait" }],
    getActiveTools: () => active,
    setActiveTools: (next) => (active = next),
  };

  const prevChild = process.env.PI_SUBAGENT_CHILD;
  const prevRunId = process.env.PI_SUBAGENT_RUN_ID;
  const prevDepth = process.env.PI_SUBAGENT_MAX_DEPTH;
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    process.env.PI_SUBAGENT_CHILD = "1";
    delete process.env.PI_SUBAGENT_RUN_ID;
    orchestrateSubagentTools(fakePi);
    assert.equal(handlers.before_agent_start, undefined, "child sessions are left untouched");

    delete process.env.PI_SUBAGENT_CHILD;
    delete process.env.PI_SUBAGENT_MAX_DEPTH;
    process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "outputty-subagents-top-"));
    orchestrateSubagentTools(fakePi);
    assert.equal(process.env.PI_SUBAGENT_MAX_DEPTH, "3");
    await handlers.before_agent_start();
    assert.deepEqual(active, ["read", "bash", "subagent", "bg_wait"]);
  } finally {
    if (prevChild === undefined) delete process.env.PI_SUBAGENT_CHILD;
    else process.env.PI_SUBAGENT_CHILD = prevChild;
    if (prevRunId === undefined) delete process.env.PI_SUBAGENT_RUN_ID;
    else process.env.PI_SUBAGENT_RUN_ID = prevRunId;
    if (prevDepth === undefined) delete process.env.PI_SUBAGENT_MAX_DEPTH;
    else process.env.PI_SUBAGENT_MAX_DEPTH = prevDepth;
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  }
});

test("create-review-skill references/hunks.mjs lists code hunks and omits README.md and docs/", () => {
  const sampleDiff = [
    "diff --git a/README.md b/README.md",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1,2 +1,3 @@",
    "+# Ignored doc change",
    "diff --git a/docs/guide.md b/docs/guide.md",
    "--- a/docs/guide.md",
    "+++ b/docs/guide.md",
    "@@ -1,1 +1,2 @@",
    "+Ignored docs/ line",
    "diff --git a/src/index.ts b/src/index.ts",
    "--- a/src/index.ts",
    "+++ b/src/index.ts",
    "@@ -10,3 +10,4 @@ export function run()",
    "-  return 1;",
    "+  const next = 2;",
    "+  return next;",
    "",
  ].join("\n");
  const output = execFileSync("node", [HUNKS_SCRIPT], { input: sampleDiff, encoding: "utf8" }).trim();
  assert.equal(output, "src/index.ts:10-13 +2/-1 @@ export function run()");
});

test("create-review-skill references/fanout.js passes pi-subagents workflow validation", () => {
  const source = readFileSync(FANOUT_SCRIPT, "utf8");
  const result = validateWorkflowScript(source);
  assert.deepEqual(result, { ok: true, errors: [] });
  assert.match(source, /agent: "review"/);
  assert.match(source, /model: "antigravity-acp\/gemini-4-hydrogen"/);
  assert.match(source, /skill: specialist\.skill/);
});
