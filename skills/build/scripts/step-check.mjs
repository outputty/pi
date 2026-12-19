#!/usr/bin/env node
/**
 * Formats, lints, and optionally typechecks, runs tests, or checks negative-grep assertions in one pass.
 *
 * Usage: node step-check.mjs [--cwd <dir>] [--base <branch>] [--typecheck] [--test <file> ...] [--rg-zero <pattern> ...]
 *
 * Why it exists: running step-check after committing used to see zero dirty files and return a false green, while
 * non-login shells hit Node v24 instead of .nvmrc Node >=26. Checking committed files when clean, running under the
 * repo's Node binary, and stamping `<git-dir>/outputty-verify.json` keeps every check honest.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildChildEnv } from "./lib/env.mjs";
import { print } from "./lib/shell.mjs";
import { runRgZeroChecks, updateReceipt } from "./lib/verify.mjs";

const LINTED = /\.[cm]?[jt]sx?$/;

/** Returns changed and untracked existing file paths relative to `cwd`. */
export function dirtyFiles(cwd) {
  const out = execFileSync("git", ["status", "--porcelain", "-uall"], { cwd, encoding: "utf8" });
  return [
    ...new Set(
      out
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const raw = line.slice(3).trim();
          const renamed = raw.includes(" -> ") ? raw.split(" -> ").pop() : raw;
          return renamed.replace(/^"|"$/g, "");
        })
        .filter((file) => existsSync(join(cwd, file))),
    ),
  ];
}

/** Returns existing committed files changed against `origin/<base>` (or `HEAD~1..HEAD` fallback) when working tree is clean. */
export function committedFiles(cwd, base) {
  const args = base
    ? ["diff", "--name-only", `origin/${base}...HEAD`]
    : ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "HEAD"];
  try {
    const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return [
      ...new Set(
        out
          .split("\n")
          .filter(Boolean)
          .filter((file) => existsSync(join(cwd, file))),
      ),
    ];
  } catch {
    return [];
  }
}

/** Maps changed TypeScript files to minimal affected tsconfig projects. */
export function affectedTsProjects(cwd, files) {
  const projects = new Set();
  for (const file of files) {
    if (!/\.[cm]?tsx?$/.test(file)) continue;
    if (file.startsWith("cli/")) projects.add("cli/tsconfig.json");
    else if (file.startsWith("scripts/")) projects.add("tsconfig.tools.json");
    else if (file.startsWith("__tests__/") || /\.test\.[cm]?[jt]sx?$/.test(file)) projects.add("tsconfig.test.json");
    else projects.add("tsconfig.json");
  }
  return [...projects].filter((project) => existsSync(join(cwd, project)));
}

function runBin(binDir, tool, args, cwd, env) {
  const bin = join(binDir, tool);
  if (!existsSync(bin)) return { ran: false, ok: true, output: "" };
  const res = spawnSync(bin, args, { cwd, env, encoding: "utf8" });
  return { ran: true, ok: res.status === 0, output: ((res.stdout || "") + (res.stderr || "")).trim() };
}

/** Runs prettier --write (on dirty files only), oxlint, and optional tsrs / vitest / rg-zero checks in one pass. */
export function runStepCheck({ cwd = process.cwd(), base, typecheck = false, tests = [], rgZero = [] } = {}) {
  const root = resolve(cwd);
  const env = buildChildEnv(root);
  const binDir = join(root, "node_modules", ".bin");
  const dirty = dirtyFiles(root);
  const files = dirty.length > 0 && !base ? dirty : [...new Set([...dirty, ...committedFiles(root, base)])];
  const lintFiles = files.filter((file) => LINTED.test(file));
  const summary = {
    cwd: root,
    files,
    formatted: false,
    linted: true,
    typechecked: true,
    tested: true,
    rgZeroOk: true,
    ok: true,
  };

  if (dirty.length > 0) {
    const fmt = runBin(binDir, "prettier", ["--write", "--ignore-unknown", ...dirty], root, env);
    summary.formatted = fmt.ran && fmt.ok;
    if (fmt.ran && !fmt.ok) {
      summary.ok = false;
      summary.formatOutput = fmt.output;
    }
  }

  if (lintFiles.length > 0) {
    const lint = runBin(
      binDir,
      "oxlint",
      ["--report-unused-disable-directives-severity=error", ...lintFiles],
      root,
      env,
    );
    const warnings = lint.output.split("\n").filter((line) => /\bwarning\b/.test(line));
    if (warnings.length > 0) {
      summary.lintWarningCount = warnings.length;
      summary.lintWarnings = warnings.slice(0, 10);
    }
    if (lint.ran && !lint.ok) {
      summary.linted = false;
      summary.ok = false;
      summary.lintOutput = lint.output;
    }
  }

  if (typecheck && lintFiles.length > 0) {
    const projects = affectedTsProjects(root, lintFiles);
    const errors = [];
    for (const project of projects) {
      const ts = runBin(binDir, "tsrs", ["--noEmit", "-p", project], root, env);
      if (ts.ran && !ts.ok) errors.push(`${project}:\n${ts.output}`);
    }
    if (errors.length > 0) {
      summary.typechecked = false;
      summary.ok = false;
      summary.typeOutput = errors.join("\n");
    }
  }

  if (tests.length > 0) {
    const testRun = runBin(binDir, "vitest", ["run", "--reporter=dot", ...tests], root, env);
    if (testRun.ran && !testRun.ok) {
      summary.tested = false;
      summary.ok = false;
    }
    if (testRun.output) summary.testOutput = testRun.output;
  }

  if (rgZero.length > 0) {
    const rgResult = runRgZeroChecks(root, rgZero);
    summary.rgZeroPassed = rgResult.passed;
    if (!rgResult.ok) {
      summary.rgZeroOk = false;
      summary.ok = false;
      summary.rgZeroFailed = rgResult.failed;
    }
  }

  updateReceipt(root, {
    ok: summary.ok,
    linted: summary.linted,
    ...(typecheck ? { typechecked: summary.typechecked } : {}),
    ...(tests.length > 0 ? { tested: summary.tested, tests } : {}),
    ...(rgZero.length > 0
      ? {
          rgZeroOk: summary.rgZeroOk,
          rgZeroPassed: summary.rgZeroPassed ?? [],
          rgZeroFailed: summary.rgZeroFailed ?? [],
        }
      : {}),
  });

  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    allowPositionals: true,
    options: {
      cwd: { type: "string" },
      base: { type: "string" },
      typecheck: { type: "boolean" },
      test: { type: "string", multiple: true },
      "rg-zero": { type: "string", multiple: true },
    },
  });
  const result = runStepCheck({
    cwd: values.cwd || process.cwd(),
    base: values.base,
    typecheck: values.typecheck === true,
    tests: values.test || [],
    rgZero: values["rg-zero"] || [],
  });
  print(result);
  if (!result.ok) process.exit(1);
}
