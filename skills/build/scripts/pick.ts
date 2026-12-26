#!/usr/bin/env node
import { createGithubPort } from "../../../extensions/github/client.ts";
import { runGithubTicket } from "../../../extensions/github/tickets.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { orchestratePick } from "./lib/pick.ts";
import { areasIn, closingTickets } from "./lib/ticket-body.ts";

export async function orchestrateBuildPick(argv: string[]) {
  const { positionals, values } = cli("feature base", "", "", argv);
  const feature = (values.feature ?? values.base) as string;
  if (!feature || !positionals.length) throw new Error("usage: pick.ts --feature <branch> <ticket> [<ticket> ...]");
  const tickets = positionals.map(Number);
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

if (isMain(import.meta.url)) print(await orchestrateBuildPick(process.argv.slice(2)));
