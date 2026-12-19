/**
 * Guards build sessions and shell execution and applies repo-configured `.pi/setup.json` agent models and rules:
 * 1. Refuses inline planning (`read` of `skills/plan/SKILL.md`) once `build` starts, pointing straight at
 *    `skills/herdr/scripts/session.ts plan`.
 * 2. Suppresses `pi-advisor-flow` planning prompts and refuses `ask_advisor` inside build sessions.
 * 3. Caps `oracle` ruling escalations per ticket (`.pi/setup.json` `agents.oracleMaxRulings` or
 *    `OUTPUTTY_MAX_ORACLE_RULINGS`, default `1`, never counting headless `auto` re-planning).
 * 4. Keeps tests, typechecks, linters, formatters, and checks in `bash` (never `bg_run` or masked `|| true`).
 * 5. Injects repo-configured `.pi/setup.json` `models` / `thinking` / `agents.<role>.rules` on `Agent` calls and
 *    shared `agents.rules` into `before_agent_start`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildChildEnv } from "../skills/build/scripts/lib/env.ts";
import { loadRepoSetup, resolveAgentConfig } from "../skills/build/scripts/lib/setup.ts";
import { parseUnwrapCommand, worktreeRootOf } from "./lib/shared.ts";
import { cdTargetOf } from "./symbol-searches.ts";

const DEFAULT_MAX_ORACLE_RULINGS = 1;

const HERDR_SESSION_SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "skills",
  "herdr",
  "scripts",
  "session.ts",
);

export const readsBuildSkill = (pathValue: unknown): boolean =>
  typeof pathValue === "string" && /(?:^|[\\/])skills[\\/]build[\\/]SKILL\.md$/.test(pathValue);

export const readsPlanSkill = (pathValue: unknown): boolean =>
  typeof pathValue === "string" && /(?:^|[\\/])skills[\\/]plan[\\/]SKILL\.md$/.test(pathValue);

export function isOracleRulingCall(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "Agent" || input.subagent_type !== "oracle") return false;
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  return !/\bticket\s+#?\d+\s*,\s*auto\b/i.test(prompt);
}

export const PLAN_INLINE_REFUSED =
  "Refused: do not plan inline inside a build session - keep contexts separate. " +
  `Start a dedicated Herdr planning session right away with: node ${HERDR_SESSION_SCRIPT} plan --slug <slug> --base <branch> --idea "<problem and ticket/PR refs already in context>" ` +
  "(or --ticket <n> --base <branch>), without investigating diffs, code, or issues in this session first.";

export const ORACLE_RULING_LIMIT_REFUSED =
  "Refused: oracle ruling budget already used for this ticket. " +
  "Oracle is a rare last resort (target 0 calls on most tickets, at most 1 batched ruling call per ticket). " +
  "Fix clear bugs and size/scope additions in this same ticket (blocked.md section 1: add a new kind: layer todo with end-state conditions and update ticket Done when), " +
  "or file a plain-English `needs-planning` follow-up per blocked.md section 2 and finish this ticket as-is when user input is genuinely required.";

export function getMaxOracleRulings(env: Record<string, string | undefined> = process.env, cwd?: string): number {
  const configured = cwd ? loadRepoSetup(cwd)?.agents?.oracleMaxRulings : undefined;
  if (typeof configured === "number" && Number.isSafeInteger(configured) && configured >= 0) return configured;
  const raw = env.OUTPUTTY_MAX_ORACLE_RULINGS;
  if (raw === undefined) return DEFAULT_MAX_ORACLE_RULINGS;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_MAX_ORACLE_RULINGS;
}

export const BG_RUN_GUIDELINE =
  "Use bash (not bg_run) for tests, typechecks, linters, formatters, and checks; reserve bg_run for persistent processes such as dev servers or watchers.";

export const BG_TESTS_REFUSED =
  "Refused: do not run tests or checks as a background task (`bg_run`). " +
  "Run tests, typechecks, linters, formatters, and checks synchronously in `bash` instead; " +
  "reserve `bg_run` for persistent processes such as dev servers or watchers.";

const WATCH_OR_SERVER = /(?:^|\s)(?:--watch|-w|watch|dev|serve|storybook|start-server)(?=\s|$)/i;
const TEST_OR_CHECK_RUNNER =
  /\b(?:vitest|jest|mocha|ava|pytest|playwright|cypress|rspec|phpunit|tsc|tsgo|eslint|oxlint|biome|prettier|knip|ruff|mypy|pyright|flake8|clippy|shellcheck)\b/i;
const NODE_TEST = /\bnode\s+(?:[^\n|&;]*\s)?--test\b/i;
const PKG_TEST_OR_CHECK =
  /\b(?:pnpm|npm|yarn|bun|deno|cargo|go|uv|poetry)\s+(?:run\s+)?(?:test|tests|test:[a-z0-9:_-]+|check|check:[a-z0-9:_-]+|typecheck|type-check|lint|lint:[a-z0-9:_-]+|format|format:[a-z0-9:_-]+|fmt|verify|vet|ci)\b/i;
const MASKED_EXIT =
  /(?:step-check\.(?:ts|mjs)|vitest|tsrs|tsc|oxlint|prettier|knip|pytest|ruff|mypy|pyright|node\s+--test|(?:pnpm|npm|yarn|bun|cargo|go)\s+(?:run\s+)?(?:test|tests|check|typecheck|lint|vet|clippy))[^\n;]*?(?:\|\|\s*(?:true|:)\b|;\s*true\b|\|\s*grep\s+-v\b)/i;

export function isBackgroundTestOrCheckCall(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "bg_run" || input.isAgent === true) return false;
  const command = typeof input.command === "string" ? input.command : "";
  if (!command.trim()) return false;
  if (WATCH_OR_SERVER.test(command) && !/\s--run\b/.test(command) && !/\bvitest\s+run\b/i.test(command)) return false;
  return TEST_OR_CHECK_RUNNER.test(command) || NODE_TEST.test(command) || PKG_TEST_OR_CHECK.test(command);
}

export function rewriteBgRunToolGuidelines(toolGuidelines: Record<string, string[]> | undefined): void {
  if (!toolGuidelines || !Array.isArray(toolGuidelines.bg_run)) return;
  let replaced = false;
  toolGuidelines.bg_run = toolGuidelines.bg_run.map((line) => {
    if (/use bg_run instead of bash/i.test(line)) {
      replaced = true;
      return BG_RUN_GUIDELINE;
    }
    return line.replace("for scripts, tests, dev servers", "for scripts, dev servers");
  });
  if (!replaced && !toolGuidelines.bg_run.includes(BG_RUN_GUIDELINE)) {
    toolGuidelines.bg_run.unshift(BG_RUN_GUIDELINE);
  }
}

export const isBuildSessionName = (name: unknown): boolean =>
  typeof name === "string" && /(?:^|-)builder-\d+$/i.test(name.trim());

export const ADVISOR_BUILD_GUIDELINE =
  "Do not call ask_advisor in a build session: the ticket is already planned; edit one subsystem at a time without whole-ticket upfront investigation.";

export const ADVISOR_IN_BUILD_REFUSED =
  "Refused: do not call `ask_advisor` inside a build session. " +
  "The ticket's Solution, Decisions, Done when, and Next files are already the plan - pick the first subsystem, " +
  "read only the 1-3 files it directly touches, edit, and run its targeted test immediately. " +
  "Settle routine questions and in-ticket scope additions via blocked.md section 1 (adding a visible layer todo + ticket end-state checks), " +
  "file a plain-English needs-planning follow-up only when user input is required (blocked.md section 2), or use `oracle` only on cross-cutting HALT/REACHES.";

export const COORDINATOR_SUBAGENT_REFUSED =
  "Refused: do not spawn a monolithic `review` or `builder` subagent inside a build session. " +
  'Fan out parallel `Agent({ subagent_type: "reviewer", ... })` calls (one per `.pi/skills/review-<axis>/SKILL.md`) ' +
  "and end your turn for grouped completion instead of waiting serially on one agent.";

export const BLOCKING_SUBAGENT_WAIT_REFUSED =
  "Refused: do not call `get_subagent_result` with `wait: true` inside a build session. " +
  "Background subagents notify automatically on completion; end your turn to receive grouped results, " +
  "then call `get_subagent_result({ agent_id })` without `wait: true` only when you need the full report.";

export const MASKED_CHECK_REFUSED =
  "Refused: do not suppress check exit codes or filter errors with `|| true`, `|| :`, `; true`, or `| grep -v`. " +
  "Fix the failure, run the targeted test file/directory directly, or record verified Base failures honestly.";

export function isDisallowedCoordinatorSubagent(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "Agent") return false;
  const kind = typeof input.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
  return kind === "review" || kind === "builder";
}

export const isBlockingSubagentWait = (toolName: string, input: Record<string, unknown>): boolean =>
  toolName === "get_subagent_result" && input.wait === true;

export const isMaskedCheckCommand = (toolName: string, input: Record<string, unknown>): boolean =>
  toolName === "bash" && typeof input.command === "string" && MASKED_EXIT.test(input.command);

export function mismatchedSubagentOverrideReason(
  subagentType: string,
  requestedModel: unknown,
  requestedThinking: unknown,
  configured?: { model?: string; thinking?: string },
): string {
  const asked = [requestedModel, requestedThinking].filter(Boolean).join(" / ");
  const pinned = [configured?.model, configured?.thinking].filter(Boolean).join(" / ");
  return (
    `Refused: \`${subagentType}\` is configured in .pi/setup.json as \`${pinned}\` and ignores conflicting overrides (${asked}); ` +
    "omit `model`/`thinking` or update .pi/setup.json so reported results match actual execution."
  );
}

/** Returns whether an `Agent` call passes a model or thinking override conflicting with `.pi/setup.json`. */
export function isMismatchedSubagentOverride(toolName: string, input: Record<string, unknown>, cwd?: string): boolean {
  if (toolName !== "Agent" || !cwd) return false;
  const subagentType = typeof input.subagent_type === "string" ? input.subagent_type.trim() : "";
  if (!subagentType) return false;
  const configured = resolveAgentConfig(loadRepoSetup(cwd), subagentType);
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const thinking = typeof input.thinking === "string" ? input.thinking.trim() : "";
  if (configured.model && model && model !== configured.model) return true;
  if (configured.thinking && thinking && thinking !== configured.thinking) return true;
  return false;
}

function isEditingOwnBuildSkill(pathValue: unknown, cwd: unknown): boolean {
  if (typeof pathValue !== "string" || typeof cwd !== "string" || !cwd) return false;
  return resolve(cwd, pathValue) === join(resolve(cwd), "skills", "build", "SKILL.md");
}

export function suppressAdvisorGuidelinesForBuild(
  systemPromptOptions: { sections?: Record<string, string>; toolGuidelines?: Record<string, string[]> } | undefined,
): void {
  if (!systemPromptOptions) return;
  if (systemPromptOptions.sections && "advisor_invocation_settings" in systemPromptOptions.sections) {
    delete systemPromptOptions.sections.advisor_invocation_settings;
  }
  if (systemPromptOptions.toolGuidelines && Array.isArray(systemPromptOptions.toolGuidelines.ask_advisor)) {
    systemPromptOptions.toolGuidelines.ask_advisor = [ADVISOR_BUILD_GUIDELINE];
  }
}

function applyAgentSetup(input: Record<string, unknown>, cwd: string): void {
  const subagentType = typeof input.subagent_type === "string" ? input.subagent_type.trim() : "";
  if (!subagentType) return;
  const configured = resolveAgentConfig(loadRepoSetup(cwd), subagentType);
  if (!input.model && configured.model) input.model = configured.model;
  if (!input.thinking && configured.thinking) input.thinking = configured.thinking;
  if (configured.rules.length > 0 && typeof input.prompt === "string" && !input.prompt.includes("<repo_agent_rules>")) {
    const block = `<repo_agent_rules>\n${configured.rules.map((r) => `- ${r}`).join("\n")}\n</repo_agent_rules>`;
    input.prompt = `${block}\n\n${input.prompt}`;
  }
}

export const FIND_ROOT_REFUSED =
  "Refused: do not run `find` across `/`, `~`, `/home`, `/usr`, or `/opt` (can hang 20+ minutes on remote mounts). " +
  "Use repo-local paths, `node_modules/.bin`, `runtimeBin` from `unwrap.ts`, or configured paths in `.pi/setup.json`.";

export const REVIEWER_GIT_DIFF_REFUSED =
  "Refused inside reviewer: `$TMP_DIR/diffs/*.patch` and `$TMP_DIR/diff.patch` already hold the PR diff; read them via `codemode` instead of re-running `git diff`.";

export const REVIEWER_WHOLE_SUITE_REFUSED =
  "Refused inside reviewer: do not run unconstrained whole-repo test suites; cite `$TMP_DIR/preflight.md` or pass targeted test file/root paths from `$TMP_DIR/brief.md`.";

export const isRootFindCommand = (toolName: string, input: Record<string, unknown>): boolean =>
  toolName === "bash" &&
  typeof input.command === "string" &&
  /(?:^|[;&|\n(]\s*)find\s+(?:\/(?:\s|$|;|&&|\|)|~(?=\s|$|\/)|\/(?:home|usr|opt)\b)/.test(input.command);

export const isReviewerBranchDiff = (toolName: string, input: Record<string, unknown>): boolean =>
  toolName === "bash" &&
  typeof input.command === "string" &&
  /\bgit\s+(?:-C\s+\S+\s+)?diff\b/.test(input.command) &&
  !/--(?:name-only|name-status|numstat|stat)\b/.test(input.command);

export const isReviewerWholeSuite = (toolName: string, input: Record<string, unknown>): boolean => {
  if (toolName !== "bash" || typeof input.command !== "string") return false;
  const cmd = input.command.trim();
  if (!/\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?tests?\b|\bvitest\s+run\b/i.test(cmd)) return false;
  if (/--(?:project|filter)\b|\.(?:test|spec)\.[cm]?[jt]sx?|\/(?:__tests__|tests?)\b/i.test(cmd)) return false;
  return true;
};

/** Prepends configured runtime/Node/pnpm `PATH` entries to repo `bash` calls unless `PATH=` is already set. */
export function injectRepoPathIntoCommand(input: Record<string, unknown>, cwd?: string): void {
  if (!cwd || typeof input.command !== "string" || !input.command.trim()) return;
  if (/^\s*(?:export\s+)?PATH=/.test(input.command)) return;
  const targetDir = cdTargetOf(input.command, cwd) ?? cwd;
  const repoRoot = worktreeRootOf(targetDir) ?? targetDir;
  const hasRuntime =
    existsSync(join(repoRoot, ".nvmrc")) ||
    existsSync(join(repoRoot, ".pi", "setup.json")) ||
    existsSync(join(repoRoot, "node_modules", ".bin"));
  if (!hasRuntime) return;
  const injected = buildChildEnv(repoRoot, { PATH: "" }).PATH;
  if (!injected) return;
  const quoted = injected.replace(/"/g, '\\"');
  input.command = `export PATH="${quoted}:$PATH"\n${input.command}`;
}

/** Strips accidental leading `#` from piqado/bridge todo IDs so lookup matches cleanly. */
export function normalizeTodoInput(toolName: string, input: Record<string, unknown>): void {
  if (toolName !== "todo" && toolName !== "mcp__piqado__todo_manage") return;
  const cleanId = (val: unknown) => (typeof val === "string" ? val.replace(/^#(?=[A-Za-z0-9_-]+)/, "").trim() : val);
  if (typeof input.id === "string") input.id = cleanId(input.id);
  if (typeof input.parentId === "string") input.parentId = cleanId(input.parentId);
  if (typeof input.parent_id === "string") input.parent_id = cleanId(input.parent_id);
  for (const listKey of ["blockedBy", "blocked_by", "addBlockedBy", "removeBlockedBy"] as const) {
    if (Array.isArray(input[listKey])) input[listKey] = (input[listKey] as unknown[]).map(cleanId);
  }
  if (Array.isArray(input.updates)) {
    for (const item of input.updates) {
      if (item && typeof item === "object" && "id" in item) {
        (item as Record<string, unknown>).id = cleanId((item as Record<string, unknown>).id);
      }
    }
  }
}

const TOOL_GUARDS: Array<{
  buildOnly?: boolean;
  reviewerOnly?: boolean;
  match: (toolName: string, input: Record<string, unknown>, cwd?: string) => boolean;
  reason: string | ((input: Record<string, unknown>, cwd?: string) => string);
}> = [
  { match: isRootFindCommand, reason: FIND_ROOT_REFUSED },
  { reviewerOnly: true, match: isReviewerBranchDiff, reason: REVIEWER_GIT_DIFF_REFUSED },
  { reviewerOnly: true, match: isReviewerWholeSuite, reason: REVIEWER_WHOLE_SUITE_REFUSED },
  { match: isBackgroundTestOrCheckCall, reason: BG_TESTS_REFUSED },
  { match: isMaskedCheckCommand, reason: MASKED_CHECK_REFUSED },
  {
    match: isMismatchedSubagentOverride,
    reason: (input, cwd) => {
      const role = String(input.subagent_type);
      const configured = cwd ? resolveAgentConfig(loadRepoSetup(cwd), role) : undefined;
      return mismatchedSubagentOverrideReason(role, input.model, input.thinking, configured);
    },
  },
  { buildOnly: true, match: (toolName) => toolName === "ask_advisor", reason: ADVISOR_IN_BUILD_REFUSED },
  { buildOnly: true, match: isDisallowedCoordinatorSubagent, reason: COORDINATOR_SUBAGENT_REFUSED },
  { buildOnly: true, match: isBlockingSubagentWait, reason: BLOCKING_SUBAGENT_WAIT_REFUSED },
];

/** CQRS builder-runs service split strictly into read-only `queries` and void-returning `commands`. */
function createBuilderRunsService(env: Record<string, string | undefined>) {
  let inBuildSession = false;
  let inReviewerSession = false;
  let oracleRulingsInTicket = 0;
  let activeTicket: string | null = null;
  const pendingOracleCallIds = new Set<string>();

  const guardDecision = (
    toolName: string,
    input: Record<string, unknown>,
    cwd?: string,
  ): { block: true; reason: string } | undefined => {
    for (const guard of TOOL_GUARDS) {
      if (guard.buildOnly && !inBuildSession) continue;
      if (guard.reviewerOnly && !inReviewerSession) continue;
      if (guard.match(toolName, input, cwd)) {
        return { block: true, reason: typeof guard.reason === "function" ? guard.reason(input, cwd) : guard.reason };
      }
    }
    if (
      toolName === "read" &&
      inBuildSession &&
      readsPlanSkill(input.path) &&
      !isEditingOwnBuildSkill(input.path, cwd)
    ) {
      return { block: true, reason: PLAN_INLINE_REFUSED };
    }
    if (isOracleRulingCall(toolName, input) && oracleRulingsInTicket >= getMaxOracleRulings(env, cwd)) {
      return { block: true, reason: ORACLE_RULING_LIMIT_REFUSED };
    }
    return undefined;
  };

  return {
    queries: {
      inBuildSession: () => inBuildSession,
      guardDecision,
      shouldEnterBuildFromRead: (toolName: string, input: Record<string, unknown>, cwd?: string) =>
        toolName === "read" && readsBuildSkill(input.path) && !isEditingOwnBuildSkill(input.path, cwd),
      unwrapTarget: (toolName: string, input: Record<string, unknown>) =>
        toolName === "bash" || toolName === "codemode"
          ? parseUnwrapCommand(toolName === "bash" ? input.command : input.code)
          : null,
      isOracleCall: isOracleRulingCall,
      systemPromptRulesBlock(systemPrompt: unknown, cwd?: string): string | undefined {
        const rules = cwd ? (loadRepoSetup(cwd)?.agents?.rules ?? []) : [];
        if (rules.length > 0 && typeof systemPrompt === "string" && !systemPrompt.includes("<repo_agent_rules>")) {
          return `${systemPrompt}\n\n<repo_agent_rules>\n${rules.map((r: string) => `- ${r}`).join("\n")}\n</repo_agent_rules>`;
        }
        return undefined;
      },
    },
    commands: {
      resetSession(ctx: { sessionManager?: { getSessionName?: () => string | undefined } } | undefined) {
        const name = ctx?.sessionManager?.getSessionName?.();
        inBuildSession = isBuildSessionName(name);
        inReviewerSession = typeof name === "string" && /^review-/i.test(name.trim());
        oracleRulingsInTicket = 0;
        activeTicket = null;
        pendingOracleCallIds.clear();
      },
      syncContextFlags(
        ctx: { sessionManager?: { getSessionName?: () => string | undefined } } | undefined,
        systemPrompt?: unknown,
      ) {
        const name = ctx?.sessionManager?.getSessionName?.();
        if (isBuildSessionName(name)) inBuildSession = true;
        if (
          (typeof name === "string" && /^review-/i.test(name.trim())) ||
          (typeof systemPrompt === "string" && /You are a read-only .*specialist reviewer/i.test(systemPrompt))
        ) {
          inReviewerSession = true;
        }
      },
      enterBuildSession() {
        inBuildSession = true;
      },
      onCompact(ctx: { sessionManager?: { getSessionName?: () => string | undefined } } | undefined) {
        if (isBuildSessionName(ctx?.sessionManager?.getSessionName?.())) inBuildSession = true;
        pendingOracleCallIds.clear();
      },
      rewriteSystemOptions(systemPromptOptions?: {
        sections?: Record<string, string>;
        toolGuidelines?: Record<string, string[]>;
      }) {
        rewriteBgRunToolGuidelines(systemPromptOptions?.toolGuidelines);
        if (inBuildSession) suppressAdvisorGuidelinesForBuild(systemPromptOptions);
      },
      applyAgentMetadata(input: Record<string, unknown>, cwd?: string) {
        if (cwd) applyAgentSetup(input, cwd);
      },
      recordUnwrap(target: { ticket: string; isLayer: boolean }) {
        inBuildSession = true;
        if (!target.isLayer && target.ticket !== activeTicket) {
          activeTicket = target.ticket;
          oracleRulingsInTicket = 0;
          pendingOracleCallIds.clear();
        }
      },
      reserveOracleSlot(toolCallId: unknown) {
        oracleRulingsInTicket += 1;
        if (typeof toolCallId === "string" && toolCallId) pendingOracleCallIds.add(toolCallId);
      },
      settleAgentCall(event: { toolName: string; toolCallId?: unknown; isError?: boolean }) {
        if (event.toolName !== "Agent") return;
        if (typeof event.toolCallId !== "string" || !pendingOracleCallIds.delete(event.toolCallId)) return;
        if (event.isError && oracleRulingsInTicket > 0) oracleRulingsInTicket -= 1;
      },
    },
  };
}

/** Refuses inline planning, suppresses advisor re-planning in builds, caps `oracle` rulings, and applies `.pi/setup.json`. */
export default function orchestrateBuilderRuns(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
): void {
  const { queries, commands } = createBuilderRunsService(env);
  pi.on("before_agent_start", (event, ctx) => {
    commands.syncContextFlags(ctx, event.systemPrompt);
    commands.rewriteSystemOptions(event.systemPromptOptions as any);
    const systemPrompt = queries.systemPromptRulesBlock(event.systemPrompt, ctx?.cwd);
    if (systemPrompt) return { systemPrompt };
  });
  pi.on("session_start", (_event, ctx) => commands.resetSession(ctx));
  pi.on("session_compact", (_event, ctx) => commands.onCompact(ctx));
  pi.on("tool_call", async (event, ctx) => {
    commands.syncContextFlags(ctx);
    const input = (event.input ?? {}) as Record<string, unknown>;
    const cwd = ctx?.cwd;
    normalizeTodoInput(event.toolName, input);

    const blocked = queries.guardDecision(event.toolName, input, cwd);
    if (blocked) return blocked;

    if (event.toolName === "bash") injectRepoPathIntoCommand(input, cwd);
    if (event.toolName === "Agent") commands.applyAgentMetadata(input, cwd);
    if (queries.shouldEnterBuildFromRead(event.toolName, input, cwd)) {
      commands.enterBuildSession();
      return;
    }
    const target = queries.unwrapTarget(event.toolName, input);
    if (target) {
      commands.recordUnwrap(target);
      return;
    }
    if (queries.isOracleCall(event.toolName, input)) {
      commands.reserveOracleSlot(event.toolCallId);
    }
  });
  pi.on("tool_execution_end", async (event) => commands.settleAgentCall(event));
}
