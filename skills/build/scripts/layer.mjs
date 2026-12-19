#!/usr/bin/env node
/**
 * Publishes a layer's branch as a PR, links a stack on GitHub, rebases a stack after a lower layer changed, and merges.
 *
 * Usage:
 *   node layer.mjs publish --base <base> [--below <branch>] [--stack --layer <k>] --title <title> --body-file <file>
 *   node layer.mjs restack --base <base> --top <branch> --changed <branch>
 *   node layer.mjs merge <pr> [--stack --into <feature branch>]   merges, then closes each ticket its PRs close
 *
 * publish and merge refuse a PR body without every part of .github/PULL_REQUEST_TEMPLATE.md, uncommitted work,
 * unpushed commits, or stale step-check verification receipts on an earlier HEAD commit.
 *
 * Why it exists: a 29-layer stack was one hand-typed branch, push, PR and link per layer, and one stack was never linked.
 * Every command reads the state first and does only what is missing, so running it again is safe.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { bottomBase, chainFrom, requireLayerOnChain, restackPlan } from "./lib/chain.mjs";
import { print, run } from "./lib/shell.mjs";
import { headShaOf, readReceipt } from "./lib/verify.mjs";

const gh = (...args) => run("gh", args).trim();
const git = (...args) => run("git", args).trim();

/** The parts every PR body carries, as `.github/PULL_REQUEST_TEMPLATE.md` lays them out. */
const PR_BODY_PARTS = ["## Problem", "## Assumptions", "## Solution", "How to verify:", "## Attempted", "## Next"];

/** The template parts a PR body lacks, in template order; empty when it has them all. */
export function missingParts(body) {
  return PR_BODY_PARTS.filter((part) => !body.split("\n").some((line) => line.trim().startsWith(part)));
}

/** Refuses a PR body that lacks a part of the template, naming each part it lacks. */
export function requireTemplate(body, pr) {
  const missing = missingParts(body);
  // A body without these parts tells the user nothing of what was done or how to check it.
  if (missing.length)
    throw new Error(
      pr + " lacks " + missing.join(", ") + ": write it in the shape of .github/PULL_REQUEST_TEMPLATE.md",
    );
}

/** The ticket number in a "Closes #n" line of a PR body, or null when the body closes none. */
export function ticketClosedBy(body) {
  const match = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/i.exec(body || "");
  return match ? Number(match[1]) : null;
}

/**
 * Verifies clean working tree, pushed HEAD matching `topPr.headRefOid`, and a fresh passing verification receipt
 * when `<git-dir>/outputty-verify.json` is recorded.
 *
 * @example
 * verifyBeforeMerge("/repo", { headRefName: "feat-1", headRefOid: "abc123" })
 */
export function verifyBeforeMerge(
  cwd,
  topPr,
  gitFn = (...args) => run("git", args, { cwd }).trim(),
  receipt = readReceipt(cwd),
) {
  const dirty = gitFn("status", "--porcelain")
    .split("\n")
    .filter((line) => {
      const path = line.slice(3).trim();
      return Boolean(line) && !path.startsWith("tmp/") && path !== "node_modules";
    });
  if (dirty.length > 0) {
    throw new Error(
      "worktree has uncommitted changes (" + dirty[0].slice(3).trim() + "); commit, push, and verify before merging",
    );
  }
  const head = headShaOf(cwd);
  const currentBranch = gitFn("branch", "--show-current");
  if (
    head &&
    topPr?.headRefName &&
    currentBranch === topPr.headRefName &&
    topPr.headRefOid &&
    head !== topPr.headRefOid
  ) {
    throw new Error("local HEAD differs from remote PR head; push and verify on HEAD before merging");
  }
  if (!receipt || !head) return;
  if (receipt.head !== head) {
    throw new Error(
      `verification receipt is stale (${receipt.head.slice(0, 7)} != HEAD ${head.slice(0, 7)}); re-run step-check.mjs --typecheck --test ... on HEAD before merging`,
    );
  }
  if (receipt.ok === false || receipt.rgZeroOk === false) {
    throw new Error("last verification on HEAD failed; fix failures and re-run step-check.mjs before merging");
  }
}

function openPrs() {
  return JSON.parse(
    gh(
      "pr",
      "list",
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "number,headRefName,baseRefName,headRefOid,body,url",
    ),
  );
}

function publish(flags) {
  requireTemplate(readFileSync(flags["body-file"], "utf8"), "the PR body in " + flags["body-file"]);
  const branch = git("branch", "--show-current");
  git("push", "-u", "origin", "HEAD");
  const existing = openPrs().find((pr) => pr.headRefName === branch);
  const created = !existing;
  const createdUrl = existing
    ? null
    : gh(
        "pr",
        "create",
        "--base",
        flags.below || flags.base,
        "--head",
        branch,
        "--title",
        flags.title,
        "--body-file",
        flags["body-file"],
      );
  const url = existing ? existing.url : createdUrl;
  const number = existing ? existing.number : Number(createdUrl.split("/").pop());
  const linked = [];
  if (flags.stack) {
    const chain = chainFrom(openPrs(), branch, flags.base);
    if (flags.layer) requireLayerOnChain(chain, Number(flags.layer));
    linked.push(...linkStack(chain, flags.base));
  }
  return { branch, pr: number, url, created, linked };
}

/** Links a chain of layer PRs as one stack on GitHub, which creates the stack or updates it, and returns the PRs linked. */
function linkStack(chain, base) {
  // A first layer alone is not a stack yet, so there is nothing to link.
  if (chain.length < 2) return [];
  const numbers = chain.map((pr) => pr.number);
  gh("stack", "link", "--base", base, ...numbers.map(String));
  return numbers;
}

function restack(flags) {
  const start = git("branch", "--show-current");
  const plan = restackPlan(chainFrom(openPrs(), flags.top, flags.base), flags.changed);
  for (const step of plan) {
    git("switch", step.branch);
    git("rebase", step.onto);
    git("push", "--force-with-lease", "origin", step.branch);
  }
  git("switch", start);
  return { rebased: plan.map((step) => step.branch) };
}

/** Closes the ticket a merged PR finishes, which GitHub leaves open when the PR merged into a feature branch. */
function closeTicket(ticket, pr, target) {
  if (!ticket) return null;
  // A ticket already closed, by the merge itself or an earlier run, is left as it is.
  if (JSON.parse(gh("issue", "view", String(ticket), "--json", "state")).state === "CLOSED") return null;
  gh(
    "issue",
    "close",
    String(ticket),
    "--reason",
    "completed",
    "--comment",
    "Merged in #" + pr + " into " + target + ".",
  );
  return ticket;
}

function merge(number, flags) {
  const prs = openPrs();
  const top = number
    ? prs.find((pr) => pr.number === Number(number))
    : prs.find((pr) => pr.headRefName === git("branch", "--show-current"));
  const prNumber = top?.number ?? number;
  if (!top) throw new Error("PR " + prNumber + " is not open");
  const target = flags.stack ? bottomBase(prs, top.headRefName, flags.into) : top.baseRefName;
  const main = JSON.parse(gh("repo", "view", "--json", "defaultBranchRef")).defaultBranchRef.name;
  // Only the user, or the orchestrator on the user's word, merges into the default branch.
  if (target === main) throw new Error("refusing to merge into " + main + ": merge into a feature branch");
  const merging = flags.stack ? chainFrom(prs, top.headRefName, target) : [top];
  for (const pr of merging) requireTemplate(pr.body, "PR " + pr.number);
  verifyBeforeMerge(process.cwd(), top);
  // The builder verified its branch on HEAD and the review passed it, so the merge only merges.
  // Layers opened with a bare `gh pr create` were never linked, and #2277's stack merge refused them.
  if (flags.stack) linkStack(chainFrom(prs, top.headRefName, target), target);
  if (flags.stack) gh("stack", "merge", String(prNumber), "--yes");
  else gh("pr", "merge", String(prNumber), "--merge");
  // GitHub closes no ticket when a PR merges into a feature branch, so the merge closes the one the top PR names.
  const tickets = [ticketClosedBy(top.body)];
  const closed = tickets.map((each) => closeTicket(each, prNumber, target)).filter(Boolean);
  return { merged: Number(prNumber), into: target, closed };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: "string" },
      below: { type: "string" },
      stack: { type: "boolean" },
      layer: { type: "string" },
      title: { type: "string" },
      "body-file": { type: "string" },
      top: { type: "string" },
      changed: { type: "string" },
      into: { type: "string" },
    },
  });
  const [command, argument] = positionals;
  if (command === "publish") print(publish(values));
  else if (command === "restack") print(restack(values));
  else if (command === "merge") print(merge(argument, values));
  else throw new Error("usage: layer.mjs publish|restack|merge ...");
}
