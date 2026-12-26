#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { listOpenPrs, runGithubPrStack } from "../../../extensions/github/pr-stack.ts";
import { chainFrom, restackPlan } from "../../../extensions/github/pr-chain.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { readJsonOptional } from "../../lib/setup.ts";
import { commonDir, git, porcelainPath, run } from "../../lib/shell.ts";
import { closingTickets } from "./lib/ticket-body.ts";
import { headShaOf, readReceipt } from "./lib/verify.ts";
import { cleanReviewDirs } from "./review-prep.ts";
const PARTS = ["## Problem", "## Assumptions", "## Solution", "How to verify:", "## Attempted", "## Next"];
type S = string;
type GitFn = (...a: S[]) => S;
export type PrInfo = { number: number; headRefName: S; baseRefName: S; headRefOid?: S; body: S; url: S };
export function missingParts(body: S): S[] {
  const lines = body.split("\n").map((l) => l.trim());
  const re = /^(?:#{1,3}\s*)?How to verify:/i;
  return PARTS.filter((p) => !lines.some((l) => (p === "How to verify:" ? re.test(l) : l.startsWith(p))));
}
export function requireTemplate(body: S, pr: S): void {
  const m = missingParts(body);
  if (m.length)
    throw new Error(`${pr} lacks ${m.join(", ")}: write it in the shape of .github/PULL_REQUEST_TEMPLATE.md`);
}
export const ticketClosedBy = (body: S): number | null => closingTickets(body)[0] ?? null;
export function verifyBeforeMerge(cwd: S, topPr?: Partial<PrInfo>, gitFn?: GitFn, r = readReceipt(cwd)): void {
  const g: GitFn = gitFn ?? ((...a) => git(a, { cwd }));
  const err = (m: S) => new Error(`${m} before merging`);
  const [hint, v] = ["step-check.ts --typecheck --test ...", "verification receipt"];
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
  if (bad) throw err("last verification on HEAD failed; fix failures and re-run step-check.ts");
  if (!r.typechecked || !r.tested) throw err(`${v} incomplete (requires --typecheck and --test); run ${hint}`);
}
async function publish(f: Record<S, any>) {
  requireTemplate(readFileSync(f["body-file"], "utf8"), `the PR body in ${f["body-file"]}`);
  const branch = git(["branch", "--show-current"]);
  git(["push", "-u", "origin", "HEAD"]);
  const ghCtx = await createGithubPort().resolve(process.cwd());
  const res = await runGithubPrStack(ghCtx, {
    action: "publish",
    base: f.base,
    below: f.below,
    branch,
    title: f.title,
    body: readFileSync(f["body-file"], "utf8"),
    layer: f.layer ? Number(f.layer) : undefined,
    stack: Boolean(f.stack),
  });
  return { branch, pr: res.pr, url: res.url, created: res.created, linked: res.chain };
}
async function restack(f: Record<S, any>) {
  const start = git(["branch", "--show-current"]);
  const ghCtx = await createGithubPort().resolve(process.cwd());
  const prs = await listOpenPrs(ghCtx.octokit, ghCtx.owner, ghCtx.repo);
  const plan = restackPlan(chainFrom(prs, f.top, f.base), f.changed);
  for (const s of plan)
    [git(["switch", s.branch]), git(["rebase", s.onto]), git(["push", "--force-with-lease", "origin", s.branch])];
  git(["switch", start]);
  return { rebased: plan.map((s) => s.branch) };
}
async function closeTicket(t: number | null, pr: number | S, target: S): Promise<number | null> {
  if (!t) return null;
  const ghCtx = await createGithubPort().resolve(process.cwd());
  const issue = await ghCtx.octokit.rest.issues.get({ owner: ghCtx.owner, repo: ghCtx.repo, issue_number: t });
  if (issue.data.state === "closed") return null;
  await ghCtx.octokit.rest.issues.createComment({
    owner: ghCtx.owner,
    repo: ghCtx.repo,
    issue_number: t,
    body: `Merged in #${pr} into ${target}.`,
  });
  await ghCtx.octokit.rest.issues.update({
    owner: ghCtx.owner,
    repo: ghCtx.repo,
    issue_number: t,
    state: "closed",
    state_reason: "completed",
  });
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
async function merge(num: S | undefined, f: Record<S, any>) {
  const cwd = f.cwd || process.cwd();
  const ghCtx = await createGithubPort().resolve(cwd);
  const prs = await listOpenPrs(ghCtx.octokit, ghCtx.owner, ghCtx.repo);
  const cur = num ? "" : git(["branch", "--show-current"]);
  const top = prs.find((p) => (num ? p.number === Number(num) : p.headRefName === cur));
  const prNum = top?.number ?? num;
  if (!top) throw new Error(`PR ${prNum} is not open`);
  for (const pr of f.stack ? chainFrom(prs, top.headRefName, f.into || top.baseRefName) : [top]) {
    requireTemplate(pr.body, `PR ${pr.number}`);
  }
  verifyBeforeMerge(cwd, top);
  const res = await runGithubPrStack(ghCtx, {
    action: "merge",
    pr: Number(prNum),
    stack: Boolean(f.stack),
    into: f.into,
  });
  const closed = (res.closed as number[]) ?? [];
  const target = String(res.into ?? top.baseRefName);
  const ref = closed.length ? closed.map((n) => `#${n}`).join(", ") : top.headRefName;
  cleanReviewDirs(cwd, prNum);
  const notified = notifyOrchestrator(`READY ${ref} PR #${prNum} merged into ${target}.`);
  return { merged: Number(prNum), into: target, closed, ...(notified && { notifiedOrchestrator: true }) };
}
if (isMain(import.meta.url)) {
  const { positionals, values: v } = cli(
    "base feature below layer title body-file top changed into message pr cwd",
    "stack",
  );
  if (!v.base && v.feature) v.base = v.feature;
  if (!v.into && v.feature) v.into = v.feature;
  if (v.cwd) process.chdir(v.cwd);
  const [cmd, arg] = positionals;
  const fns: Record<S, () => any> = {
    publish: () => publish(v),
    restack: () => restack(v),
    merge: () => merge(arg ?? v.pr, v),
  };
  if (v.help) console.log("usage: layer.ts publish|restack|merge|notify ...");
  else if (cmd in fns) print(await fns[cmd]());
  else if (cmd === "notify" && v.message) print({ notified: notifyOrchestrator(v.message) });
  else throw new Error("usage: layer.ts publish|restack|merge|notify ...");
}
