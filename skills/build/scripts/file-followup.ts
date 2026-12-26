#!/usr/bin/env node
/** Worktree-safe issue reader and follow-up/needs-planning ticket filer via tracker's tickets.ts. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cli, isMain, print } from "../../lib/cli.ts";
import { commonDir, findScript, ghJson } from "../../lib/shell.ts";

export function resolveTicketsScript(cwd: string): string {
  const root = resolve(cwd);
  const mainRoot = dirname(commonDir({ cwd: root }));
  for (const base of [root, mainRoot]) {
    const found = findScript(base, ".agents/skills/tracker/references/tickets");
    if (found) return found;
  }
  throw new Error("cannot locate .agents/skills/tracker/references/tickets.ts in worktree or main checkout");
}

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

if (isMain(import.meta.url)) {
  const { positionals, values } = cli("cwd ticket out body-file from feature");
  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(
      "Usage: file-followup.ts <fetch|file> [--ticket <n>] [--body-file <f>] [--from <n>] [--feature <slug>]",
    );
    process.exit(values.help ? 0 : 2);
  }
  const cwd = resolve(values.cwd || process.cwd());
  if (cmd === "fetch") {
    if (!values.ticket) throw new Error("--ticket <n> is required");
    print(fetchIssueToTmp(cwd, Number(values.ticket), values.out));
  } else if (cmd === "file") {
    if (!values["body-file"]) throw new Error("--body-file <f> is required");
    console.log(
      fileFollowup({
        cwd,
        bodyFile: values["body-file"],
        fromTicket: values.from ? Number(values.from) : undefined,
        feature: values.feature,
      }),
    );
  } else {
    throw new Error(`unknown subcommand: ${cmd}`);
  }
}
