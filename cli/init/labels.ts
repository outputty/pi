#!/usr/bin/env node
/** Bootstraps standard GitHub tracker labels for outputty via `@octokit/rest`. */
import { resolve } from "node:path";
import { createGithubPort, type GithubPort } from "../../extensions/github/client.ts";
import { isMain, print, runCli } from "../lib/cli.ts";

export const STANDARD_TRACKER_LABELS: ReadonlyArray<{ name: string; color: string }> = [
  { name: "ready", color: "0e8a16" },
  { name: "priority:high", color: "d93f0b" },
  { name: "priority:low", color: "c5def5" },
  { name: "needs-planning", color: "fbca04" },
  { name: "spike", color: "d4c5f9" },
  { name: "stack", color: "5319e7" },
  { name: "no-stack", color: "bfdadc" },
  { name: "high", color: "b60205" },
  { name: "parked", color: "d4c5f9" },
];

export type LabelResult = { name: string; color: string; status: "created" | "exists" | "planned" };

/**
 * Bootstraps standard GitHub tracker labels for the repository at `opts.cwd`.
 *
 * @example
 * const res = await orchestrateInitLabels({ cwd: process.cwd() });
 */
export async function orchestrateInitLabels(
  opts: { cwd?: string; dryRun?: boolean; githubPort?: GithubPort } = {},
): Promise<{ cwd: string; dryRun: boolean; labels: LabelResult[] }> {
  const root = resolve(opts.cwd ?? process.cwd());
  const dryRun = Boolean(opts.dryRun);
  if (dryRun) {
    return {
      cwd: root,
      dryRun: true,
      labels: STANDARD_TRACKER_LABELS.map((label) => ({ ...label, status: "planned" })),
    };
  }
  const port = opts.githubPort ?? createGithubPort();
  const { octokit, owner, repo } = await port.resolve(root);
  const labels: LabelResult[] = [];
  for (const label of STANDARD_TRACKER_LABELS) {
    try {
      await octokit.rest.issues.createLabel({ owner, repo, name: label.name, color: label.color });
      labels.push({ ...label, status: "created" });
    } catch (err) {
      if ((err as { status?: number }).status !== 422) throw err;
      labels.push({ ...label, status: "exists" });
    }
  }
  return { cwd: root, dryRun: false, labels };
}

export const command = {
  meta: { name: "labels", description: "Bootstrap standard outputty GitHub tracker labels" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    "dry-run": { type: "boolean" as const, description: "Preview labels without calling GitHub" },
  },
  async run({ args }: { args: { cwd?: string; "dry-run"?: boolean } }) {
    print(await orchestrateInitLabels({ cwd: args.cwd, dryRun: Boolean(args["dry-run"]) }));
  },
};

if (isMain(import.meta.url)) await runCli(command);
