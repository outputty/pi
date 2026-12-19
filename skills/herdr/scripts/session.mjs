#!/usr/bin/env node
/**
 * Starts a pi session in Herdr for one case: build, build-loop, orchestrator, research, plan, or proto.
 * It makes the worktree under `<repo-root>/.worktrees/` from `origin/<base>` (default `main`), starts `pi` in a pane,
 * then sends the first message.
 *
 * Usage: node session.mjs <case> [--ticket n] [--idea text] [--slug s] [--topic t] [--why text] [--what text]
 *                         [--base branch] [--feature branch] [--fork session-file] [--go-ahead] [--prompt text]
 *                         [--dry-run] [--repo name] [--agents a,b]
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { piArgs, forbidBuildFrom, lastBuilderNumber, planSession, reasonFromTicket } from "./lib/plan-session.mjs";
import { findPaneId, shell } from "./lib/herdr.mjs";
import { buildChildEnv } from "../../build/scripts/lib/env.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    ticket: { type: "string" },
    idea: { type: "string" },
    slug: { type: "string" },
    topic: { type: "string" },
    why: { type: "string" },
    what: { type: "string" },
    base: { type: "string" },
    feature: { type: "string" },
    "go-ahead": { type: "boolean" },
    prompt: { type: "string" },
    "dry-run": { type: "boolean" },
    repo: { type: "string" },
    agents: { type: "string" },
    "ticket-file": { type: "string" },
    fork: { type: "string" },
    complexity: { type: "string" },
    model: { type: "string" },
    thinking: { type: "string" },
  },
});

const request = { case: positionals[0], ...values, goAhead: values["go-ahead"] };
const git = (...args) => shell("git", args).trim();
const commonDir = git("rev-parse", "--path-format=absolute", "--git-common-dir");
const repo = values.repo || basename(dirname(commonDir));
if (request.case === "build" && request.ticket && !request.complexity && !request.model) {
  const cacheFile = join(commonDir, "outputty-feed", "classify-cache", `${Number(request.ticket)}.json`);
  if (existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
      const layers = cached?.result?.layers;
      if (Array.isArray(layers) && layers.length > 0 && !layers.some((l) => l.complexity === "high")) {
        request.complexity = "standard";
      }
    } catch {
      // Ignore corrupt cache and fall back to default model.
    }
  }
}
const listed = values.agents !== undefined ? null : JSON.parse(shell("herdr", ["agent", "list"])).result.agents;
const agents = listed ? listed.map((agent) => agent.name).filter(Boolean) : values.agents.split(",").filter(Boolean);
const own = listed?.find((agent) => agent.pane_id === process.env.HERDR_PANE_ID)?.name;
forbidBuildFrom(request.case, own);

// A fork continues a planner's run, which already holds the Why and What.
if (request.case === "plan" && request.ticket && !request.fork && !(request.why && request.what)) {
  const ticket = values["ticket-file"]
    ? JSON.parse(readFileSync(values["ticket-file"], "utf8"))
    : JSON.parse(shell("gh", ["issue", "view", request.ticket, "--json", "title,body,comments"]));
  const reason = reasonFromTicket({ ...ticket, comments: ticket.comments || [] });
  Object.assign(request, {
    ...reason,
    ...(request.why && { why: request.why }),
    ...(request.what && { what: request.what }),
  });
}

const session = planSession(request, repo, agents);
const args = piArgs(session);

function ensureWorktree(mainCheckout, worktreeName, baseBranch = "main") {
  if (!worktreeName) return mainCheckout;
  const dir = join(mainCheckout, ".worktrees", worktreeName);
  if (existsSync(dir)) return dir;
  mkdirSync(dirname(dir), { recursive: true });
  shell("git", ["fetch", "origin", baseBranch]);
  shell("git", ["worktree", "add", dir, "-b", worktreeName, "origin/" + baseBranch]);
  return dir;
}

/** Starts pi in the pane, waiting up to 30 seconds for a new tab's shell to accept it. */
function startAgent(pane, cwd) {
  const childEnv = buildChildEnv(cwd);
  for (let attempt = 1; ; attempt++) {
    try {
      shell("herdr", ["agent", "start", session.name, "--kind", "pi", "--pane", pane, "--", ...args], {
        env: childEnv,
      });
      return;
    } catch (error) {
      // A tab just created has no shell prompt yet; herdr says so as agent_pane_busy.
      if (!String(error.stderr ?? error.stdout ?? error.message).includes("agent_pane_busy") || attempt >= 30)
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
}

function isListed() {
  return JSON.parse(shell("herdr", ["agent", "list"])).result.agents.some((agent) => agent.name === session.name);
}

function placeIn(workspace, cwd) {
  const create = (label) =>
    findPaneId(
      JSON.parse(
        shell("herdr", ["tab", "create", "--workspace", workspace, "--cwd", cwd, "--label", label, "--no-focus"]),
      ),
      "root_pane",
    );
  if (session.placement === "tab") return create(session.label);
  const ownAgent = (name) => listed.find((agent) => agent.name === name && agent.workspace_id === workspace);
  const orchestrator = ownAgent(repo + "-orchestrator");
  if (!orchestrator || session.name === repo + "-orchestrator") return create("(agents)");
  const last = lastBuilderNumber(repo, agents);
  const from = last ? ownAgent(repo + "-builder-" + last) : orchestrator;
  const direction = last ? "down" : "right";
  return findPaneId(
    JSON.parse(shell("herdr", ["pane", "split", from.pane_id, "--direction", direction, "--cwd", cwd, "--no-focus"])),
    "pane",
    from.pane_id,
  );
}

if (!process.env.HERDR_ENV && !values["dry-run"]) {
  console.log("not in Herdr; run: pi " + [...args, session.prompt].map((arg) => JSON.stringify(arg)).join(" "));
} else if (agents.includes(session.name)) {
  console.log(JSON.stringify({ status: "exists", name: session.name }, null, 2));
} else if (values["dry-run"]) {
  console.log(
    JSON.stringify(
      {
        status: "dry-run",
        kind: "pi",
        name: session.name,
        placement: session.placement,
        label: session.label,
        base: session.base,
        worktree: session.worktree,
        args,
        prompt: session.prompt,
      },
      null,
      2,
    ),
  );
} else {
  const mainCheckout = dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
  const cwd = ensureWorktree(mainCheckout, session.worktree, session.base);
  const pane = placeIn(process.env.HERDR_WORKSPACE_ID, cwd);
  startAgent(pane, cwd);
  // A start that never reaches the agent list left an empty pane; one more try, then say so.
  if (!isListed()) startAgent(pane, cwd);
  const started = isListed();
  if (started) shell("herdr", ["agent", "prompt", session.name, session.prompt]);
  console.log(JSON.stringify({ status: started ? "started" : "failed", name: session.name, pane, cwd }, null, 2));
}
