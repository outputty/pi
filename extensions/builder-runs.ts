/**
 * Guards build sessions and shell execution against four costly leaks:
 * 1. Refuses inline planning (`read` of `skills/plan/SKILL.md`) once `build` starts, pointing straight at
 *    `skills/herdr/scripts/session.mjs plan`.
 * 2. Suppresses `pi-advisor-flow` planning prompts and refuses `ask_advisor` inside build sessions so builders do not
 *    burn 10+ minutes reading the whole repo to draft a pre-edit plan for a ticket that is already planned.
 * 3. Caps `oracle` ruling escalations to at most one per ticket (default `1`, never counting headless `auto`
 *    re-planning) so build sessions fix clear local findings and settle routine rulings directly instead of calling
 *    `oracle` on every finding.
 * 4. Rewrites `bg_run`'s system-prompt guideline and refuses running tests, typechecks, linters, formatters, or checks
 *    via `bg_run` so they run synchronously in `bash` instead of as background tasks.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUnwrapCommand } from "./context-cap.ts";

const DEFAULT_MAX_ORACLE_RULINGS = 1;

const HERDR_SESSION_SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "skills",
  "herdr",
  "scripts",
  "session.mjs",
);

/**
 * Returns whether a `read` path targets the `build` skill's `SKILL.md`.
 *
 * @example
 * readsBuildSkill("/pkg/skills/build/SKILL.md") // true
 */
export function readsBuildSkill(pathValue: unknown): boolean {
  return typeof pathValue === "string" && /(?:^|[\\/])skills[\\/]build[\\/]SKILL\.md$/.test(pathValue);
}

/**
 * Returns whether a `read` path targets the `plan` skill's `SKILL.md`.
 *
 * @example
 * readsPlanSkill("/pkg/skills/plan/SKILL.md") // true
 */
export function readsPlanSkill(pathValue: unknown): boolean {
  return typeof pathValue === "string" && /(?:^|[\\/])skills[\\/]plan[\\/]SKILL\.md$/.test(pathValue);
}

/**
 * Returns whether a tool call is a non-`auto` `oracle` ruling escalation via `@tintinweb/pi-subagents`'s `Agent` tool.
 *
 * Headless auto re-planning prompts (`ticket <n>, auto, ...`) are excluded so drift/HALT re-planning stays unaffected.
 *
 * @example
 * isOracleRulingCall("Agent", { subagent_type: "oracle", prompt: "Rule on #42 conflict" }) // true
 * isOracleRulingCall("Agent", { subagent_type: "oracle", prompt: "ticket 42, auto, Why: drift, What: re-align" }) // false
 */
export function isOracleRulingCall(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "Agent") return false;
  if (input.subagent_type !== "oracle") return false;
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  if (/\bticket\s+#?\d+\s*,\s*auto\b/i.test(prompt)) return false;
  return true;
}

/** The reason inline planning inside a build session is refused, pointing straight at `session.mjs`. */
export const PLAN_INLINE_REFUSED =
  "Refused: do not plan inline inside a build session - keep contexts separate. " +
  `Start a dedicated Herdr planning session right away with: node ${HERDR_SESSION_SCRIPT} plan --slug <slug> --base <branch> --idea "<problem and ticket/PR refs already in context>" ` +
  "(or --ticket <n> --base <branch>), without investigating diffs, code, or issues in this session first.";

/** The reason a repeated `oracle` ruling call in the same ticket is refused. */
export const ORACLE_RULING_LIMIT_REFUSED =
  "Refused: oracle ruling budget already used for this ticket. " +
  "Oracle is a rare last resort (target 0 calls on most tickets, at most 1 batched ruling call per ticket). " +
  "Fix clear local bugs and prd.md / trd.md / glossary.md violations directly, settle routine questions via blocked.md section 1 " +
  "(ticket Decisions, prd.md / trd.md / glossary.md, sibling code, or simpler shape), or call ask directly if the choice changes what the user sees or ships.";

/** Returns the per-ticket oracle ruling limit from `OUTPUTTY_MAX_ORACLE_RULINGS`, defaulting to `1`. */
export function getMaxOracleRulings(env: Record<string, string | undefined> = process.env): number {
  const raw = env.OUTPUTTY_MAX_ORACLE_RULINGS;
  if (raw === undefined) return DEFAULT_MAX_ORACLE_RULINGS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return DEFAULT_MAX_ORACLE_RULINGS;
  return parsed;
}

/** Guideline replacing `pi-background-tasks`'s default rule that steered test suites into `bg_run`. */
export const BG_RUN_GUIDELINE =
  "Use bash (not bg_run) for tests, typechecks, linters, formatters, and checks; reserve bg_run for persistent processes such as dev servers or watchers.";

/** The reason running tests or checks via `bg_run` is refused. */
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

/**
 * Returns whether a `bg_run` call attempts to run non-watch tests or checks in the background instead of in `bash`.
 *
 * @example
 * isBackgroundTestOrCheckCall("bg_run", { command: "pnpm vitest run", isAgent: false }) // true
 * isBackgroundTestOrCheckCall("bg_run", { command: "pnpm dev", isAgent: false }) // false
 */
export function isBackgroundTestOrCheckCall(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "bg_run") return false;
  if (input.isAgent === true) return false;
  const command = typeof input.command === "string" ? input.command : "";
  if (!command.trim()) return false;
  if (WATCH_OR_SERVER.test(command) && !/\s--run\b/.test(command) && !/\bvitest\s+run\b/i.test(command)) return false;
  return TEST_OR_CHECK_RUNNER.test(command) || NODE_TEST.test(command) || PKG_TEST_OR_CHECK.test(command);
}

/**
 * Rewrites `pi-background-tasks`'s `bg_run` prompt guidelines in place so sessions run tests and checks in `bash`.
 *
 * @example
 * rewriteBgRunToolGuidelines({ bg_run: ["Use bg_run instead of bash for commands expected to run for a long time, such as test suites, dev servers, watchers, or builds."] })
 */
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

/**
 * Returns whether a Pi session name identifies a Herdr build pane (`<repo>-builder-<k>`).
 *
 * @example
 * isBuildSessionName("laygo-builder-1") // true
 * isBuildSessionName("plan-2433") // false
 */
export function isBuildSessionName(name: unknown): boolean {
  return typeof name === "string" && /(?:^|-)builder-\d+$/i.test(name.trim());
}

/** Guideline replacing `ask_advisor` prompts during build sessions so already-planned tickets execute incrementally. */
export const ADVISOR_BUILD_GUIDELINE =
  "Do not call ask_advisor in a build session: the ticket is already planned; edit one subsystem at a time without whole-ticket upfront investigation.";

export const READ_BUILD_GUIDELINE =
  'For 2+ files or symbol lookups, batch into one codemode({ code: "const [a,b] = await Promise.all([tools.read(...), tools.lsp(...)]); return {a,b};" }) call instead of serial read turns.';

export const EDIT_BUILD_GUIDELINE =
  "Prefer { startLine, endLine, newText } using line numbers from read output instead of quoting multi-line oldText.";

/** The reason spawning a monolithic `review` or `builder` coordinator subagent inside a build session is refused. */
export const COORDINATOR_SUBAGENT_REFUSED =
  "Refused: do not spawn a monolithic `review` or `builder` subagent inside a build session. " +
  'Fan out parallel `Agent({ subagent_type: "reviewer", ... })` calls (one per `.pi/skills/review-<axis>/SKILL.md`) ' +
  "and end your turn for grouped completion instead of waiting serially on one agent.";

/** The reason blocking `get_subagent_result({ wait: true })` inside a build session is refused. */
export const BLOCKING_SUBAGENT_WAIT_REFUSED =
  "Refused: do not call `get_subagent_result` with `wait: true` inside a build session. " +
  "Background subagents notify automatically on completion; end your turn to receive grouped results, " +
  "then call `get_subagent_result({ agent_id })` without `wait: true` only when you need the full report.";

/** Returns whether a tool call spawns a disallowed `review` or `builder` coordinator subagent. */
export function isDisallowedCoordinatorSubagent(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "Agent") return false;
  const kind = typeof input.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
  return kind === "review" || kind === "builder";
}

/** Returns whether a tool call blocks synchronously via `get_subagent_result({ wait: true })`. */
export function isBlockingSubagentWait(toolName: string, input: Record<string, unknown>): boolean {
  return toolName === "get_subagent_result" && input.wait === true;
}

/** The reason masking a test, typecheck, or lint exit code via `|| true` or `grep -v` is refused. */
export const MASKED_CHECK_REFUSED =
  "Refused: do not suppress check exit codes or filter errors with `|| true`, `|| :`, `; true`, or `| grep -v`. " +
  "Fix the failure, run the targeted test file/directory directly, or record verified Base failures honestly.";

/** The reason passing a mismatched model or thinking override to a pinned agent is refused. */
export function mismatchedSubagentOverrideReason(
  subagentType: string,
  requestedModel: unknown,
  requestedThinking: unknown,
): string {
  const asked = [requestedModel, requestedThinking].filter(Boolean).join(" / ");
  if (subagentType === "reviewer") {
    return (
      `Refused: \`reviewer\` pins \`antigravity/gemini-4-hydrogen\` / \`medium\` and ignores caller overrides (${asked}). ` +
      'Use `subagent_type: "reviewer-neon"` for Neon high review, or omit `model`/`thinking` to run `reviewer` on Hydrogen medium.'
    );
  }
  return `Refused: \`${subagentType}\` pins its own model/thinking in frontmatter and ignores caller overrides (${asked}); omit \`model\`/\`thinking\` so reported results match actual execution.`;
}

const PINNED_AGENT_MODELS: Record<string, { model: string; thinking: string }> = {
  reviewer: { model: "antigravity/gemini-4-hydrogen", thinking: "medium" },
  "reviewer-neon": { model: "antigravity/gemini-4-neon", thinking: "high" },
  scout: { model: "antigravity/gemini-4-hydrogen", thinking: "medium" },
  oracle: { model: "antigravity/gemini-4-neon", thinking: "high" },
};

/** Returns whether an `Agent` call passes an incompatible `model` or `thinking` override to a frontmatter-pinned agent. */
export function isMismatchedSubagentOverride(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "Agent") return false;
  const subagentType = typeof input.subagent_type === "string" ? input.subagent_type.trim() : "";
  const pinned = PINNED_AGENT_MODELS[subagentType];
  if (!pinned) return false;
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const thinking = typeof input.thinking === "string" ? input.thinking.trim() : "";
  if (model && model !== pinned.model) return true;
  if (thinking && thinking !== pinned.thinking) return true;
  return false;
}

const MASKED_EXIT =
  /(?:step-check\.mjs|vitest|tsrs|tsc|oxlint|prettier|knip|node\s+--test|(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test|check|typecheck|lint))[^\n;]*?(?:\|\|\s*(?:true|:)\b|;\s*true\b|\|\s*grep\s+-v\b)/i;

/**
 * Returns whether a `bash` command masks a test, typecheck, or lint failure with `|| true` or `grep -v`.
 *
 * @example
 * isMaskedCheckCommand("bash", { command: "tsrs --noEmit | grep -v foo.ts || true" }) // true
 * isMaskedCheckCommand("bash", { command: "vitest run a.test.ts" }) // false
 */
export function isMaskedCheckCommand(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== "bash") return false;
  const command = typeof input.command === "string" ? input.command : "";
  return MASKED_EXIT.test(command);
}

/**
 * Returns whether `input.path` reads `@outputty/pi`'s own source copy inside `cwd` rather than an installed build skill.
 */
function isEditingOwnBuildSkill(pathValue: unknown, cwd: unknown): boolean {
  if (typeof pathValue !== "string" || typeof cwd !== "string" || !cwd) return false;
  return resolve(cwd, pathValue) === join(resolve(cwd), "skills", "build", "SKILL.md");
}
/** The reason `ask_advisor` is refused inside a build session. */
export const ADVISOR_IN_BUILD_REFUSED =
  "Refused: do not call `ask_advisor` inside a build session. " +
  "The ticket's Solution, Decisions, Done when, and Next files are already the plan - pick the first subsystem, " +
  "read only the 1-3 files it directly touches, edit, and run its targeted test immediately. " +
  "Settle routine questions via blocked.md section 1, call `ask` for user-facing choices, or use `oracle` only on HALT/REACHES.";

/**
 * Strips `pi-advisor-flow` planning prompts during build sessions so builders do not pre-read the whole repo to draft
 * an upfront advisor plan for an already-planned ticket.
 *
 * @example
 * suppressAdvisorGuidelinesForBuild({ sections: { advisor_invocation_settings: "..." }, toolGuidelines: { ask_advisor: ["..."] } })
 */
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
  if (systemPromptOptions.toolGuidelines) {
    systemPromptOptions.toolGuidelines.read = [READ_BUILD_GUIDELINE];
    systemPromptOptions.toolGuidelines.edit = [EDIT_BUILD_GUIDELINE];
  }
}

/** Refuses inline planning, suppresses advisor re-planning in builds, caps `oracle` rulings, and keeps tests in `bash`. */
export default function orchestrateBuilderRuns(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
): void {
  const maxOracleRulings = getMaxOracleRulings(env);
  let inBuildSession = false;
  let oracleRulingsInTicket = 0;
  let activeTicket: string | null = null;
  const pendingOracleCallIds = new Set<string>();

  const detectBuildSession = (ctx: { sessionManager?: { getSessionName?: () => string | undefined } } | undefined) => {
    if (isBuildSessionName(ctx?.sessionManager?.getSessionName?.())) inBuildSession = true;
  };

  pi.on("before_agent_start", (event, ctx) => {
    detectBuildSession(ctx);
    rewriteBgRunToolGuidelines(event.systemPromptOptions?.toolGuidelines);
    if (inBuildSession) {
      suppressAdvisorGuidelinesForBuild(
        event.systemPromptOptions as
          { sections?: Record<string, string>; toolGuidelines?: Record<string, string[]> } | undefined,
      );
    }
  });

  pi.on("session_start", (_event, ctx) => {
    detectBuildSession(ctx);
    oracleRulingsInTicket = 0;
    activeTicket = null;
    pendingOracleCallIds.clear();
  });

  pi.on("session_compact", (_event, ctx) => {
    detectBuildSession(ctx);
    oracleRulingsInTicket = 0;
    pendingOracleCallIds.clear();
  });

  pi.on("tool_call", async (event, ctx) => {
    detectBuildSession(ctx);
    const input = (event.input ?? {}) as Record<string, unknown>;

    if (isBackgroundTestOrCheckCall(event.toolName, input)) {
      return { block: true, reason: BG_TESTS_REFUSED };
    }

    if (isMaskedCheckCommand(event.toolName, input)) {
      return { block: true, reason: MASKED_CHECK_REFUSED };
    }

    if (isMismatchedSubagentOverride(event.toolName, input)) {
      return {
        block: true,
        reason: mismatchedSubagentOverrideReason(String(input.subagent_type), input.model, input.thinking),
      };
    }

    if (inBuildSession && event.toolName === "ask_advisor") {
      return { block: true, reason: ADVISOR_IN_BUILD_REFUSED };
    }

    if (inBuildSession && isDisallowedCoordinatorSubagent(event.toolName, input)) {
      return { block: true, reason: COORDINATOR_SUBAGENT_REFUSED };
    }

    if (inBuildSession && isBlockingSubagentWait(event.toolName, input)) {
      return { block: true, reason: BLOCKING_SUBAGENT_WAIT_REFUSED };
    }

    if (event.toolName === "read") {
      if (readsBuildSkill(input.path) && !isEditingOwnBuildSkill(input.path, ctx?.cwd)) {
        inBuildSession = true;
        return;
      }
      if (inBuildSession && readsPlanSkill(input.path)) return { block: true, reason: PLAN_INLINE_REFUSED };
      return;
    }

    if (event.toolName === "bash" || event.toolName === "codemode") {
      const source = event.toolName === "bash" ? input.command : input.code;
      const target = parseUnwrapCommand(source);
      if (target) {
        inBuildSession = true;
        if (!target.isLayer && target.ticket !== activeTicket) {
          activeTicket = target.ticket;
          oracleRulingsInTicket = 0;
          pendingOracleCallIds.clear();
        }
      }
      return;
    }

    if (!isOracleRulingCall(event.toolName, input)) return;
    if (oracleRulingsInTicket >= maxOracleRulings) {
      return { block: true, reason: ORACLE_RULING_LIMIT_REFUSED };
    }
    oracleRulingsInTicket += 1;
    if (typeof event.toolCallId === "string" && event.toolCallId) {
      pendingOracleCallIds.add(event.toolCallId);
    }
  });

  pi.on("tool_execution_end", async (event) => {
    if (event.toolName !== "Agent") return;
    if (typeof event.toolCallId !== "string" || !pendingOracleCallIds.delete(event.toolCallId)) return;
    // Do not burn the single ruling slot if the Agent tool call itself failed to launch.
    if (event.isError && oracleRulingsInTicket > 0) oracleRulingsInTicket -= 1;
  });
}
