#!/usr/bin/env node
/** Commits, rebases, pushes, opens PR, and optionally merges agreed spec updates (prd/trd/glossary/code.md). */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { buildChildEnv } from "../lib/env.ts";
import { gh, ghJson, git } from "../lib/shell.ts";

const SPEC_FILES = ["prd.md", "trd.md", "glossary.md", "code.md"];

/** Commits, rebases, pushes, and opens a PR for modified spec files. */
export function landSpecUpdates(opts: { cwd: string; base: string; slug: string; message?: string; merge?: boolean }): {
  pr: number;
  url: string;
  merged: boolean;
  files: string[];
} {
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

  const prUrl = gh(
    [
      "pr",
      "create",
      "--base",
      opts.base,
      "--head",
      branch,
      "--title",
      opts.message || `docs(spec): ${opts.slug}`,
      "--body",
      `Spec updates from planning \`${opts.slug}\`:\n\n- ${files.join("\n- ")}`,
    ],
    { cwd: root },
  );
  const pr = ghJson<{ number: number; url: string }>(["pr", "view", prUrl, "--json", "number,url"], { cwd: root });
  if (opts.merge) {
    gh(["pr", "merge", String(pr.number), "--merge", "--delete-branch"], { cwd: root });
  }
  return { pr: pr.number, url: pr.url, merged: Boolean(opts.merge), files };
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
  run({ args }: { args: Record<string, any> }) {
    print(
      landSpecUpdates({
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
