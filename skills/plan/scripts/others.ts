#!/usr/bin/env node
/** Lists other planning drafts and open tickets, ten per line. Usage: node others.ts <plans-dir> <own-slug> */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { isMain } from "../../lib/cli.ts";

export function listOtherPlans(plansDir: string, ownSlug: string): string[] {
  if (!existsSync(plansDir)) return [];
  return readdirSync(plansDir)
    .filter((n) => n.endsWith(".md") && n !== `${ownSlug}.md`)
    .sort()
    .map((n) => `plan ${join(plansDir, n)}`);
}

export async function listOpenTickets(cwd: string = process.cwd()): Promise<string[]> {
  const ghCtx = await createGithubPort().resolve(cwd);
  const res = await ghCtx.octokit.rest.issues.listForRepo({
    owner: ghCtx.owner,
    repo: ghCtx.repo,
    state: "open",
    per_page: 100,
  });
  return res.data.filter((issue) => !issue.pull_request).map((t) => `ticket #${t.number} ${t.title}`);
}

export const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export async function orchestrateOthers(plansDir?: string, ownSlug?: string): Promise<void> {
  if (!plansDir || !ownSlug) throw new Error("usage: others.ts <plans-dir> <own-slug>");
  for (const line of chunk([...listOtherPlans(plansDir, ownSlug), ...(await listOpenTickets())], 10))
    console.log(JSON.stringify(line));
}

if (isMain(import.meta.url)) await orchestrateOthers(...process.argv.slice(2));
