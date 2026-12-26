#!/usr/bin/env node
/** Commits `docs/research/<slug>.md`, pushes the branch, and opens a GitHub PR via `@octokit/rest`. */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createGithubPort, type GithubPort } from "../../extensions/github/client.ts";
import { runGithubPrStack } from "../../extensions/github/pr-stack.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { git } from "../lib/shell.ts";

type GitRunner = (args: readonly string[], opts?: { cwd?: string }) => string;

function resolvePrBody(root: string, slug: string, body?: string, bodyFile?: string): string {
  if (bodyFile) return readFileSync(resolve(root, bodyFile), "utf8");
  if (body) return body;
  return `Research document: \`docs/research/${slug}.md\`\n`;
}

/**
 * Commits `docs/research/<slug>.md`, pushes the branch, and opens a PR against `base`.
 *
 * @example
 * await orchestrateResearchPublish({ slug: "my-topic", title: "docs(research): my-topic" });
 */
export async function orchestrateResearchPublish(opts: {
  slug: string;
  title?: string;
  base?: string;
  body?: string;
  bodyFile?: string;
  cwd?: string;
  gitFn?: GitRunner;
  githubPort?: GithubPort;
}) {
  const root = resolve(opts.cwd ?? process.cwd());
  const base = opts.base ?? "main";
  const docRel = `docs/research/${opts.slug}.md`;
  if (!existsSync(join(root, docRel))) {
    throw new Error(`Research document not found: ${docRel}`);
  }
  const title = opts.title ?? `docs(research): ${opts.slug}`;
  const runGit = opts.gitFn ?? ((args, o) => git(args, o));

  let branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root }).trim();
  if (branch === base || branch === "HEAD") {
    branch = `research/${opts.slug}`;
    runGit(["switch", "-c", branch], { cwd: root });
  }

  runGit(["add", docRel], { cwd: root });
  const pending = runGit(["status", "--porcelain", "--", docRel], { cwd: root }).trim();
  if (pending) runGit(["commit", "-m", title], { cwd: root });
  runGit(["push", "-u", "origin", branch], { cwd: root });

  const ghCtx = await (opts.githubPort ?? createGithubPort()).resolve(root);
  const pr = await runGithubPrStack(ghCtx, {
    action: "publish",
    base,
    branch,
    title,
    body: resolvePrBody(root, opts.slug, opts.body, opts.bodyFile),
  });
  return { slug: opts.slug, docPath: docRel, branch, base, title, pr };
}

export const command = {
  meta: { name: "publish", description: "Commit docs/research/<slug>.md, push, and open a PR" },
  args: {
    slug: { type: "string" as const, required: true, description: "Research document slug (docs/research/<slug>.md)" },
    title: { type: "string" as const, description: "Commit and PR title (default: docs(research): <slug>)" },
    base: { type: "string" as const, default: "main", description: "Base branch for the PR" },
    body: { type: "string" as const, description: "PR body text" },
    "body-file": { type: "string" as const, description: "Path to PR body markdown file" },
    cwd: { type: "string" as const, description: "Repository directory" },
  },
  async run({ args }: { args: Record<string, any> }) {
    print(
      await orchestrateResearchPublish({
        slug: String(args.slug),
        title: args.title,
        base: args.base,
        body: args.body,
        bodyFile: args["body-file"],
        cwd: args.cwd,
      }),
    );
  },
};

if (isMain(import.meta.url)) await runCli(command);
