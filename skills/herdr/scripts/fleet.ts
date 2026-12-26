#!/usr/bin/env node
/** Inspects Herdr agent fleet with PR status, reaps finished builder panes, and notifies orchestrators safely. */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { commonDir, run } from "../../lib/shell.ts";

type ListedAgent = { name: string; pane_id?: string; cwd?: string; agent_status?: string; workspace_id?: string };
type PrSummary = {
  number: number;
  headRefName: string;
  baseRefName: string;
  state: string;
  mergeStateStatus?: string;
  url: string;
};

export async function fleetStatus(cwd: string) {
  const root = resolve(cwd);
  const repo = basename(dirname(commonDir({ cwd: root })));
  const agents = JSON.parse(run("herdr", ["agent", "list"], { cwd: root })).result?.agents as ListedAgent[];
  const ghCtx = await createGithubPort().resolve(root);
  const prsRes = await ghCtx.octokit.rest.pulls.list({
    owner: ghCtx.owner,
    repo: ghCtx.repo,
    state: "all",
    per_page: 50,
  });
  const prs: PrSummary[] = prsRes.data.map((pr) => ({
    number: pr.number,
    headRefName: pr.head.ref,
    baseRefName: pr.base.ref,
    state: pr.merged_at ? "MERGED" : pr.state.toUpperCase(),
    url: pr.html_url,
  }));
  return agents
    .filter((a) => a.name?.startsWith(`${repo}-`) || (a.cwd && a.cwd.includes(repo)))
    .map((a) => {
      const m = a.cwd?.match(/\.worktrees\/(ticket-\d+(?:-L\d+)?)/);
      const pr = m ? prs.find((p) => p.headRefName === m[1] || p.headRefName.startsWith(`${m[1]}-`)) : undefined;
      return {
        name: a.name,
        pane: a.pane_id,
        status: a.agent_status,
        cwd: a.cwd,
        ...(pr ? { pr: pr.number, prState: pr.state, mergeState: pr.mergeStateStatus, url: pr.url } : {}),
      };
    });
}

export async function reapFinishedPanes(cwd: string, dryRun = false) {
  const items = (await fleetStatus(cwd)).filter(
    (a) => a.prState === "MERGED" && a.pane && !a.name.endsWith("-orchestrator"),
  );
  const closed: string[] = [];
  for (const item of items) {
    if (!dryRun && item.pane) {
      try {
        run("herdr", ["pane", "close", item.pane], { cwd });
        closed.push(item.name);
      } catch {}
    } else {
      closed.push(item.name);
    }
  }
  return { dryRun, reaped: closed };
}

export async function notifyFleet(opts: {
  cwd: string;
  message: string;
  pr?: number;
  commentFile?: string;
  target?: string;
}) {
  const root = resolve(opts.cwd);
  const cDir = commonDir({ cwd: root });
  if (opts.pr && opts.commentFile && existsSync(resolve(root, opts.commentFile))) {
    const ghCtx = await createGithubPort().resolve(root);
    await ghCtx.octokit.rest.issues.createComment({
      owner: ghCtx.owner,
      repo: ghCtx.repo,
      issue_number: opts.pr,
      body: readFileSync(resolve(root, opts.commentFile), "utf8"),
    });
  }
  let target = opts.target;
  if (!target) {
    try {
      const ptr = JSON.parse(readFileSync(join(cDir, "outputty-feed/orchestrator.json"), "utf8"));
      target = ptr.name;
    } catch {
      target = `${basename(dirname(cDir))}-orchestrator`;
    }
  }
  let sent = false;
  try {
    run("herdr", ["agent", "prompt", target!, opts.message], { cwd: root });
    sent = true;
  } catch {}
  return { target, sent };
}

if (isMain(import.meta.url)) {
  const { positionals, values } = cli("cwd message pr comment-file target", "dry-run");
  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(
      "Usage: fleet.ts <status|reap|notify> [--cwd <dir>] [--dry-run] [--message <msg>] [--pr <n>] [--comment-file <f>]",
    );
    process.exit(values.help ? 0 : 2);
  }
  const cwd = resolve(values.cwd || process.cwd());
  if (cmd === "status") print(await fleetStatus(cwd));
  else if (cmd === "reap") print(await reapFinishedPanes(cwd, Boolean(values["dry-run"])));
  else if (cmd === "notify") {
    if (!values.message) throw new Error("--message <msg> is required");
    print(
      await notifyFleet({
        cwd,
        message: values.message,
        pr: values.pr ? Number(values.pr) : undefined,
        commentFile: values["comment-file"],
        target: values.target,
      }),
    );
  } else throw new Error(`unknown subcommand: ${cmd}`);
}
