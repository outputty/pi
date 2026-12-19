/** Which of the listed tickets the build starts now, and why each other one waits or goes back. */

export interface PickTicketInfo {
  number: number;
  closed?: boolean;
  onFeature?: boolean;
  openBlockers: number[];
  gone: string[];
  paths: string[];
}

export interface PickSkip {
  ticket: number;
  reason: "done" | "blocked" | "outdated" | "overlap";
  why: string;
}

/**
 * Splits tickets into the ones to start now and the ones to skip, each with its reason.
 *
 * Each ticket is one builder and one PR. A ticket that shares a path with one started before it waits for that
 * one's merge, so two builders never edit the same file.
 */
export function orchestratePick(infos: readonly PickTicketInfo[]): { take: number[]; skip: PickSkip[] } {
  const { taken, skip } = placeTickets(infos);
  return { take: taken.map((info) => info.number), skip };
}

function placeTickets(infos: readonly PickTicketInfo[]) {
  const taken: PickTicketInfo[] = [];
  const skip: PickSkip[] = [];
  for (const info of infos) {
    const rejection = findRejection(info) ?? findOverlap(info, taken);
    if (rejection) skip.push({ ticket: info.number, ...rejection });
    else taken.push(info);
  }
  return { taken, skip };
}

function findRejection(info: PickTicketInfo): Omit<PickSkip, "ticket"> | null {
  if (info.closed || info.onFeature) return { reason: "done", why: "closed, or its PR merged into the feature branch" };
  if (info.openBlockers.length) return { reason: "blocked", why: "open blockers " + listNumbers(info.openBlockers) };
  if (info.gone.length) return { reason: "outdated", why: info.gone.join(", ") + " gone from the feature branch" };
  return null;
}

const READ_ONLY_DOCS = new Set(["prd.md", "trd.md", "glossary.md", "code.md", "README.md", "AGENTS.md", "CLAUDE.md"]);

/** Returns whether builders may edit `filePath` and therefore cannot run in parallel when two tickets name it. */
export function isEditableOverlapPath(filePath: string): boolean {
  if (READ_ONLY_DOCS.has(filePath)) return false;
  if (filePath.startsWith("docs/")) return false;
  return true;
}

function findOverlap(info: PickTicketInfo, taken: readonly PickTicketInfo[]): Omit<PickSkip, "ticket"> | null {
  for (const other of taken) {
    const path = info.paths.find((candidate) => isEditableOverlapPath(candidate) && other.paths.includes(candidate));
    if (path) return { reason: "overlap", why: path + " is also in #" + other.number + ", which starts first" };
  }
  return null;
}

function listNumbers(numbers: readonly number[]): string {
  return numbers.map((number) => "#" + number).join(", ");
}
