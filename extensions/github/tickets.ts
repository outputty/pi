import type { Octokit } from "@octokit/rest";
import type { GithubContext } from "./client.ts";
import {
  baseOf,
  computeEditLabels,
  featureLabel,
  hasOutcomes,
  isBuildable,
  labelFor,
  orderTickets,
  renderFeatures,
  renderList,
  sendBackComment,
  unblockedFeatures,
  type TrackerPr,
  type TrackerTicket,
} from "./ticket-body.ts";

export type GithubTicketAction =
  "list" | "view" | "create" | "edit" | "batch" | "close" | "reopen" | "halt" | "unhalt" | "ready" | "block";

export type GithubTicketBatchOp = {
  action: "create" | "edit" | "close";
  number?: number;
  title?: string;
  body?: string;
  feature?: string;
  priority?: string;
  stack?: boolean;
  blockedBy?: number[];
  addLabels?: string[];
  removeLabels?: string[];
  keepLabels?: boolean;
  addBlockedBy?: number[];
  removeBlockedBy?: number[];
  reason?: "completed" | "not_planned" | "duplicate";
  comment?: string;
};

export type GithubTicketParams = {
  action: GithubTicketAction;
  number?: number;
  feature?: string;
  parked?: boolean;
  state?: "open" | "closed" | "all";
  mode?: "tickets" | "features";
  title?: string;
  body?: string;
  priority?: string;
  stack?: boolean;
  blockedBy?: number[];
  addLabels?: string[];
  removeLabels?: string[];
  keepLabels?: boolean;
  addBlockedBy?: number[];
  removeBlockedBy?: number[];
  operations?: GithubTicketBatchOp[];
  reason?: string;
  why?: string;
  what?: string;
  comment?: string;
};

const LABEL_COLORS: Record<string, string> = {
  ready: "0e8a16",
  "needs-planning": "fbca04",
  "priority:high": "d93f0b",
  "priority:medium": "fbca04",
  "priority:low": "c5def5",
  parked: "d4c5f9",
  stack: "5319e7",
};

const labelNames = (labels: ReadonlyArray<string | { name?: string }> | undefined): string[] =>
  (labels ?? []).map((label) => (typeof label === "string" ? label : (label.name ?? ""))).filter(Boolean);

async function ensureLabel(
  octokit: Octokit,
  owner: string,
  repo: string,
  name: string,
  color = "1d76db",
): Promise<void> {
  const resolvedColor = LABEL_COLORS[name] ?? color;
  try {
    await octokit.rest.issues.createLabel({ owner, repo, name, color: resolvedColor });
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 422) throw err;
  }
}

function normalizePriority(raw?: string): string | undefined {
  const normalized =
    typeof raw === "string"
      ? raw
          .trim()
          .toLowerCase()
          .replace(/^priority:/, "")
      : "";
  if (!normalized) return undefined;
  if (!(normalized in { high: 1, medium: 1, low: 1 })) {
    throw new Error(`invalid priority '${raw}': use high, medium, or low`);
  }
  return `priority:${normalized}`;
}

async function fetchOpenBlockers(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
): Promise<number[]> {
  try {
    const res = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by", {
      owner,
      repo,
      issue_number: issueNumber,
    });
    const rows = Array.isArray(res.data) ? res.data : [];
    return rows
      .filter((row: { state?: string; number?: number }) => row.state === "open" && typeof row.number === "number")
      .map((row: { number: number }) => row.number);
  } catch {
    return [];
  }
}

async function resolveIssueId(octokit: Octokit, owner: string, repo: string, issueNumber: number): Promise<number> {
  const { data } = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
  return data.id;
}

async function addBlockedBy(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  blockerNumber: number,
): Promise<void> {
  const databaseId = await resolveIssueId(octokit, owner, repo, blockerNumber);
  await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by", {
    owner,
    repo,
    issue_number: issueNumber,
    issue_id: databaseId,
  });
}

async function removeBlockedBy(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  blockerNumber: number,
): Promise<void> {
  const databaseId = await resolveIssueId(octokit, owner, repo, blockerNumber);
  await octokit.request("DELETE /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by/{issue_id}", {
    owner,
    repo,
    issue_number: issueNumber,
    issue_id: databaseId,
  });
}

function requireNumber(num: number | undefined, action: string): number {
  if (typeof num !== "number" || !Number.isInteger(num) || num <= 0) {
    throw new Error(`github_ticket action '${action}' requires a positive integer 'number'`);
  }
  return num;
}

/**
 * Executes a `github_ticket` action against GitHub via `@octokit/rest`.
 *
 * @example
 * const result = await runGithubTicket(ctx, { action: "view", number: 136 });
 */
export async function runGithubTicket(
  ctx: GithubContext,
  params: GithubTicketParams,
): Promise<Record<string, unknown>> {
  const { octokit, owner, repo } = ctx;

  if (params.action === "list") {
    const labelsFilter = params.feature ? featureLabel(params.feature) : undefined;
    const state = params.state ?? "open";
    const [issuesRes, prsRes] = await Promise.all([
      octokit.rest.issues.listForRepo({
        owner,
        repo,
        state,
        per_page: 100,
        ...(labelsFilter ? { labels: labelsFilter } : {}),
      }),
      octokit.rest.pulls.list({ owner, repo, state: "all", per_page: 100 }),
    ]);

    const issues = issuesRes.data.filter((issue) => !issue.pull_request);
    const prs: TrackerPr[] = prsRes.data.map((pr) => ({
      number: pr.number,
      title: pr.title,
      state: pr.merged_at ? "MERGED" : pr.state.toUpperCase(),
    }));
    const onlyParked = params.parked === true;
    const isParked = (labels: string[]) => labels.includes("parked");
    const filtered = issues.filter((issue) =>
      params.parked === undefined
        ? !isParked(labelNames(issue.labels))
        : isParked(labelNames(issue.labels)) === onlyParked,
    );
    const blockers = onlyParked
      ? filtered.map(() => [])
      : await Promise.all(filtered.map((issue) => fetchOpenBlockers(octokit, owner, repo, issue.number)));

    const tickets: TrackerTicket[] = filtered.map((issue, index) => ({
      number: issue.number,
      title: issue.title,
      createdAt: issue.created_at,
      labels: labelNames(issue.labels),
      assignees: (issue.assignees ?? []).map((assignee) => assignee.login),
      openBlockers: blockers[index],
      prs: prs.filter((pr) => pr.title?.includes(`#${issue.number}`)),
    }));
    const parkedCount = issues.filter((issue) => isParked(labelNames(issue.labels))).length;

    if (params.mode === "features") {
      const grouped = unblockedFeatures(tickets);
      return {
        action: "list",
        mode: "features",
        features: grouped.features,
        rendered: renderFeatures(grouped.features),
        waiting: grouped.waiting,
      };
    }

    const ordered = orderTickets(tickets);
    return {
      action: "list",
      tickets: ordered,
      buildable: ordered.filter(isBuildable).map((ticket) => ticket.number),
      parkedCount,
      rendered: renderList(ordered),
    };
  }

  if (params.action === "view") {
    const issueNumber = requireNumber(params.number, "view");
    const [issueRes, commentsRes, openBlockers] = await Promise.all([
      octokit.rest.issues.get({ owner, repo, issue_number: issueNumber }),
      octokit.rest.issues.listComments({ owner, repo, issue_number: issueNumber, per_page: 100 }),
      fetchOpenBlockers(octokit, owner, repo, issueNumber),
    ]);
    const issue = issueRes.data;
    const labels = labelNames(issue.labels);
    const body = issue.body ?? "";
    return {
      action: "view",
      number: issue.number,
      url: issue.html_url,
      state: issue.state,
      title: issue.title,
      labels,
      assignees: (issue.assignees ?? []).map((assignee) => assignee.login),
      openBlockers,
      base: baseOf(body),
      hasOutcomes: hasOutcomes(body),
      stack: labels.includes("stack"),
      body,
      comments: commentsRes.data.map((comment) => comment.body ?? ""),
    };
  }

  if (params.action === "create") {
    if (!params.title?.trim()) throw new Error("github_ticket create requires 'title'");
    if (!params.body?.trim()) throw new Error("github_ticket create requires 'body'");
    const readiness = labelFor(params.body, params.title);
    const featLabel = featureLabel(params.feature);
    const priorityLabel = normalizePriority(params.priority);
    const labels = [
      ...(params.stack && readiness === "ready" ? ["ready", "stack"] : [readiness]),
      featLabel,
      ...(priorityLabel ? [priorityLabel] : []),
      ...(params.addLabels ?? []),
    ];
    await Promise.all([...new Set(labels)].map((name) => ensureLabel(octokit, owner, repo, name)));
    const created = await octokit.rest.issues.create({
      owner,
      repo,
      title: params.title,
      body: params.body,
      labels: [...new Set(labels)],
    });
    if (params.blockedBy?.length) {
      await Promise.all(
        params.blockedBy.map((blockerId) => addBlockedBy(octokit, owner, repo, created.data.number, blockerId)),
      );
    }
    return {
      action: "create",
      number: created.data.number,
      url: created.data.html_url,
      state: created.data.state,
      title: created.data.title,
      labels: labelNames(created.data.labels),
      readiness,
    };
  }

  if (params.action === "edit") {
    const issueNumber = requireNumber(params.number, "edit");
    const currentRes = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
    const current = currentRes.data;
    const currentLabels = labelNames(current.labels);
    let nextLabels = [...currentLabels];
    let readiness: "ready" | "needs-planning" | undefined;

    if (params.body !== undefined) {
      readiness = labelFor(params.body, params.title ?? current.title);
      const delta = computeEditLabels(currentLabels, readiness, {
        addLabels: params.addLabels,
        removeLabels: params.removeLabels,
        keepLabels: params.keepLabels,
      });
      await Promise.all(delta.add.map((name) => ensureLabel(octokit, owner, repo, name)));
      const labelSet = new Set(currentLabels);
      for (const name of delta.add) labelSet.add(name);
      for (const name of delta.remove) labelSet.delete(name);
      nextLabels = [...labelSet];
    } else if (params.addLabels?.length || params.removeLabels?.length) {
      await Promise.all((params.addLabels ?? []).map((name) => ensureLabel(octokit, owner, repo, name)));
      const labelSet = new Set(currentLabels);
      for (const name of params.addLabels ?? []) labelSet.add(name);
      for (const name of params.removeLabels ?? []) labelSet.delete(name);
      nextLabels = [...labelSet];
    }

    const updated = await octokit.rest.issues.update({
      owner,
      repo,
      issue_number: issueNumber,
      ...(params.title !== undefined ? { title: params.title } : {}),
      ...(params.body !== undefined ? { body: params.body } : {}),
      labels: nextLabels,
    });
    if (params.addBlockedBy?.length) {
      await Promise.all(
        params.addBlockedBy.map((blockerId) => addBlockedBy(octokit, owner, repo, issueNumber, blockerId)),
      );
    }
    if (params.removeBlockedBy?.length) {
      await Promise.all(
        params.removeBlockedBy.map((blockerId) => removeBlockedBy(octokit, owner, repo, issueNumber, blockerId)),
      );
    }
    return {
      action: "edit",
      number: updated.data.number,
      url: updated.data.html_url,
      state: updated.data.state,
      title: updated.data.title,
      labels: labelNames(updated.data.labels),
      ...(readiness ? { readiness } : {}),
    };
  }

  if (params.action === "batch") {
    const ops = params.operations ?? [];
    if (!Array.isArray(ops) || !ops.length) throw new Error("github_ticket batch requires non-empty 'operations'");
    const results: Record<string, unknown>[] = [];
    for (const op of ops) {
      results.push(await runGithubTicket(ctx, op));
    }
    return { action: "batch", count: results.length, results };
  }

  if (params.action === "close") {
    const issueNumber = requireNumber(params.number, "close");
    if (params.comment) {
      await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body: params.comment });
    }
    const stateReason = params.reason === "not_planned" || params.reason === "duplicate" ? params.reason : "completed";
    const updated = await octokit.rest.issues.update({
      owner,
      repo,
      issue_number: issueNumber,
      state: "closed",
      state_reason: stateReason,
    });
    return {
      action: "close",
      number: updated.data.number,
      url: updated.data.html_url,
      state: updated.data.state,
      title: updated.data.title,
      labels: labelNames(updated.data.labels),
    };
  }

  if (params.action === "reopen") {
    const issueNumber = requireNumber(params.number, "reopen");
    if (params.comment) {
      await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body: params.comment });
    }
    const updated = await octokit.rest.issues.update({
      owner,
      repo,
      issue_number: issueNumber,
      state: "open",
      state_reason: "reopened",
    });
    return {
      action: "reopen",
      number: updated.data.number,
      url: updated.data.html_url,
      state: updated.data.state,
      title: updated.data.title,
      labels: labelNames(updated.data.labels),
    };
  }

  if (params.action === "halt") {
    const issueNumber = requireNumber(params.number, "halt");
    const [currentRes, commentsRes] = await Promise.all([
      octokit.rest.issues.get({ owner, repo, issue_number: issueNumber }),
      octokit.rest.issues.listComments({ owner, repo, issue_number: issueNumber, per_page: 100 }),
    ]);
    const why = params.why ?? params.reason;
    const what = params.what ?? params.reason;
    let commented = false;
    if (why && what) {
      const commentBody = sendBackComment(why, what);
      const alreadyPosted = commentsRes.data.some((comment) => comment.body === commentBody);
      if (!alreadyPosted) {
        await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body: commentBody });
        commented = true;
      }
    }
    await ensureLabel(octokit, owner, repo, "needs-planning");
    const nextLabels = [
      ...new Set([...labelNames(currentRes.data.labels).filter((l) => l !== "ready"), "needs-planning"]),
    ];
    const updated = await octokit.rest.issues.update({
      owner,
      repo,
      issue_number: issueNumber,
      labels: nextLabels,
      assignees: [],
    });
    return {
      action: "halt",
      number: updated.data.number,
      url: updated.data.html_url,
      state: updated.data.state,
      title: updated.data.title,
      labels: labelNames(updated.data.labels),
      commented,
      ...(why ? { reason: why } : {}),
    };
  }

  if (params.action === "unhalt" || params.action === "ready") {
    const issueNumber = requireNumber(params.number, params.action);
    const currentRes = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
    const body = currentRes.data.body ?? "";
    const readiness = labelFor(body, currentRes.data.title);
    if (readiness !== "ready") {
      throw new Error(`ticket #${issueNumber} still has open questions in ## Assumptions and cannot be marked ready`);
    }
    await ensureLabel(octokit, owner, repo, "ready");
    const nextLabels = [
      ...new Set([
        ...labelNames(currentRes.data.labels).filter((l) => l !== "needs-planning" && l !== "parked"),
        "ready",
      ]),
    ];
    const updated = await octokit.rest.issues.update({
      owner,
      repo,
      issue_number: issueNumber,
      labels: nextLabels,
    });
    return {
      action: params.action,
      number: updated.data.number,
      url: updated.data.html_url,
      state: updated.data.state,
      title: updated.data.title,
      labels: labelNames(updated.data.labels),
    };
  }

  if (params.action === "block") {
    const issueNumber = requireNumber(params.number, "block");
    if (params.blockedBy?.length) {
      await Promise.all(
        params.blockedBy.map((blockerId) => addBlockedBy(octokit, owner, repo, issueNumber, blockerId)),
      );
    }
    if (params.reason) {
      await octokit.rest.issues.createComment({
        owner,
        repo,
        issue_number: issueNumber,
        body: `Blocked: ${params.reason}`,
      });
    }
    const current = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
    return {
      action: "block",
      number: current.data.number,
      url: current.data.html_url,
      state: current.data.state,
      title: current.data.title,
      labels: labelNames(current.data.labels),
      blockedBy: params.blockedBy ?? [],
      ...(params.reason ? { reason: params.reason } : {}),
    };
  }

  throw new Error(`Unsupported github_ticket action: ${String(params.action)}`);
}
