#!/usr/bin/env node
/** Archives a plan scratch file to <commonRoot>/plans/filed/<slug>.md, cleans tmp/, and optionally comments on tickets. */
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { globSync } from "tinyglobby";
import { isMain, print, runCli } from "../lib/cli.ts";
import { commonDir, gh } from "../lib/shell.ts";

/** Archives `plans/<slug>.md` to `plans/filed/<slug>.md`, cleans tmp drafts, and optionally comments on tickets. */
export function archivePlan(opts: {
  cwd: string;
  slug: string;
  tickets: number[];
  comment?: boolean;
  cleanTmp?: boolean;
}): { filedPath: string; removedPlan: boolean; removedTmp: string[]; commented: number[] } {
  const root = resolve(opts.cwd);
  if (!opts.slug.trim()) throw new Error("--slug <slug> is required");
  if (opts.tickets.length === 0) throw new Error("at least one --ticket <n> is required");

  const commonRoot = dirname(commonDir({ cwd: root }));
  const candidates = [join(root, "plans", `${opts.slug}.md`), join(commonRoot, "plans", `${opts.slug}.md`)];
  const srcPath = candidates.find((p) => existsSync(p));
  if (!srcPath) throw new Error(`plan file not found: ${candidates[0]}`);

  const filedDir = join(commonRoot, "plans", "filed");
  mkdirSync(filedDir, { recursive: true });
  const filedPath = join(filedDir, `${opts.slug}.md`);
  const header = `Tickets: ${opts.tickets.map((n) => `#${n}`).join(" ")}\n\n`;
  const body = readFileSync(srcPath, "utf8").replace(/^Tickets:[^\n]*\n+/, "");
  writeFileSync(filedPath, header + body);

  let removedPlan = false;
  for (const p of new Set(candidates)) {
    if (existsSync(p) && p !== filedPath) {
      unlinkSync(p);
      removedPlan = true;
    }
  }

  const removedTmp: string[] = [];
  if (opts.cleanTmp !== false) {
    const tmpDir = join(root, "tmp");
    if (existsSync(tmpDir)) {
      for (const f of globSync(["ticket-*.*", "issue.{md,json}", "ops.{md,json}"], {
        cwd: tmpDir,
        onlyFiles: true,
        expandDirectories: false,
      })) {
        rmSync(join(tmpDir, f), { force: true });
        removedTmp.push(f);
      }
    }
  }

  const commented: number[] = [];
  if (opts.comment) {
    for (const n of opts.tickets) {
      gh(["issue", "comment", String(n), "--body-file", filedPath], { cwd: root });
      commented.push(n);
    }
  }
  return { filedPath, removedPlan, removedTmp, commented };
}

export const command = {
  meta: { name: "archive", description: "Archive a plan file and clean tmp drafts" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    slug: { type: "string" as const, required: true, description: "Plan slug" },
    tickets: { type: "string" as const, description: "Comma-separated ticket numbers" },
    ticket: { type: "string" as const, multiple: true, description: "Ticket number (repeatable)" },
    comment: { type: "boolean" as const, description: "Comment filed plan on tickets" },
    "no-clean": { type: "boolean" as const, description: "Skip cleaning tmp draft files" },
  },
  run({ args }: { args: Record<string, any> }) {
    const tickets = [
      ...((args.ticket as string[] | undefined) ?? []),
      ...(args.tickets ? String(args.tickets).split(",") : []),
    ]
      .map((s) => Number(s.trim().replace(/^#/, "")))
      .filter((n) => Number.isInteger(n) && n > 0);
    print(
      archivePlan({
        cwd: args.cwd || process.cwd(),
        slug: String(args.slug ?? ""),
        tickets,
        comment: Boolean(args.comment),
        cleanTmp: !(Boolean(args["no-clean"]) || args.clean === false),
      }),
    );
  },
};

if (isMain(import.meta.url)) await runCli(command);
