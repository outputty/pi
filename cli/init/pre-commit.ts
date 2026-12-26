#!/usr/bin/env node
/** Generates a repo-specific `.githooks/pre-commit` script from `.pi/setup.json` (or detected markers). */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { loadRepoSetup, type RepoSetup } from "../lib/setup.ts";
import { git } from "../lib/shell.ts";
import { detectRepoSetupTemplate } from "./detect.ts";

type GuardOpts = { strayGuard?: boolean; snapshotGuard?: boolean };
const PH = /\{(?:files|changedFiles|file)\}/;
const STRAY_GUARD =
  '# Stray backups or script-generated file copies.\nadded=$(git diff --cached --name-only --diff-filter=A) || { echo "pre-commit: could not list the added files"; exit 1; }\nrepo_files=""\nif [ -n "$added" ]; then repo_files=$(git ls-tree -r --name-only HEAD 2>/dev/null || true); fi\nfor file in $added; do\n  case "$file" in *.orig|*.rej|*.bak|*.swp|*~) echo "pre-commit: $file is a backup or merge leftover"; failed=1; continue ;; esac\n  name=${file##*/}\n  case "$name" in *.*) extension=${name##*.} ;; *) continue ;; esac\n  prefix=${extension%%[-_~]*}\n  [ "$prefix" = "$extension" ] && continue\n  if printf \'%s\\n\' "$repo_files" | grep -q "\\.$prefix$"; then echo "pre-commit: $file looks like a copy of a .$prefix file"; failed=1; fi\ndone\n';
const SNAPSHOT_GUARD =
  '# Snapshots must be staged alongside their owning test.\nfor snapshot in $(printf \'%s\\n\' "$staged" | grep -E \'__snapshots__/.*\\.snap$\'); do\n  test_file="$(dirname "$(dirname "$snapshot")")/$(basename "$snapshot" .snap)"; test_file=${test_file#./}\n  if ! printf \'%s\\n\' "$staged" | grep -qxF "$test_file"; then echo "pre-commit: $snapshot is staged without its test $test_file"; failed=1; fi\ndone\n';

function formatCheckCommand(checks?: Record<string, any>): string {
  const explicit = typeof checks?.formatCheck === "string" ? checks.formatCheck.trim() : "";
  if (explicit && PH.test(explicit)) return explicit;
  const fmt = Array.isArray(checks?.format) ? checks.format[0] : checks?.format;
  if (typeof fmt === "string") {
    if (/\bprettier\b/.test(fmt))
      return fmt.replace(/--write\b/, "--check") + (fmt.includes("--log-level") ? "" : " --log-level warn");
    if (/\b(?:ruff\s+format|rustfmt)\b/.test(fmt)) return `${fmt} --check`;
  }
  return explicit;
}

function renderStaged(cmd: string, exts: readonly string[] | undefined, label: string): string {
  if (!cmd) return "";
  if (!PH.test(cmd)) return `# ${label}.\n${cmd} || failed=1\n\n`;
  const xargs = cmd.replace(PH, "").replace(/\s+/g, " ").trim();
  const esc = (e: string) => e.replace(/^\./, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pat = exts?.length ? `\\.(${exts.map(esc).join("|")})$` : "";
  const runX = (v: string) => `printf '%s\\n' "$${v}" | tr '\\n' '\\0' | xargs -0 ${xargs} || failed=1`;
  return pat
    ? `# ${label}.\nmatched_files=$(printf '%s\\n' "$staged" | grep -E '${pat}')\nif [ -n "$matched_files" ]; then\n  ${runX("matched_files")}\nfi\n\n`
    : `# ${label}.\n${runX("staged")}\n\n`;
}

/**
 * Renders the `.githooks/pre-commit` shell script for `config`.
 *
 * @example
 * const script = renderPreCommitHook({ ecosystem: "typescript" });
 */
export function renderPreCommitHook(config: Partial<RepoSetup>, options: GuardOpts = {}): string {
  const prep = config?.env?.pathPrepend;
  const pathLine = prep?.length ? `PATH="${prep.join(":")}:$PATH"\nexport PATH\n` : "";
  const lintCmd = (Array.isArray(config?.checks?.lint) ? config.checks.lint[0] : config?.checks?.lint) || "";
  const snap = options.snapshotGuard ?? (config?.ecosystem === "typescript" || config?.ecosystem === "javascript");
  const head = `#!/bin/sh\n# Pre-commit hook generated for this ${config?.ecosystem || "repo"} repository. Edit .githooks/pre-commit directly.\n\n${pathLine}failed=0\n\n# Refuse commits when staged files cannot be listed.\nstaged=$(git diff --cached --name-only --diff-filter=ACMR) || { echo "pre-commit: could not list the staged files"; exit 1; }\n[ -z "$staged" ] && exit 0\n\n`;
  const body =
    renderStaged(formatCheckCommand(config?.checks), undefined, "Formatting check on staged files") +
    renderStaged(lintCmd, config?.lintExtensions, "Lint staged source files") +
    (options.strayGuard !== false ? STRAY_GUARD + "\n" : "") +
    (snap ? SNAPSHOT_GUARD + "\n" : "");
  return `${head}${body}exit $failed\n`;
}

/**
 * Generates the pre-commit hook script for `cwd` from `.pi/setup.json` or detected markers.
 *
 * @example
 * const script = generatePreCommitHook(process.cwd());
 */
export function generatePreCommitHook(cwd = process.cwd(), options: GuardOpts = {}): string {
  const root = resolve(cwd);
  const loaded = existsSync(join(root, ".pi", "setup.json")) ? loadRepoSetup(root) : null;
  return renderPreCommitHook(loaded?.source === "config" ? loaded : (detectRepoSetupTemplate(root) as any), options);
}

/**
 * Generates and optionally writes `.githooks/pre-commit` in `cwd`.
 *
 * @example
 * const res = orchestratePreCommit({ cwd: process.cwd(), write: false });
 */
export function orchestratePreCommit(opts: { cwd?: string; write?: boolean } = {}) {
  const root = resolve(opts.cwd || process.cwd());
  const script = generatePreCommitHook(root);
  if (!opts.write) return { written: false, script };
  const hookPath = join(root, ".githooks", "pre-commit");
  mkdirSync(dirname(hookPath), { recursive: true });
  writeFileSync(hookPath, script, "utf8");
  chmodSync(hookPath, 0o755);
  let cur = "";
  try {
    cur = git(["config", "--get", "core.hooksPath"], { cwd: root }).trim();
  } catch {}
  if (!cur && existsSync(join(root, ".git"))) git(["config", "core.hooksPath", ".githooks"], { cwd: root });
  return { written: true, hookPath, script };
}

export const command = {
  meta: { name: "pre-commit", description: "Generate .githooks/pre-commit from repo setup" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    write: { type: "boolean" as const, description: "Write .githooks/pre-commit and set core.hooksPath" },
  },
  run({ args }: { args: { cwd?: string; write?: boolean } }) {
    print(orchestratePreCommit({ cwd: args.cwd, write: Boolean(args.write) }));
  },
};

if (isMain(import.meta.url)) await runCli(command);
