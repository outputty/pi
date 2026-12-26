#!/usr/bin/env node
/** Lists other planning drafts and open tickets, ten per line. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { globSync } from "tinyglobby";
import { createGithubPort } from "../../extensions/github/client.ts";
import { isMain, runCli } from "../lib/cli.ts";

/** Lists markdown plan drafts in `plansDir` excluding `ownSlug`. */
export function listOtherPlans(plansDir: string, ownSlug: string): string[] {
  if (!existsSync(plansDir)) return [];
  return globSync("*.md", { cwd: plansDir, onlyFiles: true, expandDirectories: false })
    .filter((name) => name !== `${ownSlug}.md`)
    .sort()
    .map((name) => `plan ${join(plansDir, name)}`);
}

/** Lists open GitHub issues formatted as `ticket #<n> <title>`. */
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

/** Splits `items` into fixed-size chunks. */
export const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Prints other plans and open tickets in chunks of 10. */
export async function orchestrateOthers(plansDir?: string, ownSlug?: string): Promise<void> {
  if (!plansDir || !ownSlug) throw new Error("usage: outputty plan others <plans-dir> <own-slug>");
  for (const line of chunk([...listOtherPlans(plansDir, ownSlug), ...(await listOpenTickets())], 10))
    console.log(JSON.stringify(line));
}

export const command = {
  meta: { name: "others", description: "List other planning drafts and open tickets" },
  args: {
    "plans-dir": { type: "positional" as const, required: false, description: "Plans directory" },
    "own-slug": { type: "positional" as const, required: false, description: "Current plan slug to exclude" },
  },
  async run({ args }: { args: Record<string, any> }) {
    const pos = Array.isArray(args._) ? args._ : [];
    await orchestrateOthers(args["plans-dir"] ?? pos[0], args["own-slug"] ?? pos[1]);
  },
};

if (isMain(import.meta.url)) await runCli(command);
