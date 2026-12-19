#!/usr/bin/env node
/**
 * Records what a ticket delivered, in one line, in the body of the feature branch's PR.
 *
 * Usage: node ledger.ts add <ticket> "<what it delivered, one line>" --feature <branch>
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ghJson, git, isMain, print, run } from "./lib/shell.ts";

/** The ledger text with the line for `ticket` added, or replaced when it already has one; lines stay in ticket order. */
export function upsertLine(ledger: string, ticket: number | string, line: string): string {
  const prefix = "- #" + ticket + " ";
  const lines = ledger.split("\n").filter((entry) => entry && !entry.startsWith(prefix));
  lines.push(prefix + line.replace(/\s+/g, " ").trim());
  return lines.sort((a, b) => Number(/#(\d+)/.exec(a)![1]) - Number(/#(\d+)/.exec(b)![1])).join("\n") + "\n";
}

/** The body with the section under `heading` set to `content`, added at the end when the body has no such section. */
export function replaceSection(body: string, heading: string, content: string): string {
  const marker = "## " + heading;
  const start = body.indexOf(marker);
  if (start < 0) return body.trimEnd() + "\n\n" + marker + "\n\n" + content;
  const next = body.indexOf("\n## ", start + marker.length);
  const after = next < 0 ? "" : body.slice(next);
  return body.slice(0, start) + marker + "\n\n" + content + after;
}

if (isMain(import.meta.url)) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { feature: { type: "string" } } });
  const [command, ticket, line] = positionals;
  if (command !== "add" || !ticket || !line || !values.feature) {
    throw new Error('usage: ledger.ts add <ticket> "<one line>" --feature <branch>');
  }
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const dir = join(common, "outputty-feed");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "ledger-" + values.feature.replace(/[^\w.-]+/g, "-") + ".md");
  const ledger = upsertLine(existsSync(file) ? readFileSync(file, "utf8") : "", ticket, line);
  writeFileSync(file, ledger);
  const prs = ghJson<Array<{ number: number; body?: string }>>([
    "pr",
    "list",
    "--head",
    values.feature,
    "--state",
    "open",
    "--json",
    "number,body",
  ]);
  if (prs.length) {
    const body = replaceSection(prs[0].body || "", "Built", ledger);
    const bodyFile = join(dir, "pr-body.md");
    writeFileSync(bodyFile, body);
    run("gh", ["pr", "edit", String(prs[0].number), "--body-file", bodyFile]);
  }
  print({ ticket: Number(ticket), pr: prs[0]?.number ?? null, ledger: ledger.trim().split("\n") });
}
