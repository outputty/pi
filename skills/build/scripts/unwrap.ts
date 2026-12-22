#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { classifyIssue, finalizeClassification, type IssueInput } from "./classify.ts";
import { checkDrift } from "./drift.ts";
import { detectCodingBar, discoverTestLayout, resolveRuntimeBins } from "./lib/env.ts";
import { loadRepoSetup, type RepoSetup } from "./lib/setup.ts";
import {
  cli,
  commonDir as getCommonDir,
  ensureWorktree,
  findScript,
  ghJson,
  git,
  isMain,
  print,
  run,
} from "./lib/shell.ts";
import { draftedAgainst, pathsIn } from "./lib/ticket-body.ts";
export const worktreePathFor = (repoRoot: string, ticket: number | string, isStack: boolean, layer = 1): string =>
  join(repoRoot, ".worktrees", `ticket-${ticket}${isStack ? `-L${layer}` : ""}`);
export function buildKickoffBrief(opts: {
  ticket: number | string;
  title: string;
  body: string;
  worktree: string;
  base: string;
  ticketFile: string;
  codingBar: readonly string[];
  runtimeBin?: string | null;
  cfg: RepoSetup;
}): string {
  const { ticket, title, body, worktree, base, ticketFile, codingBar, runtimeBin, cfg } = opts;
  const targets = pathsIn(body).slice(0, 25);
  const fileLines = targets.map((p) => {
    const abs = join(worktree, p);
    if (!existsSync(abs)) return `- ${p} (new/missing)`;
    try {
      const n = readFileSync(abs, "utf8").split("\n").length;
      return `- ${p} (${n} lines)`;
    } catch {
      return `- ${p} (dir)`;
    }
  });
  const drafted = draftedAgainst(body);
  let driftSummary = "(no Drafted against commit or no target paths)";
  if (drafted && targets.length) {
    try {
      const stat = git(["diff", "--stat", `${drafted}..origin/${base}`, "--", ...targets], { cwd: worktree }).trim();
      driftSummary = stat || "0 changes on ticket target files since drafted commit.";
    } catch {
      driftSummary = "(could not diff drafted commit against base)";
    }
  }
  const dwMatch = /###\s+Done when\s*\n([\s\S]*?)(?=\n##|\n###|$)/i.exec(body);
  const doneWhen = dwMatch?.[1]?.trim() || "(see ticketFile)";
  const bar = codingBar.map((f) => `- ${join(worktree, f)}`).join("\n") || "- (none)";
  const reads = [ticketFile, ...codingBar.map((f) => join(worktree, f))];
  for (const p of targets) if (existsSync(join(worktree, p))) reads.push(join(worktree, p));
  const batch = [
    `const paths = ${JSON.stringify(reads.slice(0, 16))};`,
    "const r = await Promise.allSettled(paths.map((path) => tools.read({ path, limit: 200 })));",
    'return r.map((x, i) => `## ${paths[i]}\\n${x.status === "fulfilled" ? x.value : x.reason}`).join("\\n\\n");',
  ].join("\n");
  const chks = Object.entries(cfg.checks)
    .filter(([, v]) => v && (!Array.isArray(v) || v.length))
    .map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(" && ") : v}`)
    .join("\n");
  const cliCheat =
    `\n## Key CLI Flags\n` +
    `- \`step-check.ts --base ${base} --typecheck --test <path>\`\n` +
    `- \`layer.ts publish --base ${base} --title "<t>" --body-file tmp/pr.md\` | \`layer.ts merge <pr>\`\n` +
    `- \`review-prep.ts --pr <n> --ticket ${ticket} --base ${base} --todos-file tmp/todos.md [--since <sha>]\`\n` +
    `- \`tickets.ts file --title "<t>" --body-file tmp/issue.md --feature ${base}\`\n`;
  return (
    `# Build Kickoff: #${ticket} ${title}\n` +
    `Worktree: ${worktree}\nBase: origin/${base} | Ticket: ${ticketFile} | Runtime bin: ${runtimeBin ?? "system PATH"}\n\n` +
    `## Coding Bar (read once)\n${bar}\n\n` +
    `## Target Files (${targets.length})\n${fileLines.join("\n") || "- (none listed)"}\n\n` +
    `## Scoped Drift Since Drafted (${drafted || "n/a"}..origin/${base})\n\`\`\`\n${driftSummary}\n\`\`\`\n\n` +
    `## Done When\n${doneWhen}\n\n` +
    `## First Read (one codemode turn)\nRead the ticket, coding bar and existing targets together, then page only what you need:\n\`\`\`js\n${batch}\n\`\`\`\n\n` +
    `## Repo Checks\n${chks || "- (none configured)"}\n` +
    cliCheat
  );
}
if (isMain(import.meta.url)) {
  const sOpts = "base feature ticket start layer body-file classification-file labels cwd";
  const { positionals, values: v } = cli(sOpts, "no-claim no-worktree");
  const ticket = positionals[0] ?? v.ticket;
  if (!ticket) throw new Error("usage: unwrap.ts <ticket> --base <branch>");
  if (v.cwd) process.chdir(resolve(v.cwd));
  const baseArg = v.base ?? v.feature;
  const commonDir = getCommonDir();
  const repoRoot = dirname(commonDir);
  const labels = (v.labels ?? "").split(",").flatMap((s: string) => (s.trim() ? [{ name: s.trim() }] : []));
  const issue: IssueInput & { comments?: Array<{ body?: string }> } = v["body-file"]
    ? { title: `Ticket ${ticket}`, body: readFileSync(v["body-file"], "utf8"), labels }
    : ghJson(["issue", "view", ticket, "--json", "title,body,labels,comments"]);
  const drift = checkDrift({ ticket, body: issue.body ?? "", base: baseArg });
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
  const codingBar = detectCodingBar(envRoot, cfg);
  let briefFile = "";
  if (worktree) {
    briefFile = join(worktree, "tmp", `build-brief-${ticket}.md`);
    const brief = buildKickoffBrief({
      ticket,
      title: issue.title ?? "",
      body: issue.body ?? "",
      worktree,
      base: drift.base,
      ticketFile,
      codingBar,
      runtimeBin,
      cfg,
    });
    writeFileSync(briefFile, brief);
  }
  const missing = cfg.worktree.link.filter((e) => !existsSync(join(envRoot, e)));
  const hint = missing.length && cfg.checks.bootstrapHint;
  const bootstrapHint = hint ? `${nodeBin ? `PATH="${nodeBin}:$PATH" ` : ""}${cfg.checks.bootstrapHint}` : undefined;
  const a = { ticket: Number(ticket), title: issue.title, base: drift.base, stale: false, classification };
  const b = {
    claimed,
    worktree,
    ticketFile,
    ...(briefFile && { briefFile }),
    ecosystem: cfg.ecosystem,
    configSource: cfg.source,
  };
  const c = { codingBar, codingSkills: cfg.skills.coding };
  const d = { testLayout: discoverTestLayout(envRoot, cfg), checks: cfg.checks, repoRoot };
  const e = { ...(runtimeBin && { runtimeBin }), ...(nodeBin && { nodeBin }), ...(bootstrapHint && { bootstrapHint }) };
  print(Object.assign(a, b, c, d, e));
}
