#!/usr/bin/env node
/**
 * Prepares a review bundle in one command: diff.patch, hunks.txt, numstat, todos.md, preflight.md, and brief.md.
 *
 * Usage: node review-prep.mjs --pr <n> --ticket <n> --base <branch> [--cwd <dir>] [--todos-file <file>] [--rg-zero <pattern> ...]
 *
 * Why it exists: Review Phase 1 cost 6-10 serial turns per PR and left 4 parallel reviewers repeating tsrs/oxlint/rg,
 * failing on missing code.md/todos.md, hitting Node v24 instead of .nvmrc, and guessing git/vitest commands.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildChildEnv, detectCodingBar, discoverTestLayout, resolveNodeBin } from "./lib/env.mjs";
import { print } from "./lib/shell.mjs";
import { runRgZeroChecks, updateReceipt } from "./lib/verify.mjs";

const run = (cmd, args, cwd, env, input) =>
  execFileSync(cmd, args, { cwd, env, input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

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

function runBin(binDir, tool, args, cwd, env) {
  const bin = join(binDir, tool);
  if (!existsSync(bin)) return null;
  const res = spawnSync(bin, args, { cwd, env, encoding: "utf8" });
  return {
    ok: res.status === 0,
    output: ((res.stdout || "") + (res.stderr || "")).trim(),
  };
}

function buildPreflightChecks(root, changedFiles, env, rgZero) {
  const lines = [];
  let ok = true;
  let typechecked = true;
  let linted = true;
  const binDir = join(root, "node_modules", ".bin");

  const rgResult = runRgZeroChecks(root, rgZero);
  if (!rgResult.ok) ok = false;
  for (const pat of rgResult.passed) lines.push(`- rg -n '${pat}' src/ -> 0 matches (PASS)`);
  for (const fail of rgResult.failed) lines.push(`- rg -n '${fail.pattern}' src/ -> MATCHES FOUND:\n${fail.output}`);

  const tsProjects = ["tsconfig.json", "tsconfig.test.json"].filter((cfg) => existsSync(join(root, cfg)));
  for (const project of tsProjects) {
    const res = runBin(binDir, "tsrs", ["--noEmit", "-p", project], root, env);
    if (!res) continue;
    if (!res.ok) {
      ok = false;
      typechecked = false;
    }
    lines.push(
      `- tsrs --noEmit -p ${project} -> ${res.ok ? "PASS (0 errors)" : `FAIL:\n${res.output.slice(0, 1500)}`}`,
    );
  }

  const lintFiles = changedFiles.filter((file) => /\.[cm]?[jt]sx?$/.test(file) && existsSync(join(root, file)));
  if (lintFiles.length > 0) {
    const res = runBin(
      binDir,
      "oxlint",
      ["--report-unused-disable-directives-severity=error", ...lintFiles],
      root,
      env,
    );
    if (res) {
      const warnCount = res.output.split("\n").filter((line) => /\bwarning\b/.test(line)).length;
      if (!res.ok) {
        ok = false;
        linted = false;
      }
      lines.push(
        `- oxlint (${lintFiles.length} changed files) -> ${res.ok ? `PASS (${warnCount} warning(s))` : `FAIL:\n${res.output.slice(0, 1500)}`}`,
      );
    }
  }

  return { lines, ok, typechecked, linted, rgResult };
}

/** Bundles diff, <=7 KB diff chunks, hunks, todos.md, preflight.md, and brief.md into a temp directory. */
export function prepareReview({ pr, ticket, base, cwd = process.cwd(), todosFile, rgZero = [] }) {
  const root = resolve(cwd);
  const env = buildChildEnv(root);
  const nodeBin = resolveNodeBin(root);
  const repo = basename(root);
  const dir = mkdtempSync(join(tmpdir(), `${repo}-review-pr-${pr}-`));
  const diff = pr
    ? run("gh", ["pr", "diff", String(pr)], root, env)
    : run("git", ["diff", `origin/${base}...HEAD`], root, env);
  const diffFile = join(dir, "diff.patch");
  writeFileSync(diffFile, diff);
  const chunks = splitDiffChunks(diff, dir);

  const hunksScript = join(root, ".pi", "skills", "review", "scripts", "hunks.mjs");
  const hunksFile = join(dir, "hunks.txt");
  if (existsSync(hunksScript)) {
    writeFileSync(hunksFile, run("node", [hunksScript], root, env, diff));
  }

  const numstatText = base ? run("git", ["diff", "--numstat", `origin/${base}...HEAD`], root, env) : "";
  const files = parseNumstat(numstatText);
  const totalLines = files.reduce((sum, entry) => sum + entry.lines, 0);

  const ticketFile = join(root, "tmp", `ticket-${ticket}.md`);
  const ticketBody = existsSync(ticketFile)
    ? readFileSync(ticketFile, "utf8")
    : run(
        "gh",
        ["issue", "view", String(ticket), "--json", "title,body", "--jq", '"# " + .title + "\\n\\n" + .body'],
        root,
        env,
      );
  const headSha = run("git", ["rev-parse", "--short", "HEAD"], root, env).trim();
  const branch = run("git", ["branch", "--show-current"], root, env).trim();

  const outTodos = join(dir, "todos.md");
  const todosContent =
    todosFile && existsSync(todosFile)
      ? readFileSync(todosFile, "utf8")
      : "# Session Todos\n\nNo exported todos file was provided; verify diff against `## Ticket` Done when checks below.\n";
  writeFileSync(outTodos, todosContent);

  const codingBar = detectCodingBar(root);
  const testLayout = discoverTestLayout(root);
  const preflight = buildPreflightChecks(
    root,
    files.map((entry) => entry.file),
    env,
    rgZero,
  );
  const preflightFile = join(dir, "preflight.md");
  writeFileSync(
    preflightFile,
    [
      "# Deterministic Preflight Results",
      "",
      ...(preflight.lines.length ? preflight.lines : ["- (no local checks ran)"]),
    ].join("\n") + "\n",
  );

  updateReceipt(root, {
    ok: preflight.ok,
    typechecked: preflight.typechecked,
    linted: preflight.linted,
    ...(rgZero.length > 0
      ? {
          rgZeroOk: preflight.rgResult.ok,
          rgZeroPassed: preflight.rgResult.passed,
          rgZeroFailed: preflight.rgResult.failed,
        }
      : {}),
  });

  const brief = [
    `# Review PR #${pr}, ticket #${ticket}`,
    `Worktree: ${root}`,
    `Branch: ${branch} -> origin/${base} | HEAD: ${headSha} | Changed: ${files.length} files, ${totalLines} lines`,
    "",
    "## Coding Bar & Specs (read only these existing paths)",
    ...(codingBar.length ? codingBar.map((file) => `- ${join(root, file)}`) : ["- (none present in repo root)"]),
    "",
    "## Environment & Test Paths",
    `- Node bin: ${nodeBin ?? "system PATH"}`,
    `- Vitest projects: ${testLayout.projects.length ? testLayout.projects.join(", ") : "(default)"}`,
    `- Test roots: ${testLayout.dirs.slice(0, 12).join(", ") || "(none)"}`,
    `- Preflight file: ${preflightFile}`,
    `- Todos file: ${outTodos}`,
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
    ...(preflight.lines.length ? ["", "## Deterministic Preflight", ...preflight.lines] : []),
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
    codingBar,
    testLayout,
    ...(nodeBin ? { nodeBin } : {}),
    preflightOk: preflight.ok,
    preflightFile,
    todosFile: outTodos,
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
      "todos-file": { type: "string" },
      "rg-zero": { type: "string", multiple: true },
    },
  });
  if (!values.ticket || !values.base) {
    throw new Error(
      "usage: review-prep.mjs --pr <n> --ticket <n> --base <branch> [--cwd <dir>] [--todos-file <file>] [--rg-zero <pattern>]",
    );
  }
  print(
    prepareReview({
      pr: values.pr || "0",
      ticket: values.ticket,
      base: values.base,
      cwd: values.cwd || process.cwd(),
      todosFile: values["todos-file"],
      rgZero: values["rg-zero"] || [],
    }),
  );
}
