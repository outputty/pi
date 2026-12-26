#!/usr/bin/env node
/** Commits, rebases, pushes, opens PR, and optionally merges agreed spec updates (prd/trd/glossary/code.md). */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { buildChildEnv } from "../../lib/env.ts";
import { git } from "../../lib/shell.ts";

const SPEC_FILES = ["prd.md", "trd.md", "glossary.md", "code.md"];

export async function landSpecUpdates(opts: {
  cwd: string;
  base: string;
  slug: string;
  message?: string;
  merge?: boolean;
}): Promise<{
  pr: number;
  url: string;
  merged: boolean;
  files: string[];
}> {
  const root = resolve(opts.cwd);
  const env = buildChildEnv(root);
  const dirty = git(["status", "--porcelain", "--", ...SPEC_FILES], { cwd: root })
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).trim());
  const files = dirty.filter((f) => existsSync(resolve(root, f)));
  if (files.length === 0) throw new Error("no modified spec files (prd.md, trd.md, glossary.md, code.md)");

  try {
    execFileSync("prettier", ["--write", ...files], { cwd: root, env, stdio: "inherit" });
  } catch {}
  const branch = `docs/${opts.slug}`;
  git(["fetch", "origin", opts.base], { cwd: root });
  git(["checkout", "-B", branch], { cwd: root });
  git(["add", "--", ...files], { cwd: root });
  git(["commit", "-m", opts.message || `docs(spec): ${opts.slug}`], { cwd: root });
  git(["rebase", `origin/${opts.base}`], { cwd: root });
  git(["push", "-u", "origin", branch, "--force-with-lease"], { cwd: root });

  const ghCtx = await createGithubPort().resolve(root);
  const created = await ghCtx.octokit.rest.pulls.create({
    owner: ghCtx.owner,
    repo: ghCtx.repo,
    base: opts.base,
    head: branch,
    title: opts.message || `docs(spec): ${opts.slug}`,
    body: `Spec updates from planning \`${opts.slug}\`:\n\n- ${files.join("\n- ")}`,
  });
  if (opts.merge) {
    await ghCtx.octokit.rest.pulls.merge({
      owner: ghCtx.owner,
      repo: ghCtx.repo,
      pull_number: created.data.number,
      merge_method: "merge",
    });
  }
  return { pr: created.data.number, url: created.data.html_url, merged: Boolean(opts.merge), files };
}

if (isMain(import.meta.url)) {
  const { values } = cli("cwd base slug message", "merge");
  if (values.help) {
    console.log("Usage: spec-pr.ts --base <branch> --slug <slug> [--message <msg>] [--merge] [--cwd <dir>]");
    process.exit(0);
  }
  if (!values.base || !values.slug) throw new Error("--base and --slug are required");
  print(
    await landSpecUpdates({
      cwd: values.cwd || process.cwd(),
      base: values.base,
      slug: values.slug,
      message: values.message,
      merge: Boolean(values.merge),
    }),
  );
}
