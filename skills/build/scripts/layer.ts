#!/usr/bin/env node
/**
 * Publishes a layer's branch as a PR, links a stack on GitHub, rebases a stack after a lower layer changed, and merges.
 *
 * Usage:
 *   node layer.ts publish --base <base> [--below <branch>] [--stack --layer <k>] --title <title> --body-file <file>
 *   node layer.ts restack --base <base> --top <branch> --changed <branch>
 *   node layer.ts merge <pr> [--stack --into <feature branch>]
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { bottomBase, chainFrom, requireLayerOnChain, restackPlan } from "./lib/chain.ts";
import { gh as runGh, ghJson, git as runGit, isMain, print, run } from "./lib/shell.ts";
import { headShaOf, readReceipt, type VerifyReceipt } from "./lib/verify.ts";

const gh = (...args: string[]) => runGh(args);
const git = (...args: string[]) => runGit(args);

const PR_BODY_PARTS = ["## Problem", "## Assumptions", "## Solution", "How to verify:", "## Attempted", "## Next"];

export interface PrInfo {
  number: number;
  headRefName: string;
  baseRefName: string;
  headRefOid?: string;
  body: string;
  url: string;
}

/** The template parts a PR body lacks, in template order; empty when it has them all. */
export function missingParts(body: string): string[] {
  const lines = body.split("\n").map((line) => line.trim());
  return PR_BODY_PARTS.filter((part) => {
    if (part === "How to verify:") return !lines.some((line) => /^(?:#{1,3}\s*)?How to verify:/i.test(line));
    return !lines.some((line) => line.startsWith(part));
  });
}

/** Refuses a PR body that lacks a part of the template, naming each part it lacks. */
export function requireTemplate(body: string, pr: string): void {
  const missing = missingParts(body);
  if (missing.length)
    throw new Error(
      pr + " lacks " + missing.join(", ") + ": write it in the shape of .github/PULL_REQUEST_TEMPLATE.md",
    );
}

/** The ticket number in a "Closes #n" line of a PR body, or null when the body closes none. */
export function ticketClosedBy(body: string): number | null {
  const match = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/i.exec(body || "");
  return match ? Number(match[1]) : null;
}

/** Verifies clean working tree, pushed HEAD matching `topPr.headRefOid`, and a fresh passing verification receipt. */
export function verifyBeforeMerge(
  cwd: string,
  topPr: Partial<PrInfo> | undefined,
  gitFn: (...args: string[]) => string = (...args) => run("git", args, { cwd }).trim(),
  receipt: VerifyReceipt | null = readReceipt(cwd),
): void {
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
  if (!head) return;
  if (!receipt) {
    throw new Error(
      `no verification receipt for HEAD (${head.slice(0, 7)}); run step-check.ts --typecheck --test ... before merging`,
    );
  }
  if (receipt.head !== head) {
    throw new Error(
      `verification receipt is stale (${receipt.head.slice(0, 7)} != HEAD ${head.slice(0, 7)}); re-run step-check.ts --typecheck --test ... on HEAD before merging`,
    );
  }
  if (
    receipt.ok === false ||
    receipt.rgZeroOk === false ||
    receipt.tested === false ||
    receipt.typechecked === false ||
    receipt.linted === false
  ) {
    throw new Error("last verification on HEAD failed; fix failures and re-run step-check.ts before merging");
  }
}

function openPrs(): PrInfo[] {
  return ghJson<PrInfo[]>([
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    "200",
    "--json",
    "number,headRefName,baseRefName,headRefOid,body,url",
  ]);
}

function publish(flags: Record<string, any>) {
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
  const url = existing ? existing.url : createdUrl!;
  const number = existing ? existing.number : Number(createdUrl!.split("/").pop());
  const linked: number[] = [];
  if (flags.stack) {
    const chain = chainFrom(openPrs(), branch, flags.base);
    if (flags.layer) requireLayerOnChain(chain, Number(flags.layer));
    linked.push(...linkStack(chain, flags.base));
  }
  return { branch, pr: number, url, created, linked };
}

function linkStack(chain: readonly PrInfo[], base: string): number[] {
  if (chain.length < 2) return [];
  const numbers = chain.map((pr) => pr.number);
  gh("stack", "link", "--base", base, ...numbers.map(String));
  return numbers;
}

function restack(flags: Record<string, any>) {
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

function closeTicket(ticket: number | null, pr: number | string, target: string): number | null {
  if (!ticket) return null;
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

function merge(number: string | undefined, flags: Record<string, any>) {
  const prs = openPrs();
  const top = number
    ? prs.find((pr) => pr.number === Number(number))
    : prs.find((pr) => pr.headRefName === git("branch", "--show-current"));
  const prNumber = top?.number ?? number;
  if (!top) throw new Error("PR " + prNumber + " is not open");
  const target = flags.stack ? bottomBase(prs, top.headRefName, flags.into) : top.baseRefName;
  const main = JSON.parse(gh("repo", "view", "--json", "defaultBranchRef")).defaultBranchRef.name;
  if (target === main) throw new Error("refusing to merge into " + main + ": merge into a feature branch");
  const merging = flags.stack ? chainFrom(prs, top.headRefName, target) : [top];
  for (const pr of merging) requireTemplate(pr.body, "PR " + pr.number);
  verifyBeforeMerge(process.cwd(), top);
  if (flags.stack) linkStack(chainFrom(prs, top.headRefName, target), target);
  if (flags.stack) gh("stack", "merge", String(prNumber), "--yes");
  else gh("pr", "merge", String(prNumber), "--merge");
  const tickets = [ticketClosedBy(top.body)];
  const closed = tickets.map((each) => closeTicket(each, prNumber!, target)).filter(Boolean);
  return { merged: Number(prNumber), into: target, closed };
}

if (isMain(import.meta.url)) {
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
  else throw new Error("usage: layer.ts publish|restack|merge ...");
}
