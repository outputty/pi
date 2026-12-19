#!/usr/bin/env node
/**
 * Unwraps one ticket in a single command for a build coordinator: checks drift on Base, classifies stack/complexity,
 * claims the ticket, and creates or reuses its worktree off the main checkout.
 *
 * Usage: node unwrap.mjs <ticket> --base <branch> [--start <branch>] [--layer <k>] [--no-claim] [--no-worktree]
 *                        [--body-file <file>] [--classification-file <file>]
 *
 * Why it exists: running drift, classify, claim, git-common-dir lookup, and worktree creation separately costs 5-6
 * serial coordinator turns per ticket. Bundling them returns one compact JSON object and stops immediately on stale.
 */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { applyLabels, applySize, assertClassification, classifyIssue, recordClassification } from "./classify.mjs";
import { checkDrift } from "./drift.mjs";
import { detectCodingBar, discoverTestLayout, excludeWorktreePath, resolveNodeBin } from "./lib/env.mjs";
import { print, run } from "./lib/shell.mjs";

/**
 * Returns the worktree path for a ticket (or layer `layerNumber` of a stack) under `<repoRoot>/.worktrees/`.
 *
 * @example
 * worktreePathFor("/code/app", 42, false) // "/code/app/.worktrees/ticket-42"
 * worktreePathFor("/code/app", 42, true, 2) // "/code/app/.worktrees/ticket-42-L2"
 */
export function worktreePathFor(repoRoot, ticket, isStack, layerNumber = 1) {
  const suffix = isStack ? `-L${layerNumber}` : "";
  return join(repoRoot, ".worktrees", `ticket-${ticket}${suffix}`);
}

/** Creates the worktree from `origin/<startBranch>` unless it already exists, links `node_modules`, and returns its path. */
function ensureWorktree(worktreePath, startBranch, repoRoot) {
  if (!existsSync(worktreePath)) {
    mkdirSync(dirname(worktreePath), { recursive: true });
    run("git", ["fetch", "origin", startBranch]);
    run("git", ["worktree", "add", "--detach", worktreePath, "origin/" + startBranch]);
  }
  const rootModules = join(repoRoot, "node_modules");
  const worktreeModules = join(worktreePath, "node_modules");
  if (existsSync(rootModules) && !existsSync(worktreeModules)) {
    symlinkSync(rootModules, worktreeModules, "dir");
    excludeWorktreePath(worktreePath, "node_modules");
  }
  return worktreePath;
}

/** Loads a pre-baked classification JSON file for tests, applying size/label rules and recording it. */
function loadClassificationFile(filePath, ticket, labels, commonDir) {
  const answer = JSON.parse(readFileSync(filePath, "utf8"));
  assertClassification(answer);
  const result = applyLabels(applySize(answer, labels), labels);
  recordClassification(commonDir, ticket, result, new Date().toISOString());
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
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
  if (!ticket) throw new Error("usage: unwrap.mjs <ticket> --base <branch>");

  const commonDir = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  const repoRoot = dirname(commonDir);
  const issue = values["body-file"]
    ? { title: `Ticket ${ticket}`, body: readFileSync(values["body-file"], "utf8"), labels: [] }
    : JSON.parse(run("gh", ["issue", "view", ticket, "--json", "title,body,labels"]));

  const drift = checkDrift({ ticket, body: issue.body, base: values.base });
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
  const ticketsScript = join(repoRoot, ".agents", "skills", "tracker", "references", "tickets.mjs");
  if (!values["no-claim"] && existsSync(ticketsScript)) {
    run("node", [ticketsScript, "claim", String(ticket)]);
    claimed = true;
  }

  const layerNumber = values.layer ? Number(values.layer) : 1;
  const startBranch = values.start || drift.base;
  const worktree = values["no-worktree"]
    ? ""
    : ensureWorktree(worktreePathFor(repoRoot, ticket, classification.stack, layerNumber), startBranch, repoRoot);

  let ticketFile = "";
  let hasNodeModules = true;
  if (worktree) {
    mkdirSync(join(worktree, "tmp"), { recursive: true });
    ticketFile = join(worktree, "tmp", `ticket-${ticket}.md`);
    writeFileSync(ticketFile, `# #${ticket} ${issue.title}\n\n${issue.body ?? ""}\n`);
    hasNodeModules = existsSync(join(worktree, "node_modules", ".bin"));
  }

  const envRoot = worktree || repoRoot;
  const nodeBin = resolveNodeBin(envRoot);
  print({
    ticket: Number(ticket),
    title: issue.title,
    base: drift.base,
    stale: false,
    classification,
    claimed,
    worktree,
    ticketFile,
    hasNodeModules,
    ...(nodeBin ? { nodeBin } : {}),
    codingBar: detectCodingBar(envRoot),
    testLayout: discoverTestLayout(envRoot),
    ...(!hasNodeModules && existsSync(join(repoRoot, "pnpm-lock.yaml"))
      ? {
          nodeModulesHint: `${nodeBin ? `PATH="${nodeBin}:$PATH" ` : ""}corepack pnpm install --prefer-offline (drop --frozen-lockfile if ERR_PNPM_OUTDATED_LOCKFILE)`,
        }
      : {}),
    repoRoot,
  });
}
