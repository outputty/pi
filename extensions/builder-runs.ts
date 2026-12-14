/**
 * Guards build sessions against two costly context leaks:
 * 1. Refuses inline planning (`read` of `skills/plan/SKILL.md`) once `build` or `ticket` starts, pointing straight at
 *    `skills/herdr/scripts/session.mjs plan`.
 * 2. Caps `oracle` ruling escalations to at most one per ticket (default `1`, never counting headless `auto`
 *    re-planning) so build sessions fix clear local findings and settle routine rulings directly instead of calling
 *    `oracle` on every finding.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { dirname, join } from "node:path";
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
 * Returns whether a `read` path targets the `build` or `ticket` skill's `SKILL.md`.
 *
 * @example
 * readsBuildSkill("/pkg/skills/build/SKILL.md") // true
 */
export function readsBuildSkill(pathValue: unknown): boolean {
  return typeof pathValue === "string" && /(?:^|[\\/])skills[\\/](?:build|ticket)[\\/]SKILL\.md$/.test(pathValue);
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
  "Fix clear local bugs and principles.md violations directly, settle routine questions via blocked.md section 1 " +
  "(ticket Decisions, principles.md, sibling code, or simpler shape), or call ask directly if the choice changes what the user sees or ships.";

/** Returns the per-ticket oracle ruling limit from `OUTPUTTY_MAX_ORACLE_RULINGS`, defaulting to `1`. */
export function getMaxOracleRulings(env: Record<string, string | undefined> = process.env): number {
  const raw = env.OUTPUTTY_MAX_ORACLE_RULINGS;
  if (raw === undefined) return DEFAULT_MAX_ORACLE_RULINGS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return DEFAULT_MAX_ORACLE_RULINGS;
  return parsed;
}

/** Refuses inline planning and caps repeated `oracle` ruling escalations once a session enters build or ticket execution. */
export default function orchestrateBuilderRuns(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
): void {
  const maxOracleRulings = getMaxOracleRulings(env);
  let inBuildSession = false;
  let oracleRulingsInTicket = 0;
  let activeTicket: string | null = null;
  const pendingOracleCallIds = new Set<string>();

  pi.on("session_start", () => {
    oracleRulingsInTicket = 0;
    activeTicket = null;
    pendingOracleCallIds.clear();
  });

  pi.on("session_compact", () => {
    oracleRulingsInTicket = 0;
    pendingOracleCallIds.clear();
  });

  pi.on("tool_call", async (event) => {
    const input = (event.input ?? {}) as Record<string, unknown>;

    if (event.toolName === "read") {
      if (readsBuildSkill(input.path)) {
        inBuildSession = true;
        return;
      }
      if (inBuildSession && readsPlanSkill(input.path)) return { block: true, reason: PLAN_INLINE_REFUSED };
      return;
    }

    if (event.toolName === "bash" || event.toolName === "codemode") {
      const source = event.toolName === "bash" ? input.command : input.code;
      const target = parseUnwrapCommand(source);
      if (target && !target.isLayer && target.ticket !== activeTicket) {
        activeTicket = target.ticket;
        oracleRulingsInTicket = 0;
        pendingOracleCallIds.clear();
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
