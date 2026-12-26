#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { runGithubTicket } from "../../../extensions/github/tickets.ts";
import { classifyIssue, finalizeClassification, type IssueInput } from "./classify.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { detectCodingBar, discoverTestLayout, resolveRuntimeBins } from "../../lib/env.ts";
import { loadRepoSetup, type RepoSetup } from "../../lib/setup.ts";
import { commonDir as getCommonDir, ensureWorktree } from "../../lib/shell.ts";
import { areasIn, baseOf, outcomesIn } from "./lib/ticket-body.ts";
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
  const areas = areasIn(body);
  const outcomes = outcomesIn(body) || "(see ticketFile)";
  const specPaths = [
    ...codingBar.map((f) => join(worktree, f)),
    ...cfg.skills.coding.map((s) => join(worktree, s)).filter((p) => existsSync(p)),
  ];
  const bar = specPaths.map((f) => `- ${f}`).join("\n") || "- (none)";
  const reads = [ticketFile, ...specPaths];
  const batch = [
    `const paths = ${JSON.stringify(reads.slice(0, 16))};`,
    "const r = await Promise.allSettled(paths.map((path) => tools.read({ path, limit: 300 })));",
    'return r.map((x, i) => `## ${paths[i]}\\n${x.status === "fulfilled" ? x.value : x.reason}`).join("\\n\\n");',
  ].join("\n");
  const chks = Object.entries(cfg.checks)
    .filter(([, v]) => v && (!Array.isArray(v) || v.length))
    .map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(" && ") : v}`)
    .join("\n");
  const preflight =
    `\n## Build Pre-flight (mandatory before editing any repo file)\n` +
    `1. Read the ticket and fresh \`prd.md\` / \`trd.md\` / \`glossary.md\` / \`code.md\` anew on live \`origin/${base}\` (treat every ticket as a clean-slate rewrite, never a draft-time patch).\n` +
    `2. Check whether the ticket still makes sense:\n` +
    `   - **Already fixed on Base**: prove positive + negative outcomes already pass on Base -> comment proof -> \`github_ticket({ action: "close", number: ${ticket} })\` -> notify orchestrator -> \`VERDICT: CLOSED #${ticket} - already fixed on ${base}\`.\n` +
    `   - **Conflicts with current \`prd.md\` / \`trd.md\` / \`glossary.md\`**: quote exact \`spec:line\` -> raise to user (\`mcp__piqado__ask\` + \`github_ticket({ action: "halt", number: ${ticket}, why, what })\` + notify orchestrator) -> \`VERDICT: NEEDS-USER #${ticket} - premise conflicts with <spec>:<line>\` (zero code edits).\n` +
    `3. Valid -> write \`tmp/preflight-plan.md\` (spec alignment, clean-slate rewrite design, deletion inventory, verification plan) + \`tmp/review-verify.mjs\` (runnable positive + negative \`test ! -e\` / repo-wide \`rg = 0\` / positive caller checks), and run \`node tmp/review-verify.mjs\` to prove it **FAILS** on untouched Base before editing any repo file.\n`;
  const cliCheat =
    `\n## Key CLI Flags\n` +
    `- \`step-check.ts --base ${base} --typecheck --test <path>\`\n` +
    `- \`layer.ts publish --base ${base} --title "<t>" --body-file tmp/pr.md\` | \`layer.ts merge <pr>\`\n` +
    `- \`review-prep.ts --pr <n> --ticket ${ticket} --base ${base} --todos-file tmp/todos.md [--since <sha>]\`\n` +
    `- \`github_ticket({ action: "create", title: "<t>", body: "...", feature: "${base}" })\`\n`;
  return (
    `# Build Kickoff: #${ticket} ${title}\n` +
    `Worktree: ${worktree}\nBase: origin/${base} | Area: ${areas.join(", ") || "(unspecified)"} | Ticket: ${ticketFile} | Runtime bin: ${runtimeBin ?? "system PATH"}\n\n` +
    `## Fresh Specs & Coding Bar (read anew every session)\n${bar}\n\n` +
    `## Outcomes (behavioral contract)\n${outcomes}\n\n` +
    `## First Read (one codemode turn)\nRead the ticket and all fresh specs/coding bar together, then inspect live code via lsp/codemode:\n\`\`\`js\n${batch}\n\`\`\`\n` +
    preflight +
    `\n## Repo Checks\n${chks || "- (none configured)"}\n` +
    cliCheat
  );
}
if (isMain(import.meta.url)) {
  const sOpts = "base feature ticket start layer body-file classification-file labels cwd";
  const { positionals, values: v } = cli(sOpts, "no-claim no-worktree");
  const ticket = positionals[0] ?? v.ticket;
  if (!ticket) throw new Error("usage: unwrap.ts <ticket> --base <branch>");
  if (v.cwd) process.chdir(resolve(v.cwd));
  const commonDir = getCommonDir();
  const repoRoot = dirname(commonDir);
  const labels = (v.labels ?? "").split(",").flatMap((s: string) => (s.trim() ? [{ name: s.trim() }] : []));
  const ghCtx =
    !v["body-file"] || !v["no-claim"]
      ? await createGithubPort()
          .resolve(repoRoot)
          .catch(() => null)
      : null;
  let issue: IssueInput & { comments?: Array<{ body?: string }> };
  if (v["body-file"]) {
    issue = { title: `Ticket ${ticket}`, body: readFileSync(v["body-file"], "utf8"), labels };
  } else {
    if (!ghCtx) throw new Error("GitHub authentication required to fetch ticket");
    const viewed = await runGithubTicket(ghCtx, { action: "view", number: Number(ticket) });
    issue = {
      title: String(viewed.title ?? ""),
      body: String(viewed.body ?? ""),
      labels: ((viewed.labels as string[]) ?? []).map((name) => ({ name })),
      comments: ((viewed.comments as string[]) ?? []).map((body) => ({ body })),
    };
  }
  const body = issue.body ?? "";
  const targetBase = v.base ?? v.feature ?? baseOf(body);
  const areas = areasIn(body);
  const cFile = v["classification-file"];
  const classification = cFile
    ? finalizeClassification(JSON.parse(readFileSync(cFile, "utf8")), ticket, issue.labels ?? [], commonDir)
    : classifyIssue({ ticket, issue, commonDir });
  let claimed = false;
  if (!v["no-claim"] && ghCtx) {
    try {
      const me = await ghCtx.octokit.rest.users.getAuthenticated();
      if (me.data.login) {
        await ghCtx.octokit.rest.issues.addAssignees({
          owner: ghCtx.owner,
          repo: ghCtx.repo,
          issue_number: Number(ticket),
          assignees: [me.data.login],
        });
        claimed = true;
      }
    } catch {}
  }
  const rootCfg = loadRepoSetup(repoRoot);
  const inTicketWt = !v.layer && resolve(process.cwd()) === join(repoRoot, ".worktrees", `ticket-${ticket}`);
  const wtName = `ticket-${ticket}${classification.stack && !inTicketWt ? `-L${v.layer ? Number(v.layer) : 1}` : ""}`;
  const wtOpts = { detach: true, link: rootCfg.worktree.link };
  const worktree = v["no-worktree"] ? "" : ensureWorktree(repoRoot, wtName, v.start || targetBase, wtOpts);
  const [envRoot, cfg] = [worktree || repoRoot, worktree ? loadRepoSetup(worktree) : rootCfg];
  let ticketFile = "";
  if (worktree) {
    mkdirSync(join(worktree, "tmp"), { recursive: true });
    ticketFile = join(worktree, "tmp", `ticket-${ticket}.md`);
    const rawComments = (issue.comments ?? []).map((c) => (c?.body ?? "").trim()).filter(Boolean);
    const comments = rawComments.map((b, i) => `### Comment ${i + 1}\n\n${b}`);
    const sec = comments.length ? `\n\n## Ticket Comments\n\n${comments.join("\n\n")}\n` : "";
    writeFileSync(ticketFile, `# #${ticket} ${issue.title}\n\n${body}${sec}\n`);
  }
  const { nodeBin, runtimeBin } = resolveRuntimeBins(envRoot, cfg);
  const codingBar = detectCodingBar(envRoot, cfg);
  let briefFile = "";
  if (worktree) {
    briefFile = join(worktree, "tmp", `build-brief-${ticket}.md`);
    const brief = buildKickoffBrief({
      ticket,
      title: issue.title ?? "",
      body,
      worktree,
      base: targetBase,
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
  const a = { ticket: Number(ticket), title: issue.title, base: targetBase, areas, classification };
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
