/** Plans a pi session in Herdr: name, tab, worktree, model, thinking level, and first message. */

export const NEON = "antigravity/gemini-4-neon";
export const HYDROGEN = "antigravity/gemini-4-hydrogen";

/** Collapses runs of whitespace and newlines to a single space. */
export function flatten(text) {
  return text.replace(/\s+/g, " ").trim();
}

/** Lowest `<repo>-builder-<k>` name not currently held by a running agent. */
export function nextBuilderName(repo, agentNames) {
  for (let k = 1; ; k++) if (!agentNames.includes(repo + "-builder-" + k)) return repo + "-builder-" + k;
}

/** Highest number `k` among the repo's builders, or 0 when none exists. */
export function lastBuilderNumber(repo, agentNames) {
  const numbers = agentNames
    .map((name) => new RegExp("^" + repo + "-builder-(\\d+)$").exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]));
  return numbers.length ? Math.max(...numbers) : 0;
}

function need(request, ...fields) {
  const missing = fields.filter((field) => !request[field] || !String(request[field]).trim());
  if (missing.length) throw new Error("the " + request.case + " case needs --" + missing.join(" and --"));
}

/** Extracts Why and What from a ticket's last `needs-planning:` comment or its title + Problem line. */
export function reasonFromTicket(ticket) {
  const marked = [...ticket.comments].reverse().find((comment) => comment.body.startsWith("needs-planning:"));
  const why = marked && /\*\*Why:\*\*\s*(.+)/.exec(marked.body)?.[1];
  const what = marked && /\*\*What:\*\*\s*(.+)/.exec(marked.body)?.[1];
  if (why && what) return { why, what };
  const problem = /##\s*Problem\s*\n+([^\n]+)/i.exec(ticket.body || "")?.[1];
  return problem ? { why: ticket.title, what: problem } : null;
}

/** The first message that runs one skill with its arguments. */
function runSkill(skill, args) {
  return "/skill:" + skill + " " + args;
}

/** The first message of a build session: the build skill, the tickets it names (none for every buildable one), the feature branch and the go-ahead. */
function buildPrompt(request, tickets) {
  const parts = [tickets, "Feature branch: " + request.feature, request.goAhead ? "GO-AHEAD " + request.feature : ""];
  return runSkill("build", flatten(parts.join(" ")));
}

function askForPlanSkill(args) {
  return runSkill("plan", args);
}

function planPrompt(request) {
  const basePrefix = request.base && request.base !== "main" ? "Base: " + flatten(request.base) + ". " : "";
  if (request.idea) return askForPlanSkill(basePrefix + flatten(request.idea));
  need(request, "ticket", "why", "what");
  const sentence = (text) => flatten(text).replace(/\.$/, "");
  return askForPlanSkill(
    request.ticket + " " + basePrefix + "Why: " + sentence(request.why) + ". What: " + sentence(request.what) + ".",
  );
}

const CASES = {
  build(request, repo, names) {
    need(request, "ticket", "feature");
    const fast = request.complexity === "simple" || request.complexity === "standard";
    const model = request.model || (fast ? HYDROGEN : NEON);
    return {
      name: nextBuilderName(repo, names),
      label: "",
      placement: "agents",
      worktree: "ticket-" + request.ticket,
      model,
      thinking: request.thinking || "medium",
      prompt: buildPrompt(request, request.ticket),
    };
  },
  "build-loop"(request, repo, names) {
    need(request, "feature");
    return {
      name: nextBuilderName(repo, names),
      label: "",
      placement: "agents",
      worktree: "build-loop",
      model: NEON,
      thinking: "medium",
      prompt: buildPrompt(request, ""),
    };
  },
  orchestrator(request, repo) {
    const fallback = "List the open tickets per the tracker skill and start what is buildable.";
    return {
      name: repo + "-orchestrator",
      label: "",
      placement: "agents",
      worktree: "",
      model: HYDROGEN,
      thinking: "",
      prompt: flatten(request.prompt || fallback),
    };
  },
  research(request) {
    need(request, "slug", "topic");
    return {
      name: "research-" + request.slug,
      label: "(research) " + request.slug,
      placement: "tab",
      worktree: "research-" + request.slug,
      model: NEON,
      thinking: "high",
      prompt: runSkill("research", flatten(request.topic)),
    };
  },
  plan(request) {
    const id = request.ticket || request.slug;
    need({ ...request, id }, "id");
    // A fork of a headless planner's run asks the user only what it left open.
    if (request.fork) need(request, "ticket");
    return {
      name: "plan-" + id,
      label: "(plan) " + id,
      placement: "tab",
      worktree: "plan-" + id,
      model: NEON,
      thinking: "",
      fork: request.fork ?? "",
      prompt: request.fork ? runSkill("plan", request.ticket + " resume") : planPrompt(request),
    };
  },
  proto(request) {
    const id = request.ticket || request.slug;
    need({ ...request, id }, "id");
    const subject = request.ticket ? request.ticket : flatten(request.idea || request.slug);
    return {
      name: "proto-" + id,
      label: "(proto) " + id,
      placement: "tab",
      worktree: "proto-" + id,
      model: HYDROGEN,
      thinking: "",
      prompt: runSkill("prototype", subject),
    };
  },
};

const BUILD_CASES = ["build", "build-loop"];

/** True for sessions that plan, prototype or research (never builders). */
export function isPlanningSession(agentName) {
  return /^(plan|proto|research)/.test(agentName);
}

/** Prevents a planning session from spawning a build session. */
export function forbidBuildFrom(caseName, ownName) {
  if (BUILD_CASES.includes(caseName) && ownName && isPlanningSession(ownName))
    throw new Error("a planning session never starts a build: " + ownName + " files its ticket and stops");
}

/** Builds the session descriptor for `request`, validating its required fields. */
export function planSession(request, repo, agentNames) {
  const make = CASES[request.case];
  if (!make) throw new Error("unknown case " + request.case + ", expected " + Object.keys(CASES).join("|"));
  return { base: request.base || "main", ...make(request, repo, agentNames) };
}

/**
 * Returns CLI arguments passed to `pi` after `--` in `herdr agent start --kind pi`. The first message is sent
 * separately with `herdr agent prompt`, so a `/skill:` line runs as the command it is.
 */
export function piArgs(session) {
  const args = ["--name", session.name];
  if (session.model) args.push("--model", session.model);
  if (session.thinking) args.push("--thinking", session.thinking);
  if (session.fork) args.push("--fork", session.fork);
  return args;
}
