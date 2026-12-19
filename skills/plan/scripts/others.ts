#!/usr/bin/env node
/**
 * Lists what a plan's draft is checked against before it is filed: the other planning sessions' scratch files and every
 * open ticket, ten to a line.
 *
 * Usage: node others.ts <plans-dir> <own-slug>
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const LINE_SIZE = 10;
const USAGE = "usage: others.ts <plans-dir> <own-slug>";

/** Lists the scratch files of the other planning sessions: each holds a draft. */
export function listOtherPlans(plansDir: string, ownSlug: string): string[] {
  if (!existsSync(plansDir)) return [];
  return readdirSync(plansDir)
    .filter((name) => name.endsWith(".md") && name !== ownSlug + ".md")
    .sort()
    .map((name) => "plan " + join(plansDir, name));
}

/** Lists every open ticket, `parked` and `needs-planning` included. */
export function listOpenTickets(): string[] {
  const json = execFileSync("gh", ["issue", "list", "--state", "open", "--limit", "500", "--json", "number,title"], {
    encoding: "utf8",
  });
  return (JSON.parse(json) as Array<{ number: number; title: string }>).map(
    (ticket) => "ticket #" + ticket.number + " " + ticket.title,
  );
}

/** Splits items into lines of at most `size`. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, line) =>
    items.slice(line * size, (line + 1) * size),
  );
}

function printLines(lines: readonly unknown[]): void {
  for (const line of lines) console.log(JSON.stringify(line));
}

/** Reads the folder and the tickets, and prints the items the draft is checked against. */
export function orchestrateOthers(plansDir?: string, ownSlug?: string): void {
  if (!plansDir || !ownSlug) throw new Error(USAGE);
  const items = [...listOtherPlans(plansDir, ownSlug), ...listOpenTickets()];
  printLines(chunk(items, LINE_SIZE));
}

function isMainModule(): boolean {
  return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
}

if (isMainModule()) orchestrateOthers(...process.argv.slice(2));
