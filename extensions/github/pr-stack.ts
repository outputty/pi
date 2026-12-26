import type { Octokit } from "@octokit/rest";
import type { GithubContext } from "./client.ts";
import { bottomBase, chainFrom, requireLayerOnChain, restackPlan } from "./pr-chain.ts";
import { closingTickets } from "./ticket-body.ts";

export type PrInfo = {
  number: number;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  body: string;
  url: string;
};

export type GithubPrStackAction = "publish" | "chain" | "merge";

export type GithubPrStackParams = {
  action: GithubPrStackAction;
  base?: string;
  below?: string;
  branch?: string;
  title?: string;
  body?: string;
  layer?: number;
  stack?: boolean;
  top?: string;
  changed?: string;
  pr?: number;
  into?: string;
  mergeMethod?: "merge" | "squash" | "rebase";
};

/**
 * Lists all open pull requests in the repository as `PrInfo[]`.
 *
 * @example
 * const prs = await listOpenPrs(octokit, "outputty", "pi");
 */
export async function listOpenPrs(octokit: Octokit, owner: string, repo: string): Promise<PrInfo[]> {
  const res = await octokit.rest.pulls.list({ owner, repo, state: "open", per_page: 100 });
  return res.data.map((pr) => ({
    number: pr.number,
    headRefName: pr.head.ref,
    baseRefName: pr.base.ref,
    headRefOid: pr.head.sha,
    body: pr.body ?? "",
    url: pr.html_url,
  }));
}

async function closeLinkedTicket(
  octokit: Octokit,
  owner: string,
  repo: string,
  ticketNumber: number,
  prNumber: number,
  target: string,
): Promise<number | null> {
  const issue = await octokit.rest.issues.get({ owner, repo, issue_number: ticketNumber });
  if (issue.data.state === "closed") return null;
  await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: ticketNumber,
    body: `Merged in #${prNumber} into ${target}.`,
  });
  await octokit.rest.issues.update({
    owner,
    repo,
    issue_number: ticketNumber,
    state: "closed",
    state_reason: "completed",
  });
  return ticketNumber;
}

/**
 * Executes a `github_pr_stack` action (`publish`, `chain`, or `merge`) via `@octokit/rest`.
 *
 * @example
 * const res = await runGithubPrStack(ctx, { action: "chain", base: "main", top: "feature/foo-2" });
 */
export async function runGithubPrStack(
  ctx: GithubContext,
  params: GithubPrStackParams,
): Promise<Record<string, unknown>> {
  const { octokit, owner, repo } = ctx;

  if (params.action === "publish") {
    const branch = params.branch?.trim();
    const base = params.base?.trim();
    const title = params.title?.trim();
    const body = params.body ?? "";
    if (!branch) throw new Error("github_pr_stack publish requires 'branch'");
    if (!base) throw new Error("github_pr_stack publish requires 'base'");
    if (!title) throw new Error("github_pr_stack publish requires 'title'");

    const prs = await listOpenPrs(octokit, owner, repo);
    const existing = prs.find((pr) => pr.headRefName === branch);
    const prBase = params.below?.trim() || base;

    let prNumber: number;
    let url: string;
    if (existing) {
      const updated = await octokit.rest.pulls.update({
        owner,
        repo,
        pull_number: existing.number,
        title,
        body,
        ...(existing.baseRefName !== prBase ? { base: prBase } : {}),
      });
      prNumber = updated.data.number;
      url = updated.data.html_url;
    } else {
      const created = await octokit.rest.pulls.create({
        owner,
        repo,
        base: prBase,
        head: branch,
        title,
        body,
      });
      prNumber = created.data.number;
      url = created.data.html_url;
    }

    const updatedPrs = await listOpenPrs(octokit, owner, repo);
    const chain = params.stack ? chainFrom(updatedPrs, branch, base) : [];
    if (params.stack && params.layer) {
      requireLayerOnChain(chain, params.layer);
    }

    return {
      action: "publish",
      pr: prNumber,
      branch,
      base: prBase,
      url,
      created: !existing,
      chain: chain.map((pr) => pr.number),
    };
  }

  if (params.action === "chain") {
    const base = params.base?.trim();
    const top = (params.top ?? params.branch)?.trim();
    if (!base) throw new Error("github_pr_stack chain requires 'base'");
    if (!top) throw new Error("github_pr_stack chain requires 'top' (or 'branch')");
    const prs = await listOpenPrs(octokit, owner, repo);
    const chain = chainFrom(prs, top, base);
    return {
      action: "chain",
      base,
      top,
      chain,
      ...(params.changed ? { restackPlan: restackPlan(chain, params.changed) } : {}),
    };
  }

  if (params.action === "merge") {
    const prs = await listOpenPrs(octokit, owner, repo);
    const top = prs.find((pr) => (params.pr ? pr.number === params.pr : pr.headRefName === params.branch));
    if (!top) throw new Error(`PR ${params.pr ?? params.branch ?? "<unknown>"} is not open`);

    const target = params.stack ? bottomBase(prs, top.headRefName, params.into) : top.baseRefName;
    const merging = params.stack ? chainFrom(prs, top.headRefName, target) : [top];

    for (const pr of merging) {
      if (pr.baseRefName !== target) {
        await octokit.rest.pulls.update({ owner, repo, pull_number: pr.number, base: target });
      }
      await octokit.rest.pulls.merge({
        owner,
        repo,
        pull_number: pr.number,
        merge_method: params.mergeMethod ?? "merge",
      });
    }

    const ticketNumbers = [...new Set(merging.flatMap((pr) => closingTickets(pr.body)))];
    const closed: number[] = [];
    for (const ticketNumber of ticketNumbers) {
      const closedId = await closeLinkedTicket(octokit, owner, repo, ticketNumber, top.number, target);
      if (closedId !== null) closed.push(closedId);
    }

    return {
      action: "merge",
      merged: top.number,
      mergedPrs: merging.map((pr) => pr.number),
      into: target,
      closed,
    };
  }

  throw new Error(`Unsupported github_pr_stack action: ${String(params.action)}`);
}
