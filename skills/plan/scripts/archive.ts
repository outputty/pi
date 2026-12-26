#!/usr/bin/env node
/** Archives a plan scratch file to <commonRoot>/plans/filed/<slug>.md, cleans tmp/, and optionally comments on tickets. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { commonDir } from "../../lib/shell.ts";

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
      for (const f of readdirSync(tmpDir)) {
        if (/^(ticket-.*|issue|ops)\.(md|json)$/.test(f)) {
          rmSync(join(tmpDir, f), { force: true });
          removedTmp.push(f);
        }
      }
    }
  }

  const commented: number[] = [];
  return { filedPath, removedPlan, removedTmp, commented };
}

export async function commentArchivedPlan(cwd: string, filedPath: string, tickets: number[]): Promise<number[]> {
  const ghCtx = await createGithubPort().resolve(cwd);
  const body = readFileSync(filedPath, "utf8");
  for (const n of tickets) {
    await ghCtx.octokit.rest.issues.createComment({ owner: ghCtx.owner, repo: ghCtx.repo, issue_number: n, body });
  }
  return tickets;
}

if (isMain(import.meta.url)) {
  const { values } = cli("cwd slug tickets", "comment no-clean", "ticket");
  if (values.help) {
    console.log(
      "Usage: archive.ts --slug <slug> --ticket <n>... [--tickets 1,2] [--comment] [--no-clean] [--cwd <dir>]",
    );
    process.exit(0);
  }
  const tickets = [
    ...((values.ticket as string[] | undefined) ?? []),
    ...(values.tickets ? String(values.tickets).split(",") : []),
  ]
    .map((s) => Number(s.trim().replace(/^#/, "")))
    .filter((n) => Number.isInteger(n) && n > 0);
  const cwd = values.cwd || process.cwd();
  const res = archivePlan({
    cwd,
    slug: values.slug ?? "",
    tickets,
    comment: Boolean(values.comment),
    cleanTmp: !values["no-clean"],
  });
  if (values.comment) {
    res.commented = await commentArchivedPlan(cwd, res.filedPath, tickets);
  }
  print(res);
}
