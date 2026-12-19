/** Plans a pi session in Herdr: name, tab, worktree, optional model/thinking override from `.pi/setup.json`, and prompt. */
import type { RepoSetup } from "../../../build/scripts/lib/setup.ts";

export interface SessionRequest {
  case: string;
  ticket?: string;
  idea?: string;
  slug?: string;
  topic?: string;
  why?: string;
  what?: string;
  base?: string;
  feature?: string;
  fork?: string;
  goAhead?: boolean;
  prompt?: string;
  complexity?: string;
  model?: string;
  thinking?: string;
}

export interface PlannedSession {
  base: string;
  name: string;
  label: string;
  placement: "agents" | "tab";
  worktree: string;
  model: string;
  thinking: string;
  fork?: string;
  prompt: string;
}

/** Collapses runs of whitespace and newlines to a single space. */
export function flatten(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Lowest `<repo>-builder-<k>` name not currently held by a running agent. */
export function nextBuilderName(repo: string, agentNames: readonly string[]): string {
  for (let k = 1; ; k++) if (!agentNames.includes(repo + "-builder-" + k)) return repo + "-builder-" + k;
}

/** Highest number `k` among the repo's builders, or 0 when none exists. */
export function lastBuilderNumber(repo: string, agentNames: readonly string[]): number {
  const numbers = agentNames
    .map((name) => new RegExp("^" + repo + "-builder-(\\d+)$").exec(name))
    .filter((match): match is RegExpExecArray => Boolean(match))
    .map((match) => Number(match[1]));
  return numbers.length ? Math.max(...numbers) : 0;
}

function need(request: Record<string, any>, ...fields: string[]): void {
  const missing = fields.filter((field) => !request[field] || !String(request[field]).trim());
  if (missing.length) throw new Error("the " + request.case + " case needs --" + missing.join(" and --"));
}

/** Extracts Why and What from a ticket's last `needs-planning:` comment or its title + Problem line. */
export function reasonFromTicket(ticket: {
  title: string;
  body?: string;
  comments: Array<{ body: string }>;
}): { why: string; what: string } | null {
  const marked = [...ticket.comments].reverse().find((comment) => comment.body.startsWith("needs-planning:"));
  const why = marked && /\*\*Why:\*\*\s*(.+)/.exec(marked.body)?.[1];
  const what = marked && /\*\*What:\*\*\s*(.+)/.exec(marked.body)?.[1];
  if (why && what) return { why, what };
  const problem = /##\s*Problem\s*\n+([^\n]+)/i.exec(ticket.body || "")?.[1];
  return problem ? { why: ticket.title, what: problem } : null;
}

function runSkill(skill: string, args: string): string {
  return "/skill:" + skill + " " + args;
}

function buildPrompt(request: SessionRequest, tickets: string): string {
  const parts = [tickets, "Feature branch: " + request.feature, request.goAhead ? "GO-AHEAD " + request.feature : ""];
  return runSkill("build", flatten(parts.join(" ")));
}

function planPrompt(request: SessionRequest): string {
  const basePrefix = request.base && request.base !== "main" ? "Base: " + flatten(request.base) + ". " : "";
  if (request.idea) return runSkill("plan", basePrefix + flatten(request.idea));
  need(request, "ticket", "why", "what");
  const sentence = (text: string) => flatten(text).replace(/\.$/, "");
  return runSkill(
    "plan",
    request.ticket + " " + basePrefix + "Why: " + sentence(request.why!) + ". What: " + sentence(request.what!) + ".",
  );
}

function configuredModel(setup: Partial<RepoSetup> | undefined, role: string, fallbackRole?: string): string {
  return setup?.models?.[role] ?? (fallbackRole ? setup?.models?.[fallbackRole] : undefined) ?? "";
}

function configuredThinking(setup: Partial<RepoSetup> | undefined, role: string): string {
  return setup?.models?.thinking?.[role] ?? "";
}

const CASES: Record<
  string,
  (
    request: SessionRequest,
    repo: string,
    names: readonly string[],
    setup?: Partial<RepoSetup>,
  ) => Omit<PlannedSession, "base">
> = {
  build(request, repo, names, setup) {
    need(request, "ticket", "feature");
    const fast = request.complexity === "simple" || request.complexity === "standard";
    const model =
      request.model || (fast ? configuredModel(setup, "builderFast", "builder") : configuredModel(setup, "builder"));
    const thinking = request.thinking || configuredThinking(setup, "builder");
    return {
      name: nextBuilderName(repo, names),
      label: "",
      placement: "agents",
      worktree: "ticket-" + request.ticket,
      model,
      thinking,
      prompt: buildPrompt(request, request.ticket!),
    };
  },
  orchestrator(request, repo, _names, setup) {
    const fallback =
      "List the open tickets per the tracker skill and start what is buildable. Whenever a builder reports a filed needs-planning ticket, relay its #<n> and plain-English blocker summary directly instead of leaving an unexplained blocker.";
    return {
      name: repo + "-orchestrator",
      label: "",
      placement: "agents",
      worktree: "",
      model: request.model || configuredModel(setup, "orchestrator"),
      thinking: request.thinking || configuredThinking(setup, "orchestrator"),
      prompt: flatten(request.prompt || fallback),
    };
  },
  research(request, _repo, _names, setup) {
    need(request, "slug", "topic");
    return {
      name: "research-" + request.slug,
      label: "(research) " + request.slug,
      placement: "tab",
      worktree: "research-" + request.slug,
      model: request.model || configuredModel(setup, "researcher"),
      thinking: request.thinking || configuredThinking(setup, "researcher"),
      prompt: runSkill("research", flatten(request.topic!)),
    };
  },
  plan(request, _repo, _names, setup) {
    const id = request.ticket || request.slug;
    need({ ...request, id }, "id");
    if (request.fork) need(request, "ticket");
    return {
      name: "plan-" + id,
      label: "(plan) " + id,
      placement: "tab",
      worktree: "plan-" + id,
      model: request.model || configuredModel(setup, "planner"),
      thinking: request.thinking || configuredThinking(setup, "planner"),
      fork: request.fork ?? "",
      prompt: request.fork ? runSkill("plan", request.ticket + " resume") : planPrompt(request),
    };
  },
  proto(request, _repo, _names, setup) {
    const id = request.ticket || request.slug;
    need({ ...request, id }, "id");
    const subject = request.ticket ? request.ticket : flatten(request.idea || request.slug!);
    return {
      name: "proto-" + id,
      label: "(proto) " + id,
      placement: "tab",
      worktree: "proto-" + id,
      model: request.model || configuredModel(setup, "proto"),
      thinking: request.thinking || configuredThinking(setup, "proto"),
      prompt: runSkill("prototype", subject),
    };
  },
};

/** True for sessions that plan, prototype or research (never builders). */
export function isPlanningSession(agentName: string): boolean {
  return /^(plan|proto|research)/.test(agentName);
}

/** Prevents a planning session from spawning a build session. */
export function forbidBuildFrom(caseName: string, ownName?: string): void {
  if (caseName === "build" && ownName && isPlanningSession(ownName))
    throw new Error("a planning session never starts a build: " + ownName + " files its ticket and stops");
}

/** Builds the session descriptor for `request`, validating its required fields and reading repo model defaults. */
export function planSession(
  request: SessionRequest,
  repo: string,
  agentNames: readonly string[],
  setup?: Partial<RepoSetup>,
): PlannedSession {
  const make = CASES[request.case];
  if (!make) throw new Error("unknown case " + request.case + ", expected " + Object.keys(CASES).join("|"));
  return { base: request.base || "main", ...make(request, repo, agentNames, setup) };
}

/** Returns CLI arguments passed to `pi` after `--` in `herdr agent start --kind pi`. */
export function piArgs(session: Pick<PlannedSession, "name" | "model" | "thinking" | "fork">): string[] {
  const args = ["--name", session.name];
  if (session.model) args.push("--model", session.model);
  if (session.thinking) args.push("--thinking", session.thinking);
  if (session.fork) args.push("--fork", session.fork);
  return args;
}
