#!/usr/bin/env node
/** Orders unblocked buildable tickets for a feature branch by Area overlap and blockers. */
import { isMain, print, runCli } from "../lib/cli.ts";
import { runAsync } from "../lib/shell.ts";
import { orchestratePick } from "./lib/pick.ts";
import { areasIn, closingTickets } from "./lib/ticket-body.ts";

/** Fetches GitHub state for `tickets` against `feature` and orders unblocked buildable tickets. */
export async function orchestrateBuildPick(opts: { feature: string; tickets: number[] }) {
  const { feature, tickets } = opts;
  if (!feature || !tickets.length) throw new Error("usage: outputty build pick --feature <branch> <ticket>...");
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
  const [mergedRaw, rows] = await Promise.all([
    ghOut("pr", "list", "--base", feature, "--state", "merged", "--limit", "200", "--json", "body"),
    Promise.all(tickets.map(fetchRow)),
  ]);
  const closedSet = new Set(
    (JSON.parse(mergedRaw) as Array<{ body: string }>).flatMap((pr) => closingTickets(pr.body)),
  );
  return orchestratePick(
    rows.map(({ t, issue, openBlockers }) => ({
      number: t,
      closed: issue.state === "CLOSED",
      onFeature: closedSet.has(t),
      openBlockers,
      areas: areasIn(issue.body),
    })),
  );
}

export const command = {
  meta: { name: "pick", description: "Order unblocked buildable tickets for a feature branch" },
  args: {
    feature: { type: "string" as const, description: "Feature branch name" },
    base: { type: "string" as const, description: "Base branch alias for --feature" },
  },
  async run({ args }: { args: Record<string, any> }) {
    const feature = String(args.feature ?? args.base ?? "");
    const tickets = (Array.isArray(args._) ? args._ : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    print(await orchestrateBuildPick({ feature, tickets }));
  },
};

if (isMain(import.meta.url)) await runCli(command);
