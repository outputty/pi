#!/usr/bin/env node
/** Closes or sends back a ticket (already-fixed, deferred, spec-conflict), closes empty PRs, and notifies orchestrator. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createGithubPort } from "../../extensions/github/client.ts";
import { listOpenPrs } from "../../extensions/github/pr-stack.ts";
import { runGithubTicket } from "../../extensions/github/tickets.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { git } from "../lib/shell.ts";
import { notifyOrchestrator } from "./layer.ts";
import { cleanReviewDirs } from "./review-prep.ts";

export type CloseReason = "already-fixed" | "deferred" | "spec-conflict";

const VALID_REASONS = new Set<CloseReason>(["already-fixed", "deferred", "spec-conflict"]);

/**
 * Validates and narrows `--reason` to a supported `CloseReason`.
 *
 * @example
 * const reason = parseCloseReason("already-fixed");
 */
export function parseCloseReason(raw: string): CloseReason {
  const value = String(raw || "").trim() as CloseReason;
  if (!VALID_REASONS.has(value)) {
    throw new Error(`invalid --reason '${raw}': expected already-fixed | deferred | spec-conflict`);
  }
  return value;
}

/**
 * Formats the closing GitHub issue comment for `already-fixed` or `deferred` tickets.
 *
 * @example
 * const comment = buildCloseComment({ reason: "already-fixed", base: "main" });
 */
export function buildCloseComment(opts: {
  reason: Exclude<CloseReason, "spec-conflict">;
  base?: string;
  proof?: string;
  followup?: number;
}): string {
  const detail = opts.proof?.trim();
  if (opts.reason === "already-fixed") {
    const head = `Already fixed on ${opts.base || "base"}; verified on HEAD.`;
    return detail ? `${head}\n\n${detail}` : head;
  }
  const target = opts.followup ? ` to #${opts.followup} (needs-planning)` : "";
  return `Closed as-is; deferred blocker${target}${detail ? `: ${detail}` : "."}`;
}

/**
 * Formats the `<repo>-orchestrator` notification message for a closed or halted ticket.
 *
 * @example
 * const msg = buildNotifyMessage({ ticket: 132, reason: "already-fixed", base: "main" });
 */
export function buildNotifyMessage(opts: {
  ticket: number;
  reason: CloseReason;
  base?: string;
  followup?: number;
  why?: string;
}): string {
  if (opts.reason === "already-fixed") {
    return `FINISHED #${opts.ticket} (already fixed on ${opts.base || "base"})`;
  }
  if (opts.reason === "deferred") {
    const ref = opts.followup ? ` | Filed #${opts.followup} (needs-planning)` : "";
    return `FINISHED #${opts.ticket} (0 changes shipped)${ref}`;
  }
  const detail = opts.why?.trim() ? ` with ${opts.why.trim()}` : "";
  return `NEEDS USER #${opts.ticket}: premise conflicts${detail}`;
}

async function closeEmptyPrs(
  ghCtx: Awaited<ReturnType<ReturnType<typeof createGithubPort>["resolve"]>>,
  root: string,
  explicitPr?: number,
): Promise<number[]> {
  const targets: number[] = [];
  if (explicitPr && explicitPr > 0) {
    targets.push(explicitPr);
  } else {
    let branch = "";
    try {
      branch = git(["branch", "--show-current"], { cwd: root });
    } catch {}
    if (branch) {
      const openPrs = await listOpenPrs(ghCtx.octokit, ghCtx.owner, ghCtx.repo);
      for (const pr of openPrs) {
        if (pr.headRefName === branch) targets.push(pr.number);
      }
    }
  }
  for (const pullNumber of targets) {
    await ghCtx.octokit.rest.pulls.update({
      owner: ghCtx.owner,
      repo: ghCtx.repo,
      pull_number: pullNumber,
      state: "closed",
    });
    cleanReviewDirs(root, pullNumber);
  }
  return targets;
}

/**
 * Closes or sends back a ticket, closes any open empty PRs, and notifies `<repo>-orchestrator`.
 *
 * @example
 * await closeTicketWorkflow({ cwd: process.cwd(), ticket: 132, reason: "already-fixed", base: "main" });
 */
export async function closeTicketWorkflow(opts: {
  cwd: string;
  ticket: number;
  reason: CloseReason;
  base?: string;
  pr?: number;
  proofFile?: string;
  comment?: string;
  why?: string;
  what?: string;
  followup?: number;
}): Promise<Record<string, unknown>> {
  const root = resolve(opts.cwd);
  if (!Number.isInteger(opts.ticket) || opts.ticket <= 0) {
    throw new Error("close-ticket requires a positive --ticket number");
  }
  const reason = parseCloseReason(opts.reason);
  const proof = opts.proofFile ? readFileSync(resolve(root, opts.proofFile), "utf8").trim() : opts.comment?.trim();
  const ghCtx = await createGithubPort().resolve(root);
  const closedPrs = await closeEmptyPrs(ghCtx, root, opts.pr);

  if (reason === "spec-conflict") {
    const why = opts.why?.trim() || proof || "Premise conflicts with current specs";
    const what = opts.what?.trim() || proof || why;
    await runGithubTicket(ghCtx, { action: "halt", number: opts.ticket, why, what });
    const notifiedOrchestrator = notifyOrchestrator(buildNotifyMessage({ ticket: opts.ticket, reason, why }));
    return { ticket: opts.ticket, reason, halted: true, closedPrs, notifiedOrchestrator };
  }

  const comment = buildCloseComment({ reason, base: opts.base, proof, followup: opts.followup });
  await runGithubTicket(ghCtx, {
    action: "close",
    number: opts.ticket,
    comment,
    reason: reason === "deferred" ? "not_planned" : "completed",
  });
  const notifiedOrchestrator = notifyOrchestrator(
    buildNotifyMessage({ ticket: opts.ticket, reason, base: opts.base, followup: opts.followup }),
  );
  return { ticket: opts.ticket, reason, closed: true, closedPrs, notifiedOrchestrator };
}

export const command = {
  meta: {
    name: "close-ticket",
    description: "Close or send back a ticket (already-fixed, deferred, spec-conflict) and notify orchestrator",
  },
  args: {
    cwd: { type: "string" as const, description: "Worktree directory" },
    ticket: { type: "string" as const, required: true, description: "Ticket number" },
    reason: {
      type: "string" as const,
      required: true,
      description: "Close reason: already-fixed | deferred | spec-conflict",
    },
    base: { type: "string" as const, description: "Base branch name" },
    feature: { type: "string" as const, description: "Feature branch alias for --base" },
    pr: { type: "string" as const, description: "Optional open PR number to close" },
    "proof-file": { type: "string" as const, description: "Optional file containing proof or conflict details" },
    comment: { type: "string" as const, description: "Optional inline comment or proof text" },
    why: { type: "string" as const, description: "Spec-conflict reason (why)" },
    what: { type: "string" as const, description: "Spec-conflict details (what)" },
    followup: { type: "string" as const, description: "Optional follow-up ticket number for deferred reason" },
  },
  async run({ args }: { args: Record<string, any> }) {
    print(
      await closeTicketWorkflow({
        cwd: resolve(args.cwd || process.cwd()),
        ticket: Number(args.ticket),
        reason: parseCloseReason(String(args.reason)),
        base: args.base ?? args.feature,
        pr: args.pr ? Number(args.pr) : undefined,
        proofFile: args["proof-file"],
        comment: args.comment,
        why: args.why,
        what: args.what,
        followup: args.followup ? Number(args.followup) : undefined,
      }),
    );
  },
};

if (isMain(import.meta.url)) await runCli(command);
