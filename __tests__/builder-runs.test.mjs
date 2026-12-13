import assert from "node:assert/strict";
import { test } from "node:test";
import orchestrateBuilderRuns from "../extensions/builder-runs.ts";

// pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handler.
function loaded() {
  const handlers = {};
  orchestrateBuilderRuns({ on: (event, handler) => (handlers[event] = handler) });
  return (input, toolName = "subagent") => handlers.tool_call({ toolName, input });
}

test("builders started as one parallel workflow are refused with the call per builder", async () => {
  const call = loaded();
  // The coordinator's call of 2026-12-13, cut to two of its six builders.
  const refused = await call({
    workflow: "parallel",
    async: true,
    args: {
      tasks: [
        {
          agent: "builder",
          model: "antigravity-acp/gemini-4-neon:low",
          cwd: "/repo/.worktrees/ticket-2287",
          task: "ticket 2287, base feature/consistency-pass",
          label: "#2287",
        },
        {
          agent: "builder",
          model: "antigravity-acp/gemini-4-neon:low",
          cwd: "/repo/.worktrees/ticket-2288",
          task: "ticket 2288, base feature/consistency-pass",
          label: "#2288",
        },
      ],
    },
  });
  assert.equal(refused.block, true);
  assert.match(refused.reason, /subagent\(\{ agent: "builder"/);
  assert.equal((await call({ chain: [{ agent: "builder", task: "ticket 1" }] })).block, true);
});

test("one builder per call, and workflows of other agents, run as sent", async () => {
  const call = loaded();
  assert.equal(
    await call({
      agent: "builder",
      task: "ticket 2287, base main",
      cwd: "/repo/.worktrees/ticket-2287",
      label: "#2287",
    }),
    undefined,
  );
  assert.equal(
    await call({
      workflow: "parallel",
      args: {
        tasks: [
          { agent: "planner", task: "ticket 2310" },
          { agent: "scout", task: "read" },
        ],
      },
    }),
    undefined,
  );
  assert.equal(await call({ command: "ls" }, "bash"), undefined);
});
