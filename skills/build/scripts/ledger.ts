#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { commonDir } from "../../lib/shell.ts";
export function upsertLine(ledger: string, ticket: number | string, line: string): string {
  const prefix = `- #${ticket} `;
  const lines = ledger.split("\n").filter((e) => e && !e.startsWith(prefix));
  lines.push(prefix + line.replace(/\s+/g, " ").trim());
  return lines.sort((a, b) => Number(/#(\d+)/.exec(a)![1]) - Number(/#(\d+)/.exec(b)![1])).join("\n") + "\n";
}
export function replaceSection(body: string, heading: string, content: string): string {
  const marker = `## ${heading}`;
  const start = body.indexOf(marker);
  if (start < 0) return `${body.trimEnd()}\n\n${marker}\n\n${content}`;
  const next = body.indexOf("\n## ", start + marker.length);
  return `${body.slice(0, start)}${marker}\n\n${content}${next < 0 ? "" : body.slice(next)}`;
}
if (isMain(import.meta.url)) {
  const { positionals, values } = cli("feature base");
  const feature = values.feature ?? values.base;
  const [cmd, ticket, line] = positionals;
  if (cmd !== "add" || !ticket || !line || !feature)
    throw new Error('usage: ledger.ts add <ticket> "<one line>" --feature <branch>');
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
  print({ ticket: Number(ticket), pr: prs[0]?.number ?? null, ledger: ledger.trim().split("\n") });
}
