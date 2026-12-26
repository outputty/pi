#!/usr/bin/env node
/** Validates all 6 required sections of tmp/report.md and posts it to a PR via gh pr comment. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { run } from "../lib/shell.ts";

export const REQUIRED_REPORT_SECTIONS = [
  "PR",
  "Criteria",
  "Review",
  "Delivered",
  "Inferences / follow-ups",
  "Skipped / unchecked",
] as const;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Returns any required report sections missing from `content`.
 *
 * @example
 * const missing = missingReportSections("- **PR**: #12\n");
 */
export function missingReportSections(content: string): string[] {
  const lines = content.split("\n").map((line) => line.trim());
  return REQUIRED_REPORT_SECTIONS.filter((section) => {
    const escaped = escapeRegex(section);
    const headingRe = new RegExp(`^#{1,4}\\s+${escaped}\\b`, "i");
    const labelRe = new RegExp(`^(?:[-*]\\s*)?(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*:`, "i");
    return !lines.some((line) => headingRe.test(line) || labelRe.test(line));
  });
}

/**
 * Validates that `content` includes all 6 required report sections.
 *
 * @example
 * validateReport(readFileSync("tmp/report.md", "utf8"));
 */
export function validateReport(content: string): void {
  const missing = missingReportSections(content);
  if (missing.length) {
    throw new Error(`report lacks required sections: ${missing.join(", ")}`);
  }
}

/**
 * Validates `file` and posts it as a comment on `pr` using `gh pr comment`.
 *
 * @example
 * postReport({ cwd: process.cwd(), pr: 127, file: "tmp/report.md" });
 */
export function postReport(opts: { cwd: string; pr: number; file?: string }): {
  pr: number;
  file: string;
  posted: boolean;
} {
  if (!Number.isInteger(opts.pr) || opts.pr <= 0) {
    throw new Error("post-report requires a positive --pr number");
  }
  const root = resolve(opts.cwd);
  const filePath = resolve(root, opts.file || "tmp/report.md");
  const content = readFileSync(filePath, "utf8");
  validateReport(content);
  run("gh", ["pr", "comment", String(opts.pr), "--body-file", filePath], { cwd: root });
  return { pr: opts.pr, file: filePath, posted: true };
}

export const command = {
  meta: {
    name: "post-report",
    description: "Validate all 6 required sections of tmp/report.md and post via gh pr comment",
  },
  args: {
    cwd: { type: "string" as const, description: "Worktree directory" },
    pr: { type: "string" as const, required: true, description: "Pull request number" },
    file: { type: "string" as const, description: "Report markdown file path (default: tmp/report.md)" },
  },
  run({ args }: { args: Record<string, any> }) {
    print(
      postReport({
        cwd: resolve(args.cwd || process.cwd()),
        pr: Number(args.pr),
        file: args.file,
      }),
    );
  },
};

if (isMain(import.meta.url)) await runCli(command);
