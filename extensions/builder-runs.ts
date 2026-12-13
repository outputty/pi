/**
 * Refuses a `subagent` call that starts builders as a workflow, the `tasks` of a parallel run or the steps of a chain,
 * and names the call per builder to send instead.
 *
 * The build skill starts each ticket or layer with its own `subagent` call, so each run keeps its id, its `#<n>` label
 * and its status row, and can be steered, resumed or stopped alone. A coordinator still started six builders as one
 * parallel workflow, whose rows read `task-1`…`task-6` and share one id.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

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

/** Refuses a `subagent` call that starts builders as a workflow. */
export default function orchestrateBuilderRuns(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event) => {
    // Only a subagent call starts builders.
    if (event.toolName !== "subagent") return;
    if (!startsBuildersAsWorkflow(event.input as Record<string, unknown>)) return;
    return { block: true, reason: BUILDERS_ONE_CALL_EACH };
  });
}
