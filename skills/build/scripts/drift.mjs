#!/usr/bin/env node
/**
 * Lists each path a ticket names as changed, unchanged or gone on its Base since the ticket was drafted, and says
 * whether the ticket is stale: drafted on another branch than its Base, or naming a path that is gone.
 *
 * Usage: node drift.mjs <ticket> [--base <branch>] [--body-file <file>]
 *
 * Why it exists: the build checks every premise against its Base before starting a builder, and the commit and paths
 * the plan read are the first place a premise moves. A path is a premise only if it existed at the draft commit: a
 * spike branch, an API name such as layer.query or a bare file name is not one. --base overrides the ticket's "- Base:"
 * line; --body-file reads the body from a file in place of GitHub.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { baseOf, classifyPath, draftedAgainst, pathsIn, staleReasons } from "./lib/ticket-body.mjs";
import { print, run } from "./lib/shell.mjs";

/**
 * Checks whether a ticket's draft commit and referenced paths are still valid on `base`.
 *
 * @example
 * checkDrift({ ticket: 42, body: "- Base: main\n- Drafted against: abc123", base: "main" })
 */
export function checkDrift({ ticket, body, base, skipFetch = false }) {
  const targetBase = base || baseOf(body);
  const drafted = draftedAgainst(body);
  // Without a draft commit there is nothing to compare against, so the build reads the ticket's paths itself.
  if (!drafted) {
    return {
      ticket: Number(ticket),
      drafted: "",
      base: targetBase,
      paths: [],
      stale: true,
      reasons: ["no Drafted against line"],
    };
  }
  if (!skipFetch) run("git", ["fetch", "origin", targetBase]);
  const exists = (filePath) => {
    try {
      run("git", ["cat-file", "-e", "origin/" + targetBase + ":" + filePath]);
      return true;
    } catch {
      return false;
    }
  };
  // Only a path the plan could read at its draft commit is a premise; a branch, an API name or a bare file name is not.
  const existedAtDraft = (filePath) => {
    try {
      run("git", ["cat-file", "-e", drafted + ":" + filePath]);
      return true;
    } catch {
      return false;
    }
  };
  const paths = pathsIn(body)
    .filter(existedAtDraft)
    .map((filePath) => ({
      path: filePath,
      state: classifyPath(
        exists(filePath),
        run("git", ["diff", "--stat", drafted + "..origin/" + targetBase, "--", filePath]),
      ),
    }));
  const onBase = (() => {
    try {
      run("git", ["merge-base", "--is-ancestor", drafted, "origin/" + targetBase]);
      return true;
    } catch {
      return false;
    }
  })();
  const reasons = staleReasons(onBase, paths);
  return { ticket: Number(ticket), drafted, base: targetBase, paths, stale: reasons.length > 0, reasons };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { base: { type: "string" }, "body-file": { type: "string" } },
  });
  const [ticket] = positionals;
  if (!ticket) throw new Error("usage: drift.mjs <ticket> [--base <branch>]");
  const body = values["body-file"]
    ? readFileSync(values["body-file"], "utf8")
    : JSON.parse(run("gh", ["issue", "view", ticket, "--json", "body"])).body;
  print(checkDrift({ ticket, body, base: values.base }));
}
