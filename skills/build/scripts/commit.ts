#!/usr/bin/env node
/** Formats target files, auto-pairs .snap/.test files, refuses tmp/, and commits cleanly. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { cli, isMain, print } from "../../lib/cli.ts";
import { buildChildEnv } from "../../lib/env.ts";
import { loadRepoSetup } from "../../lib/setup.ts";
import { git, porcelainPath } from "../../lib/shell.ts";

function findSnapPairs(root: string, files: string[]): string[] {
  const out = new Set(files);
  for (const f of files) {
    if (f.endsWith(".snap")) {
      const testName = basename(f, ".snap");
      const candidate = join(dirname(f), "..", testName);
      if (existsSync(resolve(root, candidate))) out.add(candidate);
    } else if (/\.test\.[cm]?[jt]sx?$/.test(f)) {
      const snap = join(dirname(f), "__snapshots__", `${basename(f)}.snap`);
      if (existsSync(resolve(root, snap))) out.add(snap);
    }
  }
  return [...out];
}

export function commitFiles(opts: { cwd: string; message: string; files?: string[]; all?: boolean; push?: boolean }): {
  committed: string;
  files: string[];
  pushed: boolean;
} {
  const root = resolve(opts.cwd);
  if (!opts.message.trim()) throw new Error("-m / --message is required");
  let targets = (opts.files ?? []).filter((f) => !f.startsWith("tmp/"));
  if (opts.all || targets.length === 0) {
    targets = git(["status", "--porcelain"], { cwd: root })
      .split("\n")
      .map(porcelainPath)
      .filter((f) => Boolean(f) && !f.startsWith("tmp/") && f !== "node_modules");
  }
  targets = findSnapPairs(root, targets);
  if (targets.length === 0) throw new Error("no non-tmp files to commit");

  const env = buildChildEnv(root);
  const setup = loadRepoSetup(root);
  const fmtCmd = setup.checks?.format ? `${setup.checks.format}` : "";
  if (fmtCmd.includes("prettier")) {
    execFileSync("prettier", ["--write", ...targets], { cwd: root, env, stdio: "inherit" });
  } else if (existsSync(join(root, "node_modules/.bin/oxfmt"))) {
    execFileSync("oxfmt", targets, { cwd: root, env, stdio: "inherit" });
  }

  git(["add", "--", ...targets], { cwd: root });
  git(["commit", "-m", opts.message], { cwd: root });
  if (opts.push) git(["push"], { cwd: root });
  return {
    committed: git(["rev-parse", "--short", "HEAD"], { cwd: root }),
    files: targets,
    pushed: Boolean(opts.push),
  };
}

if (isMain(import.meta.url)) {
  const { values } = cli("cwd message", "all push", "file");
  if (values.help) {
    console.log("Usage: commit.ts --message <msg> [--cwd <dir>] [--file <path>...] [--all] [--push]");
    process.exit(0);
  }
  print(
    commitFiles({
      cwd: values.cwd || process.cwd(),
      message: values.message ?? "",
      files: values.file,
      all: Boolean(values.all),
      push: Boolean(values.push),
    }),
  );
}
