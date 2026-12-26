#!/usr/bin/env node
/** Emits a single JSON context snapshot for plan Step 1-2: roots, spec paths, filed plans, and others. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { globSync } from "tinyglobby";
import { isMain, print, runCli } from "../lib/cli.ts";
import { commonDir, ghJson, git } from "../lib/shell.ts";
import { listOpenTickets, listOtherPlans } from "./others.ts";

/** Finds filed plan markdown files referencing `#<ticket>`. */
export function findFiledPlansForTicket(filedDir: string, ticket: number): string[] {
  if (!existsSync(filedDir)) return [];
  const re = new RegExp(`^Tickets:.*#${ticket}\\b`, "m");
  return globSync("*.md", { cwd: filedDir, onlyFiles: true, expandDirectories: false })
    .sort()
    .map((f) => join(filedDir, f))
    .filter((p) => re.test(readFileSync(p, "utf8")));
}

/** Collects planning context for `opts.cwd`, optional `ownSlug`, and optional `ticket`. */
export function collectPlanContext(opts: { cwd: string; ownSlug?: string; ticket?: number }) {
  const root = resolve(opts.cwd);
  const commonRoot = dirname(commonDir({ cwd: root }));
  const plansDir = join(commonRoot, "plans");
  const filedDir = join(plansDir, "filed");
  const pkgRoot = resolve(import.meta.dirname, "../..");
  const systemCodePath = join(pkgRoot, "system/code.md");
  const specs = ["prd.md", "trd.md", "glossary.md", "code.md", "AGENTS.md"]
    .map((f) => join(root, f))
    .filter((p) => existsSync(p));
  const branch = git(["branch", "--show-current"], { cwd: root });
  const headSha = git(["rev-parse", "--short", "HEAD"], { cwd: root });
  let issue: unknown = null;
  if (opts.ticket) {
    issue = ghJson(["issue", "view", String(opts.ticket), "--json", "number,title,state,labels,body,comments"], {
      cwd: root,
    });
  }
  return {
    cwd: root,
    commonRoot,
    plansDir,
    filedDir,
    systemCodePath: existsSync(systemCodePath) ? systemCodePath : null,
    specs,
    branch,
    headSha,
    ...(opts.ticket ? { filedForTicket: findFiledPlansForTicket(filedDir, opts.ticket), issue } : {}),
    otherPlans: listOtherPlans(plansDir, opts.ownSlug || ""),
    openTickets: listOpenTickets(),
  };
}

export const command = {
  meta: { name: "context", description: "Emit JSON context snapshot for planning" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    slug: { type: "string" as const, description: "Current plan slug" },
    ticket: { type: "string" as const, description: "Ticket number" },
  },
  run({ args }: { args: Record<string, any> }) {
    print(
      collectPlanContext({
        cwd: args.cwd || process.cwd(),
        ownSlug: args.slug,
        ticket: args.ticket ? Number(args.ticket) : undefined,
      }),
    );
  },
};

if (isMain(import.meta.url)) await runCli(command);
