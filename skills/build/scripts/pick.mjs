#!/usr/bin/env node
/**
 * Picks the tickets the build starts now, by mechanical checks only.
 *
 * Usage: node pick.mjs --feature <branch> <ticket> [<ticket> ...]
 *
 * Give the tickets in build order. Prints { take, skip }: each taken ticket is one builder and one PR; each skipped
 * ticket is "done", "blocked", "outdated" or "overlap". Send an "outdated" ticket back
 * to planning; the others wait or are already finished.
 *
 * Why it exists: two subagents read the queue and the branch for every ticket and cost a turn each; a closed
 * ticket, an open blocker, a gone path and a shared path are facts a script reads.
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkDrift } from "./drift.mjs";
import { orchestratePick } from "./lib/pick.mjs";
import { pathsIn } from "./lib/ticket-body.mjs";
import { print, runAsync } from "./lib/shell.mjs";

const USAGE = "usage: pick.mjs --feature <branch> <ticket> [<ticket> ...]";

/** Runs a `gh` command asynchronously and returns its trimmed output. */
async function runGh(...args) {
  return (await runAsync("gh", args)).trim();
}

/**
 * Reads the feature branch and the ticket numbers from the command line.
 *
 * Raises:
 *   Error: when the feature branch or every ticket is missing, since there is nothing to pick without them.
 */
function parseArguments(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { feature: { type: "string" } },
  });
  // Without a feature branch there is nothing to check a ticket against.
  if (!values.feature) throw new Error(USAGE);
  // Without a ticket there is nothing to pick.
  if (!positionals.length) throw new Error(USAGE);
  return { feature: values.feature, tickets: positionals.map(Number) };
}

/** Reads a ticket's body and state. */
async function readIssue(ticket) {
  return JSON.parse(await runGh("issue", "view", String(ticket), "--json", "body,state"));
}

/** Reads the numbers of the open tickets that block this one. */
async function readOpenBlockers(ticket) {
  const openOnly = '.[] | select(.state == "open") | .number';
  const output = await runGh(
    "api",
    "repos/{owner}/{repo}/issues/" + ticket + "/dependencies/blocked_by",
    "--jq",
    openOnly,
  );
  return output.split("\n").filter(Boolean).map(Number);
}

/** Reads the bodies of the PRs already merged into the feature branch. */
async function readMergedBodies(feature) {
  const output = await runGh("pr", "list", "--base", feature, "--state", "merged", "--limit", "200", "--json", "body");
  return JSON.parse(output).map((pr) => pr.body);
}

/** Reads the paths the ticket names that are gone from the feature branch, in-process without re-fetching. */
function readGonePaths(ticket, body, feature) {
  return checkDrift({ ticket, body, base: feature, skipFetch: true })
    .paths.filter((entry) => entry.state === "gone")
    .map((entry) => entry.path);
}

/** Tells whether any merged PR body closes the ticket ("Closes #n", "Fixes #n" or "Resolves #n"). */
function isClosedByMergedPr(ticket, mergedBodies) {
  const closing = new RegExp("\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#" + ticket + "\\b", "i");
  return mergedBodies.some((body) => closing.test(body));
}

/** Gathers the facts of every listed ticket concurrently, preserving the order given. */
async function readTicketFacts(tickets, feature) {
  const [, mergedBodies, perTicket] = await Promise.all([
    runAsync("git", ["fetch", "origin", feature]),
    readMergedBodies(feature),
    Promise.all(
      tickets.map(async (ticket) => {
        const [issue, openBlockers] = await Promise.all([readIssue(ticket), readOpenBlockers(ticket)]);
        return { ticket, issue, openBlockers };
      }),
    ),
  ]);
  return perTicket.map(({ ticket, issue, openBlockers }) => {
    const closed = issue.state === "CLOSED";
    const onFeature = isClosedByMergedPr(ticket, mergedBodies);
    // Only unblocked open tickets can be picked or marked outdated, so skip git drift checks on done/blocked ones.
    const gone = closed || onFeature || openBlockers.length > 0 ? [] : readGonePaths(ticket, issue.body, feature);
    return {
      number: ticket,
      closed,
      onFeature,
      openBlockers,
      gone,
      paths: pathsIn(issue.body),
    };
  });
}

/** Reads the command line, gathers each ticket's facts and returns the pick. */
export async function orchestrateBuildPick(argv) {
  const { feature, tickets } = parseArguments(argv);
  const facts = await readTicketFacts(tickets, feature);
  return orchestratePick(facts);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  print(await orchestrateBuildPick(process.argv.slice(2)));
}
