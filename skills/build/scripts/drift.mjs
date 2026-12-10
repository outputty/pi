#!/usr/bin/env node
/**
 * Lists each path a ticket names as changed, unchanged or gone on its Base since the ticket was drafted, and says
 * whether the ticket is stale: drafted on another branch than its Base, or naming a path that is gone.
 *
 * Usage: node drift.mjs <ticket> [--base <branch>]
 *
 * Why it exists: the build checks every premise against its Base before starting a builder, and the commit and paths
 * the plan read are the first place a premise moves. --base overrides the ticket's "- Base:" line.
 */
import { parseArgs } from "node:util";
import { baseOf, classifyPath, draftedAgainst, pathsIn, staleReasons } from "./lib/ticket-body.mjs";
import { print, run } from "./lib/shell.mjs";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { base: { type: "string" } } });
const [ticket] = positionals;
if (!ticket) throw new Error("usage: drift.mjs <ticket> [--base <branch>]");
const body = JSON.parse(run("gh", ["issue", "view", ticket, "--json", "body"])).body;
const base = values.base || baseOf(body);
const drafted = draftedAgainst(body);
// Without a draft commit there is nothing to compare against, so the build reads the ticket's paths itself.
if (!drafted) {
  print({ ticket: Number(ticket), drafted: "", paths: [], stale: true, reasons: ["no Drafted against line"] });
} else {
  run("git", ["fetch", "origin", base]);
  const exists = (path) => {
    try {
      run("git", ["cat-file", "-e", "origin/" + base + ":" + path]);
      return true;
    } catch {
      return false;
    }
  };
  // A branch such as feature/kernel looks like a path; the ticket's Base and other branches are not premises.
  const isBranch = (name) => {
    try {
      run("git", ["show-ref", "--verify", "--quiet", "refs/remotes/origin/" + name.replace(/^origin\//, "")]);
      return true;
    } catch {
      return false;
    }
  };
  const paths = pathsIn(body)
    .filter((path) => !isBranch(path))
    .map((path) => ({
      path,
      state: classifyPath(exists(path), run("git", ["diff", "--stat", drafted + "..origin/" + base, "--", path])),
    }));
  const onBase = (() => {
    try {
      run("git", ["merge-base", "--is-ancestor", drafted, "origin/" + base]);
      return true;
    } catch {
      return false;
    }
  })();
  const reasons = staleReasons(onBase, paths);
  print({ ticket: Number(ticket), drafted, base, paths, stale: reasons.length > 0, reasons });
}
