#!/usr/bin/env node
/** Worktree-safe issue reader and follow-up/needs-planning ticket filer via @octokit/rest. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createGithubPort } from "../../extensions/github/client.ts";
import { runGithubTicket } from "../../extensions/github/tickets.ts";
import { isMain, print, runCli } from "../lib/cli.ts";

/** Fetches a GitHub issue and writes it to `tmp/ticket-<n>.md`. */
export async function fetchIssueToTmp(
  cwd: string,
  ticket: number,
  out?: string,
): Promise<{ ticket: number; file: string; labels: string[] }> {
  const root = resolve(cwd);
  const ghCtx = await createGithubPort().resolve(root);
  const issue = await runGithubTicket(ghCtx, { action: "view", number: ticket });
  const file = resolve(root, out || `tmp/ticket-${ticket}.md`);
  mkdirSync(dirname(file), { recursive: true });
  const labels = (issue.labels as string[]) ?? [];
  const comments = ((issue.comments as string[]) ?? [])
    .map((body, idx) => `### Comment ${idx + 1}\n${body}`)
    .join("\n\n");
  const content = `# #${ticket}: ${String(issue.title ?? "")}\nState: ${String(issue.state ?? "")}\nLabels: ${labels.join(", ")}\n\n${String(issue.body ?? "")}\n${comments ? `\n## Comments\n\n${comments}\n` : ""}`;
  writeFileSync(file, content);
  return { ticket, file, labels };
}

/** Files a follow-up ticket inheriting `feature:*` from parent ticket or `--feature`. */
export async function fileFollowup(opts: {
  cwd: string;
  bodyFile: string;
  title?: string;
  fromTicket?: number;
  feature?: string;
}): Promise<Record<string, unknown>> {
  const root = resolve(opts.cwd);
  const ghCtx = await createGithubPort().resolve(root);
  let feature = opts.feature;
  if (!feature && opts.fromTicket) {
    const parent = await runGithubTicket(ghCtx, { action: "view", number: opts.fromTicket });
    feature = ((parent.labels as string[]) ?? []).find((name) => name.startsWith("feature:"));
  }
  if (!feature) throw new Error("--feature <feature:slug> or --from <parent-ticket> with feature:* label is required");
  const body = readFileSync(resolve(root, opts.bodyFile), "utf8");
  const title = opts.title || /^#\s+(.+)$/m.exec(body)?.[1]?.trim() || "Follow-up ticket";
  return runGithubTicket(ghCtx, { action: "create", title, body, feature });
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
      async run({ args }: { args: Record<string, any> }) {
        print(await fetchIssueToTmp(resolve(args.cwd || process.cwd()), Number(args.ticket), args.out));
      },
    },
    file: {
      meta: { name: "file", description: "File a follow-up ticket with inherited feature:* label" },
      args: {
        ...cwdArg,
        "body-file": { type: "string" as const, required: true, description: "Issue body markdown file" },
        title: { type: "string" as const, description: "Issue title" },
        from: { type: "string" as const, description: "Parent ticket number" },
        feature: { type: "string" as const, description: "Feature label (feature:<slug>)" },
      },
      async run({ args }: { args: Record<string, any> }) {
        print(
          await fileFollowup({
            cwd: resolve(args.cwd || process.cwd()),
            bodyFile: String(args["body-file"]),
            title: args.title,
            fromTicket: args.from ? Number(args.from) : undefined,
            feature: args.feature,
          }),
        );
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
