/** What the build reads from a ticket: its base branch, its draft commit and whether it can be built as written. */

/** The branch in the "- Base:" line, or "main" when the ticket has none. */
export function baseOf(body) {
  const match = /^- Base: `([^`]+)`/m.exec(body);
  return match ? match[1] : "main";
}

/** True when the body has its checks: a **Done when** list, or an older ticket's **How to validate** section. */
export function hasHowToValidate(body) {
  const match = /(Done when|How to validate)\**\s*:?\s*\n+([^\n#][^\n]*)/i.exec(body);
  return Boolean(match);
}

/** The text of a send-back comment: the Why and the What, one line each, after the marker the plan session reads. */
export function sendBackComment(why, what) {
  const clean = (text) => text.replace(/\s+/g, " ").trim();
  // A comment without both parts is the empty tab the user saw, so neither may be blank.
  if (!clean(why) || !clean(what)) throw new Error("send-back needs a Why and a What");
  return "needs-planning:\n**Why:** " + clean(why) + "\n**What:** " + clean(what);
}

/** The prompt a plan session starts with for a ticket sent back. */
export function planPrompt(ticket, why, what) {
  const sentence = (text) => text.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return "/skill:plan " + ticket + " Why: " + sentence(why) + ". What: " + sentence(what) + ".";
}

/** The open questions listed under "## Assumptions": every line but blanks, "None" and the template's placeholder. */
export function openQuestions(body) {
  const section = /^## Assumptions\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body)?.[1] ?? "";
  return section
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
    .filter((line) => line && !/^none\b/i.test(line) && !line.startsWith("<"));
}

/**
 * The label a new ticket is filed with: "needs-planning" when it lists open questions, else "ready", which needs its
 * Done when checks, or an older ticket's Implementation criteria and How to validate.
 *
 * Raises:
 *   Error: for a body with no open question and no checks, which no build and no plan session could start from.
 */
export function labelFor(body) {
  if (openQuestions(body).length > 0) return "needs-planning";
  // A settled ticket with nothing to check against is a stub, the gap a later plan session would have to fill.
  const sectionLines = (heading) =>
    (
      new RegExp("^#{2,3} \\**" + heading + "\\**\\s*\\n([\\s\\S]*?)(?=^#{2,3} |(?![\\s\\S]))", "m").exec(body)?.[1] ??
      ""
    )
      .split("\n")
      .map((line) => line.trim())
      // The template's own lines are placeholders in angle brackets, not content.
      .filter((line) => line && !/<[^>\s][^>]*>/.test(line));
  // A ticket in the current template carries its whole bar as Done when checks.
  if (sectionLines("Done when").some((line) => line.startsWith("- "))) return "ready";
  // Gating, Complexity, Base and Drafted against sit in the same list but are not cases a build can check.
  const isMetadata = (line) => /^- (Gating|Complexity|Base|Drafted against):/.test(line);
  if (!sectionLines("Implementation criteria").some((line) => line.startsWith("- ") && !isMetadata(line)))
    throw new Error(
      "a ticket with no open question needs its Done when checks; list what is undecided under Assumptions to file it needs-planning",
    );
  if (sectionLines("How to validate").length === 0)
    throw new Error(
      "a ticket with no open question needs its How to validate; list what is undecided under Assumptions to file it needs-planning",
    );
  return "ready";
}
