#!/usr/bin/env node
/** Publishes, restacks, merges PRs/stacks, closes tickets, and notifies orchestrator. */
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { readJsonOptional } from "../lib/setup.ts";
import { commonDir, gh, ghJson, git, porcelainPath, run } from "../lib/shell.ts";
import { bottomBase, chainFrom, requireLayerOnChain, restackPlan } from "./lib/chain.ts";
import { closingTickets } from "./lib/ticket-body.ts";
import { headShaOf, readReceipt } from "./lib/verify.ts";
import { cleanReviewDirs } from "./review-prep.ts";

const PARTS = ["## Problem", "## Assumptions", "## Solution", "How to verify:", "## Attempted", "## Next"];
type S = string;
type GitFn = (...a: S[]) => S;
export type PrInfo = { number: number; headRefName: S; baseRefName: S; headRefOid?: S; body: S; url: S };

/** Returns missing template section headings in a PR body. */
export function missingParts(body: S): S[] {
  const lines = body.split("\n").map((l) => l.trim());
  const re = /^(?:#{1,3}\s*)?How to verify:/i;
  return PARTS.filter((p) => !lines.some((l) => (p === "How to verify:" ? re.test(l) : l.startsWith(p))));
}

/** Validates that `body` contains all required PR template sections. */
export function requireTemplate(body: S, pr: S): void {
  const m = missingParts(body);
  if (m.length)
    throw new Error(`${pr} lacks ${m.join(", ")}: write it in the shape of .github/PULL_REQUEST_TEMPLATE.md`);
}

/** Returns the first ticket number closed by `body`. */
export const ticketClosedBy = (body: S): number | null => closingTickets(body)[0] ?? null;

/** Verifies clean worktree, synced PR head, and valid HEAD verification receipt before merge. */
export function verifyBeforeMerge(cwd: S, topPr?: Partial<PrInfo>, gitFn?: GitFn, r = readReceipt(cwd)): void {
  const g: GitFn = gitFn ?? ((...a) => git(a, { cwd }));
  const err = (m: S) => new Error(`${m} before merging`);
  const [hint, v] = ["outputty build step-check --typecheck --test ...", "verification receipt"];
  const isDirty = (l: S) => l && !porcelainPath(l).startsWith("tmp/") && porcelainPath(l) !== "node_modules";
  const dirty = g("status", "--porcelain").split("\n").filter(isDirty);
  const d0 = dirty[0] ? porcelainPath(dirty[0]) : "";
  if (dirty.length) throw err(`worktree has uncommitted changes (${d0}); commit, push, and verify`);
  const [head, ref] = [headShaOf(cwd), topPr?.headRefName];
  let oid = ref && g("branch", "--show-current").trim() === ref ? head : null;
  if (!oid && ref)
    try {
      oid = g("rev-parse", ref).trim() || null;
    } catch {}
  if (oid && topPr?.headRefOid && oid !== topPr.headRefOid)
    throw err("local HEAD differs from remote PR head; push and verify on HEAD");
  if (!head) return;
  const h7 = head.slice(0, 7);
  if (!r) throw err(`no ${v} for HEAD (${h7}); run ${hint}`);
  if (r.head !== head) throw err(`${v} is stale (${r.head.slice(0, 7)} != HEAD ${h7}); re-run ${hint} on HEAD`);
  const bad = [r.ok, r.rgZeroOk, r.tested, r.typechecked, r.linted].includes(false);
  if (bad) throw err("last verification on HEAD failed; fix failures and re-run step-check");
  if (!r.typechecked || !r.tested) throw err(`${v} incomplete (requires --typecheck and --test); run ${hint}`);
}

const FIELDS = "number,headRefName,baseRefName,headRefOid,body,url";
const openPrs = () => ghJson<PrInfo[]>(["pr", "list", "--state", "open", "--limit", "200", "--json", FIELDS]);

function linkStack(chain: readonly PrInfo[], base: S): number[] {
  if (chain.length < 2) return [];
  const nums = chain.map((pr) => pr.number);
  gh(["stack", "link", "--base", base, ...nums.map(String)]);
  return nums;
}

function publish(f: Record<S, any>) {
  requireTemplate(readFileSync(f["body-file"], "utf8"), `the PR body in ${f["body-file"]}`);
  const branch = git(["branch", "--show-current"]);
  git(["push", "-u", "origin", "HEAD"]);
  const existing = openPrs().find((pr) => pr.headRefName === branch);
  const base = f.below || f.base;
  const args = ["pr", "create", "--base", base, "--head", branch, "--title", f.title, "--body-file", f["body-file"]];
  const url = existing?.url ?? gh(args);
  let linked: number[] = [];
  if (f.stack) {
    const chain = chainFrom(openPrs(), branch, f.base);
    if (f.layer) requireLayerOnChain(chain, Number(f.layer));
    linked = linkStack(chain, f.base);
  }
  return { branch, pr: existing ? existing.number : Number(url.split("/").pop()), url, created: !existing, linked };
}

function restack(f: Record<S, any>) {
  const start = git(["branch", "--show-current"]);
  const plan = restackPlan(chainFrom(openPrs(), f.top, f.base), f.changed);
  for (const s of plan)
    [git(["switch", s.branch]), git(["rebase", s.onto]), git(["push", "--force-with-lease", "origin", s.branch])];
  git(["switch", start]);
  return { rebased: plan.map((s) => s.branch) };
}

function closeTicket(t: number | null, pr: number | S, target: S): number | null {
  if (!t || ghJson<{ state?: S }>(["issue", "view", String(t), "--json", "state"]).state === "CLOSED") return null;
  gh(["issue", "close", String(t), "--reason", "completed", "--comment", `Merged in #${pr} into ${target}.`]);
  return t;
}

function notifyOrchestrator(message: S): boolean {
  if (process.env.HERDR_ENV !== "1") return false;
  try {
    const [cDir, h] = [commonDir().trim(), (...a: S[]) => run("herdr", a)];
    const expected = `${basename(dirname(cDir))}-orchestrator`;
    const list: any[] = JSON.parse(h("agent", "list")).result?.agents ?? [];
    const ws = process.env.HERDR_WORKSPACE_ID;
    const inWs = list.filter((a) => !ws || a.workspace_id === ws);
    let target = inWs.find((a) => a.name === expected)?.pane_id;
    const ptr = target ? null : readJsonOptional(join(cDir, "outputty-feed/orchestrator.json"));
    const hit = ptr?.paneId ? inWs.find((a) => a.pane_id === ptr.paneId) : undefined;
    if (hit?.pane_id) target = hit.pane_id;
    if (hit?.pane_id && (!hit.name || hit.name === "<unnamed>"))
      try {
        h("agent", "rename", hit.pane_id, expected);
      } catch {}
    return target ? (h("agent", "prompt", target, message), true) : false;
  } catch {
    return false;
  }
}

function merge(num: S | undefined, f: Record<S, any>) {
  const prs = openPrs();
  const cur = num ? "" : git(["branch", "--show-current"]);
  const top = prs.find((p) => (num ? p.number === Number(num) : p.headRefName === cur));
  const prNum = top?.number ?? num;
  if (!top) throw new Error(`PR ${prNum} is not open`);
  const target = f.stack ? bottomBase(prs, top.headRefName, f.into) : top.baseRefName;
  const main = ghJson<any>(["repo", "view", "--json", "defaultBranchRef"]).defaultBranchRef.name;
  if (target === main) throw new Error(`refusing to merge into ${main}: merge into a feature branch`);
  const merging = f.stack ? chainFrom(prs, top.headRefName, target) : [top];
  for (const pr of merging) requireTemplate(pr.body, `PR ${pr.number}`);
  verifyBeforeMerge(f.cwd || process.cwd(), top);
  if (f.stack) linkStack(merging, target);
  gh(f.stack ? ["stack", "merge", String(prNum), "--yes", "--merge"] : ["pr", "merge", String(prNum), "--merge"]);
  const tickets = [...new Set(merging.flatMap((pr) => closingTickets(pr.body)))];
  const closed = tickets.map((t) => closeTicket(t, prNum!, target)).filter(Boolean);
  const ref = closed.length ? closed.map((n) => `#${n}`).join(", ") : top.headRefName;
  cleanReviewDirs(f.cwd || process.cwd(), prNum);
  const notified = notifyOrchestrator(`READY ${ref} PR #${prNum} merged into ${target}.`);
  return { merged: Number(prNum), into: target, closed, ...(notified && { notifiedOrchestrator: true }) };
}

const commonArgs = {
  cwd: { type: "string" as const, description: "Worktree directory" },
  base: { type: "string" as const, description: "Base branch name" },
  feature: { type: "string" as const, description: "Feature branch alias for --base/--into" },
};

const normFlags = (args: Record<string, any>) => {
  const v = { ...args };
  if (!v.base && v.feature) v.base = v.feature;
  if (!v.into && v.feature) v.into = v.feature;
  if (v.cwd) process.chdir(String(v.cwd));
  return v;
};

export const command = {
  meta: { name: "layer", description: "Publish, restack, merge PRs/stacks, and notify orchestrator" },
  subCommands: {
    publish: {
      meta: { name: "publish", description: "Push HEAD and create/update PR" },
      args: {
        ...commonArgs,
        below: { type: "string" as const, description: "Base PR branch in stack" },
        layer: { type: "string" as const, description: "Layer index in stack" },
        title: { type: "string" as const, required: true, description: "PR title" },
        "body-file": { type: "string" as const, required: true, description: "PR body markdown file" },
        stack: { type: "boolean" as const, description: "Link stack PRs" },
      },
      run({ args }: { args: Record<string, any> }) {
        print(publish(normFlags(args)));
      },
    },
    restack: {
      meta: { name: "restack", description: "Rebase stack layers onto updated base" },
      args: {
        ...commonArgs,
        top: { type: "string" as const, required: true, description: "Top branch in stack" },
        changed: { type: "string" as const, required: true, description: "Changed branch in stack" },
      },
      run({ args }: { args: Record<string, any> }) {
        print(restack(normFlags(args)));
      },
    },
    merge: {
      meta: { name: "merge", description: "Verify receipt and merge PR or stack" },
      args: {
        ...commonArgs,
        prArg: { type: "positional" as const, required: false, description: "PR number" },
        pr: { type: "string" as const, description: "PR number" },
        into: { type: "string" as const, description: "Target feature branch" },
        stack: { type: "boolean" as const, description: "Merge entire stack" },
      },
      run({ args }: { args: Record<string, any> }) {
        const v = normFlags(args);
        const pos = Array.isArray(args._) ? args._ : [];
        print(merge(args.prArg ?? pos[0] ?? v.pr, v));
      },
    },
    notify: {
      meta: { name: "notify", description: "Send message to repository orchestrator" },
      args: {
        cwd: { type: "string" as const, description: "Worktree directory" },
        message: { type: "string" as const, required: true, description: "Message text" },
      },
      run({ args }: { args: Record<string, any> }) {
        normFlags(args);
        print({ notified: notifyOrchestrator(String(args.message)) });
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
