/** Parses ticket body fields, send-back prompts, and labels. */
const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const section = (body: string, re: RegExp) => re.exec(body)?.[1] ?? "";
const UPDATE_OR_DELETE_RE =
  /\b(refactor\w*|rewrit\w*|decoupl\w*|dissolv\w*|supersed\w*|consolidat\w*|deprecat\w*)\b|\b(updat\w*|chang\w*|replac\w*|migrat\w*|switch\w*|convert\w*|renam\w*|mov\w*|simplif\w*|eliminat\w*|remov\w*|delet\w*|drop\w*|strip\w*|rip\s+out)\b[^\n.]{0,60}\b(legacy|old|existing|previous|current|dual|parallel|bridge|shim|wrapper|facade|class|plugin|module|file|code|path|api|hook|engine|stack|cache|helper|adapter|pattern|implementation|system|handler|behavior|config|format|schema|endpoint|command|flag)\b/i;
const NEGATIVE_NONE_RE = /^\s*-\s*(?:\*\*)?Negative(?::\*\*|\*\*:|:)\s*none\b/i;
const NEGATIVE_OUTCOME_RE =
  /^\s*-\s*(?:\*\*)?Negative(?::\*\*|\*\*:|:)\s*(?!none\b)\S|\b(removed?|delet\w*|eliminat\w*|gone|absent|no\s+longer|cease\s+to\s+exist|must\s+not\s+exist|cannot\s+exist|zero\s+\S+\s+remain|dropped|dissolv\w*|stripped|banned|no\s+(?:legacy|old|compat|fallback|parallel|dual)\b)\b/i;
const DRAFT_PATCH_ANCHOR_RE = /^\s*[-*]\s*(?:\*\*)?(?:Files|Drafted against)(?:\*\*)?:/im;

export const baseOf = (body: string): string => /^- Base:\s*`?([^`\n]+?)`?\s*$/m.exec(body)?.[1]?.trim() ?? "main";
export const hasOutcomes = (body: string): boolean => /^#{2,3}\s+\**Outcomes\**\s*:?\s*\n+([^\n#][^\n]*)/im.test(body);
export function sendBackComment(why: string, what: string): string {
  if (!clean(why) || !clean(what)) throw new Error("send-back needs a Why and a What");
  return `needs-planning:\n**Why:** ${clean(why)}\n**What:** ${clean(what)}`;
}
export const planPrompt = (ticket: number | string, why: string, what: string): string =>
  `/skill:plan ${ticket} Why: ${clean(why).replace(/\.$/, "")}. What: ${clean(what).replace(/\.$/, "")}.`;
export const openQuestions = (body: string): string[] =>
  section(body, /^## Assumptions\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
    .split("\n")
    .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
    .filter((l) => l && !/^none\b/i.test(l) && !l.startsWith("<"));
export const isRefactorTicket = (body: string, title = ""): boolean =>
  UPDATE_OR_DELETE_RE.test(
    `${title}\n${section(body, /^## Problem\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)}\n${section(body, /^## Solution\s*\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/m)}`,
  );
export const hasNegativeOutcome = (outcomeLines: string[]): boolean =>
  outcomeLines.some((l) => !NEGATIVE_NONE_RE.test(l) && NEGATIVE_OUTCOME_RE.test(l));
export const hasDraftPatchAnchor = (body: string): boolean => DRAFT_PATCH_ANCHOR_RE.test(body);
export function labelFor(body: string, title = ""): "needs-planning" | "ready" {
  if (openQuestions(body).length > 0) return "needs-planning";
  if (hasDraftPatchAnchor(body)) {
    throw new Error(
      "tickets must be rewrite-first behavioral contracts: remove draft-time Files: and Drafted against: (use coarse Area: in Next instead)",
    );
  }
  const outcomes = section(body, /^#{2,3} \**Outcomes\**\s*\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/im)
    .split("\n")
    .filter((l) => /^\s*- /.test(l) && !/<[^>\s][^>]*>/.test(l));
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
export function computeEditLabelArgs(
  currentLabels: readonly string[],
  nextLabel: "ready" | "needs-planning",
  opts: { addLabel?: string; removeLabel?: string; keepLabels?: boolean } = {},
): string[] {
  const split = (s?: string) =>
    (s ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  const add = new Set(split(opts.addLabel));
  const rem = new Set(split(opts.removeLabel));
  const explicitReadiness = [...add, ...rem].some((l) => l === "ready" || l === "needs-planning");
  if (!opts.keepLabels && !explicitReadiness) {
    const cur = new Set(currentLabels);
    if (nextLabel === "ready") {
      if (!cur.has("ready")) add.add("ready");
      if (cur.has("needs-planning")) rem.add("needs-planning");
      if (cur.has("parked")) rem.add("parked");
    } else {
      if (!cur.has("needs-planning")) add.add("needs-planning");
      if (cur.has("ready")) rem.add("ready");
    }
  }
  return [...[...add].flatMap((l) => ["--add-label", l]), ...[...rem].flatMap((l) => ["--remove-label", l])];
}
export function featureLabel(branch?: string): string {
  const slug = (branch ?? "").replace(/^feature\//, "");
  if (!slug) throw new Error("a ticket needs the feature it targets, as --feature feature/<slug>");
  return `feature:${slug}`;
}
