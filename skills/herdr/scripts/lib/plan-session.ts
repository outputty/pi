/** Plans a pi session in Herdr: name, tab, worktree, model/thinking from `.pi/setup.json`, and prompt. */
import { resolveAgentConfig, type RepoSetup } from "../../../lib/setup.ts";

type ReqA = "ticket" | "idea" | "slug" | "topic" | "why" | "what" | "base";
type ReqB = "feature" | "fork" | "prompt" | "complexity" | "model" | "thinking";
export type SessionRequest = { case: string; goAhead?: boolean } & Partial<Record<ReqA | ReqB, string>>;
type SessKey = "base" | "name" | "label" | "worktree" | "model" | "thinking" | "prompt";
export type PlannedSession = Record<SessKey, string> & { placement: "agents" | "tab"; fork?: string };
type CaseSpec = Partial<PlannedSession> & { name: string; role: string; prompt: string; modelRole?: string };

export const flatten = (text: string): string => text.replace(/\s+/g, " ").trim();
export const isPlanningSession = (agentName: string): boolean => /^(plan|proto|research)/.test(agentName);
export function nextBuilderName(repo: string, agentNames: readonly string[]): string {
  for (let k = 1; ; k++) if (!agentNames.includes(`${repo}-builder-${k}`)) return `${repo}-builder-${k}`;
}
export function lastBuilderNumber(repo: string, agentNames: readonly string[]): number {
  const p = `${repo}-builder-`;
  const nums = agentNames.map((n) => (n.startsWith(p) ? n.slice(p.length) : "")).filter((s) => /^\d+$/.test(s));
  return nums.length ? Math.max(...nums.map(Number)) : 0;
}
function need(request: Record<string, any>, ...fields: string[]): void {
  const missing = fields.filter((f) => !request[f] || !String(request[f]).trim());
  if (missing.length) throw new Error(`the ${request.case} case needs --${missing.join(" and --")}`);
}
export function reasonFromTicket(t: { title: string; body?: string; comments: Array<{ body: string }> }) {
  const m = [...t.comments].reverse().find((c) => c.body.startsWith("needs-planning:"));
  const [why, what] = [m && /\*\*Why:\*\*\s*(.+)/.exec(m.body)?.[1], m && /\*\*What:\*\*\s*(.+)/.exec(m.body)?.[1]];
  if (why && what) return { why, what };
  const problem = /##\s*Problem\s*\n+([^\n]+)/i.exec(t.body || "")?.[1];
  return problem ? { why: t.title, what: problem } : null;
}
function planPrompt(r: SessionRequest): string {
  const basePrefix = r.base && r.base !== "main" ? `Base: ${flatten(r.base)}. ` : "";
  if (r.idea) return `/skill:plan ${basePrefix}${flatten(r.idea)}`;
  need(r, "ticket", "why", "what");
  const s = (t: string) => flatten(t).replace(/\.$/, "");
  return `/skill:plan ${r.ticket} ${basePrefix}Why: ${s(r.why!)}. What: ${s(r.what!)}.`;
}
const needId = (r: SessionRequest) => (need({ ...r, id: r.ticket || r.slug }, "id"), (r.ticket || r.slug)!);
const sk = (k: string, a: string) => `/skill:${k} ${a}`;
const tab = (c: string, id: string, role: string, prompt: string, fork?: string): CaseSpec => {
  const base = { name: `${c}-${id}`, label: `(${c}) ${id}`, placement: "tab" as const, worktree: `${c}-${id}` };
  return { ...base, role, prompt, ...(fork !== undefined && { fork }) };
};
const ORCH =
  "List the open tickets via github_ticket({ action: 'list' }) and start what is buildable. Whenever a builder reports a filed needs-planning ticket, relay its #<n> and plain-English blocker summary directly instead of leaving an unexplained blocker.";
const CASES: Record<string, (r: SessionRequest, repo: string, names: readonly string[]) => CaseSpec> = {
  build(r, repo, names) {
    need(r, "ticket", "feature");
    const fast = r.complexity === "simple" || r.complexity === "standard";
    const go = r.goAhead ? `GO-AHEAD ${r.feature}` : "";
    const prompt = sk("build", flatten(`${r.ticket} Feature branch: ${r.feature} ${go}`));
    const name = nextBuilderName(repo, names);
    return { name, worktree: `ticket-${r.ticket}`, role: "builder", prompt, ...(fast && { modelRole: "builderFast" }) };
  },
  orchestrator: (r, repo) => ({
    name: `${repo}-orchestrator`,
    role: "orchestrator",
    prompt: flatten(r.prompt || ORCH),
  }),
  research: (r) => (
    need(r, "slug", "topic"),
    tab("research", r.slug!, "researcher", sk("research", flatten(r.topic!)))
  ),
  plan: (r) => {
    const prompt = r.fork ? (need(r, "ticket"), sk("plan", `${r.ticket} resume`)) : planPrompt(r);
    return tab("plan", needId(r), "planner", prompt, r.fork ?? "");
  },
  proto: (r) => tab("proto", needId(r), "proto", sk("prototype", r.ticket || flatten(r.idea || r.slug!))),
};
export function forbidBuildFrom(caseName: string, ownName?: string): void {
  if (caseName === "build" && ownName && isPlanningSession(ownName))
    throw new Error(`a planning session never starts a build: ${ownName} files its ticket and stops`);
}
export function planSession(r: SessionRequest, repo: string, names: readonly string[], setup?: Partial<RepoSetup>) {
  const make = CASES[r.case];
  if (!make) throw new Error(`unknown case ${r.case}, expected ${Object.keys(CASES).join("|")}`);
  const { role, modelRole, ...rest } = make(r, repo, names);
  const rc = (k: string) => resolveAgentConfig(setup as RepoSetup | undefined, k);
  const model = r.model || (modelRole && rc(modelRole).model) || rc(role).model || "";
  const thinking = r.thinking || (modelRole && rc(modelRole).thinking) || rc(role).thinking || "";
  const base = r.base || (r.case === "build" && r.feature ? r.feature : "main");
  return { base, label: "", placement: "agents", worktree: "", ...rest, model, thinking } as PlannedSession;
}
export function piArgs(s: Pick<PlannedSession, "name" | "model" | "thinking" | "fork">): string[] {
  const extra = (["model", "thinking", "fork"] as const).flatMap((k) => (s[k] ? [`--${k}`, s[k]!] : []));
  return ["--name", s.name, ...extra];
}
