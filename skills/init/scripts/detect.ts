#!/usr/bin/env node
/**
 * Inspects a repository and proposes `.pi/setup.json`, `.gitignore` hygiene, pre-commit hook state, and detected
 * coding-bar and language skill candidates for `/skill:init`.
 *
 * Usage: node detect.ts [--cwd <dir>]
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { detectCodingBar, discoverTestLayout } from "../../build/scripts/lib/env.ts";
import { detectRepoSetupTemplate, loadRepoSetup } from "../../build/scripts/lib/setup.ts";
import { isMain, print } from "../../build/scripts/lib/shell.ts";
import { collectConfiguredModels } from "./check.ts";

const REQUIRED_GITIGNORE = ["plans/", ".worktrees/", "tmp/", ".pi/setup.local.json"] as const;

export function inspectGitignore(root: string) {
  const path = join(root, ".gitignore");
  if (!existsSync(path)) {
    return { exists: false, missingIgnore: [...REQUIRED_GITIGNORE], unwantedIgnores: [] as string[] };
  }
  const lines = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const hasIgnore = (entry: string) => {
    const bare = entry.replace(/\/$/, "");
    return lines.some((line) => line === entry || line === bare || line === `/${entry}` || line === `/${bare}`);
  };
  const missingIgnore = REQUIRED_GITIGNORE.filter((entry) => !hasIgnore(entry));
  const unwantedIgnores = lines.filter((line) => /^(?:\/?\.pi\/?|\/?\.pi\/setup\.json|\/?\.pi\/skills\/?)$/.test(line));
  return { exists: true, missingIgnore, unwantedIgnores };
}

export function inspectRepoSetup(rootDir = process.cwd()) {
  const root = resolve(rootDir);
  const current = loadRepoSetup(root);
  const suggestedSetup = detectRepoSetupTemplate(root);
  return {
    cwd: root,
    hasConfig: existsSync(join(root, ".pi", "setup.json")),
    hasSetupLocal: existsSync(join(root, ".pi", "setup.local.json")),
    hasPreCommitHook: existsSync(join(root, ".githooks", "pre-commit")),
    ecosystem: current.ecosystem,
    configuredModels: collectConfiguredModels(current),
    agents: current.agents,
    limits: current.limits,
    lsp: current.lsp ?? false,
    codingBar: detectCodingBar(root, current),
    codingSkills: current.skills.coding,
    hasReviewSkill: existsSync(join(root, ".pi", "skills", "review", "SKILL.md")),
    gitignore: inspectGitignore(root),
    testLayout: discoverTestLayout(root, current),
    suggestedSetup,
  };
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    allowPositionals: true,
    options: { cwd: { type: "string" } },
  });
  print(inspectRepoSetup(values.cwd || process.cwd()));
}
