/** Plans a pi session in Herdr: name, tab, worktree, model, thinking level, and first message. */

export const OPUS = "claude-bridge/claude-opus-5-5";
export const SONNET = "claude-bridge/claude-sonnet-5-5";
export const HAIKU = "claude-bridge/claude-haiku-5-5";
const MAX_GOAL_CHARS = 4000;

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

function askForPlanSkill(args) {
  return runSkill("plan", args);
}

function planPrompt(request) {
  if (request.idea) return askForPlanSkill(flatten(request.idea));
  need(request, "ticket", "why", "what");
  const sentence = (text) => flatten(text).replace(/\.$/, "");
  return askForPlanSkill(request.ticket + " Why: " + sentence(request.why) + ". What: " + sentence(request.what) + ".");
}

const CASES = {
  build(request, repo, names) {
    need(request, "ticket", "goal", "feature");
    const prompt = [
      request.goal,
      "Feature branch: " + request.feature,
      request.goAhead ? "GO-AHEAD " + request.feature : "",
    ];
    return {
      name: nextBuilderName(repo, names),
      label: "",
      placement: "agents",
      worktree: "ticket-" + request.ticket,
      model: SONNET,
      thinking: "medium",
      prompt: flatten(prompt.join(" ")),
    };
  },
  "build-loop"(request, repo, names) {
    need(request, "goal");
    return {
      name: nextBuilderName(repo, names),
      label: "",
      placement: "agents",
      worktree: "build-loop",
      model: SONNET,
      thinking: "medium",
      prompt: flatten(request.goal),
    };
  },
  orchestrator(request, repo) {
    const fallback = "List the open tickets per the tracker skill and start what is buildable.";
    return {
      name: repo + "-orchestrator",
      label: "",
      placement: "agents",
      worktree: "",
      model: SONNET,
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
      model: OPUS,
      thinking: "high",
      prompt: runSkill("research", flatten(request.topic)),
    };
  },
  plan(request) {
    const id = request.ticket || request.slug;
    need({ ...request, id }, "id");
    return {
      name: "plan-" + id,
      label: "(plan) " + id,
      placement: "tab",
      worktree: "plan-" + id,
      model: OPUS,
      thinking: "",
      prompt: planPrompt(request),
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
      model: HAIKU,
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

/** Builds the session descriptor for `request`, validating required fields and goal length. */
export function planSession(request, repo, agentNames) {
  const make = CASES[request.case];
  if (!make) throw new Error("unknown case " + request.case + ", expected " + Object.keys(CASES).join("|"));
  const session = make(request, repo, agentNames);
  if (session.prompt.startsWith("/goal") && session.prompt.length > MAX_GOAL_CHARS)
    throw new Error("the goal line is " + session.prompt.length + " characters; keep it under " + MAX_GOAL_CHARS);
  return session;
}

/**
 * Returns CLI arguments passed to `pi` after `--` in `herdr agent start --kind pi`. The first message is sent
 * separately with `herdr agent prompt`, so a `/goal` or `/skill:` line runs as the command it is.
 */
export function piArgs(session) {
  const args = ["--name", session.name];
  if (session.model) args.push("--model", session.model);
  if (session.thinking) args.push("--thinking", session.thinking);
  return args;
}
