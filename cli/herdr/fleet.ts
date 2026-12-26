#!/usr/bin/env node
/** Inspects Herdr agent fleet with PR status, reaps finished builder panes, and notifies orchestrators safely. */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createGithubPort } from "../../extensions/github/client.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { commonDir, run } from "../lib/shell.ts";

type ListedAgent = { name: string; pane_id?: string; cwd?: string; agent_status?: string; workspace_id?: string };
type PrSummary = {
  number: number;
  headRefName: string;
  baseRefName: string;
  state: string;
  mergeStateStatus?: string;
  url: string;
};

/**
 * Lists Herdr agents for the current repository with matching PR status.
 *
 * @example
 * const items = await fleetStatus(process.cwd());
 */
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

/**
 * Closes Herdr panes whose ticket PRs are already merged.
 *
 * @example
 * const res = await reapFinishedPanes(process.cwd(), true);
 */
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

/**
 * Notifies the orchestrator (or target agent) and optionally posts a PR comment.
 *
 * @example
 * await notifyFleet({ cwd: process.cwd(), message: "READY #1" });
 */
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

const cwdArg = { cwd: { type: "string" as const, description: "Repository directory" } };

export const command = {
  meta: { name: "fleet", description: "Inspect Herdr agent fleet, reap merged panes, and notify orchestrator" },
  subCommands: {
    status: {
      meta: { name: "status", description: "List repository Herdr agents with PR status" },
      args: cwdArg,
      async run({ args }: { args: Record<string, any> }) {
        print(await fleetStatus(resolve(args.cwd || process.cwd())));
      },
    },
    reap: {
      meta: { name: "reap", description: "Close panes for merged PRs" },
      args: { ...cwdArg, "dry-run": { type: "boolean" as const, description: "Preview without closing panes" } },
      async run({ args }: { args: Record<string, any> }) {
        print(await reapFinishedPanes(resolve(args.cwd || process.cwd()), Boolean(args["dry-run"])));
      },
    },
    notify: {
      meta: { name: "notify", description: "Send message to orchestrator or target agent" },
      args: {
        ...cwdArg,
        message: { type: "string" as const, required: true, description: "Message to send" },
        pr: { type: "string" as const, description: "Optional PR number for comment" },
        "comment-file": { type: "string" as const, description: "Optional comment markdown file" },
        target: { type: "string" as const, description: "Target agent name" },
      },
      async run({ args }: { args: Record<string, any> }) {
        print(
          await notifyFleet({
            cwd: resolve(args.cwd || process.cwd()),
            message: String(args.message),
            pr: args.pr ? Number(args.pr) : undefined,
            commentFile: args["comment-file"],
            target: args.target,
          }),
        );
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
