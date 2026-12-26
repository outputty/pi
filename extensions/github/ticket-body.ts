/** Pure ticket body parsing, validation, label sync, and ordering helpers. */

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const section = (body: string, pattern: RegExp) => pattern.exec(body)?.[1] ?? "";

const UPDATE_OR_DELETE_RE =
  /\b(refactor\w*|rewrit\w*|decoupl\w*|dissolv\w*|supersed\w*|consolidat\w*|deprecat\w*)\b|\b(updat\w*|chang\w*|replac\w*|migrat\w*|switch\w*|convert\w*|renam\w*|mov\w*|simplif\w*|eliminat\w*|remov\w*|delet\w*|drop\w*|strip\w*|rip\s+out)\b[^\n.]{0,60}\b(legacy|old|existing|previous|current|dual|parallel|bridge|shim|wrapper|facade|class|plugin|module|file|code|path|api|hook|engine|stack|cache|helper|adapter|pattern|implementation|system|handler|behavior|config|format|schema|endpoint|command|flag)\b/i;
const NEGATIVE_NONE_RE = /^\s*-\s*(?:\*\*)?Negative(?::\*\*|\*\*:|:)\s*none\b/i;
const NEGATIVE_OUTCOME_RE =
  /^\s*-\s*(?:\*\*)?Negative(?::\*\*|\*\*:|:)\s*(?!none\b)\S|\b(removed?|delet\w*|eliminat\w*|gone|absent|no\s+longer|cease\s+to\s+exist|must\s+not\s+exist|cannot\s+exist|zero\s+\S+\s+remain|dropped|dissolv\w*|stripped|banned|no\s+(?:legacy|old|compat|fallback|parallel|dual)\b)\b/i;
const DRAFT_PATCH_ANCHOR_RE = /^\s*[-*]\s*(?:\*\*)?(?:Files|Drafted against)(?:\*\*)?:/im;

export type TrackerPr = { number?: number; title?: string; state: string };
export type TrackerTicket = {
  number: number;
  title: string;
  createdAt: string;
  openBlockers: number[];
  prs: TrackerPr[];
  labels: string[];
  assignees: string[];
};

/**
 * Extracts the target base branch from a ticket body (`- Base: <branch>`).
 *
 * @example
 * const base = baseOf("## Next\n- Base: main");
 */
export const baseOf = (body: string): string => /^- Base:\s*`?([^`\n]+?)`?\s*$/m.exec(body)?.[1]?.trim() ?? "main";

/**
 * Extracts ticket numbers referenced by closing keywords (`Closes #N`, `Fixes #N`, `Resolves #N`).
 *
 * @example
 * const tickets = closingTickets("Closes #136");
 */
export const closingTickets = (body = ""): number[] => [
  ...new Set([...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map((m) => Number(m[1]))),
];

/**
 * Checks whether a ticket body contains a non-empty `### Outcomes` section.
 *
 * @example
 * const ok = hasOutcomes("### Outcomes\n- Works");
 */
export const hasOutcomes = (body: string): boolean => /^#{2,3}\s+\**Outcomes\**\s*:?\s*\n+([^\n#][^\n]*)/im.test(body);

/**
 * Formats the canonical `needs-planning` send-back comment.
 *
 * @example
 * const comment = sendBackComment("Spec conflict", "Clarify API shape");
 */
export function sendBackComment(why: string, what: string): string {
  if (!clean(why) || !clean(what)) throw new Error("halt/send-back needs a Why and a What");
  return `needs-planning:\n**Why:** ${clean(why)}\n**What:** ${clean(what)}`;
}

/**
 * Builds a `/skill:plan` prompt string for a halted ticket.
 *
 * @example
 * const prompt = planPrompt(136, "Spec conflict", "Clarify API");
 */
export const planPrompt = (ticket: number | string, why: string, what: string): string =>
  `/skill:plan ${ticket} Why: ${clean(why).replace(/\.$/, "")}. What: ${clean(what).replace(/\.$/, "")}.`;

/**
 * Extracts non-empty open questions from `## Assumptions`.
 *
 * @example
 * const qs = openQuestions("## Assumptions\n- None");
 */
export const openQuestions = (body: string): string[] =>
  section(body, /^## Assumptions\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
    .filter((line) => line && !/^none\b/i.test(line) && !line.startsWith("<"));

/**
 * Detects whether a ticket describes an update, refactor, or deletion.
 *
 * @example
 * const refactor = isRefactorTicket("## Problem\nRemove legacy wrapper");
 */
export const isRefactorTicket = (body: string, title = ""): boolean =>
  UPDATE_OR_DELETE_RE.test(
    `${title}\n${section(body, /^## Problem\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)}\n${section(body, /^## Solution\s*\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/m)}`,
  );

/**
 * Checks whether outcome lines include at least one concrete negative outcome.
 *
 * @example
 * const ok = hasNegativeOutcome(["- Old CLI ceases to exist"]);
 */
export const hasNegativeOutcome = (outcomeLines: string[]): boolean =>
  outcomeLines.some((line) => !NEGATIVE_NONE_RE.test(line) && NEGATIVE_OUTCOME_RE.test(line));

/**
 * Detects forbidden draft-time patch anchors (`Files:` or `Drafted against:`).
 *
 * @example
 * const anchored = hasDraftPatchAnchor("- Files: foo.ts");
 */
export const hasDraftPatchAnchor = (body: string): boolean => DRAFT_PATCH_ANCHOR_RE.test(body);

/**
 * Validates a ticket body and computes its readiness label (`ready` or `needs-planning`).
 *
 * @example
 * const label = labelFor("## Problem\n...\n## Assumptions\nNone\n### Outcomes\n- Works");
 */
export function labelFor(body: string, title = ""): "needs-planning" | "ready" {
  if (openQuestions(body).length > 0) return "needs-planning";
  if (hasDraftPatchAnchor(body)) {
    throw new Error(
      "tickets must be rewrite-first behavioral contracts: remove draft-time Files: and Drafted against: (use coarse Area: in Next instead)",
    );
  }
  const outcomes = section(body, /^#{2,3} \**Outcomes\**\s*\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/im)
    .split("\n")
    .filter((line) => /^\s*- /.test(line) && !/<[^>\s][^>]*>/.test(line));
  if (!outcomes.length) {
    throw new Error(
      "a ticket with no open question needs its Outcomes; list what is undecided under Assumptions to file it needs-planning",
    );
  }
  if (isRefactorTicket(body, title) && !hasNegativeOutcome(outcomes)) {
    throw new Error(
      "update/refactor/deletion tickets must include Negative outcomes naming the legacy behavior/mechanism to eliminate (Build Pre-flight derives the runnable test ! -e / rg = 0 checks)",
    );
  }
  return "ready";
}

/**
 * Computes label additions and removals for editing a ticket.
 *
 * @example
 * const delta = computeEditLabels(["needs-planning"], "ready");
 */
export function computeEditLabels(
  currentLabels: readonly string[],
  nextLabel: "ready" | "needs-planning",
  opts: { addLabels?: readonly string[]; removeLabels?: readonly string[]; keepLabels?: boolean } = {},
): { add: string[]; remove: string[] } {
  const add = new Set((opts.addLabels ?? []).map((label) => label.trim()).filter(Boolean));
  const remove = new Set((opts.removeLabels ?? []).map((label) => label.trim()).filter(Boolean));
  const explicitReadiness = [...add, ...remove].some((label) => label === "ready" || label === "needs-planning");
  if (!opts.keepLabels && !explicitReadiness) {
    const current = new Set(currentLabels);
    if (nextLabel === "ready") {
      if (!current.has("ready")) add.add("ready");
      if (current.has("needs-planning")) remove.add("needs-planning");
      if (current.has("parked")) remove.add("parked");
    } else {
      if (!current.has("needs-planning")) add.add("needs-planning");
      if (current.has("ready")) remove.add("ready");
    }
  }
  return { add: [...add], remove: [...remove] };
}

/**
 * Normalizes a feature branch name into its `feature:<slug>` GitHub label.
 *
 * @example
 * const label = featureLabel("feature/auth");
 */
export function featureLabel(branch?: string): string {
  const slug = (branch ?? "").replace(/^feature\//, "").trim();
  if (!slug) throw new Error("a ticket needs the feature it targets, as feature: 'feature/<slug>'");
  return `feature:${slug}`;
}

/**
 * Returns true when a ticket is ready, unparked, unassigned, and unblocked.
 *
 * @example
 * const buildable = isBuildable(ticket);
 */
export const isBuildable = (ticket: TrackerTicket): boolean =>
  !ticket.labels.includes("parked") &&
  ticket.labels.includes("ready") &&
  !ticket.assignees.length &&
  !ticket.openBlockers.length;

const tierOf = (ticket: TrackerTicket): number =>
  !isBuildable(ticket)
    ? 3
    : ticket.labels.includes("priority:high")
      ? 0
      : ticket.labels.includes("priority:low")
        ? 2
        : 1;

/**
 * Orders tickets with buildable high-priority items first, then newest first.
 *
 * @example
 * const sorted = orderTickets(tickets);
 */
export const orderTickets = (tickets: readonly TrackerTicket[]): TrackerTicket[] =>
  [...tickets].sort((left, right) => tierOf(left) - tierOf(right) || right.createdAt.localeCompare(left.createdAt));

/**
 * Formats the single-line status summary for a ticket.
 *
 * @example
 * const status = statusOf(ticket);
 */
export function statusOf(ticket: TrackerTicket): string {
  const has = (label: string) => ticket.labels.includes(label);
  if (has("parked") || has("needs-planning")) return has("parked") ? "parked" : "needs-planning";
  if (ticket.openBlockers.length) return `blocked by ${ticket.openBlockers.map((num) => `#${num}`).join(", ")}`;
  if (ticket.assignees.length) {
    const countState = (state: string) => ticket.prs.filter((pr) => pr.state === state).length;
    return `In Progress · ${countState("OPEN")} open PRs, ${countState("MERGED")} merged`;
  }
  return ["buildable", ["priority:high", "priority:low"].find(has)].filter(Boolean).join(" · ");
}

/**
 * Renders ordered tickets into a human-readable list.
 *
 * @example
 * const text = renderList(orderTickets(tickets));
 */
export const renderList = (ordered: readonly TrackerTicket[]): string =>
  ordered.map((ticket, index) => `${index + 1}. #${ticket.number} ${ticket.title}   ${statusOf(ticket)}`).join("\n\n");

/**
 * Groups open tickets by feature label and returns features with buildable tickets.
 *
 * @example
 * const summary = unblockedFeatures(tickets);
 */
export function unblockedFeatures(tickets: readonly TrackerTicket[]) {
  const byFeature = Map.groupBy(
    tickets,
    (ticket) => ticket.labels.find((label) => label.startsWith("feature:"))?.slice(8) ?? null,
  );
  const groups = [...byFeature].map(([feature, group]) => {
    const buildable = group.filter(isBuildable).map((ticket) => ticket.number);
    const blocked = group.filter((ticket) => ticket.openBlockers.length > 0).length;
    const planning = group.filter((ticket) => ticket.labels.includes("needs-planning")).length;
    return { feature, buildable, blocked, planning, open: group.length };
  });
  const compare = (left: (typeof groups)[0], right: (typeof groups)[0]) =>
    right.buildable.length - left.buildable.length || String(left.feature).localeCompare(String(right.feature));
  const features = groups.filter((group) => group.buildable.length > 0).sort(compare);
  return { features, waiting: groups.length - features.length };
}

/**
 * Renders unblocked feature groups into a human-readable summary.
 *
 * @example
 * const text = renderFeatures(unblockedFeatures(tickets).features);
 */
export const renderFeatures = (features: ReturnType<typeof unblockedFeatures>["features"]): string =>
  features
    .map((group, index) => {
      const counts = [
        `${group.buildable.length} buildable of ${group.open} open`,
        group.blocked && `${group.blocked} blocked`,
      ];
      const tail = [...counts, group.planning && `${group.planning} needs-planning`].filter(Boolean).join(" · ");
      return `${index + 1}. ${group.feature === null ? "no feature label" : `feature/${group.feature}`}   ${tail}`;
    })
    .join("\n\n");
