import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  ADVISOR_BUILD_GUIDELINE,
  ADVISOR_IN_BUILD_REFUSED,
  attachBuildGuards,
  BG_RUN_GUIDELINE,
  BG_TESTS_REFUSED,
  BLOCKING_SUBAGENT_WAIT_REFUSED,
  BUILD_AUTO_CONTINUE_PROMPT,
  CODEMODE_GUIDELINES,
  COORDINATOR_SUBAGENT_REFUSED,
  FIND_ROOT_REFUSED,
  getMaxOracleRulings,
  hasTerminalBuildVerdict,
  injectRepoPathIntoCommand,
  isBackgroundTestOrCheckCall,
  isBlockingSubagentWait,
  isBuildSessionName,
  isDisallowedCoordinatorSubagent,
  isMaskedCheckCommand,
  isMismatchedSubagentOverride,
  isOracleRulingCall,
  LAYER_NEEDS_STEPS_REFUSED,
  MASKED_CHECK_REFUSED,
  MERGE_NEEDS_VALIDATOR_REFUSED,
  normalizeTodoInput,
  ORACLE_RULING_LIMIT_REFUSED,
  PLAN_INLINE_REFUSED,
  PLAN_NEEDS_REVIEWER_REFUSED,
  readsBuildSkill,
  readsPlanSkill,
  REVIEWER_GIT_DIFF_REFUSED,
  REVIEWER_WHOLE_SUITE_REFUSED,
  rewriteBgRunToolGuidelines,
  rewriteCodemodeToolGuidelines,
  STEP_MISSING_DOD_REFUSED,
  STEP_TOO_COARSE_REFUSED,
  TODO_SYNC_BEFORE_COMMIT_REFUSED,
  TODO_SYNC_BEFORE_REVIEW_REFUSED,
  suppressAdvisorGuidelinesForBuild,
  validateBuildTodoGranularity,
} from "../extensions/builder-runs.ts";
import { createDefaultOutputtyDeps } from "../extensions/index.ts";
import { createSubagentTracker, OUTPUTTY_EVENTS, type OutputtyDeps } from "../extensions/lib/deps.ts";
import { parseUnwrapCommand } from "../extensions/lib/shared.ts";
import { createRepoConfigPort } from "../skills/build/scripts/lib/setup.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function loaded(env: Record<string, string | undefined> = {}, overrides: Partial<OutputtyDeps> = {}) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const bus = overrides.bus ?? createEventBus();
  const subagents = overrides.subagents ?? createSubagentTracker(bus);
  const config = overrides.config ?? createRepoConfigPort();
  const pi = {
    events: bus,
    on: (event: string, handler: (...args: any[]) => any) => {
      handlers[event] = handler;
    },
  } as unknown as ExtensionAPI;
  const deps = createDefaultOutputtyDeps(pi, { ...overrides, bus, subagents, config, env });
  attachBuildGuards(pi, deps);
  return {
    handlers,
    bus,
    deps,
    call: (input: Record<string, unknown>, toolName = "read", toolCallId = "tc", ctx?: any) =>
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
  assert.equal(isDisallowedCoordinatorSubagent("Agent", { subagent_type: "general-purpose" }), false);
  assert.equal(isDisallowedCoordinatorSubagent("Agent", { subagent_type: "builder" }), false);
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
    const revInput: Record<string, unknown> = { subagent_type: "reviewer", prompt: "Review PR #1" };
    assert.equal(await call(revInput, "Agent", "tc-rev-inject", { cwd: repo }), undefined);
    assert.equal(revInput.model, "anthropic/claude-sonnet");
    assert.equal(revInput.thinking, "medium");
    assert.match(String(revInput.prompt), /<repo_agent_rules>/);
    assert.match(String(revInput.prompt), /Cite file:line on every finding\./);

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

  const todoInput: Record<string, any> = {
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
    const bashIn: Record<string, unknown> = { command: "pnpm test" };
    injectRepoPathIntoCommand(bashIn, repo);
    assert.match(String(bashIn.command), /^export PATH=".*node_modules\/\.bin.*:\$PATH"\npnpm test$/);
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

test("atomic-step todo granularity guards enforce DoD, reject coarse steps, and block edits on undecomposed layers", async () => {
  // Pure validateBuildTodoGranularity checks.
  assert.equal(validateBuildTodoGranularity({ action: "update", kind: "step", subject: "x" }), undefined);
  assert.equal(
    validateBuildTodoGranularity({ action: "create", kind: "step", subject: "Add parser" }),
    STEP_MISSING_DOD_REFUSED,
  );
  assert.equal(
    validateBuildTodoGranularity({ action: "create", kind: "fix", subject: "Fix null check", description: "   " }),
    STEP_MISSING_DOD_REFUSED,
  );
  assert.equal(
    validateBuildTodoGranularity({
      action: "create",
      tasks: [{ kind: "layer", subject: "L1", subtasks: [{ kind: "step", subject: "Wire handler" }] }],
    }),
    STEP_MISSING_DOD_REFUSED,
  );
  assert.equal(
    validateBuildTodoGranularity({
      action: "create",
      kind: "step",
      subject: "Add parser, wire CLI, update README",
      description: "DoD: node --test __tests__/parser.test.ts passes",
    }),
    STEP_TOO_COARSE_REFUSED,
  );
  assert.equal(
    validateBuildTodoGranularity({
      action: "create",
      kind: "step",
      subject: "Add parser and unit test",
      description: "DoD: node --test __tests__/parser.test.ts passes",
    }),
    undefined,
  );
  assert.equal(
    validateBuildTodoGranularity({
      action: "create",
      kind: "fix",
      subject: "Fix parser, CLI, and docs typos",
      description: "DoD: pnpm test passes",
    }),
    undefined,
  );
  assert.equal(validateBuildTodoGranularity({ action: "create", kind: "layer", subject: "L1: Core DI" }), undefined);

  // Non-build session does not enforce build todo granularity.
  const nonBuild = loaded();
  assert.equal(
    await nonBuild.call({ action: "create", kind: "step", subject: "Quick note" }, "mcp__piqado__todo_manage"),
    undefined,
  );

  // Build session enforces DoD, rejects coarse steps, blocks code edits on undecomposed layers while allowing tmp/.
  const { handlers, call } = loaded();
  const buildCtx = { sessionManager: { getSessionName: () => "app-builder-1" } };
  handlers.session_start({}, buildCtx);

  const missingDod = await call(
    { action: "create", kind: "step", subject: "Add guard" },
    "mcp__piqado__todo_manage",
    "tc-todo-1",
    buildCtx,
  );
  assert.equal(missingDod?.block, true);
  assert.equal(missingDod.reason, STEP_MISSING_DOD_REFUSED);

  const tooCoarse = await call(
    {
      action: "create",
      kind: "step",
      subject: "Add guard, update config, rewrite tests",
      description: "DoD: pnpm test",
    },
    "todo",
    "tc-todo-2",
    buildCtx,
  );
  assert.equal(tooCoarse?.block, true);
  assert.equal(tooCoarse.reason, STEP_TOO_COARSE_REFUSED);

  // Even before creating a layer (zero todos), editing code is blocked while tmp/ writes remain allowed.
  const zeroTodoEdit = await call({ path: "src/app.ts" }, "edit", "tc-edit-zero", buildCtx);
  assert.equal(zeroTodoEdit?.block, true);
  assert.equal(zeroTodoEdit.reason, LAYER_NEEDS_STEPS_REFUSED);
  assert.equal(await call({ path: "tmp/scratch.md" }, "write", "tc-tmp-zero", buildCtx), undefined);

  // Creating a layer without steps still blocks edit/write on code files, while allowing tmp/ writes.
  assert.equal(
    await call(
      { action: "create", kind: "layer", subject: "L1: Guard layer" },
      "mcp__piqado__todo_manage",
      "tc-layer-1",
      buildCtx,
    ),
    undefined,
  );
  const blockedEdit = await call({ path: "src/app.ts" }, "edit", "tc-edit-1", buildCtx);
  assert.equal(blockedEdit?.block, true);
  assert.equal(blockedEdit.reason, LAYER_NEEDS_STEPS_REFUSED);
  const blockedWrite = await call({ path: "/repo/src/new.ts" }, "write", "tc-write-1", buildCtx);
  assert.equal(blockedWrite?.block, true);
  assert.equal(blockedWrite.reason, LAYER_NEEDS_STEPS_REFUSED);

  // tmp/ writes and edits are allowed before steps exist.
  assert.equal(await call({ path: "tmp/scratch.md" }, "write", "tc-tmp-1", buildCtx), undefined);
  assert.equal(await call({ path: "/repo/tmp/notes.ts" }, "edit", "tc-tmp-2", buildCtx), undefined);

  // Creating a valid atomic step with DoD unlocks code edits.
  assert.equal(
    await call(
      {
        action: "create",
        kind: "step",
        subject: "Add granularity guard",
        description: "DoD: node --test __tests__/builder-runs.test.ts passes",
      },
      "mcp__piqado__todo_manage",
      "tc-step-1",
      buildCtx,
    ),
    undefined,
  );
  assert.equal(await call({ path: "src/app.ts" }, "edit", "tc-edit-2", buildCtx), undefined);
  assert.equal(await call({ path: "/repo/src/new.ts" }, "write", "tc-write-2", buildCtx), undefined);

  // After editing code, git commit and reviewer/publish are blocked until mcp__piqado__todo_manage updates status.
  const blockedCommit = await call({ command: "git commit -m 'step 1'" }, "bash", "tc-commit-1", buildCtx);
  assert.equal(blockedCommit?.block, true);
  assert.equal(blockedCommit.reason, TODO_SYNC_BEFORE_COMMIT_REFUSED);
  const blockedPub = await call(
    { command: "node scripts/review-prep.ts --pr 1 --ticket 1 --base main" },
    "bash",
    "tc-prep-1",
    buildCtx,
  );
  assert.equal(blockedPub?.block, true);
  assert.equal(blockedPub.reason, TODO_SYNC_BEFORE_REVIEW_REFUSED);
  const blockedRev = await call(
    { subagent_type: "reviewer", prompt: "Audit PR #1" },
    "Agent",
    "tc-rev-sync-1",
    buildCtx,
  );
  assert.equal(blockedRev?.block, true);
  assert.equal(blockedRev.reason, TODO_SYNC_BEFORE_REVIEW_REFUSED);

  // Updating todo status (including stripping leading # from todo_id) unlocks git commit and review.
  const upd: Record<string, unknown> = { action: "update", todo_id: "#td-1", status: "completed" };
  assert.equal(await call(upd, "mcp__piqado__todo_manage", "tc-upd-1", buildCtx), undefined);
  assert.equal(upd.todo_id, "td-1");
  assert.equal(await call({ command: "git commit -m 'step 1'" }, "bash", "tc-commit-2", buildCtx), undefined);
  assert.equal(
    await call({ command: "node scripts/review-prep.ts --pr 1 --ticket 1 --base main" }, "bash", "tc-prep-2", buildCtx),
    undefined,
  );

  // Ralph-loop gate: layer.ts merge is refused until an independent validator (reviewer/reviewer-neon) runs,
  // and any subsequent edit re-arms the gate until re-validated.
  const mergeBlocked = await call({ command: "node scripts/layer.ts merge 42" }, "bash", "tc-merge-1", buildCtx);
  assert.equal(mergeBlocked?.block, true);
  assert.equal(mergeBlocked.reason, MERGE_NEEDS_VALIDATOR_REFUSED);

  assert.equal(
    await call({ subagent_type: "reviewer", prompt: "Validate PR #42" }, "Agent", "tc-rev-val-1", buildCtx),
    undefined,
  );
  assert.equal(await call({ command: "node scripts/layer.ts merge 42" }, "bash", "tc-merge-2", buildCtx), undefined);

  assert.equal(await call({ path: "src/app.ts" }, "edit", "tc-edit-after-rev", buildCtx), undefined);
  const mergeReblocked = await call({ command: "node scripts/layer.ts merge 42" }, "bash", "tc-merge-3", buildCtx);
  assert.equal(mergeReblocked?.block, true);
  assert.equal(mergeReblocked.reason, MERGE_NEEDS_VALIDATOR_REFUSED);

  // Unwrapping a distinct new ticket resets layer/step counters.
  assert.equal(
    await call({ command: "node ../build/scripts/unwrap.ts 99 --base feature/x" }, "bash", "tc-unwrap-99", buildCtx),
    undefined,
  );
  assert.equal(
    await call(
      { action: "create", kind: "layer", subject: "L1: Next ticket" },
      "mcp__piqado__todo_manage",
      "tc-layer-2",
      buildCtx,
    ),
    undefined,
  );
  const blockedAgain = await call({ path: "src/app.ts" }, "edit", "tc-edit-3", buildCtx);
  assert.equal(blockedAgain?.block, true);
  assert.equal(blockedAgain.reason, LAYER_NEEDS_STEPS_REFUSED);
});

test("agent_before_settle coordinates subagents and compaction via deps.bus, activates on inline /skill:build, and enforces trailing VERDICT and 6-streak cap", async () => {
  const { handlers, bus, call } = loaded();
  const buildCtx = {
    sessionManager: { getSessionName: () => "repo-builder-1", getBranch: () => [] as unknown[] },
  };
  handlers.session_start({}, buildCtx);

  const settleEvent = (
    text: string,
    overrides: Partial<{
      outcome: string;
      continue: boolean;
      pendingMessages: unknown[];
      stopReason: string;
    }> = {},
    ctx: any = buildCtx,
    targetHandlers: Record<string, (...args: any[]) => any> = handlers,
  ) =>
    targetHandlers.agent_before_settle(
      {
        type: "agent_before_settle",
        entries: [],
        continue: overrides.continue ?? false,
        outcome: overrides.outcome ?? "completed",
        context: {
          contextMessages: [{ role: "assistant", content: text, stopReason: overrides.stopReason ?? "stop" }],
          pendingMessages: overrides.pendingMessages ?? [],
        },
      },
      ctx,
    );

  // Injects build-automation + atomic step + self-steering prompt rules.
  const promptPatch = handlers.before_agent_start({ systemPrompt: "Sys" }, buildCtx);
  assert.match(promptPatch.systemPrompt, /<build_automation>/);
  assert.match(promptPatch.systemPrompt, /kind: "step"/);
  assert.match(promptPatch.systemPrompt, /steer_session/);

  // Inline /skill:build input activates inBuild on a non-builder-named session.
  const inline = loaded();
  const inlineCtx = { sessionManager: { getSessionName: () => "main-session" } };
  inline.handlers.session_start({}, inlineCtx);
  assert.equal(settleEvent("Mid-work before skill", {}, inlineCtx, inline.handlers), undefined);
  assert.deepEqual(inline.handlers.input({ text: "/skill:build #2740" }), { action: "continue" });
  assert.equal(settleEvent("Mid-work after /skill:build", {}, inlineCtx, inline.handlers)?.continue, true);

  // <skill name="build"> in before_agent_start prompt also activates inBuild.
  const skillTag = loaded();
  skillTag.handlers.before_agent_start(
    { systemPrompt: "Sys", prompt: '<skill name="build">instructions</skill>' },
    inlineCtx,
  );
  assert.equal(settleEvent("Mid-work after skill tag", {}, inlineCtx, skillTag.handlers)?.continue, true);

  // Mid-build progress report without trailing VERDICT automatically continues.
  const res1 = settleEvent("### Current Status of #2740 (Not Merged Yet)\nRemaining work...");
  assert.equal(res1?.continue, true);
  assert.equal(res1.entries.at(-1).content, BUILD_AUTO_CONTINUE_PROMPT);

  // Trailing VERDICT: stops cleanly; non-trailing VERDICT: does not.
  assert.equal(hasTerminalBuildVerdict("VERDICT: MERGED #2740 PR #2744 - done\nStill more to do"), false);
  assert.equal(settleEvent("VERDICT: MERGED #2740 PR #2744 - done\nStill more to do")?.continue, true);
  assert.equal(settleEvent("VERDICT: MERGED #2740 PR #2744 - done"), undefined);
  assert.equal(settleEvent("VERDICT: PASS #2740 L1 of 2 PR #2744 - done"), undefined);
  assert.equal(settleEvent("VERDICT: CLOSED #2740 - filed #2745 (needs-planning): undecided"), undefined);
  assert.equal(settleEvent("Missing .pi/skills/review/SKILL.md — run /skill:init review."), undefined);
  assert.equal(settleEvent("Aborted", { stopReason: "aborted" }), undefined);
  assert.equal(settleEvent("Non-completed", { outcome: "error" }), undefined);

  // Subagent lifecycle events on deps.bus suppress and resume agent_before_settle cleanly.
  handlers.input({ text: "reset streak" });
  bus.emit("subagents:created", { id: "s1" });
  assert.equal(settleEvent("Waiting on created subagent"), undefined);
  bus.emit("subagents:completed", { id: "s1" });
  assert.equal(settleEvent("Resumed after completed")?.continue, true);

  bus.emit("subagents:started", { id: "s2" });
  assert.equal(settleEvent("Waiting on started subagent"), undefined);
  bus.emit("subagents:failed", { id: "s2" });
  assert.equal(settleEvent("Resumed after failed")?.continue, true);

  bus.emit("subagents:started", { id: "s3" });
  bus.emit("subagents:created", { id: "s4" });
  assert.equal(settleEvent("Waiting on multiple subagents"), undefined);
  bus.emit("subagents:disposed", {});
  assert.equal(settleEvent("Resumed after disposed")?.continue, true);

  // Compaction coordinates strictly via OUTPUTTY_EVENTS.COMPACT_SCHEDULED / COMPACT_DONE (not tool output spying).
  handlers.input({ text: "reset streak before compact test" });
  await handlers.tool_execution_end({ toolName: "compact_session", details: { scheduled: true } });
  assert.equal(settleEvent("Tool output alone does not suppress")?.continue, true);

  bus.emit(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, { reason: "Starting #2741" });
  assert.equal(settleEvent("Compacting now"), undefined);
  bus.emit(OUTPUTTY_EVENTS.COMPACT_DONE, {});
  assert.equal(settleEvent("Resumed after COMPACT_DONE")?.continue, true);

  // UI prompt depth suppresses and resumes.
  handlers.ui_prompt_start();
  assert.equal(settleEvent("Waiting UI prompt"), undefined);
  handlers.ui_prompt_end();

  // Bounded streak cap (6) prevents infinite loops even across intermediate tool calls; input or COMPACT_DONE resets it.
  handlers.input({ text: "reset streak before cap test" });
  for (let i = 0; i < 6; i++) {
    await handlers.tool_execution_end({ toolName: "respond", details: {} });
    assert.equal(settleEvent(`Pause #${i}`)?.continue, true);
  }
  assert.equal(settleEvent("Pause #7"), undefined);
  await handlers.tool_execution_end({ toolName: "bash", details: {} });
  assert.equal(settleEvent("Pause after tool stays stopped"), undefined);
  handlers.input({ text: "keep going" });
  assert.equal(settleEvent("Pause after input")?.continue, true);

  // Non-build or reviewer sessions never auto-continue.
  await call({ command: "echo hi" }, "bash", "tc-ok");
  const { handlers: revHandlers } = loaded();
  revHandlers.before_agent_start({ systemPrompt: "You are a read-only specialist reviewer." }, { sessionManager: {} });
  assert.equal(settleEvent("hi", {}, { sessionManager: {} }, revHandlers), undefined);

  // session_shutdown cleanly unsubscribes bus listeners.
  handlers.session_shutdown();
  bus.emit(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, { reason: "post-shutdown" });
  assert.equal(settleEvent("Post-shutdown COMPACT_SCHEDULED ignored")?.continue, true);
});

test("plan sessions mechanically require an adversarial reviewer on drafted tickets before tickets.ts file/batch", async () => {
  const { handlers, call } = loaded();
  const planCtx = { sessionManager: { getSessionName: () => "plan-decouple-stack" } };
  handlers.session_start({}, planCtx);

  // Filing before an adversarial reviewer runs is blocked.
  const blocked = await call(
    { command: "node references/tickets.ts file --title 't' --body-file tmp/issue.md --feature feature/x" },
    "bash",
    "tc-plan-file-1",
    planCtx,
  );
  assert.equal(blocked?.block, true);
  assert.equal(blocked.reason, PLAN_NEEDS_REVIEWER_REFUSED);

  // Spawning reviewer-neon (or reviewer) clears the gate for the current draft.
  assert.equal(
    await call({ subagent_type: "reviewer-neon", prompt: "Audit tmp/issue.md" }, "Agent", "tc-plan-rev-1", planCtx),
    undefined,
  );
  assert.equal(
    await call(
      { command: "node references/tickets.ts file --title 't' --body-file tmp/issue.md --feature feature/x" },
      "bash",
      "tc-plan-file-2",
      planCtx,
    ),
    undefined,
  );

  // Editing the draft markdown invalidates the review until re-reviewed.
  assert.equal(await call({ path: "tmp/issue.md" }, "edit", "tc-plan-edit-1", planCtx), undefined);
  const reblocked = await call(
    { command: "node references/tickets.ts batch --file tmp/ops.json" },
    "bash",
    "tc-plan-batch-1",
    planCtx,
  );
  assert.equal(reblocked?.block, true);
  assert.equal(reblocked.reason, PLAN_NEEDS_REVIEWER_REFUSED);

  // Build sessions filing needs-planning follow-up tickets are never blocked by the plan gate.
  const buildCtx = { sessionManager: { getSessionName: () => "repo-builder-1" } };
  handlers.session_start({}, buildCtx);
  assert.equal(
    await call(
      { command: "node references/tickets.ts file --title 'follow-up' --body-file tmp/f.md --feature feature/x" },
      "bash",
      "tc-build-file-1",
      buildCtx,
    ),
    undefined,
  );
});

test("reviewer Agent calls auto-cap max_turns to default or .pi/setup.json limits.reviewerMaxTurns", async () => {
  const repo = mkdtempSync(join(tmpdir(), "rev-max-turns-"));
  try {
    const { handlers, call } = loaded();
    const ctx = { cwd: repo, sessionManager: { getSessionName: () => "repo-builder-1" } };
    handlers.session_start({}, ctx);

    const r1: Record<string, unknown> = { subagent_type: "reviewer", prompt: "audit" };
    assert.equal(await call(r1, "Agent", "tc-rev-1", ctx), undefined);
    assert.equal(r1.max_turns, 16);

    const r2: Record<string, unknown> = { subagent_type: "reviewer-neon", prompt: "audit", max_turns: 80 };
    assert.equal(await call(r2, "Agent", "tc-rev-2", ctx), undefined);
    assert.equal(r2.max_turns, 20);

    const r3: Record<string, unknown> = { subagent_type: "reviewer", prompt: "audit", max_turns: 10 };
    assert.equal(await call(r3, "Agent", "tc-rev-3", ctx), undefined);
    assert.equal(r3.max_turns, 10);

    // Custom .pi/setup.json limits.reviewerMaxTurns and workerMaxTurns override default caps.
    const w1: Record<string, unknown> = { subagent_type: "general-purpose", prompt: "implement step 1" };
    assert.equal(await call(w1, "Agent", "tc-wrk-1", ctx), undefined);
    assert.equal(w1.max_turns, 24);

    mkdirSync(join(repo, ".pi"), { recursive: true });
    writeFileSync(
      join(repo, ".pi/setup.json"),
      JSON.stringify({ limits: { reviewerMaxTurns: 12, workerMaxTurns: 18 } }),
    );
    const r4: Record<string, unknown> = { subagent_type: "reviewer-neon", prompt: "audit", max_turns: 50 };
    assert.equal(await call(r4, "Agent", "tc-rev-4", ctx), undefined);
    assert.equal(r4.max_turns, 12);
    const w2: Record<string, unknown> = { subagent_type: "general-purpose", prompt: "implement step 2", max_turns: 60 };
    assert.equal(await call(w2, "Agent", "tc-wrk-2", ctx), undefined);
    assert.equal(w2.max_turns, 18);

    // before_agent_start injects exact QuickJS codemode contract into toolGuidelines.
    const opts: { toolGuidelines: Record<string, string[]> } = { toolGuidelines: { bg_run: [], codemode: [] } };
    handlers.before_agent_start({ systemPrompt: "sys", systemPromptOptions: opts }, ctx);
    for (const line of CODEMODE_GUIDELINES) assert.ok(opts.toolGuidelines.codemode.includes(line));
    rewriteCodemodeToolGuidelines(opts.toolGuidelines);
    assert.equal(opts.toolGuidelines.codemode.length, CODEMODE_GUIDELINES.length);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
