#!/usr/bin/env node
/** Validates drafted rewrite-first ticket files before adversarial review / filing. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";

const REQUIRED_SECTIONS = [
  "## Problem",
  "## Assumptions",
  "## Solution",
  "### Outcomes",
  "## Decisions",
  "## Attempted",
  "## Next",
];
const BANNED_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "Files: list", re: /^Files:\s/m },
  { name: "Drafted against:", re: /^Drafted against:/m },
  { name: "tmp/base-check reference", re: /tmp\/base-check/ },
];

/** Validates a rewrite-first ticket draft body against required headings and banned patterns. */
export function validateTicketDraft(body: string, file: string): { file: string; ok: boolean; errors: string[] } {
  const errors: string[] = [];
  for (const h of REQUIRED_SECTIONS) {
    if (!body.includes(h)) errors.push(`missing ${h}`);
  }
  if (!/^####\s+Positive/m.test(body)) errors.push("missing #### Positive under ### Outcomes");
  if (!/^- Area:\s+\S+/m.test(body)) errors.push("missing - Area: <subsystem> under ## Next");
  if (!/^- Base:\s+\S+/m.test(body)) errors.push("missing - Base: <branch> under ## Next");
  for (const b of BANNED_PATTERNS) {
    if (b.re.test(body)) errors.push(`contains banned ${b.name}`);
  }
  const isChange = /\b(replace|remove|delete|refactor|migrate|eliminate|drop)\b/i.test(body);
  if (isChange && !/^####\s+Negative/m.test(body)) {
    errors.push("update/refactor/deletion draft requires #### Negative under ### Outcomes");
  }
  return { file, ok: errors.length === 0, errors };
}

export const command = {
  meta: { name: "check-draft", description: "Validate drafted rewrite-first ticket files" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    file: { type: "string" as const, multiple: true, description: "Draft file path (repeatable)" },
  },
  run({ args }: { args: Record<string, any> }) {
    const root = resolve(args.cwd || process.cwd());
    const pos = Array.isArray(args._) ? args._ : [];
    const files = [...((args.file as string[] | undefined) ?? []), ...pos].map((f) => resolve(root, String(f)));
    if (files.length === 0) throw new Error("at least one draft file is required");
    const results = files.map((f) => validateTicketDraft(readFileSync(f, "utf8"), f));
    const ok = results.every((r) => r.ok);
    print({ ok, results });
    process.exit(ok ? 0 : 1);
  },
};

if (isMain(import.meta.url)) await runCli(command);
