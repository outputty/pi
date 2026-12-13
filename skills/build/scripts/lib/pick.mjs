/** Which of the listed tickets the build starts now, in which batches, and why each other one waits or goes back. */

/** Tickets one builder builds in one session, one stacked PR each. */
export const BATCH_SIZE = 3;

/**
 * Splits tickets into batches to build now and the ones to skip, each with its reason.
 *
 * Tickets that edit a shared path go into one batch, built in order by one builder as the layers of one stack, so
 * they never conflict; a ticket that shares no path starts its own batch. A batch holds at most `BATCH_SIZE`
 * tickets, and a `stack` ticket, already several layers, is a batch alone; a ticket that would join a full batch or a
 * stack waits.
 *
 * Args:
 *   infos: the tickets in build order, each { number, closed, onFeature, openBlockers, gone, paths, stack }.
 *
 * Returns:
 *   { batches: number[][], take: number[], skip: { ticket, reason, why }[] }; take lists every batched ticket in
 *   order; reason is "done", "blocked", "outdated" or "overlap".
 *
 * Examples:
 *   orchestratePick([ticket 1 on a.ts, ticket 2 on a.ts, ticket 3 on b.ts])
 *   // { batches: [[1, 2], [3]], take: [1, 2, 3], skip: [] }
 */
export function orchestratePick(infos) {
  const { batches, skip } = placeTickets(infos);
  return {
    batches: batches.map((batch) => batch.map((info) => info.number)),
    take: batches.flat().map((info) => info.number),
    skip,
  };
}

/** Places each ticket in order: into a batch it shares a path with, into a new batch, or into the skip list. */
function placeTickets(infos) {
  const batches = [];
  const skip = [];
  for (const info of infos) {
    const rejection = findRejection(info) ?? placementRejection(info, batches);
    if (rejection) skip.push({ ticket: info.number, ...rejection });
  }
  return { batches, skip };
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

/** Adds the ticket to the batch it shares a path with, or to a new one; returns why it waits when it cannot join. */
function placementRejection(info, batches) {
  const shared = findOverlap(info, batches);
  if (!shared) {
    batches.push([info]);
    return null;
  }
  // A stack ticket is several layers already, and a full batch is as long as one session builds well.
  if (info.stack || shared.batch.some((other) => other.stack) || shared.batch.length >= BATCH_SIZE)
    return {
      reason: "overlap",
      why: shared.path + " is also in #" + shared.ticket + ", whose batch is full or a stack",
    };
  shared.batch.push(info);
  return null;
}

/** The first batch holding a ticket that shares a path with this one, with that path and ticket; null when none. */
function findOverlap(info, batches) {
  for (const batch of batches) {
    for (const other of batch) {
      const path = info.paths.find((candidate) => other.paths.includes(candidate));
      if (path) return { batch, path, ticket: other.number };
    }
  }
  return null;
}

/** Writes ticket numbers as "#1, #2". */
function listNumbers(numbers) {
  return numbers.map((number) => "#" + number).join(", ");
}
