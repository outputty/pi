#!/usr/bin/env node
/**
 * Starts a pi session in Herdr for one case: build, orchestrator, research, plan, or proto.
 *
 * Usage: node session.ts <case> [--ticket n] [--idea text] [--slug s] [--topic t] [--why text] [--what text]
 *                        [--base branch] [--feature branch] [--fork session-file] [--go-ahead] [--prompt text]
 *                        [--dry-run] [--repo name] [--agents a,b]
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  piArgs,
  forbidBuildFrom,
  lastBuilderNumber,
  planSession,
  reasonFromTicket,
  type SessionRequest,
} from "./lib/plan-session.ts";
import { buildChildEnv } from "../../build/scripts/lib/env.ts";
import { loadRepoSetup } from "../../build/scripts/lib/setup.ts";
import { ensureWorktree, ghJson, git, run } from "../../build/scripts/lib/shell.ts";
import { ensureRepoSteeringPointer } from "../../../extensions/outputty/adapters/steering-store.ts";

function findPaneId(reply: any, key: string, except = ""): string {
  const direct = reply.result?.[key]?.pane_id;
  if (direct && direct !== except) return direct;
  const found: string[] = [];
  const walk = (value: unknown) => {
    if (value && typeof value === "object") {
      for (const [name, inner] of Object.entries(value)) {
        if (name === "pane_id" && typeof inner === "string") found.push(inner);
        else walk(inner);
      }
    }
  };
  walk(reply);
  const pane = found.find((id) => id !== except);
  if (!pane) throw new Error("no pane id in the herdr reply");
  return pane;
}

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

const request: SessionRequest = { case: positionals[0] ?? "", ...values, goAhead: values["go-ahead"] };
const commonDir = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
const mainCheckout = dirname(commonDir);
const repo = values.repo || basename(mainCheckout);
const setup = loadRepoSetup(mainCheckout);

if (request.case === "build" && request.ticket && !request.complexity && !request.model) {
  const cacheFile = join(commonDir, "outputty-feed", "classify-cache", `${Number(request.ticket)}.json`);
  if (existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(readFileSync(cacheFile, "utf8")) as {
        result?: { layers?: Array<{ complexity?: string }> };
      };
      const layers = cached?.result?.layers;
      if (Array.isArray(layers) && layers.length > 0 && !layers.some((l) => l.complexity === "high")) {
        request.complexity = "standard";
      }
    } catch {
      // Ignore corrupt cache and fall back to default model.
    }
  }
}

const listed: Array<{ name: string; pane_id?: string; workspace_id?: string }> | null =
  values.agents !== undefined ? null : JSON.parse(run("herdr", ["agent", "list"])).result.agents;
const agents: string[] = listed
  ? listed.map((agent) => agent.name).filter(Boolean)
  : (values.agents ?? "").split(",").filter(Boolean);
const own = listed?.find((agent) => agent.pane_id === process.env.HERDR_PANE_ID)?.name;
forbidBuildFrom(request.case, own);

if (request.case === "plan" && request.ticket && !request.fork && !(request.why && request.what)) {
  const ticket = values["ticket-file"]
    ? JSON.parse(readFileSync(values["ticket-file"], "utf8"))
    : ghJson(["issue", "view", request.ticket, "--json", "title,body,comments"]);
  const reason = reasonFromTicket({ ...ticket, comments: ticket.comments || [] });
  Object.assign(request, {
    ...reason,
    ...(request.why && { why: request.why }),
    ...(request.what && { what: request.what }),
  });
}

const session = planSession(request, repo, agents, setup);
const args = piArgs(session);

function startAgent(pane: string, cwd: string): void {
  const childEnv = buildChildEnv(cwd);
  for (let attempt = 1; ; attempt++) {
    try {
      run("herdr", ["agent", "start", session.name, "--kind", "pi", "--pane", pane, "--", ...args], { env: childEnv });
      return;
    } catch (error: any) {
      if (!String(error.stderr ?? error.stdout ?? error.message).includes("agent_pane_busy") || attempt >= 30)
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
}

function isListed(): boolean {
  return JSON.parse(run("herdr", ["agent", "list"])).result.agents.some(
    (agent: { name: string }) => agent.name === session.name,
  );
}

function placeIn(workspace: string | undefined, cwd: string): string {
  const create = (label: string) =>
    findPaneId(
      JSON.parse(
        run("herdr", ["tab", "create", "--workspace", workspace ?? "", "--cwd", cwd, "--label", label, "--no-focus"]),
      ),
      "root_pane",
    );
  if (session.placement === "tab") return create(session.label);
  const ownAgent = (name: string) => listed?.find((agent) => agent.name === name && agent.workspace_id === workspace);
  const orchestrator = ownAgent(repo + "-orchestrator");
  if (!orchestrator || session.name === repo + "-orchestrator") return create("(agents)");
  const last = lastBuilderNumber(repo, agents);
  const from = (last ? ownAgent(repo + "-builder-" + last) : orchestrator)!;
  const direction = last ? "down" : "right";
  return findPaneId(
    JSON.parse(run("herdr", ["pane", "split", from.pane_id!, "--direction", direction, "--cwd", cwd, "--no-focus"])),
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
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  const steeringDir = process.env.OUTPUTTY_STEERING_DIR?.trim() || join(agentDir, "steering");
  ensureRepoSteeringPointer(steeringDir, commonDir);
  const cwd = ensureWorktree(mainCheckout, session.worktree, session.base);
  const pane = placeIn(process.env.HERDR_WORKSPACE_ID, cwd);
  startAgent(pane, cwd);
  if (!isListed()) startAgent(pane, cwd);
  const started = isListed();
  if (started) run("herdr", ["agent", "prompt", session.name, session.prompt]);
  console.log(JSON.stringify({ status: started ? "started" : "failed", name: session.name, pane, cwd }, null, 2));
}
