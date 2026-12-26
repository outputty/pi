#!/usr/bin/env node
/** Orders unblocked buildable tickets for a feature branch by Area overlap and blockers. */
import { createGithubPort } from "../../extensions/github/client.ts";
import { runGithubTicket } from "../../extensions/github/tickets.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { orchestratePick } from "./lib/pick.ts";
import { areasIn, closingTickets } from "./lib/ticket-body.ts";

/** Fetches GitHub state for `tickets` against `feature` and orders unblocked buildable tickets. */
export async function orchestrateBuildPick(opts: { feature: string; tickets: number[] }) {
  const { feature, tickets } = opts;
  if (!feature || !tickets.length) throw new Error("usage: outputty build pick --feature <branch> <ticket>...");
  const ghCtx = await createGithubPort().resolve(process.cwd());

  const [closedPrsRes, rows] = await Promise.all([
    ghCtx.octokit.rest.pulls.list({
      owner: ghCtx.owner,
      repo: ghCtx.repo,
      base: feature,
      state: "closed",
      per_page: 100,
    }),
    Promise.all(
      tickets.map(async (ticketNumber) => {
        const viewed = await runGithubTicket(ghCtx, { action: "view", number: ticketNumber });
        return {
          t: ticketNumber,
          body: String(viewed.body ?? ""),
          closed: String(viewed.state ?? "") === "closed",
          openBlockers: (viewed.openBlockers as number[]) ?? [],
        };
      }),
    ),
  ]);

  const closedSet = new Set(
    closedPrsRes.data.filter((pr) => pr.merged_at).flatMap((pr) => closingTickets(pr.body ?? "")),
  );
  return orchestratePick(
    rows.map(({ t, body, closed, openBlockers }) => ({
      number: t,
      closed,
      onFeature: closedSet.has(t),
      openBlockers,
      areas: areasIn(body),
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
