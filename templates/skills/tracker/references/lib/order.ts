/** Which tickets are buildable, and in what order they are listed. */

export interface TrackerTicket {
  number: number;
  title: string;
  createdAt: string;
  labels: string[];
  assignees: string[];
  openBlockers: number[];
  prs: Array<{ number?: number; title?: string; state: string }>;
}

const TIER: Record<string, number> = { "priority:high": 0, "priority:low": 2 };

const hasLabel = (ticket: Pick<TrackerTicket, "labels">, name: string) => ticket.labels.includes(name);

/** Labelled `ready` and not `parked`, with no assignee and every blocker closed. */
export function isBuildable(ticket: TrackerTicket): boolean {
  if (hasLabel(ticket, "parked")) return false;
  if (!hasLabel(ticket, "ready")) return false;
  if (ticket.assignees.length > 0) return false;
  return ticket.openBlockers.length === 0;
}

function tierOf(ticket: TrackerTicket): number {
  if (isBuildable(ticket) === false) return 3;
  const labelled = Object.keys(TIER).find((label) => hasLabel(ticket, label));
  return labelled ? TIER[labelled] : 1;
}

/** Buildable tickets first, then `priority:high`, unlabelled and `priority:low`, newest first within a tier. */
export function orderTickets(tickets: readonly TrackerTicket[]): TrackerTicket[] {
  return [...tickets].sort((a, b) => tierOf(a) - tierOf(b) || b.createdAt.localeCompare(a.createdAt));
}

/** The status words after a ticket's title in the list. */
export function statusOf(ticket: TrackerTicket): string {
  if (hasLabel(ticket, "parked")) return "parked";
  if (hasLabel(ticket, "needs-planning")) return "needs-planning";
  if (ticket.openBlockers.length) return "blocked by " + ticket.openBlockers.map((n) => "#" + n).join(", ");
  if (ticket.assignees.length) {
    const open = ticket.prs.filter((pr) => pr.state === "OPEN").length;
    const merged = ticket.prs.filter((pr) => pr.state === "MERGED").length;
    return "In Progress · " + open + " open PRs, " + merged + " merged";
  }
  const priority = ["priority:high", "priority:low"].find((label) => hasLabel(ticket, label));
  return ["buildable", priority].filter(Boolean).join(" · ");
}

/** One line per ticket, numbered, with a blank line between, in the shape of references/list.md. */
export function renderList(ordered: readonly TrackerTicket[]): string {
  return ordered
    .map((ticket, index) => index + 1 + ". #" + ticket.number + " " + ticket.title + "   " + statusOf(ticket))
    .join("\n\n");
}

const FEATURE = "feature:";

function featureOf(ticket: Pick<TrackerTicket, "labels">): string | null {
  const label = ticket.labels.find((name) => name.startsWith(FEATURE));
  return label ? label.slice(FEATURE.length) : null;
}

/** The features with a buildable ticket now, the most buildable first, and how many features have none. */
export function unblockedFeatures(tickets: readonly TrackerTicket[]) {
  const groups = [...Map.groupBy<string | null, TrackerTicket>(tickets, featureOf)].map(([feature, group]) => ({
    feature,
    buildable: group.filter(isBuildable).map((ticket) => ticket.number),
    blocked: group.filter((ticket) => ticket.openBlockers.length > 0).length,
    planning: group.filter((ticket) => hasLabel(ticket, "needs-planning")).length,
    open: group.length,
  }));
  const shown = groups
    .filter((group) => group.buildable.length > 0)
    .sort((a, b) => b.buildable.length - a.buildable.length || String(a.feature).localeCompare(String(b.feature)));
  return { features: shown, waiting: groups.length - shown.length };
}

/** One line per feature, numbered, with a blank line between, in the shape of references/list.md. */
export function renderFeatures(
  features: ReadonlyArray<{
    feature: string | null;
    buildable: number[];
    blocked: number;
    planning: number;
    open: number;
  }>,
): string {
  return features
    .map((group, index) => {
      const name = group.feature === null ? "no feature label" : "feature/" + group.feature;
      const counts = [group.buildable.length + " buildable of " + group.open + " open"];
      if (group.blocked) counts.push(group.blocked + " blocked");
      if (group.planning) counts.push(group.planning + " needs-planning");
      return index + 1 + ". " + name + "   " + counts.join(" · ");
    })
    .join("\n\n");
}
