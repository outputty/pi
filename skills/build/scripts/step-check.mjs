#!/usr/bin/env node
/**
 * Formats, lints, typechecks affected projects, and optionally runs targeted tests for dirty files in one call.
 *
 * Usage: node step-check.mjs [--cwd <dir>] [--no-typecheck] [--test <file> ...]
 *
 * Why it exists: pushing after every commit to run prettier, oxlint, and tsrs burned 34 pushes and ~70 fixup turns
 * per ticket. Running all local checks in one command eliminates formatting failures and mid-step push latency.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { print } from "./lib/shell.mjs";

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

function runBin(binDir, tool, args, cwd) {
  const bin = join(binDir, tool);
  if (!existsSync(bin)) return { ran: false, ok: true, output: "" };
  const res = spawnSync(bin, args, { cwd, encoding: "utf8" });
  return { ran: true, ok: res.status === 0, output: ((res.stdout || "") + (res.stderr || "")).trim() };
}

/** Runs prettier --write, oxlint, affected tsrs, and optional targeted vitest tests in one pass. */
export function runStepCheck({ cwd = process.cwd(), typecheck = true, tests = [] } = {}) {
  const root = resolve(cwd);
  const binDir = join(root, "node_modules", ".bin");
  const files = dirtyFiles(root);
  const lintFiles = files.filter((file) => LINTED.test(file));
  const summary = { cwd: root, files, formatted: false, linted: true, typechecked: true, tested: true, ok: true };

  if (files.length > 0) {
    const fmt = runBin(binDir, "prettier", ["--write", "--ignore-unknown", ...files], root);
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
      ["--quiet", "--report-unused-disable-directives-severity=error", ...lintFiles],
      root,
    );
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
      const ts = runBin(binDir, "tsrs", ["--noEmit", "-p", project], root);
      if (ts.ran && !ts.ok) errors.push(`${project}:\n${ts.output}`);
    }
    if (errors.length > 0) {
      summary.typechecked = false;
      summary.ok = false;
      summary.typeOutput = errors.join("\n");
    }
  }

  if (tests.length > 0) {
    const testRun = runBin(binDir, "vitest", ["run", "--reporter=dot", ...tests], root);
    if (testRun.ran && !testRun.ok) {
      summary.tested = false;
      summary.ok = false;
    }
    if (testRun.output) summary.testOutput = testRun.output;
  }

  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    allowPositionals: true,
    options: {
      cwd: { type: "string" },
      "no-typecheck": { type: "boolean" },
      test: { type: "string", multiple: true },
    },
  });
  const result = runStepCheck({
    cwd: values.cwd || process.cwd(),
    typecheck: values["no-typecheck"] !== true,
    tests: values.test || [],
  });
  print(result);
  if (!result.ok) process.exit(1);
}
