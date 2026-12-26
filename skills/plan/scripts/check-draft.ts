#!/usr/bin/env node
/** Validates drafted rewrite-first ticket files before adversarial review / filing. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cli, isMain, print } from "../../build/scripts/lib/shell.ts";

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

if (isMain(import.meta.url)) {
  const { positionals, values } = cli("cwd", "", "file");
  if (values.help) {
    console.log("Usage: check-draft.ts [--cwd <dir>] [--file <path>...] <file...>");
    process.exit(0);
  }
  const root = resolve(values.cwd || process.cwd());
  const files = [...((values.file as string[] | undefined) ?? []), ...positionals].map((f) => resolve(root, f));
  if (files.length === 0) throw new Error("at least one draft file is required");
  const results = files.map((f) => validateTicketDraft(readFileSync(f, "utf8"), f));
  const ok = results.every((r) => r.ok);
  print({ ok, results });
  process.exit(ok ? 0 : 1);
}
