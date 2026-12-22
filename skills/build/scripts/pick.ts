#!/usr/bin/env node
import { checkDrift } from "./drift.ts";
import { orchestratePick } from "./lib/pick.ts";
import { cli, isMain, print, runAsync } from "./lib/shell.ts";
import { closingTickets, pathsIn } from "./lib/ticket-body.ts";
export async function orchestrateBuildPick(argv: string[]) {
  const { positionals, values } = cli("feature base", "", "", argv);
  const feature = (values.feature ?? values.base) as string;
  if (!feature || !positionals.length) throw new Error("usage: pick.ts --feature <branch> <ticket> [<ticket> ...]");
  const tickets = positionals.map(Number);
  const ghOut = (...args: string[]) => runAsync("gh", args).then((s) => s.trim());
  const jq = '.[] | select(.state == "open") | .number';
  const fetchRow = async (t: number) => {
    const [issueRaw, blkRaw] = await Promise.all([
      ghOut("issue", "view", String(t), "--json", "body,state"),
      ghOut("api", `repos/{owner}/{repo}/issues/${t}/dependencies/blocked_by`, "--jq", jq),
    ]);
    const openBlockers = blkRaw.split("\n").filter(Boolean).map(Number);
    return { t, issue: JSON.parse(issueRaw) as { body: string; state: string }, openBlockers };
  };
  const [, mergedRaw, rows] = await Promise.all([
    runAsync("git", ["fetch", "origin", feature]),
    ghOut("pr", "list", "--base", feature, "--state", "merged", "--limit", "200", "--json", "body"),
    Promise.all(tickets.map(fetchRow)),
  ]);
  const closedSet = new Set(
    (JSON.parse(mergedRaw) as Array<{ body: string }>).flatMap((pr) => closingTickets(pr.body)),
  );
  return orchestratePick(
    rows.map(({ t, issue, openBlockers }) => {
      const [closed, onFeature] = [issue.state === "CLOSED", closedSet.has(t)];
      const skip = closed || onFeature || openBlockers.length > 0;
      const dPaths = skip ? [] : checkDrift({ ticket: t, body: issue.body, base: feature, skipFetch: true }).paths;
      const gone = dPaths.filter((e) => e.state === "gone").map((e) => e.path);
      return { number: t, closed, onFeature, openBlockers, gone, paths: pathsIn(issue.body) };
    }),
  );
}
if (isMain(import.meta.url)) print(await orchestrateBuildPick(process.argv.slice(2)));
