/** Parses ticket body fields, send-back prompts, and labels. */
const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const section = (body: string, re: RegExp) => re.exec(body)?.[1] ?? "";
const UPDATE_OR_DELETE_RE =
  /\b(refactor\w*|rewrit\w*|decoupl\w*|dissolv\w*|supersed\w*|consolidat\w*|deprecat\w*)\b|\b(updat\w*|chang\w*|replac\w*|migrat\w*|switch\w*|convert\w*|renam\w*|mov\w*|simplif\w*|eliminat\w*|remov\w*|delet\w*|drop\w*|strip\w*|rip\s+out)\b[^\n.]{0,60}\b(legacy|old|existing|previous|current|dual|parallel|bridge|shim|wrapper|facade|class|plugin|module|file|code|path|api|hook|engine|stack|cache|helper|adapter|pattern|implementation|system|handler|behavior|config|format|schema|endpoint|command|flag)\b/i;
const ABSENCE_CMD_RE =
  /`[^`]*(?:test\s+!\s*-[efds]|!\s*(?:test|rg|grep|git\s+grep)\b|existsSync\([^)]*\)\s*(?:===?\s*false|\)\s*process\.exit)|!\s*fs\.existsSync)[^`]*`|`[^`]*(?:\brg\b|\bgrep\b|\bgit\s+grep\b)[^`]*`[^\n]*(?:returns?\s+0\b|\b0\s+match|=\s*0\b|\bno\s+match|\bempty\b|\babsent\b|\bprints?\s+0\b)/i;

export const baseOf = (body: string): string => /^- Base: `([^`]+)`/m.exec(body)?.[1] ?? "main";
export const hasDoneWhen = (body: string): boolean => /Done when\**\s*:?\s*\n+([^\n#][^\n]*)/i.test(body);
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
export const hasOldCodeDeletionCheck = (doneLines: string[]): boolean => doneLines.some((l) => ABSENCE_CMD_RE.test(l));
export function labelFor(body: string, title = ""): "needs-planning" | "ready" {
  if (openQuestions(body).length > 0) return "needs-planning";
  const done = section(body, /^#{2,3} \**Done when\**\s*\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/m)
    .split("\n")
    .filter((l) => /^\s*- /.test(l) && !/<[^>\s][^>]*>/.test(l));
  if (!done.length) {
    throw new Error(
      "a ticket with no open question needs its Done when checks; list what is undecided under Assumptions to file it needs-planning",
    );
  }
  if (isRefactorTicket(body, title) && !hasOldCodeDeletionCheck(done)) {
    throw new Error(
      "update/refactor/deletion tickets must include runnable old-code deletion / non-existence checks in Done when (e.g. `test ! -e <old-path>` or repo-wide `rg ...` returning 0 matches)",
    );
  }
  return "ready";
}
export function featureLabel(branch?: string): string {
  const slug = (branch ?? "").replace(/^feature\//, "");
  if (!slug) throw new Error("a ticket needs the feature it targets, as --feature feature/<slug>");
  return `feature:${slug}`;
}
