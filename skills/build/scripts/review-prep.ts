#!/usr/bin/env node
/**
 * Prepares a review bundle in one command: diff.patch, hunks.txt, numstat, todos.md, preflight.md, and brief.md.
 *
 * Usage: node review-prep.ts --pr <n> --ticket <n> --base <branch> [--cwd <dir>] [--todos-file <file>] [--rg-zero <pattern> ...]
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { buildChildEnv, detectCodingBar, discoverTestLayout, resolveNodeBin } from "./lib/env.ts";
import { loadRepoSetup, matchesExtensions, type RepoSetup } from "./lib/setup.ts";
import { isMain, print, run } from "./lib/shell.ts";
import { headShaOf, readReceipt, runChecks, runRgZeroChecks, updateReceipt } from "./lib/verify.ts";

const execCmd = (
  cmd: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string | undefined>,
  input?: string,
) => run(cmd, args, { cwd, env, ...(input !== undefined ? { input } : {}) });

/** Computes per-file changed line counts from `git diff --numstat`. */
export function parseNumstat(text: string): Array<{ file: string; lines: number }> {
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
export function splitDiffChunks(diff: string, dir: string): Array<{ path: string; files: string[]; bytes: number }> {
  if (!diff.trim()) return [];
  const diffsDir = join(dir, "diffs");
  mkdirSync(diffsDir, { recursive: true });
  const sections = diff.split(/(?=^diff --git )/m).filter(Boolean);
  const rawChunks: Array<{ text: string; files: string[] }> = [];
  let current = "";
  let currentFiles: string[] = [];

  const fileOf = (section: string) => /^diff --git a\/.+ b\/(.+)$/m.exec(section)?.[1] ?? "patch";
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

function buildPreflightChecks(
  root: string,
  changedFiles: readonly string[],
  env: Record<string, string | undefined>,
  rgZero: readonly string[],
  config: RepoSetup,
) {
  const lines: string[] = [];
  let ok = true;
  let typechecked = true;
  let linted = true;

  const rgResult = runRgZeroChecks(root, rgZero, config.sourceRoots);
  if (!rgResult.ok) ok = false;
  const scopeLabel = config.sourceRoots.join(", ") || ".";
  for (const pat of rgResult.passed) lines.push(`- rg -n '${pat}' ${scopeLabel} -> 0 matches (PASS)`);
  for (const fail of rgResult.failed)
    lines.push(`- rg -n '${fail.pattern}' ${scopeLabel} -> MATCHES FOUND:\n${fail.output}`);

  const typecheckFiles = changedFiles.filter((file) => matchesExtensions(file, config.typecheckExtensions));
  const tc = runChecks(config.checks.typecheck, { files: typecheckFiles, changedFiles }, root, env);
  for (const res of tc.results) {
    if (!res.ok) {
      ok = false;
      typechecked = false;
    }
    lines.push(`- ${res.command} -> ${res.ok ? "PASS (0 errors)" : `FAIL:\n${res.output.slice(0, 1500)}`}`);
  }

  const lintFiles = changedFiles.filter(
    (file) => matchesExtensions(file, config.lintExtensions) && existsSync(join(root, file)),
  );
  if (lintFiles.length > 0 && config.checks.lint) {
    const lint = runChecks(config.checks.lint, { files: lintFiles, changedFiles }, root, env);
    for (const res of lint.results) {
      const warnCount = res.output.split("\n").filter((line) => /\bwarning\b/.test(line)).length;
      if (!res.ok) {
        ok = false;
        linted = false;
      }
      lines.push(
        `- ${res.command} (${lintFiles.length} changed files) -> ${res.ok ? `PASS (${warnCount} warning(s))` : `FAIL:\n${res.output.slice(0, 1500)}`}`,
      );
    }
  }

  return { lines, ok, typechecked, linted, rgResult };
}

/** Bundles diff, <=7 KB diff chunks, hunks, todos.md, preflight.md, and brief.md into a temp directory. */
export function prepareReview({
  pr,
  ticket,
  base,
  cwd = process.cwd(),
  todosFile,
  rgZero = [],
}: {
  pr: number | string;
  ticket: number | string;
  base: string;
  cwd?: string;
  todosFile?: string;
  rgZero?: readonly string[];
}) {
  const root = resolve(cwd);
  const config = loadRepoSetup(root);
  const env = buildChildEnv(root, process.env, undefined, config);
  const nodeBin = config.env.node === false ? null : resolveNodeBin(root);
  const runtimeBin = config.env.pathPrepend.map((dir) => join(root, dir)).find((dir) => existsSync(dir)) ?? nodeBin;
  const repo = basename(root);
  const dir = mkdtempSync(join(tmpdir(), `${repo}-review-pr-${pr}-`));
  const diff = pr
    ? execCmd("gh", ["pr", "diff", String(pr)], root, env)
    : execCmd("git", ["diff", `origin/${base}...HEAD`], root, env);
  const diffFile = join(dir, "diff.patch");
  writeFileSync(diffFile, diff);
  const chunks = splitDiffChunks(diff, dir);

  const hunksTs = join(root, ".pi", "skills", "review", "scripts", "hunks.ts");
  const hunksMjs = join(root, ".pi", "skills", "review", "scripts", "hunks.ts");
  const hunksScript = existsSync(hunksTs) ? hunksTs : hunksMjs;
  const hunksFile = join(dir, "hunks.txt");
  if (existsSync(hunksScript)) {
    writeFileSync(hunksFile, execCmd("node", [hunksScript], root, env, diff));
  }

  const numstatText = base ? execCmd("git", ["diff", "--numstat", `origin/${base}...HEAD`], root, env) : "";
  const files = parseNumstat(numstatText);
  const totalLines = files.reduce((sum, entry) => sum + entry.lines, 0);

  const ticketFile = join(root, "tmp", `ticket-${ticket}.md`);
  const ticketBody = existsSync(ticketFile)
    ? readFileSync(ticketFile, "utf8")
    : execCmd(
        "gh",
        [
          "issue",
          "view",
          String(ticket),
          "--json",
          "title,body,comments",
          "--jq",
          '"# " + .title + "\\n\\n" + .body + (if (.comments | length) > 0 then "\\n\\n## Ticket Comments\\n\\n" + ([.comments[].body] | join("\\n\\n---\\n\\n")) else "" end)',
        ],
        root,
        env,
      );
  const headSha = execCmd("git", ["rev-parse", "--short", "HEAD"], root, env).trim();
  const branch = execCmd("git", ["branch", "--show-current"], root, env).trim();

  let knownBaseFailures: string[] = [];
  try {
    const commonDir = execCmd("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], root, env).trim();
    const feedDir = join(commonDir, "outputty-feed");
    if (existsSync(feedDir)) {
      const baseSha = base
        ? execCmd("git", ["rev-parse", `origin/${base}`], root, env)
            .trim()
            .slice(0, 12)
        : "";
      const candidates = readdirSync(feedDir)
        .filter((name) => name.startsWith("base-failures-") && name.endsWith(".json"))
        .filter((name) => !baseSha || name.includes(baseSha));
      for (const name of candidates.slice(-2)) {
        const parsed = JSON.parse(readFileSync(join(feedDir, name), "utf8")) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === "string" && item.trim()) knownBaseFailures.push(item.trim());
            else if (item && typeof item === "object" && "summary" in item) {
              knownBaseFailures.push(String((item as { summary?: unknown }).summary ?? JSON.stringify(item)));
            }
          }
        }
      }
    }
  } catch {
    // Missing git-common-dir or base-failures cache is optional.
  }

  const outTodos = join(dir, "todos.md");
  const todosContent =
    todosFile && existsSync(todosFile)
      ? readFileSync(todosFile, "utf8")
      : "# Session Todos\n\nNo exported todos file was provided; verify diff against `## Ticket` Done when checks below.\n";
  writeFileSync(outTodos, todosContent);

  const codingBar = detectCodingBar(root, config);
  const testLayout = discoverTestLayout(root, config);
  const preflight = buildPreflightChecks(
    root,
    files.map((entry) => entry.file),
    env,
    rgZero,
    config,
  );
  const preflightFile = join(dir, "preflight.md");
  writeFileSync(
    preflightFile,
    [
      "# Deterministic Preflight Results",
      "",
      ...(preflight.lines.length ? preflight.lines : ["- (no local checks ran)"]),
      ...(knownBaseFailures.length
        ? [
            "",
            "## Known Base Failures (verified pre-existing on base — do not blame PR)",
            ...knownBaseFailures.map((f) => `- ${f}`),
          ]
        : []),
    ].join("\n") + "\n",
  );

  const headFull = headShaOf(root);
  const existingReceipt = readReceipt(root);
  const priorTestedFailed = existingReceipt?.head === headFull && existingReceipt?.tested === false;
  updateReceipt(root, {
    ok: preflight.ok && !priorTestedFailed,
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

  const briefFile = join(dir, "brief.md");
  const bundleReadPaths = [
    briefFile,
    preflightFile,
    outTodos,
    ...(existsSync(hunksFile) ? [hunksFile] : []),
    ...chunks.map((c) => c.path),
  ];
  const codemodeSnippet = `return await Promise.all(${JSON.stringify(bundleReadPaths)}.map((path) => tools.read({ path })));`;
  const brief = [
    `# Review PR #${pr}, ticket #${ticket}`,
    `Worktree: ${root}`,
    `Branch: ${branch} -> origin/${base} | HEAD: ${headSha} | Changed: ${files.length} files, ${totalLines} lines`,
    "",
    "## One-Turn Bundle Load (paste into 1 codemode call)",
    "```js",
    codemodeSnippet,
    "```",
    "",
    "## Coding Bar & Specs (read only these existing paths)",
    ...(codingBar.length ? codingBar.map((file) => `- ${join(root, file)}`) : ["- (none present in repo root)"]),
    ...(config.skills.coding.length
      ? ["", "## Repo Language / Coding Skills", ...config.skills.coding.map((skill) => `- ${join(root, skill)}`)]
      : []),
    "",
    "## Environment & Test Paths",
    `- Ecosystem: ${config.ecosystem} (${config.source})`,
    `- Runtime bin: ${runtimeBin ?? "system PATH"}`,
    ...(nodeBin && nodeBin !== runtimeBin ? [`- Node bin: ${nodeBin}`] : []),
    `- Test projects: ${testLayout.projects.length ? testLayout.projects.join(", ") : "(default)"}`,
    `- Test roots: ${testLayout.dirs.slice(0, 12).join(", ") || "(none)"}`,
    ...(config.checks.testTargeted ? [`- Targeted test runner: ${config.checks.testTargeted}`] : []),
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
    ...(knownBaseFailures.length
      ? [
          "",
          "## Known Base Failures (pre-existing on base — do not blame PR)",
          ...knownBaseFailures.map((f) => `- ${f}`),
        ]
      : []),
    "",
    "## Ticket",
    ticketBody,
  ].join("\n");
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
    ...(runtimeBin ? { runtimeBin } : {}),
    ...(nodeBin ? { nodeBin } : {}),
    preflightOk: preflight.ok,
    preflightFile,
    todosFile: outTodos,
    diffFile,
    briefFile,
  };
}

if (isMain(import.meta.url)) {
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
      "usage: review-prep.ts --pr <n> --ticket <n> --base <branch> [--cwd <dir>] [--todos-file <file>] [--rg-zero <pattern>]",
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
