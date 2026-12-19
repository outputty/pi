#!/usr/bin/env node
/**
 * Unwraps one ticket in a single command for a build coordinator.
 *
 * Usage: node unwrap.ts <ticket> --base <branch> [--start <branch>] [--layer <k>] [--no-claim] [--no-worktree]
 */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  applyLabels,
  applySize,
  assertClassification,
  classifyIssue,
  recordClassification,
  type IssueInput,
} from "./classify.ts";
import { checkDrift } from "./drift.ts";
import { detectCodingBar, discoverTestLayout, excludeWorktreePath, resolveNodeBin } from "./lib/env.ts";
import { loadRepoSetup } from "./lib/setup.ts";
import { ghJson, git, isMain, print, run } from "./lib/shell.ts";

/** Returns the worktree path for a ticket (or layer `layerNumber` of a stack) under `<repoRoot>/.worktrees/`. */
export function worktreePathFor(repoRoot: string, ticket: number | string, isStack: boolean, layerNumber = 1): string {
  const suffix = isStack ? `-L${layerNumber}` : "";
  return join(repoRoot, ".worktrees", `ticket-${ticket}${suffix}`);
}

function ensureWorktree(
  worktreePath: string,
  startBranch: string,
  repoRoot: string,
  linkEntries: readonly string[] = ["node_modules"],
): string {
  if (!existsSync(worktreePath)) {
    mkdirSync(dirname(worktreePath), { recursive: true });
    run("git", ["fetch", "origin", startBranch]);
    run("git", ["worktree", "add", "--detach", worktreePath, "origin/" + startBranch]);
  }
  for (const entry of linkEntries) {
    const source = join(repoRoot, entry);
    const target = join(worktreePath, entry);
    if (existsSync(source) && !existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(source, target, "dir");
      excludeWorktreePath(worktreePath, entry);
    }
  }
  return worktreePath;
}

function loadClassificationFile(
  filePath: string,
  ticket: number | string,
  labels: ReadonlyArray<{ name: string }>,
  commonDir: string,
) {
  const answer = JSON.parse(readFileSync(filePath, "utf8"));
  assertClassification(answer);
  const result = applyLabels(applySize(answer, labels), labels);
  recordClassification(commonDir, ticket, result, new Date().toISOString());
  return result;
}

if (isMain(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: "string" },
      start: { type: "string" },
      layer: { type: "string" },
      "no-claim": { type: "boolean" },
      "no-worktree": { type: "boolean" },
      "body-file": { type: "string" },
      "classification-file": { type: "string" },
    },
  });
  const [ticket] = positionals;
  if (!ticket) throw new Error("usage: unwrap.ts <ticket> --base <branch>");

  const commonDir = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const repoRoot = dirname(commonDir);
  const issue: IssueInput & { comments?: Array<{ body?: string }> } = values["body-file"]
    ? { title: `Ticket ${ticket}`, body: readFileSync(values["body-file"], "utf8"), labels: [] }
    : ghJson<IssueInput & { comments?: Array<{ body?: string }> }>([
        "issue",
        "view",
        ticket,
        "--json",
        "title,body,labels,comments",
      ]);

  const drift = checkDrift({ ticket, body: issue.body ?? "", base: values.base });
  if (drift.stale) {
    print({
      ticket: Number(ticket),
      title: issue.title,
      base: drift.base,
      stale: true,
      drafted: drift.drafted,
      paths: drift.paths,
      reasons: drift.reasons,
      repoRoot,
    });
    process.exit(0);
  }

  const classification = values["classification-file"]
    ? loadClassificationFile(values["classification-file"], ticket, issue.labels ?? [], commonDir)
    : classifyIssue({ ticket, issue, commonDir });

  let claimed = false;
  const ticketsTs = join(repoRoot, ".agents", "skills", "tracker", "references", "tickets.ts");
  const ticketsMjs = join(repoRoot, ".agents", "skills", "tracker", "references", "tickets.ts");
  const ticketsScript = existsSync(ticketsTs) ? ticketsTs : ticketsMjs;
  if (!values["no-claim"] && existsSync(ticketsScript)) {
    run("node", [ticketsScript, "claim", String(ticket)]);
    claimed = true;
  }

  const rootConfig = loadRepoSetup(repoRoot);
  const layerNumber = values.layer ? Number(values.layer) : 1;
  const startBranch = values.start || drift.base;
  const worktree = values["no-worktree"]
    ? ""
    : ensureWorktree(
        worktreePathFor(repoRoot, ticket, classification.stack, layerNumber),
        startBranch,
        repoRoot,
        rootConfig.worktree.link,
      );

  const envRoot = worktree || repoRoot;
  const config = loadRepoSetup(envRoot);
  let ticketFile = "";
  if (worktree) {
    mkdirSync(join(worktree, "tmp"), { recursive: true });
    ticketFile = join(worktree, "tmp", `ticket-${ticket}.md`);
    const commentLines = (issue.comments ?? [])
      .map((c) => (c?.body ?? "").trim())
      .filter(Boolean)
      .map((body, idx) => `### Comment ${idx + 1}\n\n${body}`);
    const commentsSection = commentLines.length > 0 ? `\n\n## Ticket Comments\n\n${commentLines.join("\n\n")}\n` : "";
    writeFileSync(ticketFile, `# #${ticket} ${issue.title}\n\n${issue.body ?? ""}${commentsSection}\n`);
  }

  const missingLinks = config.worktree.link.filter((entry) => !existsSync(join(envRoot, entry)));
  const nodeBin = config.env.node === false ? null : resolveNodeBin(envRoot);
  const runtimeBin = config.env.pathPrepend.map((dir) => join(envRoot, dir)).find((dir) => existsSync(dir)) ?? nodeBin;
  const bootstrapHint =
    missingLinks.length > 0 && config.checks.bootstrapHint
      ? `${nodeBin ? `PATH="${nodeBin}:$PATH" ` : ""}${config.checks.bootstrapHint}`
      : undefined;

  print({
    ticket: Number(ticket),
    title: issue.title,
    base: drift.base,
    stale: false,
    classification,
    claimed,
    worktree,
    ticketFile,
    ecosystem: config.ecosystem,
    configSource: config.source,
    ...(runtimeBin ? { runtimeBin } : {}),
    ...(nodeBin ? { nodeBin } : {}),
    codingBar: detectCodingBar(envRoot, config),
    codingSkills: config.skills.coding,
    testLayout: discoverTestLayout(envRoot, config),
    checks: config.checks,
    ...(bootstrapHint ? { bootstrapHint } : {}),
    repoRoot,
  });
}
