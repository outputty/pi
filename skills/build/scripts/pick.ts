#!/usr/bin/env node
/**
 * Picks the tickets the build starts now, by mechanical checks only.
 *
 * Usage: node pick.ts --feature <branch> <ticket> [<ticket> ...]
 */
import { parseArgs } from "node:util";
import { checkDrift } from "./drift.ts";
import { orchestratePick } from "./lib/pick.ts";
import { pathsIn } from "./lib/ticket-body.ts";
import { isMain, print, runAsync } from "./lib/shell.ts";

const USAGE = "usage: pick.ts --feature <branch> <ticket> [<ticket> ...]";

async function runGh(...args: string[]): Promise<string> {
  return (await runAsync("gh", args)).trim();
}

function parseArguments(argv: string[]) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { feature: { type: "string" } },
  });
  if (!values.feature) throw new Error(USAGE);
  if (!positionals.length) throw new Error(USAGE);
  return { feature: values.feature, tickets: positionals.map(Number) };
}

async function readIssue(ticket: number): Promise<{ body: string; state: string }> {
  return JSON.parse(await runGh("issue", "view", String(ticket), "--json", "body,state"));
}

async function readOpenBlockers(ticket: number): Promise<number[]> {
  const openOnly = '.[] | select(.state == "open") | .number';
  const output = await runGh(
    "api",
    "repos/{owner}/{repo}/issues/" + ticket + "/dependencies/blocked_by",
    "--jq",
    openOnly,
  );
  return output.split("\n").filter(Boolean).map(Number);
}

async function readMergedBodies(feature: string): Promise<string[]> {
  const output = await runGh("pr", "list", "--base", feature, "--state", "merged", "--limit", "200", "--json", "body");
  return (JSON.parse(output) as Array<{ body: string }>).map((pr) => pr.body);
}

function readGonePaths(ticket: number, body: string, feature: string): string[] {
  return checkDrift({ ticket, body, base: feature, skipFetch: true })
    .paths.filter((entry) => entry.state === "gone")
    .map((entry) => entry.path);
}

function isClosedByMergedPr(ticket: number, mergedBodies: readonly string[]): boolean {
  const closing = new RegExp("\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#" + ticket + "\\b", "i");
  return mergedBodies.some((body) => closing.test(body));
}

async function readTicketFacts(tickets: readonly number[], feature: string) {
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
export async function orchestrateBuildPick(argv: string[]) {
  const { feature, tickets } = parseArguments(argv);
  const facts = await readTicketFacts(tickets, feature);
  return orchestratePick(facts);
}

if (isMain(import.meta.url)) {
  print(await orchestrateBuildPick(process.argv.slice(2)));
}
