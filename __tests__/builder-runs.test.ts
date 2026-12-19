import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import orchestrateBuilderRuns, {
  ADVISOR_BUILD_GUIDELINE,
  ADVISOR_IN_BUILD_REFUSED,
  BG_RUN_GUIDELINE,
  BG_TESTS_REFUSED,
  BLOCKING_SUBAGENT_WAIT_REFUSED,
  COORDINATOR_SUBAGENT_REFUSED,
  FIND_ROOT_REFUSED,
  getMaxOracleRulings,
  injectRepoPathIntoCommand,
  isBackgroundTestOrCheckCall,
  isBlockingSubagentWait,
  isBuildSessionName,
  isDisallowedCoordinatorSubagent,
  isMaskedCheckCommand,
  isMismatchedSubagentOverride,
  isOracleRulingCall,
  MASKED_CHECK_REFUSED,
  normalizeTodoInput,
  ORACLE_RULING_LIMIT_REFUSED,
  PLAN_INLINE_REFUSED,
  readsBuildSkill,
  readsPlanSkill,
  REVIEWER_GIT_DIFF_REFUSED,
  REVIEWER_WHOLE_SUITE_REFUSED,
  rewriteBgRunToolGuidelines,
  suppressAdvisorGuidelinesForBuild,
} from "../extensions/builder-runs.ts";
import { parseUnwrapCommand } from "../extensions/lib/shared.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function loaded(env = {}) {
  const handlers = {};
  orchestrateBuilderRuns({ on: (event, handler) => (handlers[event] = handler) }, env);
  return {
    handlers,
    call: (input, toolName = "read", toolCallId = "tc", ctx = undefined) =>
      handlers.tool_call({ toolName, input, toolCallId }, ctx),
  };
}

test("skill path predicates match build and plan SKILL.md paths", () => {
  assert.equal(readsBuildSkill("/pkg/skills/build/SKILL.md"), true);
  assert.equal(readsBuildSkill("/pkg/skills/plan/SKILL.md"), false);
  assert.equal(readsPlanSkill("/pkg/skills/plan/SKILL.md"), true);
  assert.equal(readsPlanSkill("/pkg/skills/build/SKILL.md"), false);
});

test("parseUnwrapCommand distinguishes new tickets from stack layers in bash and codemode", () => {
  assert.deepEqual(parseUnwrapCommand("node ../build/scripts/unwrap.ts 42 --base feature/x"), {
    ticket: "42",
    isLayer: false,
  });
  assert.deepEqual(parseUnwrapCommand("node unwrap.ts #42 --base main --layer 2 --no-claim"), {
    ticket: "42",
    isLayer: true,
  });
  assert.deepEqual(parseUnwrapCommand('execFileSync("node", ["unwrap.ts", "99", "--layer=3"])'), {
    ticket: "99",
    isLayer: true,
  });
  assert.equal(parseUnwrapCommand("git status"), null);
});

test("a build session refuses reading skills/plan/SKILL.md inline and resets inBuildSession across session_start", async () => {
  const { handlers, call } = loaded();
  assert.equal(await call({ path: "/pkg/skills/plan/SKILL.md" }), undefined);
  assert.equal(await call({ path: "/pkg/skills/build/SKILL.md" }), undefined);
  const refused = await call({ path: "/pkg/skills/plan/SKILL.md" });
  assert.equal(refused.block, true);
  assert.equal(refused.reason, PLAN_INLINE_REFUSED);
  assert.match(refused.reason, /skills\/herdr\/scripts\/session\.ts plan --slug/);

  // Starting a fresh non-build session resets sticky inBuildSession.
  handlers.session_start({}, { sessionManager: { getSessionName: () => "plan-99" } });
  assert.equal(await call({ path: "/pkg/skills/plan/SKILL.md" }), undefined);
});

test("oracle ruling calls are capped per ticket, persist across compaction, and refund on launch error", async () => {
  assert.equal(isOracleRulingCall("Agent", { subagent_type: "oracle", prompt: "Rule on #10 conflict" }), true);
  assert.equal(
    isOracleRulingCall("Agent", { subagent_type: "oracle", prompt: "ticket 10, auto, Why: drift, What: re-align" }),
    false,
  );
  assert.equal(isOracleRulingCall("Agent", { subagent_type: "reviewer", prompt: "Review PR 1" }), false);
  assert.equal(getMaxOracleRulings({ OUTPUTTY_MAX_ORACLE_RULINGS: "2" }), 2);
  assert.equal(getMaxOracleRulings({ OUTPUTTY_MAX_ORACLE_RULINGS: "-1" }), 1);

  const { handlers, call } = loaded();
  const rulingInput = { subagent_type: "oracle", prompt: "Worktree: /w\nConflict on #10" };
  const autoPlanInput = { subagent_type: "oracle", prompt: "ticket 10, auto, Why: drift, What: re-align" };

  assert.equal(
    await call({ code: 'bash({ command: "node ../build/scripts/unwrap.ts 10 --base feature/x" })' }, "codemode"),
    undefined,
  );
  assert.equal(await call(rulingInput, "Agent", "tc-1"), undefined);
  const blocked = await call(rulingInput, "Agent", "tc-2");
  assert.equal(blocked?.block, true);
  assert.equal(blocked.reason, ORACLE_RULING_LIMIT_REFUSED);

  assert.equal(await call(autoPlanInput, "Agent", "tc-auto"), undefined);
  assert.equal(await call({ subagent_type: "reviewer", prompt: "Review PR" }, "Agent", "tc-rev"), undefined);

  // Stack layer AND mid-ticket session_compact keep the oracle budget spent.
  assert.equal(
    await call({ command: "node ../build/scripts/unwrap.ts 10 --base feature/x --layer 2 --no-claim" }, "bash"),
    undefined,
  );
  handlers.session_compact({});
  assert.equal((await call(rulingInput, "Agent", "tc-3"))?.block, true);

  // Starting a distinct ticket resets the oracle budget.
  assert.equal(await call({ command: "node ../build/scripts/unwrap.ts 11 --base feature/x" }, "bash"), undefined);
  assert.equal(await call(rulingInput, "Agent", "tc-4"), undefined);
  // Error on launch refunds the slot; success keeps it consumed.
  await handlers.tool_execution_end({ toolName: "Agent", toolCallId: "tc-4", isError: true });
  assert.equal(await call(rulingInput, "Agent", "tc-5"), undefined);
  await handlers.tool_execution_end({ toolName: "Agent", toolCallId: "tc-5", isError: false });
  assert.equal((await call(rulingInput, "Agent", "tc-6"))?.block, true);
});

test("tests and checks are refused in bg_run and bg_run prompt guidelines steer them to bash", async () => {
  for (const command of [
    "pnpm vitest run src/foo.test.ts",
    "node --test '__tests__/*.test.ts'",
    "npx tsc --noEmit",
    "pytest tests/",
    "cargo test",
    "go test ./...",
  ]) {
    assert.equal(isBackgroundTestOrCheckCall("bg_run", { command, isAgent: false }), true, command);
  }
  for (const command of ["pnpm dev", "pnpm vitest --watch", "vite serve"]) {
    assert.equal(isBackgroundTestOrCheckCall("bg_run", { command, isAgent: false }), false, command);
  }
  assert.equal(isBackgroundTestOrCheckCall("bg_run", { command: "pnpm vitest --watch --run", isAgent: false }), true);
  assert.equal(isBackgroundTestOrCheckCall("bg_run", { command: "pnpm test", isAgent: true }), false);

  const { handlers, call } = loaded();
  const refused = await call({ name: "Run vitest", command: "pnpm vitest run", isAgent: false }, "bg_run", "tc-bg-1");
  assert.equal(refused?.block, true);
  assert.equal(refused?.reason, BG_TESTS_REFUSED);

  const systemPromptOptions = {
    toolGuidelines: {
      bg_run: [
        "Use bg_run instead of bash for commands expected to run for a long time.",
        "for scripts, tests, dev servers",
      ],
    },
  };
  handlers.before_agent_start({ systemPromptOptions, systemPrompt: "Base" });
  assert.equal(systemPromptOptions.toolGuidelines.bg_run[0], BG_RUN_GUIDELINE);
  assert.doesNotMatch(systemPromptOptions.toolGuidelines.bg_run[1], /tests,/);

  const custom = { bg_run: ["Keep name short."] };
  rewriteBgRunToolGuidelines(custom);
  rewriteBgRunToolGuidelines(custom);
  assert.deepEqual(custom.bg_run, [BG_RUN_GUIDELINE, "Keep name short."]);
});

test("build sessions suppress advisor prompts and block coordinator subagents and blocking waits", async () => {
  assert.equal(isBuildSessionName("app-builder-1"), true);
  assert.equal(isBuildSessionName("plan-2433"), false);

  const nonBuild = loaded();
  assert.equal(await nonBuild.call({ subagent_type: "review", prompt: "ok" }, "Agent", "tc-nb"), undefined);
  assert.equal(await nonBuild.call({ agent_id: "r1", wait: true }, "get_subagent_result", "tc-nbw"), undefined);

  const builderCtx = { sessionManager: { getSessionName: () => "app-builder-1" } };
  const build = loaded();
  const buildPrompt = {
    sections: { advisor_invocation_settings: "Ask advisor first.", other: "keep" },
    toolGuidelines: { ask_advisor: ["Call ask_advisor with a draft."] },
  };
  build.handlers.before_agent_start({ systemPromptOptions: buildPrompt, systemPrompt: "Base" }, builderCtx);
  assert.equal("advisor_invocation_settings" in buildPrompt.sections, false);
  assert.equal(buildPrompt.sections.other, "keep");
  assert.deepEqual(buildPrompt.toolGuidelines.ask_advisor, [ADVISOR_BUILD_GUIDELINE]);

  const refusedAdv = await build.call({ draft: "plan" }, "ask_advisor", "tc-adv", builderCtx);
  assert.equal(refusedAdv.reason, ADVISOR_IN_BUILD_REFUSED);
  const refusedCoord = await build.call({ subagent_type: "review", prompt: "p" }, "Agent", "tc-r1", builderCtx);
  assert.equal(refusedCoord.reason, COORDINATOR_SUBAGENT_REFUSED);
  assert.equal(isDisallowedCoordinatorSubagent("Agent", { subagent_type: "builder" }), true);
  const refusedWait = await build.call({ agent_id: "r1", wait: true }, "get_subagent_result", "tc-w1", builderCtx);
  assert.equal(refusedWait.reason, BLOCKING_SUBAGENT_WAIT_REFUSED);
  assert.equal(isBlockingSubagentWait("get_subagent_result", { agent_id: "r1" }), false);
  suppressAdvisorGuidelinesForBuild(undefined);
});

test("masked checks stay blocked and .pi/setup.json configures agent models, thinking, oracle cap, and rules", async () => {
  assert.equal(isMaskedCheckCommand("bash", { command: "tsrs --noEmit | grep -v foo.ts || true" }), true);
  assert.equal(isMaskedCheckCommand("bash", { command: "rg foo src/ | grep -v bar || true" }), false);

  const repo = mkdtempSync(join(tmpdir(), "builder-setup-"));
  try {
    mkdirSync(join(repo, ".pi"), { recursive: true });
    writeFileSync(
      join(repo, ".pi", "setup.json"),
      JSON.stringify({
        models: { reviewerHeavy: "openai/gpt-5", thinking: { reviewerHeavy: "high" } },
        agents: {
          oracleMaxRulings: 0,
          rules: ["Always run targeted tests before claiming done."],
          reviewer: {
            model: "anthropic/claude-sonnet",
            thinking: "medium",
            rules: ["Cite file:line on every finding."],
          },
        },
      }),
    );

    const { handlers, call } = loaded();
    assert.equal(getMaxOracleRulings({}, repo), 0);

    // before_agent_start injects shared agents.rules once.
    const promptPatch = handlers.before_agent_start({ systemPrompt: "System" }, { cwd: repo });
    assert.match(promptPatch.systemPrompt, /Always run targeted tests before claiming done\./);

    // Omitting model/thinking on Agent injects repo setup defaults + merged role rules cleanly.
    const revInput = { subagent_type: "reviewer", prompt: "Review PR #1" };
    assert.equal(await call(revInput, "Agent", "tc-rev-inject", { cwd: repo }), undefined);
    assert.equal(revInput.model, "anthropic/claude-sonnet");
    assert.equal(revInput.thinking, "medium");
    assert.match(revInput.prompt, /<repo_agent_rules>/);
    assert.match(revInput.prompt, /Cite file:line on every finding\./);

    // Conflicting override against .pi/setup.json is refused cleanly.
    assert.equal(
      isMismatchedSubagentOverride(
        "Agent",
        { subagent_type: "reviewer", model: "other/model", thinking: "high" },
        repo,
      ),
      true,
    );
    const conflict = await call(
      { subagent_type: "reviewer-neon", model: "wrong/model", thinking: "low" },
      "Agent",
      "tc-rev-conflict",
      { cwd: repo },
    );
    assert.equal(conflict?.block, true);
    assert.match(conflict.reason, /openai\/gpt-5/);

    // Oracle cap 0 blocks ruling immediately while masked checks remain blocked.
    const oracleBlocked = await call({ subagent_type: "oracle", prompt: "Conflict" }, "Agent", "tc-o0", { cwd: repo });
    assert.equal(oracleBlocked?.block, true);
    const masked = await call({ command: "pytest || true" }, "bash", "tc-m1", { cwd: repo });
    assert.equal(masked?.block, true);
    assert.equal(masked.reason, MASKED_CHECK_REFUSED);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }

  // Reading @outputty/pi's own skills/build/SKILL.md inside its repo does not poison non-build sessions.
  const { call } = loaded();
  assert.equal(await call({ path: "skills/build/SKILL.md" }, "read", "tc-own", { cwd: REPO_ROOT }), undefined);
  assert.equal(await call({ path: "skills/plan/SKILL.md" }, "read", "tc-own-p", { cwd: REPO_ROOT }), undefined);
});

test("blocks root find scans, injects repo PATH, normalizes #todo IDs, and enforces reviewer hygiene", async () => {
  const { handlers, call } = loaded();

  const rootFind = await call({ command: "find / -maxdepth 4 -name pnpm" }, "bash", "tc-f1");
  assert.equal(rootFind?.block, true);
  assert.equal(rootFind.reason, FIND_ROOT_REFUSED);
  assert.equal(await call({ command: "find src -name '*.ts'" }, "bash", "tc-f2"), undefined);

  const todoInput = {
    action: "update",
    id: "#todo-abc123",
    parentId: "#todo-root",
    blockedBy: ["#todo-p1", "todo-p2"],
    updates: [{ id: "#todo-u1", status: "completed" }],
  };
  normalizeTodoInput("todo", todoInput);
  assert.equal(todoInput.id, "todo-abc123");
  assert.equal(todoInput.parentId, "todo-root");
  assert.deepEqual(todoInput.blockedBy, ["todo-p1", "todo-p2"]);
  assert.equal(todoInput.updates[0].id, "todo-u1");

  const repo = mkdtempSync(join(tmpdir(), "path-inject-"));
  try {
    mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
    const bashIn = { command: "pnpm test" };
    injectRepoPathIntoCommand(bashIn, repo);
    assert.match(bashIn.command, /^export PATH=".*node_modules\/\.bin.*:\$PATH"\npnpm test$/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }

  const revCtx = { sessionManager: { getSessionName: () => "review-hygiene" } };
  handlers.before_agent_start({ systemPrompt: "You are a read-only specialist reviewer." }, revCtx);
  const diffBlocked = await call({ command: "git diff origin/main...HEAD" }, "bash", "tc-rev-diff", revCtx);
  assert.equal(diffBlocked?.block, true);
  assert.equal(diffBlocked.reason, REVIEWER_GIT_DIFF_REFUSED);
  assert.equal(
    await call({ command: "git diff --numstat origin/main...HEAD" }, "bash", "tc-rev-stat", revCtx),
    undefined,
  );

  const suiteBlocked = await call({ command: "pnpm test" }, "bash", "tc-rev-suite", revCtx);
  assert.equal(suiteBlocked?.block, true);
  assert.equal(suiteBlocked.reason, REVIEWER_WHOLE_SUITE_REFUSED);
  assert.equal(await call({ command: "vitest run __tests__/foo.test.ts" }, "bash", "tc-rev-target", revCtx), undefined);
});
