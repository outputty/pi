import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import orchestrateBuilderRuns from "../extensions/builder-runs.ts";

// pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handler.
function loaded(runsDir = mkdtempSync(join(tmpdir(), "runs-")), cwd = process.cwd()) {
  const handlers = {};
  orchestrateBuilderRuns({ on: (event, handler) => (handlers[event] = handler) }, runsDir);
  return (input, toolName = "subagent") => handlers.tool_call({ toolName, input }, { cwd });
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

test("a builder past the build's cap waits: one by default, or the number the build recorded", async () => {
  // A repo with one builder running in a worktree, one finished, and a planner running.
  // git names the repo by its real path, as a worktree's cwd does outside a temp folder.
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "repo-")));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const runsDir = mkdtempSync(join(tmpdir(), "runs-"));
  const run = (id, state, agent, cwd) => {
    mkdirSync(join(runsDir, id));
    writeFileSync(join(runsDir, id, "status.json"), JSON.stringify({ state, cwd, steps: [{ agent }] }));
  };
  run("a", "running", "builder", join(repo, ".worktrees/ticket-1"));
  run("c", "complete", "builder", join(repo, ".worktrees/ticket-3"));
  run("d", "running", "planner", repo);
  const call = loaded(runsDir, repo);
  const builder = {
    agent: "builder",
    task: "ticket 5, base main, feature feature/x",
    cwd: join(repo, ".worktrees/ticket-5"),
    label: "#5",
  };

  // Six builders at once slowed every test run and merge gate 2-7 times, so one runs by default.
  const refused = await call(builder);
  assert.equal(refused.block, true);
  assert.match(refused.reason, /1 builder\(s\) already run in this repo/);
  assert.equal(await call({ action: "steer", id: "a", message: "go on" }), undefined);
  assert.equal(await call({ agent: "review", task: "PR 1, ticket 1" }), undefined);
  // A build that names `builders 2` records it, and a second builder starts.
  writeFileSync(join(repo, ".git", "outputty-builders"), "2\n");
  assert.equal(await call(builder), undefined);
  run("e", "running", "builder", join(repo, ".worktrees/ticket-4"));
  assert.equal((await call(builder)).block, true);
});

test("a session that has started a builder refuses reading skills/plan/SKILL.md inline and points to session.mjs", async () => {
  const call = loaded();
  // Before any builder runs, reading the plan skill is allowed (e.g. a normal /skill:plan session).
  assert.equal(await call({ path: "/pkg/skills/plan/SKILL.md" }, "read"), undefined);
  // Once the session starts a builder, reading skills/plan/SKILL.md inline is refused.
  assert.equal(
    await call({
      agent: "builder",
      task: "ticket 2361, base feature/consistency-pass",
      cwd: "/repo/.worktrees/ticket-2361",
      label: "#2361",
    }),
    undefined,
  );
  const refused = await call({ path: "/pkg/skills/plan/SKILL.md" }, "read");
  assert.equal(refused.block, true);
  assert.match(refused.reason, /do not plan inline inside a build session/);
  assert.match(refused.reason, /skills\/herdr\/scripts\/session\.mjs plan --slug/);
  // Reading unrelated files stays allowed.
  assert.equal(await call({ path: "/pkg/skills/herdr/SKILL.md" }, "read"), undefined);
});
