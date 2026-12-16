/** Which of the listed tickets the build starts now, and why each other one waits or goes back. */

/**
 * Splits tickets into the ones to start now and the ones to skip, each with its reason.
 *
 * Each ticket is one builder and one PR. A ticket that shares a path with one started before it waits for that
 * one's merge, so two builders never edit the same file.
 *
 * Args:
 *   infos: the tickets in build order, each { number, closed, onFeature, openBlockers, gone, paths }.
 *
 * Returns:
 *   { take: number[], skip: { ticket, reason, why }[] }; reason is "done", "blocked", "outdated" or "overlap".
 *
 * Examples:
 *   orchestratePick([ticket 1 on a.ts, ticket 2 on a.ts, ticket 3 on b.ts])
 *   // { take: [1, 3], skip: [{ ticket: 2, reason: "overlap", why: "a.ts is also in #1, which starts first" }] }
 */
export function orchestratePick(infos) {
  const { taken, skip } = placeTickets(infos);
  return { take: taken.map((info) => info.number), skip };
}

/** Takes each ticket in order unless it cannot start or shares a path with one taken before it. */
function placeTickets(infos) {
  const taken = [];
  const skip = [];
  for (const info of infos) {
    const rejection = findRejection(info) ?? findOverlap(info, taken);
    if (rejection) skip.push({ ticket: info.number, ...rejection });
    else taken.push(info);
  }
  return { taken, skip };
}

/** The reason a ticket cannot start at all, or null when it can. */
function findRejection(info) {
  // A closed ticket, or one a merged PR on the feature branch closes, has nothing left to build.
  if (info.closed || info.onFeature) return { reason: "done", why: "closed, or its PR merged into the feature branch" };
  // An open blocker means the ticket is not buildable yet, so it waits.
  if (info.openBlockers.length) return { reason: "blocked", why: "open blockers " + listNumbers(info.openBlockers) };
  // A path the plan read that is gone from the feature branch breaks a premise, so planning decides.
  if (info.gone.length) return { reason: "outdated", why: info.gone.join(", ") + " gone from the feature branch" };
  return null;
}

const READ_ONLY_DOCS = new Set(["prd.md", "trd.md", "glossary.md", "code.md", "README.md", "AGENTS.md", "CLAUDE.md"]);

/** Returns whether builders may edit `filePath` and therefore cannot run in parallel when two tickets name it. */
export function isEditableOverlapPath(filePath) {
  if (READ_ONLY_DOCS.has(filePath)) return false;
  if (filePath.startsWith("docs/")) return false;
  return true;
}

/** Why a ticket waits for one taken before it that shares a path, or null when it shares none. */
function findOverlap(info, taken) {
  for (const other of taken) {
    const path = info.paths.find((candidate) => isEditableOverlapPath(candidate) && other.paths.includes(candidate));
    // Two builders on one file resolve each other's conflicts, so the later ticket waits for the earlier merge.
    if (path) return { reason: "overlap", why: path + " is also in #" + other.number + ", which starts first" };
  }
  return null;
}

/** Writes ticket numbers as "#1, #2". */
function listNumbers(numbers) {
  return numbers.map((number) => "#" + number).join(", ");
}
