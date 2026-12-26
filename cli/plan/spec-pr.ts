#!/usr/bin/env node
/** Commits, rebases, pushes, opens PR, and optionally merges agreed spec updates (prd/trd/glossary/code.md). */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createGithubPort } from "../../extensions/github/client.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { buildChildEnv } from "../lib/env.ts";
import { git } from "../lib/shell.ts";

const SPEC_FILES = ["prd.md", "trd.md", "glossary.md", "code.md"];

/** Commits, rebases, pushes, and opens a PR for modified spec files. */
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

export const command = {
  meta: { name: "spec-pr", description: "Commit, push, and open PR for spec updates" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    base: { type: "string" as const, required: true, description: "Target base branch" },
    slug: { type: "string" as const, required: true, description: "Plan slug" },
    message: { type: "string" as const, description: "Commit and PR title message" },
    merge: { type: "boolean" as const, description: "Merge PR immediately" },
  },
  async run({ args }: { args: Record<string, any> }) {
    print(
      await landSpecUpdates({
        cwd: args.cwd || process.cwd(),
        base: String(args.base),
        slug: String(args.slug),
        message: args.message,
        merge: Boolean(args.merge),
      }),
    );
  },
};

if (isMain(import.meta.url)) await runCli(command);
