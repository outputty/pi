#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { classifyIssue, finalizeClassification, type IssueInput } from "./classify.ts";
import { checkDrift } from "./drift.ts";
import { detectCodingBar, discoverTestLayout, resolveRuntimeBins } from "./lib/env.ts";
import { loadRepoSetup } from "./lib/setup.ts";
import { cli, commonDir as getCommonDir, ensureWorktree, findScript, ghJson, isMain, print, run } from "./lib/shell.ts";
export const worktreePathFor = (repoRoot: string, ticket: number | string, isStack: boolean, layer = 1): string =>
  join(repoRoot, ".worktrees", `ticket-${ticket}${isStack ? `-L${layer}` : ""}`);
if (isMain(import.meta.url)) {
  const sOpts = "base start layer body-file classification-file labels";
  const { positionals, values: v } = cli(sOpts, "no-claim no-worktree");
  const [ticket] = positionals;
  if (!ticket) throw new Error("usage: unwrap.ts <ticket> --base <branch>");
  const commonDir = getCommonDir();
  const repoRoot = dirname(commonDir);
  const labels = (v.labels ?? "").split(",").flatMap((s: string) => (s.trim() ? [{ name: s.trim() }] : []));
  const issue: IssueInput & { comments?: Array<{ body?: string }> } = v["body-file"]
    ? { title: `Ticket ${ticket}`, body: readFileSync(v["body-file"], "utf8"), labels }
    : ghJson(["issue", "view", ticket, "--json", "title,body,labels,comments"]);
  const drift = checkDrift({ ticket, body: issue.body ?? "", base: v.base });
  if (drift.stale) [print({ ...drift, title: issue.title, repoRoot }), process.exit(0)];
  const cFile = v["classification-file"];
  const classification = cFile
    ? finalizeClassification(JSON.parse(readFileSync(cFile, "utf8")), ticket, issue.labels ?? [], commonDir)
    : classifyIssue({ ticket, issue, commonDir });
  const tsScript = findScript(repoRoot, ".agents/skills/tracker/references/tickets");
  const claimed = Boolean(!v["no-claim"] && tsScript && (run("node", [tsScript, "claim", String(ticket)]), true));
  const rootCfg = loadRepoSetup(repoRoot);
  const inTicketWt = !v.layer && resolve(process.cwd()) === join(repoRoot, ".worktrees", `ticket-${ticket}`);
  const wtName = `ticket-${ticket}${classification.stack && !inTicketWt ? `-L${v.layer ? Number(v.layer) : 1}` : ""}`;
  const wtOpts = { detach: true, link: rootCfg.worktree.link };
  const worktree = v["no-worktree"] ? "" : ensureWorktree(repoRoot, wtName, v.start || drift.base, wtOpts);
  const [envRoot, cfg] = [worktree || repoRoot, worktree ? loadRepoSetup(worktree) : rootCfg];
  let ticketFile = "";
  if (worktree) {
    mkdirSync(join(worktree, "tmp"), { recursive: true });
    ticketFile = join(worktree, "tmp", `ticket-${ticket}.md`);
    const rawComments = (issue.comments ?? []).map((c) => (c?.body ?? "").trim()).filter(Boolean);
    const comments = rawComments.map((b, i) => `### Comment ${i + 1}\n\n${b}`);
    const sec = comments.length ? `\n\n## Ticket Comments\n\n${comments.join("\n\n")}\n` : "";
    writeFileSync(ticketFile, `# #${ticket} ${issue.title}\n\n${issue.body ?? ""}${sec}\n`);
  }
  const { nodeBin, runtimeBin } = resolveRuntimeBins(envRoot, cfg);
  const missing = cfg.worktree.link.filter((e) => !existsSync(join(envRoot, e)));
  const hint = missing.length && cfg.checks.bootstrapHint;
  const bootstrapHint = hint ? `${nodeBin ? `PATH="${nodeBin}:$PATH" ` : ""}${cfg.checks.bootstrapHint}` : undefined;
  const a = { ticket: Number(ticket), title: issue.title, base: drift.base, stale: false, classification };
  const b = { claimed, worktree, ticketFile, ecosystem: cfg.ecosystem, configSource: cfg.source };
  const c = { codingBar: detectCodingBar(envRoot, cfg), codingSkills: cfg.skills.coding };
  const d = { testLayout: discoverTestLayout(envRoot, cfg), checks: cfg.checks, repoRoot };
  const e = { ...(runtimeBin && { runtimeBin }), ...(nodeBin && { nodeBin }), ...(bootstrapHint && { bootstrapHint }) };
  print(Object.assign(a, b, c, d, e));
}
