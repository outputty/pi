import type { AgentBeforeSettleEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseShell } from "shell-quote";
import { buildChildEnv } from "../skills/build/scripts/lib/env.ts";
import { loadRepoSetup, resolveAgentConfig, type RepoSetup } from "../skills/build/scripts/lib/setup.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "./lib/deps.ts";
import * as sh from "./lib/shared.ts";
export { isBuildSessionName } from "./lib/shared.ts";

type Rec = Record<string, unknown>;
type Env = Record<string, string | undefined>;
type Seg = { delim: string; cmd: string; args: string[] };
type PromptOpts = { sections?: Record<string, string>; toolGuidelines?: Record<string, string[]> };
const HERDR = join(dirname(fileURLToPath(import.meta.url)), "../skills/herdr/scripts/session.ts");
const TODO_K = ["tasks", "steps", "subtasks"];
const BINS =
  /^(vitest|jest|mocha|ava|pytest|playwright|cypress|rspec|phpunit|tsc|tsgo|tsrs|eslint|oxlint|biome|prettier|knip|ruff|mypy|pyright|flake8|clippy|shellcheck)$/;
const PM = /^(pnpm|npm|npx|yarn|bun|bunx|deno|cargo|go|uv|poetry)$/;
const PKG_CHK = /^(tests?|test:[\w:-]+|(check|lint|format)(:[\w:-]+)?|type-?check|fmt|verify|vet|ci)$/i;
const VRE = /^([-*•]\s*)?(`+|\*{1,2})?VERDICT:\s*(MERGED|PASS|CLOSED)\b|\/skill:init\s+review\b\.?\s*(`+|\*{1,2})?$/i;
const TG = /^--(project|filter)(=|$)|^-(k|run)$|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(__tests__|tests?)\/\S+/;
export const BUILD_AUTO_CONTINUE_PROMPT = "No VERDICT: use respond, steer_session rules, continue to VERDICT.";
export const PLAN_INLINE_REFUSED = `Refused: plan in Herdr: node ${HERDR} plan --slug <slug> --base <branch>.`;
export const ORACLE_RULING_LIMIT_REFUSED = "Refused: oracle budget used; fix in-ticket (§1) or file follow-up (§2).";
export const BG_RUN_GUIDELINE = "Use bash (not bg_run) for tests/checks; reserve bg_run for servers/watchers.";
export const CODEMODE_GUIDELINES = [
  "QuickJS VM only (no node:fs/require/import/process/fetch): use tools.* only; every tools.<name>() returns a plain string (not { output }); ALL_TOOLS is Array<{ name, description }>.",
  "Always use Promise.allSettled (never Promise.all) so one ENOENT/offset error does not abort the batch; filter/slice inside JS and return compact JSON instead of raw file dumps.",
] as const;
export const BG_TESTS_REFUSED = "Refused: run tests/checks in bash, not bg_run (servers/watchers only).";
export const ADVISOR_BUILD_GUIDELINE = "Do not call ask_advisor in a build session; follow the planned ticket.";
export const ADVISOR_IN_BUILD_REFUSED = "Refused: no ask_advisor in build; follow ticket plan or blocked.md §1-2.";
export const COORDINATOR_SUBAGENT_REFUSED = "Refused: no meta-review coordinator; fan out parallel reviewer Agents.";
export const BLOCKING_SUBAGENT_WAIT_REFUSED = "Refused: no wait:true on get_subagent_result; end turn instead.";
export const MASKED_CHECK_REFUSED = "Refused: do not mask check failures (|| true, ; true, | grep -v).";
export const FIND_ROOT_REFUSED = "Refused: do not run find across /, ~, /home, /usr, or /opt.";
export const REVIEWER_GIT_DIFF_REFUSED = "Refused in reviewer: read $TMP_DIR/diffs/*.patch instead of git diff.";
export const REVIEWER_WHOLE_SUITE_REFUSED = "Refused in reviewer: run targeted tests from $TMP_DIR/brief.md only.";
export const LAYER_NEEDS_STEPS_REFUSED =
  "Refused: create atomic step todos via mcp__piqado__todo_manage (with DoD) before editing code.";
export const STEP_MISSING_DOD_REFUSED = "Refused: every step/fix todo requires a concrete Definition of Done.";
export const STEP_TOO_COARSE_REFUSED = "Refused: step subject bundles comma-separated concerns; split it.";
export const MERGE_NEEDS_VALIDATOR_REFUSED = "Refused: run independent validator (reviewer) before layer.ts merge.";
export const TODO_SYNC_BEFORE_COMMIT_REFUSED =
  "Refused: update mcp__piqado__todo_manage (action: 'update', todo_id, status: 'completed'/'in_progress') before git commit.";
export const TODO_SYNC_BEFORE_REVIEW_REFUSED =
  "Refused: sync mcp__piqado__todo_manage (mark completed steps done and review step in_progress) before publish/review.";
export const DEFAULT_REVIEWER_MAX_TURNS = 40;
export const DEFAULT_REVIEWER_NEON_MAX_TURNS = 50;
export const DEFAULT_WORKER_MAX_TURNS = 60;
export const PLAN_NEEDS_REVIEWER_REFUSED =
  "Refused: run an adversarial reviewer (reviewer-neon / reviewer) on the drafted ticket(s) before filing.";
const BUILD_AUTOMATION = `<build_automation>
- Treat the ticket as a Goal in a subagent Ralph loop: read \`tmp/build-brief-<n>.md\` from \`unwrap.ts\` first (already scopes \`Drafted against\` drift to ticket files), create atomic \`kind: "step"\` todos in \`mcp__piqado__todo_manage\`, delegate disjoint implementation/fix steps to worker subagents via \`Agent({ subagent_type: "general-purpose", ... })\`, then validate with independent \`reviewer\` subagents (\`<= 3\` grouped axes on round 1; reserve \`reviewer-neon\` for \`complexity: high\`, stacked PRs, or escalations). Add EVERY surviving feedback item as an atomic \`kind: "fix"\` todo, run \`review-prep.ts --since <prev-headSha>\`, and re-validate with **1-2 scoped \`reviewer\`s** on only the cited fixes + incremental diff until \`VERDICT: PASS\`.
- Trust live LSP/Oxlint diagnostics attached to \`edit\`/\`write\` during micro-edits; run targeted step tests per step and full \`step-check.ts --typecheck\` once per layer before publish/review.
- Never game LOC caps by stripping TSDocs/docstrings or cosmetically renaming helpers instead of inlining/deleting them. For any update, refactor, or deletion, explicitly verify the old files, symbols, shims, parallel paths, and mechanisms are gone (\`test ! -e\`, repo-wide \`rg ... = 0\`).
- Batch truncated \`get_subagent_result\` fetches in one \`codemode\` \`Promise.allSettled\` turn; skip \`get_subagent_result\` when \`<task-notification>\` is untruncated.
- Never pause mid-build for summaries; report via \`respond\` and continue until \`VERDICT: MERGED\`, \`VERDICT: PASS\`, or \`VERDICT: CLOSED\`.
- Persist any recurring bug, lint/typecheck trap, dependency, or review rule immediately via \`steer_session({ action: 'add', rule: '...' })\`.
</build_automation>`;
const trim = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isStatic = (v: string) => !/^[$~]|[*?[\]]/.test(v);
const fmtRules = (r: string[]) => `<repo_agent_rules>\n${r.map((x) => `- ${x}`).join("\n")}\n</repo_agent_rules>`;
const skillRe = (n: string) => new RegExp(`(^|[\\\\/])skills[\\\\/]${n}[\\\\/]SKILL\\.md$`);
const extSkill = (p: unknown, c: string | undefined, k: string) =>
  typeof p === "string" && skillRe(k).test(p) && (!c || resolve(c, p) !== join(resolve(c), "skills", k, "SKILL.md"));
function parseShellChain(command: string): Seg[] {
  const flat = command.replace(/\\\r?\n/g, " ");
  const norm = flat.replace(/'[^']*'|"[^"\\]*(?:\\.[^"\\]*)*"|(?:^|(?<=\s))#[^\r\n]*|\r?\n/g, (m) =>
    /^['"]/.test(m) ? m : m[0] === "#" ? "" : " ; ",
  );
  const segs: Seg[] = [];
  const toks: string[] = [];
  const flush = (delim: string) => {
    const a = toks.splice(0);
    const i = a.findIndex((t) => !/^([A-Za-z_]\w*=.*|env|command|time|nice)$/.test(t));
    if (i >= 0) segs.push({ delim, cmd: a[i].split("/").pop()!.toLowerCase(), args: a.slice(i + 1) });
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
  const f = PM.test(cmd) ? (/^(run|exec|dlx|x)$/i.test(args[0] ?? "") ? args[1] : args[0]) : "";
  return Boolean(f && (BINS.test(f.split("/").pop()!.toLowerCase()) || PKG_CHK.test(f)));
}
export const hasTerminalBuildVerdict = (s: string) => VRE.test(s.trim().split(/\r?\n/).at(-1)?.trim() ?? "");
export const readsBuildSkill = (p: unknown): boolean => typeof p === "string" && skillRe("build").test(p);
export const readsPlanSkill = (p: unknown): boolean => typeof p === "string" && skillRe("plan").test(p);
export const isOracleRulingCall = (t: string, i: Rec): boolean =>
  t === "Agent" && i.subagent_type === "oracle" && !/\bticket\s+#?\d+\s*,\s*auto\b/i.test(String(i.prompt ?? ""));
export const getReviewerMaxTurns = (role: string, setup?: RepoSetup): number =>
  setup?.limits?.reviewerMaxTurns ??
  (role === "reviewer-neon" ? DEFAULT_REVIEWER_NEON_MAX_TURNS : DEFAULT_REVIEWER_MAX_TURNS);
export const getWorkerMaxTurns = (setup?: RepoSetup): number =>
  setup?.limits?.workerMaxTurns ?? DEFAULT_WORKER_MAX_TURNS;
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
  t === "Agent" && /^review$/i.test(trim(i.subagent_type));
export const isBlockingSubagentWait = (t: string, i: Rec): boolean => t === "get_subagent_result" && i.wait === true;
export const isMaskedCheckCommand = (t: string, i: Rec): boolean =>
  bashSome(t, i, (s, k, all) => {
    const n = all[k + 1];
    if (!n || !isChk(s)) return false;
    if (s.delim === ";" && n.cmd === "echo") return /^(ok|done|pass)$/i.test(n.args[0] ?? "");
    if (s.delim === "||" || s.delim === ";") return /^(true|:)$/.test(n.cmd) || (s.delim === "||" && n.cmd === "echo");
    return /^\|&?$/.test(s.delim) && (/^(tail|head)$/.test(n.cmd) || (n.cmd === "grep" && n.args.includes("-v")));
  });
const mismatch = (i: Rec, c: { model?: string; thinking?: string }) =>
  (["model", "thinking"] as const).some((k) => Boolean(c[k] && trim(i[k]) && trim(i[k]) !== c[k]));
export function isMismatchedSubagentOverride(t: string, i: Rec, cwd?: string, s?: RepoSetup): boolean {
  const r = t === "Agent" && (cwd || s) ? trim(i.subagent_type) : "";
  return Boolean(r && mismatch(i, resolveAgentConfig(s ?? loadRepoSetup(cwd!), r)));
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
  if (!cwd || !cmd.trim() || /^\s*(export\s+)?PATH=/.test(cmd)) return;
  const root = repoRootOf(cmd, cwd);
  if (![".nvmrc", ".pi/setup.json", "node_modules/.bin"].some((f) => existsSync(join(root, f)))) return;
  const p = buildChildEnv(root, { PATH: "" }, undefined, load(root)).PATH;
  if (p) i.command = `export PATH="${p.replace(/([\\"$`])/g, "\\$1")}:$PATH"\n${cmd}`;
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
export function normalizeTodoInput(t: string, i: Rec): void {
  if (!/^(todo|mcp__piqado__todo_manage)$/.test(t)) return;
  const clean = (v: unknown) => (typeof v === "string" ? v.replace(/^#(?=[A-Za-z0-9_-]+)/, "").trim() : v);
  const lk = /^(blocked|addBlocked|removeBlocked)By$|^(add_|remove_)?blocked_by$/;
  for (const r of walkTodos(i, ["updates", ...TODO_K]))
    for (const [k, v] of Object.entries(r))
      if (/^(id|todo_id|parentId|parent_id)$/.test(k) && typeof v === "string") r[k] = clean(v);
      else if (lk.test(k) && Array.isArray(v)) r[k] = v.map(clean);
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

export function attachBuildGuards(pi: ExtensionAPI, deps: OutputtyDeps): void {
  const s = { build: false, plan: false, rev: false, pr: false, ui: 0, cmp: false, str: 0 };
  const t = { r: 0, l: 0, s: 0, d: false, td: false, u: 0, id: null as string | null };
  const oracles = new Set<string>();
  const resetT = (id: string | null = null) => (
    Object.assign(t, { r: 0, l: 0, s: 0, d: false, td: false, u: 0, id }),
    oracles.clear()
  );
  const isRev = (n: unknown) => typeof n === "string" && /^review-/i.test(n.trim());
  const isPlan = (n: unknown) => typeof n === "string" && /(?:^|-)plan-/i.test(n.trim());
  const sname = (ctx?: Partial<ExtensionContext>) => ctx?.sessionManager?.getSessionName?.();
  const u1 = deps.bus.on(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, () => (s.cmp = true));
  const u2 = deps.bus.on(OUTPUTTY_EVENTS.COMPACT_DONE, () => ((s.cmp = false), (s.str = 0)));
  const sync = (ctx?: Partial<ExtensionContext>, sys?: unknown, user?: unknown) => {
    const n = sname(ctx);
    if (sh.isBuildSessionName(n) || /<skill\b[^>]*\bname="build"/i.test(String(user ?? ""))) s.build = true;
    if (isPlan(n) || /<skill\b[^>]*\bname="plan"/i.test(String(user ?? ""))) s.plan = true;
    if (isRev(n) || /You are a read-only .*specialist reviewer/i.test(String(sys ?? ""))) s.rev = true;
  };
  pi.on("session_start", (_e, ctx) => {
    const n = sname(ctx);
    (Object.assign(s, {
      build: sh.isBuildSessionName(n),
      plan: isPlan(n),
      rev: isRev(n),
      pr: false,
      ui: 0,
      cmp: false,
      str: 0,
    }),
      resetT());
  });
  pi.on("session_compact", (_e, ctx) => {
    if (sh.isBuildSessionName(sname(ctx))) s.build = true;
    (oracles.clear(), (s.cmp = false), (s.str = 0));
  });
  pi.on("session_shutdown", () => void (u1?.(), u2?.()));
  pi.on("before_agent_start", (ev, ctx) => {
    sync(ctx, ev.systemPrompt, (ev as { prompt?: unknown }).prompt);
    const opts = ev.systemPromptOptions as PromptOpts | undefined;
    (rewriteBgRunToolGuidelines(opts?.toolGuidelines),
      rewriteCodemodeToolGuidelines(opts?.toolGuidelines),
      s.build && suppressAdvisorGuidelinesForBuild(opts));
    if (typeof ev.systemPrompt !== "string") return;
    const r = ctx?.cwd ? (deps.config.load(ctx.cwd)?.agents?.rules ?? []) : [];
    const p1 = r.length && !ev.systemPrompt.includes("<repo_agent_rules>") ? `\n\n${fmtRules(r)}` : "";
    const p2 = s.build && !ev.systemPrompt.includes("<build_automation>") ? `\n\n${BUILD_AUTOMATION}` : "";
    if (p1 || p2) return { systemPrompt: ev.systemPrompt + p1 + p2 };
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
    if (
      s.build &&
      tool === "codemode" &&
      /todo_manage[\s\S]*["'](?:update|delete|clear)["']/i.test(String(i.code ?? ""))
    )
      ((t.td = false), (t.u += 1));
    const editPath = String(i.path ?? "");
    const codeEdit = /^(edit|write)$/.test(tool) && !/(^|[\\/])tmp[\\/]/.test(editPath);
    const draftEdit = /^(edit|write)$/.test(tool) && /(^|[\\/])(tmp|plans)[\\/].*\.md$/i.test(editPath);
    const role = tool === "Agent" ? trim(i.subagent_type) : "";
    const isReviewerAgent = /^reviewer(-neon)?$/.test(role);
    const isWorkerAgent = /^(general-purpose|builder)$/i.test(role);
    const cfg = role && setup ? resolveAgentConfig(setup, role) : undefined;
    const oracle = isOracleRulingCall(tool, i);
    const gitCommit =
      s.build && !s.rev && bashSome(tool, i, ({ cmd, args }) => cmd === "git" && args.includes("commit"));
    const revOrPub =
      s.build &&
      !s.rev &&
      ((tool === "bash" && /\b(layer\.(ts|mjs)\s+publish|review-prep\.(ts|mjs))\b/.test(String(i.command ?? ""))) ||
        isReviewerAgent);
    const mrg = s.build && t.d && tool === "bash" && /\blayer\.(ts|mjs)\s+merge\b/.test(String(i.command ?? ""));
    const planFile =
      s.plan &&
      !s.build &&
      !sh.isSubagentChild(ctx, deps.env) &&
      !s.pr &&
      tool === "bash" &&
      /\btickets\.(ts|mjs)\s+(file|batch)\b/.test(String(i.command ?? ""));
    const bad = cfg && mismatch(i, cfg) ? `Refused: ${role} uses ${cfg.model ?? ""}/${cfg.thinking ?? ""}` : "";
    const refusal =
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
      bad ||
      (s.build && tool === "ask_advisor" && ADVISOR_IN_BUILD_REFUSED) ||
      (s.build && isDisallowedCoordinatorSubagent(tool, i) && COORDINATOR_SUBAGENT_REFUSED) ||
      (s.build && isBlockingSubagentWait(tool, i) && BLOCKING_SUBAGENT_WAIT_REFUSED) ||
      (s.build && tool === "read" && extSkill(i.path, ctx?.cwd, "plan") && PLAN_INLINE_REFUSED) ||
      (oracle && t.r >= getMaxOracleRulings(deps.env, ctx?.cwd, setup) && ORACLE_RULING_LIMIT_REFUSED);
    if (refusal) return { block: true, reason: refusal };
    if (tool === "bash") injectRepoPathIntoCommand(i, ctx?.cwd, (d) => deps.config.load(d));
    if (s.build && codeEdit) t.td = true;
    t.d = s.build && codeEdit ? true : isReviewerAgent ? false : t.d;
    if (s.plan) s.pr = isReviewerAgent ? true : draftEdit ? false : s.pr;
    if (isReviewerAgent || isWorkerAgent) {
      const maxT = isReviewerAgent ? getReviewerMaxTurns(role, setup) : getWorkerMaxTurns(setup);
      if (typeof i.max_turns !== "number" || !Number.isFinite(i.max_turns) || i.max_turns <= 0 || i.max_turns > maxT)
        i.max_turns = maxT;
    }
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
    ((s.str = 0), /^\/skill:build\b/i.test(txt) && (s.build = true), /^\/skill:plan\b/i.test(txt) && (s.plan = true));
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
    if ((last.stopReason && last.stopReason !== "stop") || !last.text || hasTerminalBuildVerdict(last.text)) return;
    const c = BUILD_AUTO_CONTINUE_PROMPT;
    const msg = { type: "custom_message" as const, customType: "outputty-build-continue", content: c, display: false };
    return (s.str++, { entries: [...ev.entries, msg], continue: true });
  });
}
