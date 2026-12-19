#!/usr/bin/env node
/**
 * Lists every hunk of a unified diff as one line, so the useless-changes check can account for each one.
 * User docs (`README.md`, `docs/`) are left out: no review reads them.
 *
 * @example
 * gh pr diff 42 | node .pi/skills/review/scripts/hunks.ts
 */
import { readFileSync } from "node:fs";

const diffText = readFileSync(0, "utf8");
const hunkHeader = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const userDocs = /^(README\.md$|docs\/)/;

let path = "";
let current:
  { path: string; start: number; length: number; context: string; added: number; removed: number } | undefined;
const hunks: Array<{ path: string; start: number; length: number; context: string; added: number; removed: number }> =
  [];

for (const line of diffText.split("\n")) {
  if (line.startsWith("diff --git ")) {
    current = undefined;
    continue;
  }
  if (!current && line.startsWith("+++ ")) {
    path = line.replace(/^\+\+\+ (b\/)?/, "");
    continue;
  }
  const header = hunkHeader.exec(line);
  if (header) {
    current = {
      path,
      start: Number(header[1]),
      length: Number(header[2] ?? 1),
      context: header[3],
      added: 0,
      removed: 0,
    };
    hunks.push(current);
    continue;
  }
  if (!current) continue;
  if (line.startsWith("+")) current.added += 1;
  if (line.startsWith("-")) current.removed += 1;
}

for (const hunk of hunks) {
  if (userDocs.test(hunk.path)) continue;
  const end = hunk.start + Math.max(hunk.length - 1, 0);
  console.log(`${hunk.path}:${hunk.start}-${end} +${hunk.added}/-${hunk.removed} @@ ${hunk.context}`.trimEnd());
}
