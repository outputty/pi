#!/usr/bin/env node
/** Emits a single JSON context snapshot for plan Step 1-2: roots, spec paths, filed plans, and others. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { runGithubTicket } from "../../../extensions/github/tickets.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { commonDir, git } from "../../lib/shell.ts";
import { listOpenTickets, listOtherPlans } from "./others.ts";

export function findFiledPlansForTicket(filedDir: string, ticket: number): string[] {
  if (!existsSync(filedDir)) return [];
  const re = new RegExp(`^Tickets:.*#${ticket}\\b`, "m");
  return readdirSync(filedDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => join(filedDir, f))
    .filter((p) => re.test(readFileSync(p, "utf8")));
}

export async function collectPlanContext(opts: { cwd: string; ownSlug?: string; ticket?: number }) {
  const root = resolve(opts.cwd);
  const commonRoot = dirname(commonDir({ cwd: root }));
  const plansDir = join(commonRoot, "plans");
  const filedDir = join(plansDir, "filed");
  const pkgRoot = resolve(import.meta.dirname, "../../..");
  const systemCodePath = join(pkgRoot, "system/code.md");
  const specs = ["prd.md", "trd.md", "glossary.md", "code.md", "AGENTS.md"]
    .map((f) => join(root, f))
    .filter((p) => existsSync(p));
  const branch = git(["branch", "--show-current"], { cwd: root });
  const headSha = git(["rev-parse", "--short", "HEAD"], { cwd: root });
  let issue: unknown = null;
  if (opts.ticket) {
    const ghCtx = await createGithubPort().resolve(root);
    issue = await runGithubTicket(ghCtx, { action: "view", number: opts.ticket });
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
    openTickets: await listOpenTickets(root),
  };
}

if (isMain(import.meta.url)) {
  const { values } = cli("cwd slug ticket");
  if (values.help) {
    console.log("Usage: context.ts [--cwd <dir>] [--slug <own-slug>] [--ticket <n>]");
    process.exit(0);
  }
  print(
    await collectPlanContext({
      cwd: values.cwd || process.cwd(),
      ownSlug: values.slug,
      ticket: values.ticket ? Number(values.ticket) : undefined,
    }),
  );
}
