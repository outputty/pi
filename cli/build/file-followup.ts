#!/usr/bin/env node
/** Worktree-safe issue reader and follow-up/needs-planning ticket filer via tracker's tickets.ts. */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { commonDir, findScript, ghJson } from "../lib/shell.ts";

/** Resolves `.agents/skills/tracker/references/tickets.{ts,mjs}` in worktree or main checkout. */
export function resolveTicketsScript(cwd: string): string {
  const root = resolve(cwd);
  const mainRoot = dirname(commonDir({ cwd: root }));
  for (const base of [root, mainRoot]) {
    const found = findScript(base, ".agents/skills/tracker/references/tickets");
    if (found) return found;
  }
  throw new Error("cannot locate .agents/skills/tracker/references/tickets.ts in worktree or main checkout");
}

/** Fetches a GitHub issue and writes it to `tmp/ticket-<n>.md`. */
export function fetchIssueToTmp(
  cwd: string,
  ticket: number,
  out?: string,
): { ticket: number; file: string; labels: string[] } {
  const root = resolve(cwd);
  const issue = ghJson<{
    title: string;
    state: string;
    labels: Array<{ name: string }>;
    body: string;
    comments: Array<{ author?: { login: string }; body: string }>;
  }>(["issue", "view", String(ticket), "--json", "title,state,labels,body,comments"]);
  const file = resolve(root, out || `tmp/ticket-${ticket}.md`);
  mkdirSync(dirname(file), { recursive: true });
  const labels = issue.labels.map((l) => l.name);
  const comments = issue.comments.map((c) => `### @${c.author?.login ?? "unknown"}\n${c.body}`).join("\n\n");
  const content = `# #${ticket}: ${issue.title}\nState: ${issue.state}\nLabels: ${labels.join(", ")}\n\n${issue.body ?? ""}\n${comments ? `\n## Comments\n\n${comments}\n` : ""}`;
  writeFileSync(file, content);
  return { ticket, file, labels };
}

/** Files a follow-up ticket inheriting `feature:*` from parent ticket or `--feature`. */
export function fileFollowup(opts: { cwd: string; bodyFile: string; fromTicket?: number; feature?: string }): string {
  const root = resolve(opts.cwd);
  const script = resolveTicketsScript(root);
  let feature = opts.feature;
  if (!feature && opts.fromTicket) {
    const issue = ghJson<{ labels: Array<{ name: string }> }>([
      "issue",
      "view",
      String(opts.fromTicket),
      "--json",
      "labels",
    ]);
    feature = issue.labels.map((l) => l.name).find((n) => n.startsWith("feature:"));
  }
  if (!feature) throw new Error("--feature <feature:slug> or --from <parent-ticket> with feature:* label is required");
  return execFileSync("node", [script, "file", "--feature", feature, "--body-file", resolve(root, opts.bodyFile)], {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

const cwdArg = { cwd: { type: "string" as const, description: "Worktree directory" } };

export const command = {
  meta: { name: "file-followup", description: "Fetch issue to tmp or file a follow-up ticket" },
  subCommands: {
    fetch: {
      meta: { name: "fetch", description: "Fetch GitHub issue into tmp/ticket-<n>.md" },
      args: {
        ...cwdArg,
        ticket: { type: "string" as const, required: true, description: "Ticket number" },
        out: { type: "string" as const, description: "Output file path" },
      },
      run({ args }: { args: Record<string, any> }) {
        print(fetchIssueToTmp(resolve(args.cwd || process.cwd()), Number(args.ticket), args.out));
      },
    },
    file: {
      meta: { name: "file", description: "File a follow-up ticket with inherited feature:* label" },
      args: {
        ...cwdArg,
        "body-file": { type: "string" as const, required: true, description: "Issue body markdown file" },
        from: { type: "string" as const, description: "Parent ticket number" },
        feature: { type: "string" as const, description: "Feature label (feature:<slug>)" },
      },
      run({ args }: { args: Record<string, any> }) {
        const url = fileFollowup({
          cwd: resolve(args.cwd || process.cwd()),
          bodyFile: String(args["body-file"]),
          fromTicket: args.from ? Number(args.from) : undefined,
          feature: args.feature,
        });
        print({ url });
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
