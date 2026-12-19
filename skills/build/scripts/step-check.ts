#!/usr/bin/env node
/**
 * Formats, lints, and optionally typechecks, runs tests, or checks negative-grep assertions in one pass using `.pi/setup.json`.
 *
 * Usage: node step-check.ts [--cwd <dir>] [--base <branch>] [--typecheck] [--test <file> ...] [--rg-zero <pattern> ...]
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildChildEnv } from "./lib/env.ts";
import { loadRepoSetup, matchesExtensions } from "./lib/setup.ts";
import { git, isMain, print } from "./lib/shell.ts";
import { runChecks, runRgZeroChecks, updateReceipt } from "./lib/verify.ts";

/** Returns changed and untracked existing file paths relative to `cwd`. */
export function dirtyFiles(cwd: string): string[] {
  const out = git(["status", "--porcelain", "-uall"], { cwd });
  return [
    ...new Set(
      out
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const raw = line.slice(3).trim();
          const renamed = raw.includes(" -> ") ? raw.split(" -> ").pop()! : raw;
          return renamed.replace(/^"|"$/g, "");
        })
        .filter((file) => existsSync(join(cwd, file))),
    ),
  ];
}

/** Returns existing committed files changed against `origin/<base>` when working tree is clean. */
export function committedFiles(cwd: string, base?: string): string[] {
  const args = base
    ? ["diff", "--name-only", `origin/${base}...HEAD`]
    : ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "HEAD"];
  try {
    const out = git(args, { cwd });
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
export function affectedTsProjects(cwd: string, files: readonly string[]): string[] {
  const projects = new Set<string>();
  for (const file of files) {
    if (!/\.[cm]?tsx?$/.test(file)) continue;
    if (file.startsWith("__tests__/") || /\.test\.[cm]?[jt]sx?$/.test(file)) projects.add("tsconfig.test.json");
    else projects.add("tsconfig.json");
  }
  return [...projects].filter((project) => existsSync(join(cwd, project)));
}

/** Runs configured format, lint, typecheck, test, and rg-zero checks in one pass. */
export function runStepCheck({
  cwd = process.cwd(),
  base,
  typecheck = false,
  tests = [],
  rgZero = [],
}: {
  cwd?: string;
  base?: string;
  typecheck?: boolean;
  tests?: string[];
  rgZero?: string[];
} = {}) {
  const root = resolve(cwd);
  const config = loadRepoSetup(root);
  const env = buildChildEnv(root, process.env, undefined, config);
  const dirty = dirtyFiles(root);
  const files = dirty.length > 0 && !base ? dirty : [...new Set([...dirty, ...committedFiles(root, base)])];
  const lintFiles = files.filter((file) => matchesExtensions(file, config.lintExtensions));
  const typecheckFiles = files.filter((file) => matchesExtensions(file, config.typecheckExtensions));
  const summary: Record<string, any> = {
    cwd: root,
    files,
    formatted: false,
    linted: true,
    typechecked: true,
    tested: true,
    rgZeroOk: true,
    ok: true,
  };

  if (dirty.length > 0 && config.checks.format) {
    const fmt = runChecks(config.checks.format, { files: dirty, base }, root, env);
    summary.formatted = fmt.ranAny && fmt.ok;
    if (fmt.ranAny && !fmt.ok) {
      summary.ok = false;
      summary.formatOutput = fmt.output;
    }
  }

  if (lintFiles.length > 0 && config.checks.lint) {
    const lint = runChecks(config.checks.lint, { files: lintFiles, base }, root, env);
    const warnings = lint.output ? lint.output.split("\n").filter((line) => /\bwarning\b/.test(line)) : [];
    if (warnings.length > 0) {
      summary.lintWarningCount = warnings.length;
      summary.lintWarnings = warnings.slice(0, 10);
    }
    if (lint.ranAny && !lint.ok) {
      summary.linted = false;
      summary.ok = false;
      if (lint.output) summary.lintOutput = lint.output;
    }
  }

  if (typecheck && (typecheckFiles.length > 0 || (config.source === "config" && config.checks.typecheck?.length))) {
    const commands =
      config.source === "config" && config.checks.typecheck?.length
        ? config.checks.typecheck
        : (config.ecosystem === "typescript" || config.ecosystem === "javascript") && config.checks.typecheck?.length
          ? affectedTsProjects(root, typecheckFiles).map((project) => {
              const bin = existsSync(join(root, "node_modules", ".bin", "tsrs")) ? "tsrs" : "tsc";
              return `${bin} --noEmit -p ${project}`;
            })
          : (config.checks.typecheck ?? []);
    const tc = runChecks(commands, { files: typecheckFiles, base }, root, env);
    const errors = tc.results.filter((r) => !r.ok).map((r) => `${r.command}:\n${r.output}`);
    if (errors.length > 0) {
      summary.typechecked = false;
      summary.ok = false;
      summary.typeOutput = errors.join("\n");
    }
  }

  if (tests.length > 0 && config.checks.testTargeted) {
    const testRun = runChecks(config.checks.testTargeted, { tests, files, base }, root, env);
    if (testRun.ranAny && !testRun.ok) {
      summary.tested = false;
      summary.ok = false;
    }
    if (testRun.output) summary.testOutput = testRun.output;
  }

  if (rgZero.length > 0) {
    const rgResult = runRgZeroChecks(root, rgZero, config.sourceRoots);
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

if (isMain(import.meta.url)) {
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
