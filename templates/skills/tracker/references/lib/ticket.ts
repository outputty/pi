/** What the build reads from a ticket: its base branch, its draft commit and whether it can be built as written. */

/** The branch in the "- Base:" line, or "main" when the ticket has none. */
export function baseOf(body: string): string {
  const match = /^- Base: `([^`]+)`/m.exec(body);
  return match ? match[1] : "main";
}

/** True when the body has its **Done when** checks. */
export function hasDoneWhen(body: string): boolean {
  const match = /Done when\**\s*:?\s*\n+([^\n#][^\n]*)/i.exec(body);
  return Boolean(match);
}

/** The text of a send-back comment: the Why and the What, one line each, after the marker the plan session reads. */
export function sendBackComment(why: string, what: string): string {
  const clean = (text: string) => text.replace(/\s+/g, " ").trim();
  if (!clean(why) || !clean(what)) throw new Error("send-back needs a Why and a What");
  return "needs-planning:\n**Why:** " + clean(why) + "\n**What:** " + clean(what);
}

/** The prompt a plan session starts with for a ticket sent back. */
export function planPrompt(ticket: number | string, why: string, what: string): string {
  const sentence = (text: string) => text.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return "/skill:plan " + ticket + " Why: " + sentence(why) + ". What: " + sentence(what) + ".";
}

/** The open questions listed under "## Assumptions": every line but blanks, "None" and the template's placeholder. */
export function openQuestions(body: string): string[] {
  const section = /^## Assumptions\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body)?.[1] ?? "";
  return section
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
    .filter((line) => line && !/^none\b/i.test(line) && !line.startsWith("<"));
}

/** The label a new ticket is filed with: "needs-planning" or "ready". */
export function labelFor(body: string): "needs-planning" | "ready" {
  if (openQuestions(body).length > 0) return "needs-planning";
  const sectionLines = (heading: string) =>
    (
      new RegExp("^#{2,3} \\**" + heading + "\\**\\s*\\n([\\s\\S]*?)(?=^#{2,3} |(?![\\s\\S]))", "m").exec(body)?.[1] ??
      ""
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !/<[^>\s][^>]*>/.test(line));
  if (sectionLines("Done when").some((line) => line.startsWith("- "))) return "ready";
  throw new Error(
    "a ticket with no open question needs its Done when checks; list what is undecided under Assumptions to file it needs-planning",
  );
}

/** The label that ties a ticket to the feature it targets: `feature/<slug>` labels it `feature:<slug>`. */
export function featureLabel(branch?: string): string {
  const slug = (branch ?? "").replace(/^feature\//, "");
  if (!slug) throw new Error("a ticket needs the feature it targets, as --feature feature/<slug>");
  return "feature:" + slug;
}
