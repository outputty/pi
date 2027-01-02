import type { AgentBeforeSettleEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseShell } from "shell-quote";
import { buildChildEnv, hasSymlinkedNodeModules } from "../cli/lib/env.ts";
import { loadRepoSetup, resolveAgentConfig, type RepoSetup } from "../cli/lib/setup.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "./lib/deps.ts";
import * as sh from "./lib/shared.ts";
export { isBuildSessionName } from "./lib/shared.ts";

type Rec = Record<string, unknown>;
type Env = Record<string, string | undefined>;
type Seg = { delim: string; cmd: string; args: string[] };
type PromptOpts = { sections?: Record<string, string>; toolGuidelines?: Record<string, string[]> };
const HERDR = join(dirname(fileURLToPath(import.meta.url)), "../cli/herdr/session.ts");
const LAYER_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "../cli/build/layer.ts");
const TODO_K = ["tasks", "steps", "subtasks"];
const BINS =
  /^(vitest|jest|mocha|ava|pytest|playwright|cypress|rspec|phpunit|tsc|tsgo|tsrs|eslint|oxlint|biome|prettier|knip|ruff|mypy|pyright|flake8|clippy|shellcheck)$/;
const PM = /^(pnpm|npm|npx|yarn|bun|bunx|deno|cargo|go|uv|poetry)$/;
const PKG_CHK = /^(tests?|test:[\w:-]+|(check|lint|format)(:[\w:-]+)?|type-?check|fmt|verify|vet|ci)$/i;
const VRE = /^([-*•]\s*)?(`+|\*{1,2})?VERDICT:\s*(MERGED|PASS|CLOSED|NEEDS-USER)\b/i;
const VRE_NO_PASS = /^([-*•]\s*)?(`+|\*{1,2})?VERDICT:\s*(MERGED|CLOSED|NEEDS-USER)\b/i;
const TG = /^--(project|filter)(=|$)|^-(k|run)$|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(__tests__|tests?)\/\S+/;
export const BUILD_AUTO_CONTINUE_PROMPT = "No VERDICT: use respond and continue to VERDICT.";
export const BUILD_MERGE_CONTINUE_PROMPT = `Do not stop at VERDICT: PASS waiting for merge approval — feature-branch merge is already approved (no STOP <branch>). Build any remaining stack layer, or once all layers pass review on HEAD run \`github_pr_stack({ action: "merge" })\` (add \`stack: true, into: "<feature>"\` on a stack's top PR), run \`ledger.ts add\`, complete todos, and finish with \`VERDICT: MERGED\` (or \`VERDICT: CLOSED\` / \`VERDICT: NEEDS-USER\`).`;
export const PLAN_INLINE_REFUSED = `Refused: plan in Herdr (without investigating first): node ${HERDR} plan --slug <slug> --base <branch> --idea "<idea>" (or --ticket <n>).`;
export const ORACLE_RULING_LIMIT_REFUSED = "Refused: oracle budget used; fix in-ticket (§1) or file follow-up (§2).";
export const BG_RUN_GUIDELINE = "Use bash (not bg_run) for tests/checks; reserve bg_run for servers/watchers.";
export const CODEMODE_GUIDELINES = [
  "QuickJS VM only (no node:fs/require/import/process/fetch): use tools.* only; every tools.<name>() returns a plain string (not { output }); ALL_TOOLS is Array<{ name, description }>.",
  "Always use Promise.allSettled (never Promise.all) so one ENOENT/offset error does not abort the batch; filter/slice inside JS and return compact JSON instead of raw file dumps.",
  "Nested tools.read returns raw file text (no `N: ` line prefixes, no inline cap), so JSON.parse(await tools.read({ path })) works; tools.write/edit take string content (JSON.stringify objects first).",
] as const;
export const BG_TESTS_REFUSED = "Refused: run tests/checks in bash, not bg_run (servers/watchers only).";
export const ADVISOR_BUILD_GUIDELINE = "Do not call ask_advisor in a build session; follow the planned ticket.";
export const ADVISOR_IN_BUILD_REFUSED = "Refused: no ask_advisor in build; follow ticket plan or blocked.md §1-2.";
export const COORDINATOR_SUBAGENT_REFUSED =
  "Refused: implement and fix directly in the build session (no general-purpose/builder/review/plan subagents); use subagents only for clean-context read-only reviewer, scout, or oracle roles.";
export const BLOCKING_SUBAGENT_WAIT_REFUSED = "Refused: no wait:true on get_subagent_result; end turn instead.";
export const MASKED_CHECK_REFUSED = "Refused: do not mask check failures (|| true, ; true, | grep -v).";
export const SYMLINKED_INSTALL_REFUSED =
  "Refused: node_modules is a symlink to the main checkout's install; run `rm node_modules` (no trailing slash) in the same command before installing.";
export const FIND_ROOT_REFUSED = "Refused: do not run find across /, ~, /home, /usr, or /opt.";
export const REVIEWER_GIT_DIFF_REFUSED = "Refused in reviewer: read $TMP_DIR/diffs/*.patch instead of git diff.";
export const REVIEWER_WHOLE_SUITE_REFUSED = "Refused in reviewer: run targeted tests from $TMP_DIR/brief.md only.";
export const PREFLIGHT_REQUIRED_REFUSED =
  "Refused: complete Build Pre-flight first — read fresh prd.md/trd.md/glossary.md/code.md, write tmp/preflight-plan.md + tmp/review-verify.mjs, and prove checks FAIL on Base before editing repo files.";
export const LAYER_NEEDS_STEPS_REFUSED =
  "Refused: create atomic step todos via mcp__piqado__todo_manage (with DoD) before editing code.";
export const STEP_MISSING_DOD_REFUSED = "Refused: every step/fix todo requires a concrete Definition of Done.";
export const STEP_TOO_COARSE_REFUSED = "Refused: step subject bundles comma-separated concerns; split it.";
export const MERGE_NEEDS_VALIDATOR_REFUSED =
  "Refused: run independent validator (reviewer) before github_pr_stack merge.";
export const TODO_SYNC_BEFORE_COMMIT_REFUSED =
  "Refused: update mcp__piqado__todo_manage (action: 'update', todo_id, status: 'completed'/'in_progress') before git commit.";
export const TODO_SYNC_BEFORE_REVIEW_REFUSED =
  "Refused: sync mcp__piqado__todo_manage (mark completed steps done and review step in_progress) before publish/review.";
export const PLAN_NEEDS_REVIEWER_REFUSED =
  "Refused: run an adversarial reviewer (reviewer-neon / reviewer) on the drafted ticket(s) before filing.";
const BUILD_AUTOMATION = `<build_automation>
- Treat EVERY ticket as a **clean-slate rewrite** against fresh specs: read \`tmp/build-brief-<n>.md\` from \`unwrap.ts\` and run its \`First Read\` \`codemode\` block to read the ticket and fresh \`prd.md\`/\`trd.md\`/\`glossary.md\`/\`code.md\` on live \`origin/<base>\`.
- **Obsolete / Spec-Conflict Gate first**: if the problem is already fixed on Base, prove positive + negative outcomes pass on Base, comment proof, \`github_ticket({ action: "close", number: <n> })\`, notify orchestrator, and emit \`VERDICT: CLOSED\`. If the ticket's premise contradicts current \`prd.md\`/\`trd.md\`/\`glossary.md\`, quote exact \`spec:line\`, raise to the user (\`mcp__piqado__ask\` + \`github_ticket({ action: "halt", number: <n>, why, what })\` + notify orchestrator), and stop with \`VERDICT: NEEDS-USER\` (zero code edits).
- **Build Pre-flight before editing repo files**: inspect live code via \`lsp\`/\`codemode\`, write \`tmp/preflight-plan.md\` (spec alignment, rewrite design, full deletion inventory, verification plan) and \`tmp/review-verify.mjs\` (runnable positive + negative \`test ! -e\` / repo-wide \`rg = 0\` / positive caller checks), and run \`node tmp/review-verify.mjs\` on untouched Base to prove it FAILS before touching repo files.
- **Create atomic step todos before the first repo edit**: immediately after Pre-flight, create atomic \`kind: "step"\` todos in \`mcp__piqado__todo_manage\` (one concern per subject - no comma-separated lists, each with a concrete DoD), **implement and fix EVERY step directly in this session's warm worktree context** (never delegate coding or fixes to \`general-purpose\` or \`builder\` subagents), then validate with independent read-only \`reviewer\` subagents (\`<= 3\` grouped axes on round 1; reserve \`reviewer-neon\` for \`complexity: high\`, stacked PRs, or escalations). Add EVERY surviving feedback item as an atomic \`kind: "fix"\` todo, fix it directly here, append its check to \`tmp/review-verify.mjs\`, run \`review-prep.ts --since <prev-headSha>\`, and re-validate with **1-2 scoped \`reviewer\`s** on only the cited fixes + incremental diff until \`VERDICT: PASS\`.
- Trust live LSP/Oxlint diagnostics attached to \`edit\`/\`write\` during micro-edits; run targeted step tests per step and full \`step-check.ts --typecheck\` once per layer before publish/review.
- Never game LOC caps by stripping TSDocs/docstrings or cosmetically renaming helpers instead of inlining/deleting them. For any update, refactor, or deletion, explicitly verify the old files, symbols, shims, parallel paths, and mechanisms are gone (\`test ! -e\`, repo-wide \`rg ... = 0\`).
- Batch truncated \`get_subagent_result\` fetches in one \`codemode\` \`Promise.allSettled\` turn; skip \`get_subagent_result\` when \`<task-notification>\` is untruncated.
- Never pause mid-build for summaries; report via \`respond\`. Feature-branch merges via \`github_pr_stack\` are ALREADY approved unless \`STOP <branch>\` was explicitly passed — never stop at \`VERDICT: PASS\` waiting for user/orchestrator merge approval. Once all layers pass independent review on \`HEAD\`, run \`github_pr_stack({ action: "merge" })\` (add \`stack: true, into: "<feature>"\` on a stack's top PR), run \`ledger.ts add\`, complete todos, and finish with \`VERDICT: MERGED\` (or \`VERDICT: CLOSED\` / \`VERDICT: NEEDS-USER\`; \`VERDICT: PASS\` is only for \`STOP <branch>\` or orchestrators).
- After \`VERDICT: PASS\`, optionally run read-only \`friction-reviewer\` and log any build friction via \`outputty build friction log\` (never edit repo files or \`steer_session\` after \`PASS\`; recurring \`count >= 2\` clusters are handled via \`/skill:maintain-rules\`).
</build_automation>`;
const PLAN_AUTOMATION = `<plan_automation>
- **Step 0 depth analysis (max 2 rounds)**: before reading implementation code, run \`Agent\` (\`reviewer-neon\` for complex/multi-ticket plans, or \`reviewer\`) starting with \`Plan depth analysis\` + the problem statement + spec paths (\`prd.md\`, \`trd.md\`, \`glossary.md\`, \`code.md\` — no implementation code yet), biased **\`deletion -> simplification -> addition\`**. Stop after Round 1 if it already hits a spec-verified deletion/simplification rung or hard spec boundary; run at most 1 \`Agent({ resume })\` challenge round if not.
- Record the rounds and Depth Ladder (\`deletion -> simplification -> addition\`) under \`## Problem Depth\` in \`plans/<slug>.md\` BEFORE providing scope/depth options. When presenting Step 0's Depth Ladder or any \`ask\` decision to the user, first state the exact problem in plain language with a concrete \`// today\` example, then show **every option/rung with its own clear \`// after\` example** in plain English (never raw internal symbol soup) so the user can pick the most informed option. Step 0's depth agent never unlocks Step 8 filing.
- **No per-file micro-subagents**: never spawn \`N\` \`reviewer\` or \`scout\` subagents for \`N\` files/capabilities; use \`outputty build complexity\`, \`1\` \`codemode\` sweep, or \`<= 4\` coarse package-level buckets.
- Draft every ticket as a **rewrite-first behavioral contract** (never a draft-time patch): include concrete user-facing desired-state examples under \`## Solution\`, positive + negative conceptual \`### Outcomes\`, and coarse \`Area:\` + \`Base:\` under \`## Next\` — zero \`Files:\`, zero \`Drafted against:\`, zero draft-time shell greps, and zero \`tmp/base-check\`.
- **Pre-verify & Step 8 review**: before spawning Step 8's reviewer, run \`outputty plan check-draft\` and verify every symbol/signature in \`## Solution\` via \`lsp\` / \`codemode\`. Use \`reviewer\` for simple/single-ticket drafts and \`reviewer-neon\` for multi-ticket/spec-changing/high-complexity plans. On \`VERDICT: HALT\`, fix the drafts and \`Agent({ resume })\` the Step 8 reviewer to verify fast.
- **Rewriting other tickets during planning (1 subagent per ticket)**: whenever planning requires rewriting, auditing, or updating other existing tickets, spawn **one dedicated subagent per ticket** in parallel (never rewrite multiple tickets in one monolithic script in the main session). After the Step 8 reviewer validates the drafted \`tmp/\` files, apply edits via \`github_ticket({ action: "batch", operations: [...] })\` (or \`github_ticket({ action: "edit", ... })\`), which auto-syncs \`ready\` / \`needs-planning\` labels from \`## Assumptions\`.
- **Sync \`piqado\` board questions from chat**: when the user answers or settles an open question in chat, immediately call \`mcp__piqado__answer_question({ code, answer, notes? })\`; when an answer, Socratic re-open, or pivot supersedes an open question, immediately call \`mcp__piqado__drop_question({ code, why })\` (or \`mcp__piqado__revise_question\` if options changed).
</plan_automation>`;
const trim = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isStatic = (v: string) => !/^[$~]|[*?[\]]/.test(v);
const fmtRules = (r: string[]) => `<repo_agent_rules>\n${r.map((x) => `- ${x}`).join("\n")}\n</repo_agent_rules>`;
const skillRe = (n: string) => new RegExp(`(^|[\\\\/])skills[\\\\/]${n}[\\\\/]SKILL\\.md$`);
const extSkill = (p: unknown, c: string | undefined, k: string) =>
  typeof p === "string" && skillRe(k).test(p) && (!c || resolve(c, p) !== join(resolve(c), "skills", k, "SKILL.md"));
const WRAPPER = /^([A-Za-z_]\w*=.*|env|command|time|nice|corepack|stdbuf)$/;
function parseShellChain(command: string): Seg[] {
  const flat = command.replace(/\\\r?\n/g, " ");
  const norm = flat.replace(/'[^']*'|"[^"\\]*(?:\\.[^"\\]*)*"|(?:^|(?<=\s))#[^\r\n]*|\r?\n/g, (m) =>
    /^['"]/.test(m) ? m : m[0] === "#" ? "" : " ; ",
  );
  const segs: Seg[] = [];
  const toks: string[] = [];
  const flush = (delim: string) => {
    const a = toks.splice(0);
    let i = 0;
    while (i < a.length) {
      const base = a[i].split("/").pop()!.toLowerCase();
      if (WRAPPER.test(a[i]) || WRAPPER.test(base)) {
        i++;
        continue;
      }
      if (base === "timeout") {
        i++;
        while (i < a.length && a[i].startsWith("-")) i += /^-(k|s|-kill-after|-signal)$/.test(a[i]) ? 2 : 1;
        if (i < a.length) i++; // skip duration
        continue;
      }
      break;
    }
    if (i >= a.length) return;
    const [cmd, args] = [a[i].split("/").pop()!.toLowerCase(), a.slice(i + 1)];
    if (/^(ba|z|da)?sh$/.test(cmd)) {
      const ci = args.findIndex((t) => /^-[a-z]*c$/i.test(t));
      if (ci >= 0 && args[ci + 1]) {
        const inner = parseShellChain(args[ci + 1]);
        if (inner.length) {
          inner[inner.length - 1].delim = delim;
          segs.push(...inner);
          return;
        }
      }
    }
    segs.push({ delim, cmd, args });
  };
  for (const e of parseShell(norm, (v) => `$${v}`))
    if (typeof e === "string" || ("op" in e && e.op === "glob")) toks.push(typeof e === "string" ? e : e.pattern);
    else if ("op" in e && /^(;|&&|\|\||\|&?|&)$/.test(e.op)) flush(e.op);
  return (flush(""), segs);
}
const bashSome = (t: string, i: Rec, fn: (s: Seg, idx: number, all: Seg[]) => boolean) =>
  t === "bash" && typeof i.command === "string" && parseShellChain(i.command).some(fn);
function repoRootOf(command: string, cwd: string): string {
  let dir = cwd;
  for (const { cmd, args } of parseShellChain(command)) {
    const i = cmd === "git" ? args.findIndex((a, k) => a === "-C" && args[k + 1] && isStatic(args[k + 1])) : -1;
    if (cmd === "cd" && args[0] && args[0] !== "-" && isStatic(args[0])) dir = resolve(dir, args[0]);
    else if (i >= 0 && args.slice(0, i).every((a) => a.startsWith("-"))) dir = resolve(dir, args[i + 1]);
  }
  return sh.worktreeRootOf(dir) ?? dir;
}
function isChk({ cmd, args }: Seg): boolean {
  if (BINS.test(cmd)) return true;
  if (/^(node|tsx)$/.test(cmd) && args.some((a) => /^--test$|(^|\/)step-check\.(ts|mjs)$/.test(a))) return true;
  if (!PM.test(cmd)) return false;
  const pos = args.filter((a) => !a.startsWith("-"));
  const f = /^(run|exec|dlx|x)$/i.test(pos[0] ?? "") ? pos[1] : pos[0];
  return Boolean(f && (BINS.test(f.split("/").pop()!.toLowerCase()) || PKG_CHK.test(f)));
}
const stripSkill = (v: unknown) => String(v ?? "").replace(/<skill\b[^>]*>[\s\S]*?<\/skill>/gi, "");
const hasStopDirective = (v: unknown) => /\bSTOP\s+(?!<)[A-Za-z0-9._/-]+/.test(stripSkill(v));
const hasGoAheadDirective = (v: unknown) => /\bGO-AHEAD\b/.test(stripSkill(v));
export const hasTerminalBuildVerdict = (s: string, opts?: { allowPass?: boolean }) =>
  (opts?.allowPass === false ? VRE_NO_PASS : VRE).test(s.trim().split(/\r?\n/).at(-1)?.trim() ?? "");
export const readsBuildSkill = (p: unknown): boolean => typeof p === "string" && skillRe("build").test(p);
export const readsPlanSkill = (p: unknown): boolean => typeof p === "string" && skillRe("plan").test(p);
export const isOracleRulingCall = (t: string, i: Rec): boolean =>
  t === "Agent" && i.subagent_type === "oracle" && !/\bticket\s+#?\d+\s*,\s*auto\b/i.test(String(i.prompt ?? ""));
export function getMaxOracleRulings(env: Env = process.env, cwd?: string, setup?: RepoSetup): number {
  const c = (setup ?? (cwd ? loadRepoSetup(cwd) : undefined))?.agents?.oracleMaxRulings;
  if (typeof c === "number" && Number.isSafeInteger(c) && c >= 0) return c;
  const n = Number(env.OUTPUTTY_MAX_ORACLE_RULINGS ?? NaN);
  return Number.isSafeInteger(n) && n >= 0 ? n : 1;
}
export function isBackgroundTestOrCheckCall(t: string, i: Rec): boolean {
  const c = t === "bg_run" && i.isAgent !== true && typeof i.command === "string" ? i.command : "";
  const w = /(^|\s)(--watch|-w|--ui|watch|dev|serve|storybook|start-server)(?=\s|$)/i.test(c);
  return Boolean(c.trim() && (!w || /\s--run\b|\bvitest\s+run\b/i.test(c)) && parseShellChain(c).some(isChk));
}
export function rewriteBgRunToolGuidelines(g: Record<string, string[]> | undefined): void {
  if (!Array.isArray(g?.bg_run)) return;
  let hit = false;
  const sub = (l: string) => l.replace("scripts, tests, dev", "scripts, dev");
  g.bg_run = g.bg_run.map((l) => (/use bg_run instead of bash/i.test(l) ? ((hit = true), BG_RUN_GUIDELINE) : sub(l)));
  if (!hit && !g.bg_run.includes(BG_RUN_GUIDELINE)) g.bg_run.unshift(BG_RUN_GUIDELINE);
}
export function rewriteCodemodeToolGuidelines(g: Record<string, string[]> | undefined): void {
  if (!g) return;
  const cur = Array.isArray(g.codemode) ? g.codemode : (g.codemode = []);
  for (const line of CODEMODE_GUIDELINES) if (!cur.includes(line)) cur.push(line);
}
export function suppressAdvisorGuidelinesForBuild(o: PromptOpts | undefined): void {
  if (o?.sections) delete o.sections.advisor_invocation_settings;
  if (Array.isArray(o?.toolGuidelines?.ask_advisor)) o.toolGuidelines.ask_advisor = [ADVISOR_BUILD_GUIDELINE];
}
export const isDisallowedCoordinatorSubagent = (t: string, i: Rec): boolean =>
  t === "Agent" && /^(review|builder|general-purpose|plan)$/i.test(trim(i.subagent_type));
export const isBlockingSubagentWait = (t: string, i: Rec): boolean => t === "get_subagent_result" && i.wait === true;
export const isMaskedCheckCommand = (t: string, i: Rec): boolean =>
  bashSome(t, i, (s, k, all) => {
    const n = all[k + 1];
    if (!n || !isChk(s)) return false;
    if (s.delim === ";" && n.cmd === "echo") return /^(ok|done|pass)$/i.test(n.args[0] ?? "");
    if (s.delim === "||" || s.delim === ";") {
      if (/^(true|:)$/.test(n.cmd)) return true;
      if (s.delim === "||" && n.cmd === "echo") {
        const after = all[k + 2];
        const fails = after && (after.cmd === "false" || (after.cmd === "exit" && after.args[0] !== "0"));
        return !fails;
      }
      return false;
    }
    return /^\|&?$/.test(s.delim) && n.cmd === "grep" && n.args.includes("-v");
  });
/** A check piped into `tail`, whose exit status the pipeline hides unless `pipefail` is set. (`head` is skipped because `pipefail` causes false SIGPIPE exit 141 on passing checks.) */
const pipesCheckToTail = (c: string) =>
  parseShellChain(c).some((s, k, all) => isChk(s) && /^\|&?$/.test(s.delim) && all[k + 1]?.cmd === "tail");
/** Prepends `set -o pipefail` so `<check> | tail` keeps the check's failing exit status without SIGPIPE false positives on `head`. */
export function preservePipeFailure(i: Rec): void {
  const c = typeof i.command === "string" ? i.command : "";
  if (c && !/\bpipefail\b|\bPIPESTATUS\b/.test(c) && pipesCheckToTail(c)) i.command = `set -o pipefail\n${c}`;
}
const PKG_INSTALL = /^(install|i|ci|add|update|up|upgrade|remove|rm|uninstall|un|prune|dedupe|rebuild)$/i;
/** Installing through a worktree's symlinked `node_modules` rewrites the main checkout's install. */
export function isSymlinkedInstallCommand(t: string, i: Rec, cwd?: string): boolean {
  if (t !== "bash" || typeof i.command !== "string" || !cwd) return false;
  let unlinked = false;
  for (const { cmd, args } of parseShellChain(i.command)) {
    const isCorepack = cmd === "corepack" && /^(pnpm|npm|yarn)$/i.test(args[0] ?? "");
    const pm = (isCorepack ? args[0] : cmd).toLowerCase();
    const rest = isCorepack ? args.slice(1) : args;
    const sub = rest.find((a) => !a.startsWith("-")) ?? "";
    if (/^(rm|unlink)$/.test(cmd) && args.some((a) => /^(\.\/)?node_modules$/.test(a))) unlinked = true;
    else if (/^(pnpm|npm|yarn|bun)$/.test(pm) && (PKG_INSTALL.test(sub) || (pm === "yarn" && !sub)) && !unlinked)
      return hasSymlinkedNodeModules(repoRootOf(i.command, cwd));
  }
  return false;
}
const mismatch = (i: Rec, c: { model?: string; thinking?: string }) =>
  (["model", "thinking"] as const).some((k) => Boolean(c[k] && trim(i[k]) && trim(i[k]) !== c[k]));
export function isMismatchedSubagentOverride(t: string, i: Rec, cwd?: string, s?: RepoSetup): boolean {
  const r = t === "Agent" && (cwd || s) ? trim(i.subagent_type) : "";
  return Boolean(r && r !== "scout" && mismatch(i, resolveAgentConfig(s ?? loadRepoSetup(cwd!), r)));
}
export const isRootFindCommand = (t: string, i: Rec): boolean =>
  bashSome(t, i, ({ cmd, args }) => {
    const p = cmd === "find" ? args.filter((a) => a !== "--" && !/^-([HLP]|O\d+)$/.test(a)) : [];
    const end = p.findIndex((a) => /^[-!(]/.test(a));
    return (end < 0 ? p : p.slice(0, end)).some((a) => /^(\/|~\/?|\$\{?HOME\}?|\/(home|usr|opt|etc|var)\/?)$/.test(a));
  });
export const isReviewerBranchDiff = (t: string, i: Rec): boolean =>
  bashSome(t, i, ({ cmd, args }) => {
    if (cmd !== "git") return false;
    let k = 0;
    const val = /^-(C|c|-git-dir|-work-tree|-namespace|-super-prefix|-config-env)$/;
    while (k < args.length && args[k].startsWith("-")) k += val.test(args[k]) ? 2 : 1;
    return args[k] === "diff" && !args.slice(k + 1).some((a) => /^--(name-(only|status)|numstat|stat|check)$/.test(a));
  });
export const isReviewerWholeSuite = (t: string, i: Rec): boolean =>
  bashSome(t, i, ({ cmd, args }) => {
    const pm = PM.test(cmd) && (args[0] === "test" || (args[0] === "run" && args[1] === "test"));
    const node = /^(node|tsx)$/.test(cmd) && args.includes("--test");
    const suite = pm || node || cmd === "pytest" || (cmd === "vitest" && args[0] === "run");
    return suite && !args.some((a) => TG.test(a) || (cmd === "go" && /^\.\/[^.]/.test(a)));
  });
export function injectRepoPathIntoCommand(i: Rec, cwd?: string, load: (d: string) => RepoSetup = loadRepoSetup): void {
  const cmd = typeof i.command === "string" ? i.command : "";
  if (!cwd || !cmd.trim()) return;
  const root = repoRootOf(cmd, cwd);
  const hasRepo = [".nvmrc", ".pi/setup.json", "node_modules/.bin"].some((f) => existsSync(join(root, f)));
  const needsPath = hasRepo || /\boutputty\b/.test(cmd);
  const p = needsPath ? buildChildEnv(root, { PATH: "" }, undefined, load(root)).PATH : "";
  const needsPnpmEnv = hasRepo || /\b(pnpm|corepack)\b/.test(cmd);
  const v = "pnpm_config_verify_deps_before_run";
  const vars = [
    ...(p && !/^\s*(export\s+)?PATH=/.test(cmd) ? [`PATH="${p.replace(/([\\"$`])/g, "\\$1")}:$PATH"`] : []),
    ...(needsPnpmEnv && !/\bCI=/.test(cmd) ? ['CI="${CI:-true}"'] : []),
    ...(needsPnpmEnv && !new RegExp(`\\b${v}=`).test(cmd) ? [`${v}="\${${v}:-false}"`] : []),
  ];
  if (vars.length) i.command = `export ${vars.join(" ")}\n${cmd}`;
}
function walkTodos(root: Rec, keys: readonly string[], includeRoot = true): Rec[] {
  const out: Rec[] = [];
  const visit = (x: Rec) => {
    out.push(x);
    for (const k of keys) if (Array.isArray(x[k])) (x[k] as unknown[]).forEach((c) => sh.isRecord(c) && visit(c));
  };
  for (const c of !includeRoot && Array.isArray(root.tasks) ? root.tasks : [root]) if (sh.isRecord(c)) visit(c);
  return out;
}
const TODO_STATUS_ALIASES: Record<string, string> = {
  done: "completed",
  complete: "completed",
  todo: "pending",
  open: "pending",
  doing: "in_progress",
  active: "in_progress",
  working: "in_progress",
  cancel: "cancelled",
  canceled: "cancelled",
};
export function normalizeTodoInput(t: string, i: Rec): void {
  if (!/^(todo|mcp__piqado__todo_manage)$/.test(t)) return;
  const clean = (v: unknown) => (typeof v === "string" ? v.replace(/^#(?=[A-Za-z0-9_-]+)/, "").trim() : v);
  const lk = /^(blocked|addBlocked|removeBlocked)By$|^(add_|remove_)?blocked_by$/;
  for (const r of walkTodos(i, ["updates", ...TODO_K]))
    for (const [k, v] of Object.entries(r))
      if (/^(id|todo_id|parentId|parent_id)$/.test(k) && typeof v === "string") r[k] = clean(v);
      else if (lk.test(k) && Array.isArray(v)) r[k] = v.map(clean);
      else if (k === "status" && typeof v === "string") {
        const mapped = TODO_STATUS_ALIASES[v.trim().toLowerCase()];
        if (mapped) r[k] = mapped;
      }
}
export function validateBuildTodoGranularity(i: Rec): string | undefined {
  if (String(i.action ?? "") !== "create") return undefined;
  for (const x of walkTodos(i, TODO_K, false)) {
    const k = trim(x.kind).toLowerCase();
    if (k !== "step" && k !== "fix") continue;
    if (!trim(x.description)) return STEP_MISSING_DOD_REFUSED;
    if (k === "step" && (trim(x.subject).match(/[^,\s][^,]*/g)?.length ?? 0) >= 3) return STEP_TOO_COARSE_REFUSED;
  }
}
function latestStop(ev: Pick<AgentBeforeSettleEvent, "context"> | undefined, ctx?: Partial<ExtensionContext>) {
  const c = ev?.context?.contextMessages;
  const mgr = ctx?.sessionManager as { getBranch?: () => unknown[] } | undefined;
  const list = Array.isArray(c) && c.length ? c : (mgr?.getBranch?.() ?? []);
  for (let k = list.length - 1; k >= 0; k--) {
    const r = list[k] as Rec | undefined;
    const m = r?.role ? r : r?.type === "message" && sh.isRecord(r.message) ? r.message : undefined;
    if (m?.role === "assistant") return { text: sh.extractText(m.content).trim(), stopReason: trim(m.stopReason) };
  }
  return { text: "" };
}

const isPlanDepthPrompt = (v: unknown) => /^\s*Plan depth analysis\b/i.test(String(v ?? ""));
const isPlanDraftEdit = (tool: string, i: Rec): boolean => {
  const [p, cmd, code] = [String(i.path ?? ""), String(i.command ?? ""), String(i.code ?? "")];
  if (/^(edit|write)$/.test(tool)) return /(^|[\\/])tmp[\\/].*\.(md|mjs|js|cjs|ts|mts)$/i.test(p);
  if (tool === "bash") {
    return (
      /(?:>|tee\s+).*tmp\/\S+\.md\b/i.test(cmd) || /(?:^|[;&|]\s*)(?:node|tsx|python3?|bash|sh)\s+\S*tmp\//i.test(cmd)
    );
  }
  if (tool === "codemode")
    return /tmp\/[^\s"'`]+\.md\b/i.test(code) && /\b(?:tools\.(?:write|edit)|writeFileSync)\s*\(/i.test(code);
  if (tool === "Agent" && !/^reviewer(-neon)?$/i.test(trim(i.subagent_type))) {
    return /\btmp\/[^\s"'`]*\.md\b|\btmp\/rewrites\b/i.test(String(i.prompt ?? ""));
  }
  return false;
};
function hasTmpMarkdownDraft(cwd?: string): boolean {
  if (!cwd) return false;
  const walk = (dir: string, depth: number): boolean => {
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isFile() && /\.md$/i.test(e.name)) return true;
        if (e.isDirectory() && depth > 0 && walk(join(dir, e.name), depth - 1)) return true;
      }
    } catch {}
    return false;
  };
  return walk(join(cwd, "tmp"), 2);
}

export function attachBuildGuards(pi: ExtensionAPI, deps: OutputtyDeps): void {
  const s = {
    build: false,
    plan: false,
    rev: false,
    pr: false,
    prEver: false,
    dr: false,
    stop: false,
    ui: 0,
    cmp: false,
    str: 0,
  };
  const t = { r: 0, l: 0, s: 0, d: false, td: false, pf: false, u: 0, id: null as string | null };
  const oracles = new Set<string>();
  const resetT = (id: string | null = null) => (
    Object.assign(t, { r: 0, l: 0, s: 0, d: false, td: false, pf: false, u: 0, id }),
    oracles.clear()
  );
  const isRev = (n: unknown) => typeof n === "string" && /^review-/i.test(n.trim());
  const isPlan = (n: unknown) => typeof n === "string" && /(?:^|-)plan-/i.test(n.trim());
  const sname = (ctx?: Partial<ExtensionContext>) => ctx?.sessionManager?.getSessionName?.();
  const u1 = deps.bus.on(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, () => (s.cmp = true));
  const u2 = deps.bus.on(OUTPUTTY_EVENTS.COMPACT_DONE, () => ((s.cmp = false), (s.str = 0)));
  const applyMergeMode = (v: unknown) => {
    if (hasGoAheadDirective(v)) s.stop = false;
    else if (hasStopDirective(v)) s.stop = true;
  };
  const applyPlanTool = (tool: string, i: Rec, cwd?: string) => {
    const ticketDraftEdit = isPlanDraftEdit(tool, i);
    const role = tool === "Agent" ? trim(i.subagent_type) : "";
    const code = String(i.code ?? "");
    const hasResume = Boolean(trim(i.resume));
    const isCodemodeReviewer =
      tool === "codemode" &&
      /\btools\.Agent\s*\(/.test(code) &&
      /subagent_type\s*:\s*["']reviewer(-neon)?["']/i.test(code) &&
      !/Plan depth analysis/i.test(code) &&
      (!/\bresume\s*:/.test(code) || s.prEver);
    const isStep8TicketReviewer =
      (/^reviewer(-neon)?$/i.test(role) && !isPlanDepthPrompt(i.prompt) && (!hasResume || s.prEver)) ||
      isCodemodeReviewer;
    if (ticketDraftEdit) s.dr = true;
    if (isStep8TicketReviewer) {
      const hasDrafts = s.dr || hasTmpMarkdownDraft(cwd);
      s.pr = hasDrafts;
      if (hasDrafts) s.prEver = true;
    } else if (ticketDraftEdit) {
      s.pr = false;
    }
  };
  const syncFromBranch = (ctx?: Partial<ExtensionContext>) => {
    const mgr = ctx?.sessionManager as { getBranch?: () => unknown[] } | undefined;
    for (const entry of mgr?.getBranch?.() ?? []) {
      const r = entry as Rec | undefined;
      const m = r?.role ? r : r?.type === "message" && sh.isRecord(r.message) ? r.message : undefined;
      if (m?.role === "user") applyMergeMode(sh.extractText(m.content));
      else if (m?.role === "assistant" && Array.isArray(m.content)) {
        for (const p of m.content) {
          if (sh.isRecord(p) && p.type === "toolCall" && typeof p.name === "string" && sh.isRecord(p.arguments)) {
            applyPlanTool(p.name, p.arguments, ctx?.cwd);
            if (
              /^(todo|mcp__piqado__todo_manage)$/.test(p.name) &&
              trim(p.arguments.action).toLowerCase() === "create"
            ) {
              for (const x of walkTodos(p.arguments, TODO_K, false)) {
                const k = trim(x.kind).toLowerCase();
                if (k === "step" || k === "fix") t.s++;
              }
            }
            if (
              /^(edit|write)$/.test(p.name) &&
              /(^|[\\/])tmp[\\/]preflight-plan\.md$/i.test(String(p.arguments.path ?? ""))
            ) {
              t.pf = true;
            }
          }
        }
      }
    }
  };
  const sync = (ctx?: Partial<ExtensionContext>, sys?: unknown, user?: unknown) => {
    const n = sname(ctx);
    if (sh.isBuildSessionName(n) || /<skill\b[^>]*\bname="build"/i.test(String(user ?? ""))) s.build = true;
    if (isPlan(n) || /<skill\b[^>]*\bname="plan"/i.test(String(user ?? ""))) s.plan = true;
    if (isRev(n) || /You are a read-only .*specialist reviewer/i.test(String(sys ?? ""))) s.rev = true;
    if (user !== undefined) applyMergeMode(user);
  };
  pi.on("session_start", (_e, ctx) => {
    const n = sname(ctx);
    (Object.assign(s, {
      build: sh.isBuildSessionName(n),
      plan: isPlan(n),
      rev: isRev(n),
      pr: false,
      prEver: false,
      dr: false,
      stop: false,
      ui: 0,
      cmp: false,
      str: 0,
    }),
      resetT(),
      syncFromBranch(ctx));
  });
  pi.on("session_compact", (_e, ctx) => {
    if (sh.isBuildSessionName(sname(ctx))) s.build = true;
    (oracles.clear(), (s.cmp = false), (s.str = 0));
  });
  pi.on("session_shutdown", () => void (u1?.(), u2?.()));
  pi.on("before_agent_start", (ev, ctx) => {
    sync(ctx, ev.systemPrompt, (ev as { prompt?: unknown }).prompt);
    const opts = ev.systemPromptOptions as PromptOpts | undefined;
    if (opts?.toolGuidelines) {
      for (const k of ["read", "edit", "write"]) if (Array.isArray(opts.toolGuidelines[k])) opts.toolGuidelines[k] = [];
    }
    (rewriteBgRunToolGuidelines(opts?.toolGuidelines),
      rewriteCodemodeToolGuidelines(opts?.toolGuidelines),
      s.build && suppressAdvisorGuidelinesForBuild(opts));
    if (typeof ev.systemPrompt !== "string") return;
    const r = ctx?.cwd ? (deps.config.load(ctx.cwd)?.agents?.rules ?? []) : [];
    const p1 = r.length && !ev.systemPrompt.includes("<repo_agent_rules>") ? `\n\n${fmtRules(r)}` : "";
    const p2 = s.build && !ev.systemPrompt.includes("<build_automation>") ? `\n\n${BUILD_AUTOMATION}` : "";
    const p3 = s.plan && !s.build && !ev.systemPrompt.includes("<plan_automation>") ? `\n\n${PLAN_AUTOMATION}` : "";
    if (p1 || p2 || p3) return { systemPrompt: ev.systemPrompt + p1 + p2 + p3 };
  });
  pi.on("tool_call", (ev, ctx) => {
    sync(ctx);
    const i = (ev.input ?? {}) as Rec;
    const tool = ev.toolName;
    const setup = ctx?.cwd ? deps.config.load(ctx.cwd) : undefined;
    normalizeTodoInput(tool, i);
    if (s.build && /^(todo|mcp__piqado__todo_manage)$/.test(tool)) {
      const err = validateBuildTodoGranularity(i);
      if (err) return { block: true, reason: err };
      const act = trim(i.action).toLowerCase();
      if (act === "update" || act === "delete" || act === "clear") ((t.td = false), (t.u += 1));
      const ks = act === "create" ? walkTodos(i, TODO_K, false).map((x) => trim(x.kind).toLowerCase()) : [];
      ks.forEach((k) => (k === "layer" ? t.l++ : (k === "step" || k === "fix") && t.s++));
    }
    if (s.build && tool === "codemode") {
      const code = String(i.code ?? "");
      if (/todo_manage[\s\S]*["'](?:update|delete|clear)["']/i.test(code)) ((t.td = false), (t.u += 1));
      if (/todo_manage[\s\S]*["']create["'][\s\S]*["'](?:step|fix)["']/i.test(code)) t.s += 1;
    }
    const editPath = String(i.path ?? "");
    const preflightEdit =
      (/^(edit|write)$/.test(tool) && /(^|[\\/])tmp[\\/]preflight-plan\.md$/i.test(editPath)) ||
      (tool === "bash" && /(?:>|tee\s+).*tmp\/preflight-plan\.md\b/.test(String(i.command ?? ""))) ||
      (tool === "codemode" && /preflight-plan\.md/i.test(String(i.code ?? "")));
    if (s.build && preflightEdit) t.pf = true;
    const hasPreflightPlan = t.pf || Boolean(ctx?.cwd && existsSync(join(ctx.cwd, "tmp", "preflight-plan.md")));
    const codeEdit = /^(edit|write)$/.test(tool) && !/(^|[\\/])tmp[\\/]/.test(editPath);
    const role = tool === "Agent" ? trim(i.subagent_type) : "";
    const isReviewerAgent = /^reviewer(-neon)?$/.test(role);
    const cfg = role && setup ? resolveAgentConfig(setup, role) : undefined;
    const oracle = isOracleRulingCall(tool, i);
    const gitCommit =
      s.build && !s.rev && bashSome(tool, i, ({ cmd, args }) => cmd === "git" && args.includes("commit"));
    const revOrPub =
      s.build &&
      !s.rev &&
      ((tool === "bash" &&
        /\b(?:outputty\s+build\s+layer|layer\.(?:ts|mjs))\s+publish\b|\b(?:outputty\s+build\s+review-prep|review-prep\.(?:ts|mjs))\b/.test(
          String(i.command ?? ""),
        )) ||
        isReviewerAgent);
    const mrg = s.build && t.d && tool === "github_pr_stack" && String(i.action ?? "") === "merge";
    const planFile =
      s.plan &&
      !s.build &&
      !sh.isSubagentChild(ctx, deps.env) &&
      !s.pr &&
      tool === "github_ticket" &&
      /^(create|edit|batch)$/.test(String(i.action ?? ""));
    const bad =
      cfg && role !== "scout" && mismatch(i, cfg)
        ? `Refused: ${role} uses ${cfg.model ?? ""}/${cfg.thinking ?? ""}`
        : "";
    const refusal =
      (s.build && !hasPreflightPlan && codeEdit && PREFLIGHT_REQUIRED_REFUSED) ||
      (s.build && t.s === 0 && codeEdit && LAYER_NEEDS_STEPS_REFUSED) ||
      (gitCommit && t.td && TODO_SYNC_BEFORE_COMMIT_REFUSED) ||
      (revOrPub && (t.td || (t.s >= 2 && t.u === 0)) && TODO_SYNC_BEFORE_REVIEW_REFUSED) ||
      (mrg && MERGE_NEEDS_VALIDATOR_REFUSED) ||
      (planFile && PLAN_NEEDS_REVIEWER_REFUSED) ||
      (isRootFindCommand(tool, i) && FIND_ROOT_REFUSED) ||
      (s.rev && isReviewerBranchDiff(tool, i) && REVIEWER_GIT_DIFF_REFUSED) ||
      (s.rev && isReviewerWholeSuite(tool, i) && REVIEWER_WHOLE_SUITE_REFUSED) ||
      (isBackgroundTestOrCheckCall(tool, i) && BG_TESTS_REFUSED) ||
      (isMaskedCheckCommand(tool, i) && MASKED_CHECK_REFUSED) ||
      (isSymlinkedInstallCommand(tool, i, ctx?.cwd) && SYMLINKED_INSTALL_REFUSED) ||
      bad ||
      (s.build && tool === "ask_advisor" && ADVISOR_IN_BUILD_REFUSED) ||
      (s.build && isDisallowedCoordinatorSubagent(tool, i) && COORDINATOR_SUBAGENT_REFUSED) ||
      (s.build && isBlockingSubagentWait(tool, i) && BLOCKING_SUBAGENT_WAIT_REFUSED) ||
      (s.build && tool === "read" && extSkill(i.path, ctx?.cwd, "plan") && PLAN_INLINE_REFUSED) ||
      (oracle && t.r >= getMaxOracleRulings(deps.env, ctx?.cwd, setup) && ORACLE_RULING_LIMIT_REFUSED);
    if (refusal) return { block: true, reason: refusal };
    if (tool === "bash") (preservePipeFailure(i), injectRepoPathIntoCommand(i, ctx?.cwd, (d) => deps.config.load(d)));
    if (s.build && codeEdit) t.td = true;
    t.d = s.build && codeEdit ? true : isReviewerAgent ? false : t.d;
    // Fresh non-depth reviewer after ticket drafts (including script/subagent-generated tmp/**/*.md) unlocks filing/batch; .json manifests never invalidate review.
    if (!s.build && !sh.isSubagentChild(ctx, deps.env)) applyPlanTool(tool, i, ctx?.cwd);
    if (cfg) {
      (!i.model && cfg.model && (i.model = cfg.model), !i.thinking && cfg.thinking && (i.thinking = cfg.thinking));
      if (cfg.rules.length && typeof i.prompt === "string" && !i.prompt.includes("<repo_agent_rules>"))
        i.prompt = `${fmtRules(cfg.rules)}\n\n${i.prompt}`;
    }
    if (tool === "read" && extSkill(i.path, ctx?.cwd, "build")) return void (s.build = true);
    if (tool === "read" && extSkill(i.path, ctx?.cwd, "plan")) return void (s.plan = true);
    const u = /^(bash|codemode)$/.test(tool) ? sh.parseUnwrapCommand(tool === "bash" ? i.command : i.code) : null;
    if (u) return void ((s.build = true), (s.str = 0), !u.isLayer && u.ticket !== t.id && resetT(u.ticket));
    if (oracle) ((t.r += 1), typeof ev.toolCallId === "string" && ev.toolCallId && oracles.add(ev.toolCallId));
  });
  pi.on("tool_execution_end", (e) => {
    if (e.toolName === "Agent" && oracles.delete(String(e.toolCallId ?? "")) && e.isError && t.r > 0) t.r--;
  });
  pi.on("input", (e) => {
    const txt = typeof e?.text === "string" ? e.text.trim() : "";
    ((s.str = 0),
      applyMergeMode(txt),
      /^\/skill:build\b/i.test(txt) && (s.build = true),
      /^\/skill:plan\b/i.test(txt) && (s.plan = true));
    return { action: "continue" };
  });
  pi.on("ui_prompt_start", () => void (s.ui += 1));
  pi.on("ui_prompt_end", () => void (s.ui = Math.max(0, s.ui - 1)));
  pi.on("agent_settled", () => void (s.cmp = false));
  pi.on("agent_before_settle", (ev, ctx) => {
    sync(ctx);
    if (!s.build || s.rev || sh.isSubagentChild(ctx, deps.env) || ev.outcome !== "completed" || ev.continue) return;
    if (ev.context?.pendingMessages?.length || s.ui || s.cmp || s.str >= 6 || deps.subagents.hasActive()) return;
    const last = latestStop(ev, ctx);
    if ((last.stopReason && last.stopReason !== "stop") || !last.text) return;
    const requireMerge = sh.isBuildSessionName(sname(ctx)) && !s.stop;
    if (hasTerminalBuildVerdict(last.text, { allowPass: !requireMerge })) return;
    const c =
      requireMerge && hasTerminalBuildVerdict(last.text) ? BUILD_MERGE_CONTINUE_PROMPT : BUILD_AUTO_CONTINUE_PROMPT;
    const msg = { type: "custom_message" as const, customType: "outputty-build-continue", content: c, display: false };
    return (s.str++, { entries: [...ev.entries, msg], continue: true });
  });
}
