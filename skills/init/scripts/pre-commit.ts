#!/usr/bin/env node
/**
 * Generates an individual, repo-specific `.githooks/pre-commit` script from `.pi/setup.json` (or detected repo
 * markers) so each repository owns only its own language checks.
 *
 * Usage: node pre-commit.ts [--cwd <dir>] [--write]
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadRepoSetup, type RepoSetup } from "../../build/scripts/lib/setup.ts";
import { isMain } from "../../build/scripts/lib/shell.ts";

function formatCheckCommand(checks?: Record<string, any>): string {
  const explicit = typeof checks?.formatCheck === "string" ? checks.formatCheck.trim() : "";
  if (explicit && /\{(?:files|changedFiles|file)\}/.test(explicit)) return explicit;
  const formatCmd = Array.isArray(checks?.format) ? checks.format[0] : checks?.format;
  if (formatCmd && typeof formatCmd === "string") {
    if (/\bprettier\b/.test(formatCmd)) {
      return formatCmd.replace(/--write\b/, "--check") + (formatCmd.includes("--log-level") ? "" : " --log-level warn");
    }
    if (/\bruff\s+format\b/.test(formatCmd) || /\brustfmt\b/.test(formatCmd)) return `${formatCmd} --check`;
  }
  return explicit;
}

function extensionRegex(extensions?: readonly string[]): string {
  if (!extensions || extensions.length === 0) return "";
  const stripped = extensions.map((ext) => ext.replace(/^\./, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return `\\.(${stripped.join("|")})$`;
}

function renderStagedFilterCommand(
  command: string,
  stagedVar: string,
  extPattern: string,
  commentLabel: string,
): string[] {
  if (!command) return [];
  const hasFilesPlaceholder = /\{(?:files|changedFiles|file)\}/.test(command);
  if (!hasFilesPlaceholder) return [`# ${commentLabel}.`, `${command} || failed=1`, ""];

  const [prefix, suffix = ""] = command.split(/\{(?:files|changedFiles|file)\}/);
  const xargsCmd = [prefix.trim(), suffix.trim()].filter(Boolean).join(" ");
  if (extPattern) {
    return [
      `# ${commentLabel}.`,
      `matched_files=$(printf '%s\\n' "$${stagedVar}" | grep -E '${extPattern}')`,
      'if [ -n "$matched_files" ]; then',
      `  printf '%s\\n' "$matched_files" | tr '\\n' '\\0' | xargs -0 ${xargsCmd} || failed=1`,
      "fi",
      "",
    ];
  }
  return [
    `# ${commentLabel}.`,
    `printf '%s\\n' "$${stagedVar}" | tr '\\n' '\\0' | xargs -0 ${xargsCmd} || failed=1`,
    "",
  ];
}

/** Renders a tailored POSIX `sh` pre-commit hook for one repository's `.pi/setup.json` configuration. */
export function renderPreCommitHook(
  config: Partial<RepoSetup>,
  options: { strayGuard?: boolean; snapshotGuard?: boolean } = {},
): string {
  const strayGuard = options.strayGuard !== false;
  const snapshotGuard =
    options.snapshotGuard ?? (config?.ecosystem === "typescript" || config?.ecosystem === "javascript");

  const lines = [
    "#!/bin/sh",
    `# Pre-commit hook generated for this ${config?.ecosystem || "repo"} repository. Edit .githooks/pre-commit directly.`,
    "",
  ];

  const pathPrepend = config?.env?.pathPrepend ?? [];
  if (pathPrepend.length > 0) {
    lines.push(`PATH="${pathPrepend.join(":")}:$PATH"`);
    lines.push("export PATH");
  }

  lines.push(
    "failed=0",
    "",
    "# Refuse commits when staged files cannot be listed.",
    'staged=$(git diff --cached --name-only --diff-filter=ACMR) || { echo "pre-commit: could not list the staged files"; exit 1; }',
    '[ -z "$staged" ] && exit 0',
    "",
  );

  lines.push(
    ...renderStagedFilterCommand(formatCheckCommand(config?.checks), "staged", "", "Formatting check on staged files"),
  );

  const lintCmd = Array.isArray(config?.checks?.lint) ? config.checks.lint[0] : config?.checks?.lint;
  lines.push(
    ...renderStagedFilterCommand(
      lintCmd || "",
      "staged",
      extensionRegex(config?.lintExtensions),
      "Lint staged source files",
    ),
  );

  if (strayGuard) {
    lines.push(
      "# Stray backups or script-generated file copies.",
      'added=$(git diff --cached --name-only --diff-filter=A) || { echo "pre-commit: could not list the added files"; exit 1; }',
      'repo_files=""',
      'if [ -n "$added" ]; then repo_files=$(git ls-tree -r --name-only HEAD 2>/dev/null || true); fi',
      "for file in $added; do",
      '  case "$file" in',
      "    *.orig|*.rej|*.bak|*.swp|*~)",
      '      echo "pre-commit: $file is a backup or merge leftover"; failed=1; continue ;;',
      "  esac",
      "  name=${file##*/}",
      '  case "$name" in *.*) extension=${name##*.} ;; *) continue ;; esac',
      "  prefix=${extension%%[-_~]*}",
      '  [ "$prefix" = "$extension" ] && continue',
      '  if printf \'%s\\n\' "$repo_files" | grep -q "\\.$prefix$"; then',
      '    echo "pre-commit: $file looks like a copy of a .$prefix file"; failed=1',
      "  fi",
      "done",
      "",
    );
  }

  if (snapshotGuard) {
    lines.push(
      "# Snapshots must be staged alongside their owning test.",
      "for snapshot in $(printf '%s\\n' \"$staged\" | grep -E '__snapshots__/.*\\.snap$'); do",
      '  test_file="$(dirname "$(dirname "$snapshot")")/$(basename "$snapshot" .snap)"',
      "  test_file=${test_file#./}",
      '  if ! printf \'%s\\n\' "$staged" | grep -qxF "$test_file"; then',
      '    echo "pre-commit: $snapshot is staged without its test $test_file"; failed=1',
      "  fi",
      "done",
      "",
    );
  }

  lines.push("exit $failed", "");
  return lines.join("\n");
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    allowPositionals: true,
    options: { cwd: { type: "string" }, write: { type: "boolean" } },
  });
  const root = resolve(values.cwd || process.cwd());
  const script = renderPreCommitHook(loadRepoSetup(root));
  if (!values.write) {
    process.stdout.write(script);
  } else {
    const hookPath = join(root, ".githooks", "pre-commit");
    mkdirSync(dirname(hookPath), { recursive: true });
    writeFileSync(hookPath, script, "utf8");
    chmodSync(hookPath, 0o755);
    let currentHooksPath = "";
    try {
      currentHooksPath = execFileSync("git", ["config", "--get", "core.hooksPath"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
    } catch {
      currentHooksPath = "";
    }
    if (!currentHooksPath && existsSync(join(root, ".git"))) {
      execFileSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: root });
    }
    process.stdout.write(`${hookPath}\n`);
  }
}
