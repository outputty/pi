#!/usr/bin/env node
/**
 * Prepares a review bundle in one command: diff.patch, hunks.txt, numstat, brief.md, and optional preflight checks.
 *
 * Usage: node review-prep.mjs --pr <n> --ticket <n> --base <branch> [--cwd <dir>] [--rg-zero <pattern> ...]
 *
 * Why it exists: Review Phase 1 cost 6-10 serial bash/write turns per PR and left reviewers re-running negative greps.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { print } from "./lib/shell.mjs";

const run = (cmd, args, cwd, input) =>
  execFileSync(cmd, args, { cwd, input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** Computes per-file changed line counts from `git diff --numstat`. */
export function parseNumstat(text) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [add, del, file] = line.split("\t");
      const added = add === "-" ? 0 : Number(add);
      const deleted = del === "-" ? 0 : Number(del);
      return { file, lines: added + deleted };
    });
}

const MAX_CHUNK_BYTES = 7_000;

/** Splits `diff` into <= 7 KB chunk files under `<dir>/diffs/` so `tools.read` never truncates them. */
export function splitDiffChunks(diff, dir) {
  if (!diff.trim()) return [];
  const diffsDir = join(dir, "diffs");
  mkdirSync(diffsDir, { recursive: true });
  const sections = diff.split(/(?=^diff --git )/m).filter(Boolean);
  const rawChunks = [];
  let current = "";
  let currentFiles = [];

  const fileOf = (section) => /^diff --git a\/.+ b\/(.+)$/m.exec(section)?.[1] ?? "patch";
  const flush = () => {
    if (!current) return;
    rawChunks.push({ text: current, files: currentFiles });
    current = "";
    currentFiles = [];
  };

  for (const section of sections) {
    const file = fileOf(section);
    if (Buffer.byteLength(section, "utf8") > MAX_CHUNK_BYTES) {
      flush();
      let part = "";
      for (const line of section.split("\n")) {
        const next = part ? `${part}\n${line}` : line;
        if (Buffer.byteLength(next, "utf8") > MAX_CHUNK_BYTES && part) {
          rawChunks.push({ text: part, files: [file] });
          part = line;
        } else {
          part = next;
        }
      }
      if (part) rawChunks.push({ text: part, files: [file] });
      continue;
    }
    const candidate = current + section;
    if (current && Buffer.byteLength(candidate, "utf8") > MAX_CHUNK_BYTES) flush();
    current += section;
    if (!currentFiles.includes(file)) currentFiles.push(file);
  }
  flush();

  return rawChunks.map((chunk, idx) => {
    const path = join(diffsDir, `${String(idx + 1).padStart(2, "0")}.patch`);
    writeFileSync(path, chunk.text);
    return { path, files: chunk.files, bytes: Buffer.byteLength(chunk.text, "utf8") };
  });
}

/** Bundles diff, <=7 KB diff chunks, hunks, brief, numstat, and negative-grep preflight results into a temp directory. */
export function prepareReview({ pr, ticket, base, cwd = process.cwd(), rgZero = [] }) {
  const root = resolve(cwd);
  const repo = basename(root);
  const dir = mkdtempSync(join(tmpdir(), `${repo}-review-pr-${pr}-`));
  const diff = pr ? run("gh", ["pr", "diff", String(pr)], root) : run("git", ["diff", `origin/${base}...HEAD`], root);
  const diffFile = join(dir, "diff.patch");
  writeFileSync(diffFile, diff);
  const chunks = splitDiffChunks(diff, dir);

  const hunksScript = join(root, ".pi", "skills", "review", "scripts", "hunks.mjs");
  const hunksFile = join(dir, "hunks.txt");
  if (existsSync(hunksScript)) {
    writeFileSync(hunksFile, run("node", [hunksScript], root, diff));
  }

  const numstatText = base ? run("git", ["diff", "--numstat", `origin/${base}...HEAD`], root) : "";
  const files = parseNumstat(numstatText);
  const totalLines = files.reduce((sum, entry) => sum + entry.lines, 0);

  const ticketFile = join(root, "tmp", `ticket-${ticket}.md`);
  const ticketBody = existsSync(ticketFile)
    ? readFileSync(ticketFile, "utf8")
    : run(
        "gh",
        ["issue", "view", String(ticket), "--json", "title,body", "--jq", '"# " + .title + "\\n\\n" + .body'],
        root,
      );
  const headSha = run("git", ["rev-parse", "--short", "HEAD"], root).trim();
  const branch = run("git", ["branch", "--show-current"], root).trim();

  const preflightLines = [];
  let preflightOk = true;
  for (const pattern of rgZero) {
    const res = spawnSync("rg", ["-n", pattern, "src/"], { cwd: root, encoding: "utf8" });
    const clean = res.status === 1;
    if (!clean) preflightOk = false;
    preflightLines.push(
      `- rg -n '${pattern}' src/ -> ${clean ? "0 matches (PASS)" : `MATCHES FOUND:\n${res.stdout.trim()}`}`,
    );
  }

  const brief = [
    `# Review PR #${pr}, ticket #${ticket}`,
    `Branch: ${branch} -> ${base} | HEAD: ${headSha} | Changed: ${files.length} files, ${totalLines} lines`,
    "",
    "## Changed files",
    ...files.map((f) => `- ${f.file}: ${f.lines} lines`),
    ...(chunks.length
      ? [
          "",
          "## Diff Chunks (< 7 KB each, read all via Promise.all)",
          ...chunks.map((c) => `- ${c.path} (${c.bytes} B): ${c.files.join(", ")}`),
        ]
      : []),
    ...(preflightLines.length ? ["", "## Deterministic Preflight", ...preflightLines] : []),
    "",
    "## Ticket",
    ticketBody,
  ].join("\n");
  const briefFile = join(dir, "brief.md");
  writeFileSync(briefFile, brief);

  return {
    tmpDir: dir,
    pr: Number(pr),
    ticket: Number(ticket),
    totalLines,
    files,
    chunks,
    preflightOk,
    diffFile,
    briefFile,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    allowPositionals: true,
    options: {
      pr: { type: "string" },
      ticket: { type: "string" },
      base: { type: "string" },
      cwd: { type: "string" },
      "rg-zero": { type: "string", multiple: true },
    },
  });
  if (!values.ticket || !values.base) {
    throw new Error("usage: review-prep.mjs --pr <n> --ticket <n> --base <branch> [--cwd <dir>] [--rg-zero <pattern>]");
  }
  print(
    prepareReview({
      pr: values.pr || "0",
      ticket: values.ticket,
      base: values.base,
      cwd: values.cwd || process.cwd(),
      rgZero: values["rg-zero"] || [],
    }),
  );
}
