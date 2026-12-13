/**
 * Refuses a `subagent` call that starts builders as a workflow, the `tasks` of a parallel run or the steps of a chain,
 * and names the call per builder to send instead.
 *
 * The build skill starts each ticket or layer with its own `subagent` call, so each run keeps its id, its `#<n>` label
 * and its status row, and can be steered, resumed or stopped alone. A coordinator still started six builders as one
 * parallel workflow, whose rows read `task-1`…`task-6` and share one id. It also refuses a fourth builder while three
 * run in the same repo.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Builders a repo runs at once: six on one machine slowed every test run and merge gate 2-7 times. */
export const MAX_BUILDERS = 3;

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

/** Returns the folder that holds a checkout and all its worktrees: the parent of its git common directory. */
function repoRootOf(cwd: string): string {
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  });
  return dirname(common.stdout.trim());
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
 *   runningBuilders("/tmp/pi-subagents-uid-501/async-subagent-runs", "/code/laygo") -> 3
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
export const BUILDERS_AT_CAP =
  "Refused: " +
  MAX_BUILDERS +
  " builders already run in this repo, and more at once slow every test run and merge gate. Start this one when a builder returns its verdict.";

/** Refuses a `subagent` call that starts builders as a workflow, or a builder past the cap. */
export default function orchestrateBuilderRuns(pi: ExtensionAPI, runsDir = defaultRunsDir()): void {
  pi.on("tool_call", async (event, ctx) => {
    // Only a subagent call starts builders.
    if (event.toolName !== "subagent") return;
    const input = event.input as Record<string, unknown>;
    if (startsBuildersAsWorkflow(input)) return { block: true, reason: BUILDERS_ONE_CALL_EACH };
    // A call that is not a new builder, such as a steer, a status or a review, starts no builder.
    if (input.agent !== "builder" || input.action !== undefined) return;
    if (runningBuilders(runsDir, repoRootOf(ctx.cwd)) < MAX_BUILDERS) return;
    return { block: true, reason: BUILDERS_AT_CAP };
  });
}
