#!/usr/bin/env node
/** Scaffolds repo templates, gitignore hygiene, `.pi/package.json`, and review `hunks.ts` for `/skill:init`. */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { readJsonOptional } from "../lib/fs.ts";
import { git } from "../lib/shell.ts";

const PKG_ROOT = resolve(import.meta.dirname, "../..");
const GITIGNORE_ENTRIES = ["plans/", ".worktrees/", "tmp/", ".pi/setup.local.json"] as const;
const TEMPLATE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["templates/ISSUE_TEMPLATE/task.md", ".github/ISSUE_TEMPLATE/task.md"],
  ["templates/PULL_REQUEST_TEMPLATE.md", ".github/PULL_REQUEST_TEMPLATE.md"],
];

export type FileSyncStatus = "created" | "unchanged" | "differs" | "missing";

export type TemplateSyncResult = {
  target: string;
  status: FileSyncStatus;
  diff?: string;
};

function readUnifiedDiff(targetPath: string, sourcePath: string): string {
  try {
    git(["diff", "--no-index", "--", targetPath, sourcePath]);
    return "";
  } catch (err) {
    const out = (err as { stdout?: string }).stdout ?? "";
    return out.trim();
  }
}

function syncTemplateFile(
  root: string,
  sourceRel: string,
  targetRel: string,
  write: boolean,
  executable = false,
): TemplateSyncResult {
  const sourcePath = join(PKG_ROOT, sourceRel);
  const targetPath = join(root, targetRel);
  if (!existsSync(targetPath)) {
    if (!write) return { target: targetRel, status: "missing" };
    mkdirSync(dirname(targetPath), { recursive: true });
    copyFileSync(sourcePath, targetPath);
    if (executable) chmodSync(targetPath, 0o755);
    return { target: targetRel, status: "created" };
  }
  if (readFileSync(targetPath, "utf8") === readFileSync(sourcePath, "utf8")) {
    if (write && executable) chmodSync(targetPath, 0o755);
    return { target: targetRel, status: "unchanged" };
  }
  return { target: targetRel, status: "differs", diff: readUnifiedDiff(targetPath, sourcePath) };
}

function syncGitignore(root: string, write: boolean): { status: "unchanged" | "updated" | "missing"; added: string[] } {
  const giPath = join(root, ".gitignore");
  const existing = existsSync(giPath) ? readFileSync(giPath, "utf8") : "";
  const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = GITIGNORE_ENTRIES.filter((entry) => !lines.has(entry));
  if (!missing.length) return { status: "unchanged", added: [] };
  if (!write) return { status: "missing", added: [...missing] };
  const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
  writeFileSync(giPath, `${existing}${prefix}${missing.join("\n")}\n`, "utf8");
  return { status: "updated", added: [...missing] };
}

function syncPlansKeep(root: string, write: boolean): FileSyncStatus {
  const keepPath = join(root, "plans", ".gitkeep");
  if (existsSync(keepPath)) return "unchanged";
  if (!write) return "missing";
  mkdirSync(dirname(keepPath), { recursive: true });
  writeFileSync(keepPath, "", "utf8");
  return "created";
}

function syncPiPackageJson(root: string, write: boolean): FileSyncStatus | "not-needed" {
  const rootPkg = readJsonOptional(join(root, "package.json"));
  if (rootPkg?.type !== "commonjs") return "not-needed";
  const piPkgPath = join(root, ".pi", "package.json");
  if (existsSync(piPkgPath)) return "unchanged";
  if (!write) return "missing";
  mkdirSync(dirname(piPkgPath), { recursive: true });
  writeFileSync(piPkgPath, `${JSON.stringify({ type: "module" }, null, 2)}\n`, "utf8");
  return "created";
}

/**
 * Scaffolds outputty templates, `.gitignore` entries, `plans/.gitkeep`, `.pi/package.json`, and optional review `hunks.ts`.
 *
 * @example
 * const result = orchestrateInitScaffold({ cwd: process.cwd(), write: true, review: true });
 */
export function orchestrateInitScaffold(opts: { cwd?: string; write?: boolean; review?: boolean } = {}) {
  const root = resolve(opts.cwd ?? process.cwd());
  const write = Boolean(opts.write);
  const templates = TEMPLATE_PAIRS.map(([src, dst]) => syncTemplateFile(root, src, dst, write));
  const gitignore = syncGitignore(root, write);
  const plansGitkeep = syncPlansKeep(root, write);
  const piPackageJson = syncPiPackageJson(root, write);
  const reviewHunks = opts.review
    ? syncTemplateFile(root, "skills/init/references/hunks.ts", ".pi/skills/review/scripts/hunks.ts", write, true)
    : undefined;
  return {
    cwd: root,
    written: write,
    templates,
    gitignore,
    plansGitkeep,
    piPackageJson,
    ...(reviewHunks ? { reviewHunks } : {}),
  };
}

export const command = {
  meta: { name: "scaffold", description: "Copy/diff repo templates, gitignore hygiene, and review helper script" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    write: { type: "boolean" as const, description: "Write missing scaffold files and gitignore entries" },
    review: { type: "boolean" as const, description: "Also install executable .pi/skills/review/scripts/hunks.ts" },
  },
  run({ args }: { args: { cwd?: string; write?: boolean; review?: boolean } }) {
    print(orchestrateInitScaffold({ cwd: args.cwd, write: Boolean(args.write), review: Boolean(args.review) }));
  },
};

if (isMain(import.meta.url)) await runCli(command);
