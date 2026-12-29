#!/usr/bin/env node
/** Starts a pi session in Herdr for one case: build, orchestrator, research, plan, or proto. */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createGithubPort } from "../../extensions/github/client.ts";
import { runGithubTicket } from "../../extensions/github/tickets.ts";
import { readCachedComplexity } from "../build/classify.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { buildChildEnv } from "../lib/env.ts";
import { writeJsonAtomic } from "../lib/fs.ts";
import { loadRepoSetup } from "../lib/setup.ts";
import { ensureWorktree, git, run } from "../lib/shell.ts";
import * as ps from "./lib/plan-session.ts";

type ListedAgent = { name: string; pane_id?: string; workspace_id?: string; tab_id?: string; cwd?: string };
const herdr = (cmd: string, ...a: string[]) => JSON.parse(run("herdr", [...cmd.split(" "), ...a]));

function findPaneId(reply: any, key: string, except = ""): string {
  const direct = reply.result?.[key]?.pane_id;
  if (direct && direct !== except) return direct;
  const pane = [...JSON.stringify(reply).matchAll(/"pane_id":"([^"]+)"/g)].map((m) => m[1]).find((id) => id !== except);
  if (!pane) throw new Error("no pane id in the herdr reply");
  return pane;
}

function loadSessionSetup(mainCheckout: string, ref?: string) {
  const cleanRef = ref?.trim();
  if (!cleanRef) return loadRepoSetup(mainCheckout);
  const candidates = cleanRef.startsWith("origin/") ? [cleanRef] : [`origin/${cleanRef}`, cleanRef];
  for (const candidate of candidates) {
    const res = spawnSync("git", ["show", `${candidate}:.pi/setup.json`], { cwd: mainCheckout, encoding: "utf8" });
    if (res.status !== 0 || !res.stdout.trim()) continue;
    const dir = mkdtempSync(join(tmpdir(), "outputty-setup-"));
    try {
      mkdirSync(join(dir, ".pi"), { recursive: true });
      writeFileSync(join(dir, ".pi", "setup.json"), res.stdout);
      const localPath = join(mainCheckout, ".pi", "setup.local.json");
      if (existsSync(localPath)) copyFileSync(localPath, join(dir, ".pi", "setup.local.json"));
      return loadRepoSetup(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return loadRepoSetup(mainCheckout);
}

/**
 * Plans and launches (or dry-runs) a pi session in Herdr.
 *
 * @example
 * orchestrateSession({ case: "plan", slug: "my-slug", idea: "x", dryRun: true });
 */
export async function orchestrateSession(values: Record<string, any>): Promise<void> {
  const request: ps.SessionRequest = {
    case: String(values.case ?? ""),
    ...values,
    goAhead: Boolean(values["go-ahead"] ?? values.goAhead),
  };
  const commonDir = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (request.case === "build" && request.ticket && !request.complexity) {
    const cached = readCachedComplexity(commonDir, request.ticket);
    if (cached) request.complexity = cached;
  }
  const mainCheckout = dirname(commonDir);
  const setupRef = request.base || (request.case === "build" && request.feature ? request.feature : undefined);
  const [repo, setup] = [values.repo || basename(mainCheckout), loadSessionSetup(mainCheckout, setupRef)];
  const [inHerdr, wsId, expectedOrch] = [
    process.env.HERDR_ENV === "1",
    process.env.HERDR_WORKSPACE_ID,
    `${repo}-orchestrator`,
  ];
  const dryRun = Boolean(values["dry-run"] ?? values.dryRun);
  const listed: ListedAgent[] | null =
    values.agents !== undefined || (!inHerdr && !dryRun) ? null : herdr("agent list").result.agents;
  const own = listed?.find((a) => a.pane_id === process.env.HERDR_PANE_ID);

  function writeOrchPtr(name: string, paneId: string, workspaceId = wsId ?? "", tabId = ""): void {
    try {
      writeJsonAtomic(join(commonDir, "outputty-feed", "orchestrator.json"), { name, paneId, workspaceId, tabId });
    } catch {}
  }

  if (listed && (request.case === "build" || request.case === "orchestrator")) {
    const existing = listed.find((a) => a.name === expectedOrch && (!wsId || a.workspace_id === wsId));
    const [cwd, root] = [own?.cwd ? resolve(own.cwd) : "", resolve(mainCheckout)];
    const inMain = (cwd === root || cwd.startsWith(root + sep)) && !cwd.includes(`${sep}.worktrees`);
    if (!existing && own?.pane_id && inMain && (!own.name || own.name === "<unnamed>")) {
      try {
        run("herdr", ["agent", "rename", own.pane_id, expectedOrch]);
        own.name = expectedOrch;
      } catch {}
    }
    const active = existing ?? (own?.name === expectedOrch ? own : undefined);
    if (active?.pane_id) writeOrchPtr(active.name || expectedOrch, active.pane_id, active.workspace_id, active.tab_id);
  }

  const agents = listed ? listed.map((a) => a.name).filter(Boolean) : (values.agents ?? "").split(",").filter(Boolean);
  ps.forbidBuildFrom(request.case, own?.name);
  const ticketFile = values["ticket-file"] ?? values.ticketFile;
  if (request.case === "plan" && request.ticket && !request.fork && !(request.why && request.what)) {
    let t: { title?: string; body?: string; comments?: Array<{ body: string }> };
    if (ticketFile) {
      t = JSON.parse(readFileSync(ticketFile, "utf8"));
    } else {
      const ghCtx = await createGithubPort().resolve(mainCheckout);
      const viewed = await runGithubTicket(ghCtx, { action: "view", number: Number(request.ticket) });
      t = {
        title: String(viewed.title ?? ""),
        body: String(viewed.body ?? ""),
        comments: ((viewed.comments as string[]) ?? []).map((body) => ({ body })),
      };
    }
    const reason = ps.reasonFromTicket({ ...t, title: t.title ?? "", comments: t.comments || [] });
    if (reason) Object.assign(request, { why: request.why || reason.why, what: request.what || reason.what });
  }

  const session = ps.planSession(request, repo, agents, setup);
  const args = ps.piArgs(session);
  const isListed = () => herdr("agent list").result.agents.some((a: { name: string }) => a.name === session.name);

  function startAgent(pane: string, cwd: string): void {
    const env = buildChildEnv(cwd);
    for (let attempt = 1; ; attempt++) {
      try {
        run("herdr", ["agent", "start", session.name, "--kind", "pi", "--pane", pane, "--", ...args], { env });
        return;
      } catch (e: any) {
        if (!String(e.stderr ?? e.stdout ?? e.message).includes("agent_pane_busy") || attempt >= 30) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      }
    }
  }

  function placeIn(ws: string | undefined, cwd: string): string {
    const create = (label: string) => {
      const a = [...(ws ? ["--workspace", ws] : []), "--cwd", cwd, "--label", label, "--no-focus"];
      return findPaneId(herdr("tab create", ...a), "root_pane");
    };
    if (session.placement === "tab") return create(session.label);
    const wsListed = listed?.filter((a) => !ws || a.workspace_id === ws);
    const ownAgent = (n: string) => wsListed?.find((a) => a.name === n);
    const ownName = own?.name ?? "";
    const ownOk =
      own?.pane_id &&
      (!ws || own.workspace_id === ws) &&
      !ps.isPlanningSession(ownName) &&
      !/(?:^|-)builder-\d+$/i.test(ownName);
    const orch = ownAgent(expectedOrch) ?? (ownOk ? own : undefined);
    if (!orch || session.name === expectedOrch) return create("(agents)");
    const last = ps.lastBuilderNumber(repo, wsListed ? wsListed.map((a) => a.name).filter(Boolean) : agents);
    const lb = last ? ownAgent(`${repo}-builder-${last}`) : undefined;
    const from = lb?.pane_id ? lb : orch;
    const splitArgs = [from.pane_id!, "--direction", lb?.pane_id ? "down" : "right", "--cwd", cwd, "--no-focus"];
    return findPaneId(herdr("pane split", ...splitArgs), "pane", from.pane_id);
  }

  if (!inHerdr && !dryRun)
    console.log("not in Herdr; run: pi " + [...args, session.prompt].map((a) => JSON.stringify(a)).join(" "));
  else if (agents.includes(session.name)) print({ status: "exists", name: session.name });
  else if (dryRun) {
    const { name, placement, label, base, worktree, prompt } = session;
    print({ status: "dry-run", kind: "pi", name, placement, label, base, worktree, args, prompt });
  } else {
    const cwd = ensureWorktree(mainCheckout, session.worktree, session.base, { link: setup.worktree.link });
    const pane = placeIn(wsId, cwd);
    startAgent(pane, cwd);
    let started = isListed();
    if (!started) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      started = isListed();
      if (!started) {
        startAgent(pane, cwd);
        started = isListed();
      }
    }
    if (started && session.name === expectedOrch) writeOrchPtr(session.name, pane, wsId);
    if (started) run("herdr", ["agent", "prompt", session.name, session.prompt]);
    print({ status: started ? "started" : "failed", name: session.name, pane, cwd });
  }
}

export const command = {
  meta: { name: "session", description: "Start a pi session in Herdr (build, orchestrator, research, plan, proto)" },
  args: {
    case: { type: "positional" as const, required: true, description: "Session case" },
    ticket: { type: "string" as const, description: "Ticket number" },
    idea: { type: "string" as const, description: "Planning idea" },
    slug: { type: "string" as const, description: "Session slug" },
    topic: { type: "string" as const, description: "Research topic" },
    why: { type: "string" as const, description: "Plan reason why" },
    what: { type: "string" as const, description: "Plan scope what" },
    base: { type: "string" as const, description: "Base branch" },
    feature: { type: "string" as const, description: "Feature branch" },
    prompt: { type: "string" as const, description: "Custom orchestrator prompt" },
    repo: { type: "string" as const, description: "Repository name override" },
    agents: { type: "string" as const, description: "Comma-separated active agent names" },
    "ticket-file": { type: "string" as const, description: "JSON ticket file path" },
    fork: { type: "string" as const, description: "Fork session path" },
    complexity: { type: "string" as const, description: "Complexity override" },
    model: { type: "string" as const, description: "Model override" },
    thinking: { type: "string" as const, description: "Thinking override" },
    "go-ahead": { type: "boolean" as const, description: "Include GO-AHEAD in build prompt" },
    "dry-run": { type: "boolean" as const, description: "Print planned session JSON without launching" },
  },
  async run({ args }: { args: Record<string, any> }) {
    await orchestrateSession(args);
  },
};

if (isMain(import.meta.url)) await runCli(command);
