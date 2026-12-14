/**
 * Refuses a `subagent` call that starts builders as a workflow, the `tasks` of a parallel run or the steps of a chain,
 * and names the call per builder to send instead.
 *
 * The build skill starts each ticket or layer with its own `subagent` call, so each run keeps its id, its `#<n>` label
 * and its status row, and can be steered, resumed or stopped alone. A coordinator still started six builders as one
 * parallel workflow, whose rows read `task-1`…`task-6` and share one id. It also refuses a builder past the cap the build
 * recorded in the git common directory, one by default.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERDR_SESSION_SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "skills",
  "herdr",
  "scripts",
  "session.mjs",
);

/** Builders a repo runs at once unless its build records another number: six at once slowed every test run 2-7 times. */
export const DEFAULT_BUILDERS = 1;
/** The file in the git common directory where a build records how many builders it runs at once. */
export const BUILDERS_FILE = "outputty-builders";

interface Step {
  agent?: unknown;
}

/**
 * Returns whether a `subagent` call's input starts a builder inside a workflow.
 *
 * Examples:
 *   startsBuildersAsWorkflow({ workflow: "parallel", args: { tasks: [{ agent: "builder", task: "ticket 2287" }] } }) -> true
 *   startsBuildersAsWorkflow({ agent: "builder", task: "ticket 2287", label: "#2287" }) -> false
 *   startsBuildersAsWorkflow({ tasks: [{ agent: "scout", task: "…" }] }) -> false
 */
export function startsBuildersAsWorkflow(input: Record<string, unknown>): boolean {
  const args = (input.args ?? {}) as Record<string, unknown>;
  const steps = [input.tasks, input.chain, args.tasks, args.chain].flatMap((list) => (Array.isArray(list) ? list : []));
  return steps.some((step: Step) => step?.agent === "builder");
}

/** The reason a workflow of builders is refused, with the call to send per builder. */
export const BUILDERS_ONE_CALL_EACH =
  "Refused: start each builder with its own subagent call, so each run keeps its id, its #<n> label and its status row: " +
  'subagent({ agent: "builder", task: "ticket <n>, base <base>, …", cwd: "<its worktree>", label: "#<n>" }), ' +
  "one call per ticket or layer, all in this turn. Keep a model the user named in each call.";

/** The directory where pi-subagents keeps one folder per background run, with its `status.json`. */
function defaultRunsDir(): string {
  return join(tmpdir(), "pi-subagents-uid-" + process.getuid?.(), "async-subagent-runs");
}

/** Returns the git common directory of the checkout `cwd` is in. */
function commonDirOf(cwd: string): string {
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  });
  return common.stdout.trim();
}

/**
 * Returns how many builders the repo's build runs at once: the number it recorded in `BUILDERS_FILE`, else 1.
 *
 * Examples:
 *   builderCap("/code/laygo/.git") -> 1, or 2 after the build wrote 2 to /code/laygo/.git/outputty-builders
 */
export function builderCap(commonDir: string): number {
  const file = join(commonDir, BUILDERS_FILE);
  const recorded = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : NaN;
  return Number.isInteger(recorded) && recorded > 0 ? recorded : DEFAULT_BUILDERS;
}

/** Returns the status a run folder holds, or undefined while it is missing or half written. */
function statusOf(runDir: string): { state?: string; cwd?: string; steps?: { agent?: string }[] } | undefined {
  try {
    return JSON.parse(readFileSync(join(runDir, "status.json"), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Returns how many builder runs are running in a worktree of the repo at `repoRoot`.
 *
 * Examples:
 *   runningBuilders("/tmp/pi-subagents-uid-501/async-subagent-runs", "/code/laygo") -> 1
 */
export function runningBuilders(runsDir: string, repoRoot: string): number {
  if (!existsSync(runsDir)) return 0;
  return readdirSync(runsDir)
    .map((run) => statusOf(join(runsDir, run)))
    .filter(
      (status) =>
        status?.state === "running" &&
        status.steps?.[0]?.agent === "builder" &&
        String(status.cwd ?? "").startsWith(repoRoot + "/"),
    ).length;
}

/** The reason a builder past the cap is refused. */
export function buildersAtCap(cap: number): string {
  return (
    "Refused: " +
    cap +
    " builder(s) already run in this repo, the build's cap. Start the next ticket when a builder returns its verdict."
  );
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

/** The reason inline planning inside a build session is refused, pointing straight at `session.mjs`. */
export const PLAN_INLINE_REFUSED =
  "Refused: do not plan inline inside a build session - keep contexts separate. " +
  `Start a dedicated Herdr planning session right away with: node ${HERDR_SESSION_SCRIPT} plan --slug <slug> --base <branch> --idea "<problem and ticket/PR refs already in context>" ` +
  "(or --ticket <n> --base <branch>), without investigating diffs, code, or issues in this session first.";

/** Refuses a `subagent` call that starts builders as a workflow, a builder past the repo's cap, or inline planning in a build session. */
export default function orchestrateBuilderRuns(pi: ExtensionAPI, runsDir = defaultRunsDir()): void {
  let startedBuilder = false;

  pi.on("tool_call", async (event, ctx) => {
    const input = (event.input ?? {}) as Record<string, unknown>;
    if (event.toolName === "read") {
      if (startedBuilder && readsPlanSkill(input.path)) return { block: true, reason: PLAN_INLINE_REFUSED };
      return;
    }
    // Only a subagent call starts builders.
    if (event.toolName !== "subagent") return;
    if (startsBuildersAsWorkflow(input)) {
      startedBuilder = true;
      return { block: true, reason: BUILDERS_ONE_CALL_EACH };
    }
    // A call that is not a new builder, such as a steer, a status or a review, starts no builder.
    if (input.agent !== "builder" || input.action !== undefined) return;
    startedBuilder = true;
    const commonDir = commonDirOf(ctx.cwd);
    const cap = builderCap(commonDir);
    if (runningBuilders(runsDir, dirname(commonDir)) < cap) return;
    return { block: true, reason: buildersAtCap(cap) };
  });
}
