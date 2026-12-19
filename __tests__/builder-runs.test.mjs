import assert from "node:assert/strict";
import { test } from "node:test";
import orchestrateBuilderRuns, {
  ADVISOR_BUILD_GUIDELINE,
  ADVISOR_IN_BUILD_REFUSED,
  BG_RUN_GUIDELINE,
  BG_TESTS_REFUSED,
  BLOCKING_SUBAGENT_WAIT_REFUSED,
  COORDINATOR_SUBAGENT_REFUSED,
  EDIT_BUILD_GUIDELINE,
  isBackgroundTestOrCheckCall,
  isBlockingSubagentWait,
  isBuildSessionName,
  isDisallowedCoordinatorSubagent,
  isMaskedCheckCommand,
  isMismatchedSubagentOverride,
  isOracleRulingCall,
  MASKED_CHECK_REFUSED,
  ORACLE_RULING_LIMIT_REFUSED,
  PLAN_INLINE_REFUSED,
  READ_BUILD_GUIDELINE,
  readsBuildSkill,
  readsPlanSkill,
  rewriteBgRunToolGuidelines,
  suppressAdvisorGuidelinesForBuild,
} from "../extensions/builder-runs.ts";

// pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handler.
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

test("a build session refuses reading skills/plan/SKILL.md inline once build SKILL.md is read", async () => {
  const { call } = loaded();
  // Before entering a build, reading the plan skill is allowed (e.g. a normal /skill:plan session).
  assert.equal(await call({ path: "/pkg/skills/plan/SKILL.md" }), undefined);
  // Loading build SKILL.md marks the session as a build session.
  assert.equal(await call({ path: "/pkg/skills/build/SKILL.md" }), undefined);
  const refused = await call({ path: "/pkg/skills/plan/SKILL.md" });
  assert.equal(refused.block, true);
  assert.equal(refused.reason, PLAN_INLINE_REFUSED);
  assert.match(refused.reason, /do not plan inline inside a build session/);
  assert.match(refused.reason, /skills\/herdr\/scripts\/session\.mjs plan --slug/);
  // Reading unrelated files and running non-read tools stay allowed.
  assert.equal(await call({ path: "/pkg/skills/herdr/SKILL.md" }), undefined);
  assert.equal(await call({ command: "ls" }, "bash"), undefined);
});

test("oracle ruling calls are capped at one per ticket while auto re-planning and reviewers stay unblocked", async () => {
  assert.equal(isOracleRulingCall("Agent", { subagent_type: "oracle", prompt: "Rule on #10 conflict" }), true);
  assert.equal(
    isOracleRulingCall("Agent", { subagent_type: "oracle", prompt: "ticket 10, auto, Why: drift, What: re-align" }),
    false,
  );
  assert.equal(isOracleRulingCall("Agent", { subagent_type: "reviewer", prompt: "Review PR 1" }), false);

  const { handlers, call } = loaded();
  const rulingInput = { subagent_type: "oracle", prompt: "Worktree: /w\nConflict on #10" };
  const autoPlanInput = { subagent_type: "oracle", prompt: "ticket 10, auto, Why: drift, What: re-align" };

  // Start ticket #10; first ruling call is allowed, second is refused.
  assert.equal(await call({ command: "node ../build/scripts/unwrap.mjs 10 --base feature/x" }, "bash"), undefined);
  assert.equal(await call(rulingInput, "Agent", "tc-1"), undefined);
  const blocked = await call(rulingInput, "Agent", "tc-2");
  assert.equal(blocked?.block, true);
  assert.equal(blocked.reason, ORACLE_RULING_LIMIT_REFUSED);

  // Auto re-planning and parallel reviewers are never blocked by the ruling budget.
  assert.equal(await call(autoPlanInput, "Agent", "tc-auto"), undefined);
  assert.equal(await call({ subagent_type: "reviewer", prompt: "Review PR" }, "Agent", "tc-rev"), undefined);

  // A new stack layer of the same ticket does not reset the ruling budget.
  assert.equal(
    await call({ command: "node ../build/scripts/unwrap.mjs 10 --base feature/x --layer 2 --no-claim" }, "bash"),
    undefined,
  );
  assert.equal((await call(rulingInput, "Agent", "tc-3"))?.block, true);

  // Compaction or starting a distinct new ticket resets the ruling budget.
  handlers.session_compact();
  assert.equal(await call(rulingInput, "Agent", "tc-4"), undefined);
  // If the Agent launch itself errored, the slot is refunded.
  await handlers.tool_execution_end({ toolName: "Agent", toolCallId: "tc-4", isError: true });
  assert.equal(await call(rulingInput, "Agent", "tc-5"), undefined);
  assert.equal((await call(rulingInput, "Agent", "tc-6"))?.block, true);

  // Unwrapping a distinct new ticket also resets the budget.
  assert.equal(await call({ command: "node ../build/scripts/unwrap.mjs 11 --base feature/x" }, "bash"), undefined);
  assert.equal(await call(rulingInput, "Agent", "tc-7"), undefined);
});

test("tests and checks are refused in bg_run and bg_run prompt guidelines steer them to bash", async () => {
  for (const command of [
    "pnpm vitest run src/foo.test.ts",
    "pnpm vitest related src/foo.ts --run --reporter=dot",
    "pnpm typecheck",
    "pnpm check",
    "pnpm format:check && pnpm test",
    "node --test '__tests__/*.test.mjs'",
    "npx tsc --noEmit",
    "oxlint src/",
    "pytest tests/",
    "cargo test",
    "go test ./...",
  ]) {
    assert.equal(isBackgroundTestOrCheckCall("bg_run", { command, isAgent: false }), true, command);
  }

  for (const command of [
    "pnpm dev",
    "pnpm vitest --watch",
    "vite serve",
    "storybook dev -p 6006",
    "docker compose up",
  ]) {
    assert.equal(isBackgroundTestOrCheckCall("bg_run", { command, isAgent: false }), false, command);
  }
  assert.equal(isBackgroundTestOrCheckCall("bg_run", { command: "pnpm test", isAgent: true }), false);
  assert.equal(isBackgroundTestOrCheckCall("bash", { command: "pnpm test" }), false);

  const { handlers, call } = loaded();
  const refused = await call({ name: "Run vitest", command: "pnpm vitest run", isAgent: false }, "bg_run", "tc-bg-1");
  assert.equal(refused?.block, true);
  assert.equal(refused?.reason, BG_TESTS_REFUSED);
  assert.equal(
    await call({ name: "Start dev server", command: "pnpm dev", isAgent: false }, "bg_run", "tc-bg-2"),
    undefined,
  );

  const systemPromptOptions = {
    toolGuidelines: {
      bg_run: [
        "Use bg_run instead of bash for commands expected to run for a long time, such as test suites, dev servers, watchers, or builds.",
        "Always set isAgent: true only when the background task launches an LLM/agent process; set isAgent: false for scripts, tests, dev servers, sleeps, and ordinary shell commands.",
      ],
    },
  };
  handlers.before_agent_start({ systemPromptOptions });
  assert.equal(systemPromptOptions.toolGuidelines.bg_run[0], BG_RUN_GUIDELINE);
  assert.doesNotMatch(systemPromptOptions.toolGuidelines.bg_run[1], /tests,/);

  // Calling rewriteBgRunToolGuidelines directly when no default rule was present prepends BG_RUN_GUIDELINE once.
  const custom = { bg_run: ["Keep name short."] };
  rewriteBgRunToolGuidelines(custom);
  rewriteBgRunToolGuidelines(custom);
  assert.deepEqual(custom.bg_run, [BG_RUN_GUIDELINE, "Keep name short."]);
});

test("build sessions suppress pi-advisor-flow planning guidelines and refuse ask_advisor while non-build sessions keep it", async () => {
  assert.equal(isBuildSessionName("laygo-builder-1"), true);
  assert.equal(isBuildSessionName("builder-2"), true);
  assert.equal(isBuildSessionName("plan-2433"), false);
  assert.equal(isBuildSessionName("laygo-orchestrator"), false);

  // Non-build session keeps ask_advisor and its guidelines intact.
  const nonBuild = loaded();
  const nonBuildPrompt = {
    sections: { advisor_invocation_settings: "Advisor invocation settings:\n- Call ask_advisor before planning." },
    toolGuidelines: { ask_advisor: ["Call ask_advisor with a draft."] },
  };
  nonBuild.handlers.before_agent_start({ systemPromptOptions: nonBuildPrompt });
  assert.ok("advisor_invocation_settings" in nonBuildPrompt.sections);
  assert.equal(await nonBuild.call({ question: "Review design" }, "ask_advisor", "tc-adv-ok"), undefined);

  // Build session detected via Herdr session name suppresses advisor prompt injection and blocks ask_advisor.
  const builderCtx = { sessionManager: { getSessionName: () => "laygo-builder-1" } };
  const build = loaded();
  const buildPrompt = {
    sections: {
      advisor_invocation_settings: "Advisor invocation settings:\n- Before committing to a plan, use ask_advisor.",
      other: "keep",
    },
    toolGuidelines: { ask_advisor: ["Call ask_advisor with a draft."] },
  };
  build.handlers.before_agent_start({ systemPromptOptions: buildPrompt }, builderCtx);
  assert.equal("advisor_invocation_settings" in buildPrompt.sections, false);
  assert.equal(buildPrompt.sections.other, "keep");
  assert.deepEqual(buildPrompt.toolGuidelines.ask_advisor, [ADVISOR_BUILD_GUIDELINE]);
  assert.deepEqual(buildPrompt.toolGuidelines.read, [READ_BUILD_GUIDELINE]);
  assert.deepEqual(buildPrompt.toolGuidelines.edit, [EDIT_BUILD_GUIDELINE]);

  const refused = await build.call({ draft: "5-part plan" }, "ask_advisor", "tc-adv-1", builderCtx);
  assert.equal(refused?.block, true);
  assert.equal(refused.reason, ADVISOR_IN_BUILD_REFUSED);

  // Also works when entering a build via unwrap.mjs even without a builder session name.
  const viaUnwrap = loaded();
  assert.equal(await viaUnwrap.call({ command: "node scripts/unwrap.mjs 2440 --base feature/x" }, "bash"), undefined);
  const refusedAfterUnwrap = await viaUnwrap.call({ draft: "plan" }, "ask_advisor", "tc-adv-2");
  assert.equal(refusedAfterUnwrap?.block, true);
  assert.equal(refusedAfterUnwrap.reason, ADVISOR_IN_BUILD_REFUSED);

  // Standalone helper safely handles missing sections/toolGuidelines.
  suppressAdvisorGuidelinesForBuild(undefined);
});

test("build sessions refuse monolithic review/builder subagents and blocking get_subagent_result waits", async () => {
  assert.equal(isDisallowedCoordinatorSubagent("Agent", { subagent_type: "review" }), true);
  assert.equal(isDisallowedCoordinatorSubagent("Agent", { subagent_type: "builder" }), true);
  assert.equal(isDisallowedCoordinatorSubagent("Agent", { subagent_type: "reviewer" }), false);
  assert.equal(isBlockingSubagentWait("get_subagent_result", { agent_id: "r1", wait: true }), true);
  assert.equal(isBlockingSubagentWait("get_subagent_result", { agent_id: "r1" }), false);

  const build = loaded();
  const builderCtx = { sessionManager: { getSessionName: () => "laygo-builder-1" } };

  const blockedReview = await build.call(
    { subagent_type: "review", prompt: "review PR #1" },
    "Agent",
    "tc-r1",
    builderCtx,
  );
  assert.equal(blockedReview?.block, true);
  assert.equal(blockedReview.reason, COORDINATOR_SUBAGENT_REFUSED);

  const allowedSpecialist = await build.call(
    { subagent_type: "reviewer", prompt: "axis review" },
    "Agent",
    "tc-r2",
    builderCtx,
  );
  assert.equal(allowedSpecialist, undefined);

  const blockedWait = await build.call(
    { agent_id: "review-1", wait: true },
    "get_subagent_result",
    "tc-w1",
    builderCtx,
  );
  assert.equal(blockedWait?.block, true);
  assert.equal(blockedWait.reason, BLOCKING_SUBAGENT_WAIT_REFUSED);

  const allowedFetch = await build.call({ agent_id: "review-1" }, "get_subagent_result", "tc-w2", builderCtx);
  assert.equal(allowedFetch, undefined);
});

test("masked check commands, mismatched subagent model overrides, and own-repo build skill reads are handled safely", async () => {
  assert.equal(isMaskedCheckCommand("bash", { command: "tsrs --noEmit | grep -v foo.ts || true" }), true);
  assert.equal(isMaskedCheckCommand("bash", { command: "vitest run a.test.ts || true" }), true);
  assert.equal(isMaskedCheckCommand("bash", { command: "pnpm check; true" }), true);
  assert.equal(isMaskedCheckCommand("bash", { command: "vitest run a.test.ts" }), false);
  assert.equal(isMaskedCheckCommand("bash", { command: "rg foo src/ | grep -v bar || true" }), false);

  assert.equal(
    isMismatchedSubagentOverride("Agent", {
      subagent_type: "reviewer",
      model: "antigravity/gemini-4-neon",
      thinking: "high",
    }),
    true,
  );
  assert.equal(
    isMismatchedSubagentOverride("Agent", {
      subagent_type: "reviewer-neon",
      model: "antigravity/gemini-4-neon",
      thinking: "high",
    }),
    false,
  );
  assert.equal(isMismatchedSubagentOverride("Agent", { subagent_type: "reviewer" }), false);

  const { call } = loaded();
  // Masked check commands are blocked cleanly.
  const masked = await call({ command: "./node_modules/.bin/vitest run foo.ts || true" }, "bash", "tc-m1");
  assert.equal(masked?.block, true);
  assert.equal(masked.reason, MASKED_CHECK_REFUSED);

  // Requesting Neon high via `reviewer` instead of `reviewer-neon` is blocked with actionable redirect.
  const wrongModel = await call(
    { subagent_type: "reviewer", model: "antigravity/gemini-4-neon", thinking: "high" },
    "Agent",
    "tc-ov1",
  );
  assert.equal(wrongModel?.block, true);
  assert.match(wrongModel.reason, /reviewer-neon/);

  // Reading @outputty/pi's own `skills/build/SKILL.md` in its repo does not poison non-build sessions.
  const ownRepoCtx = { cwd: "/home/ringolds/outputty/pi" };
  assert.equal(await call({ path: "skills/build/SKILL.md" }, "read", "tc-r-own", ownRepoCtx), undefined);
  assert.equal(await call({ path: "skills/plan/SKILL.md" }, "read", "tc-p-own", ownRepoCtx), undefined);
});
