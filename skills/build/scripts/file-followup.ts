#!/usr/bin/env node
/** Worktree-safe issue reader and follow-up/needs-planning ticket filer via @octokit/rest. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { runGithubTicket } from "../../../extensions/github/tickets.ts";
import { cli, isMain, print } from "../../lib/cli.ts";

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

if (isMain(import.meta.url)) {
  const { positionals, values } = cli("cwd ticket out body-file from feature title");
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
    print(await fetchIssueToTmp(cwd, Number(values.ticket), values.out));
  } else if (cmd === "file") {
    if (!values["body-file"]) throw new Error("--body-file <f> is required");
    print(
      await fileFollowup({
        cwd,
        bodyFile: values["body-file"],
        title: values.title,
        fromTicket: values.from ? Number(values.from) : undefined,
        feature: values.feature,
      }),
    );
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
}
