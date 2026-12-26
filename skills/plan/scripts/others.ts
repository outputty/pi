#!/usr/bin/env node
/** Lists other planning drafts and open tickets, ten per line. Usage: node others.ts <plans-dir> <own-slug> */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../../lib/cli.ts";
import { ghJson } from "../../lib/shell.ts";

export function listOtherPlans(plansDir: string, ownSlug: string): string[] {
  if (!existsSync(plansDir)) return [];
  return readdirSync(plansDir)
    .filter((n) => n.endsWith(".md") && n !== `${ownSlug}.md`)
    .sort()
    .map((n) => `plan ${join(plansDir, n)}`);
}

export const listOpenTickets = (): string[] =>
  ghJson<Array<{ number: number; title: string }>>(
    ["issue", "list", "--state", "open", "--limit", "500", "--json", "number,title"],
    { env: process.env },
  ).map((t) => `ticket #${t.number} ${t.title}`);

export const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export function orchestrateOthers(plansDir?: string, ownSlug?: string): void {
  if (!plansDir || !ownSlug) throw new Error("usage: others.ts <plans-dir> <own-slug>");
  for (const line of chunk([...listOtherPlans(plansDir, ownSlug), ...listOpenTickets()], 10))
    console.log(JSON.stringify(line));
}

if (isMain(import.meta.url)) orchestrateOthers(...process.argv.slice(2));
