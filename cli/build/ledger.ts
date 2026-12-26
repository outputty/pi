#!/usr/bin/env node
/** Maintains per-feature build ledger and updates the feature PR Built section. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGithubPort } from "../../extensions/github/client.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { commonDir } from "../lib/shell.ts";

/** Inserts or updates a ticket line in sorted ticket order. */
export function upsertLine(ledger: string, ticket: number | string, line: string): string {
  const prefix = `- #${ticket} `;
  const lines = ledger.split("\n").filter((e) => e && !e.startsWith(prefix));
  lines.push(prefix + line.replace(/\s+/g, " ").trim());
  return lines.sort((a, b) => Number(/#(\d+)/.exec(a)![1]) - Number(/#(\d+)/.exec(b)![1])).join("\n") + "\n";
}

/** Replaces or appends a markdown `## <heading>` section in `body`. */
export function replaceSection(body: string, heading: string, content: string): string {
  const marker = `## ${heading}`;
  const start = body.indexOf(marker);
  if (start < 0) return `${body.trimEnd()}\n\n${marker}\n\n${content}`;
  const next = body.indexOf("\n## ", start + marker.length);
  return `${body.slice(0, start)}${marker}\n\n${content}${next < 0 ? "" : body.slice(next)}`;
}

/** Adds a ticket entry to the feature ledger and updates the open feature PR body if present. */
export async function addLedgerEntry(ticket: number | string, line: string, feature: string) {
  const dir = join(commonDir(), "outputty-feed");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `ledger-${feature.replace(/[^\w.-]+/g, "-")}.md`);
  const ledger = upsertLine(existsSync(file) ? readFileSync(file, "utf8") : "", ticket, line);
  writeFileSync(file, ledger);
  const ghCtx = await createGithubPort().resolve(process.cwd());
  const prsRes = await ghCtx.octokit.rest.pulls.list({
    owner: ghCtx.owner,
    repo: ghCtx.repo,
    head: `${ghCtx.owner}:${feature}`,
    state: "open",
  });
  const prs = prsRes.data;
  if (prs.length) {
    await ghCtx.octokit.rest.pulls.update({
      owner: ghCtx.owner,
      repo: ghCtx.repo,
      pull_number: prs[0].number,
      body: replaceSection(prs[0].body || "", "Built", ledger),
    });
  }
  return { ticket: Number(ticket), pr: prs[0]?.number ?? null, ledger: ledger.trim().split("\n") };
}

export const command = {
  meta: { name: "ledger", description: "Update feature build ledger" },
  subCommands: {
    add: {
      meta: { name: "add", description: "Add or update a ticket entry in the feature ledger" },
      args: {
        ticket: { type: "positional" as const, required: true, description: "Ticket number" },
        line: { type: "positional" as const, required: true, description: "One-line summary" },
        feature: { type: "string" as const, description: "Feature branch name" },
        base: { type: "string" as const, description: "Base branch alias for --feature" },
      },
      async run({ args }: { args: Record<string, any> }) {
        const feature = args.feature ?? args.base;
        const pos = Array.isArray(args._) ? args._ : [];
        const ticket = args.ticket ?? pos[0];
        const line = args.line ?? pos[1];
        if (!ticket || !line || !feature)
          throw new Error('usage: outputty build ledger add <ticket> "<one line>" --feature <branch>');
        print(await addLedgerEntry(String(ticket), String(line), String(feature)));
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
