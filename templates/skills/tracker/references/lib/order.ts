/** Which tickets are buildable, and in what order they are listed. */
type Pr = { number?: number; title?: string; state: string };
type Base = { number: number; title: string; createdAt: string; openBlockers: number[]; prs: Pr[] };
export type TrackerTicket = Base & Record<"labels" | "assignees", string[]>;
export const isBuildable = (t: TrackerTicket): boolean =>
  !t.labels.includes("parked") && t.labels.includes("ready") && !t.assignees.length && !t.openBlockers.length;
const tierOf = (t: TrackerTicket): number =>
  !isBuildable(t) ? 3 : t.labels.includes("priority:high") ? 0 : t.labels.includes("priority:low") ? 2 : 1;
export const orderTickets = (tickets: readonly TrackerTicket[]): TrackerTicket[] =>
  [...tickets].sort((a, b) => tierOf(a) - tierOf(b) || b.createdAt.localeCompare(a.createdAt));
export function statusOf(t: TrackerTicket): string {
  const has = (l: string) => t.labels.includes(l);
  if (has("parked") || has("needs-planning")) return has("parked") ? "parked" : "needs-planning";
  if (t.openBlockers.length) return `blocked by ${t.openBlockers.map((n) => `#${n}`).join(", ")}`;
  if (t.assignees.length) {
    const n = (s: string) => t.prs.filter((p) => p.state === s).length;
    return `In Progress · ${n("OPEN")} open PRs, ${n("MERGED")} merged`;
  }
  return ["buildable", ["priority:high", "priority:low"].find(has)].filter(Boolean).join(" · ");
}
export const renderList = (ordered: readonly TrackerTicket[]): string =>
  ordered.map((t, i) => `${i + 1}. #${t.number} ${t.title}   ${statusOf(t)}`).join("\n\n");
export function unblockedFeatures(tickets: readonly TrackerTicket[]) {
  const byF = Map.groupBy(tickets, (t) => t.labels.find((l) => l.startsWith("feature:"))?.slice(8) ?? null);
  const groups = [...byF].map(([feature, g]) => {
    const buildable = g.filter(isBuildable).map((t) => t.number);
    const blocked = g.filter((t) => t.openBlockers.length > 0).length;
    const planning = g.filter((t) => t.labels.includes("needs-planning")).length;
    return { feature, buildable, blocked, planning, open: g.length };
  });
  const cmp = (a: (typeof groups)[0], b: (typeof groups)[0]) =>
    b.buildable.length - a.buildable.length || String(a.feature).localeCompare(String(b.feature));
  const features = groups.filter((g) => g.buildable.length > 0).sort(cmp);
  return { features, waiting: groups.length - features.length };
}
export const renderFeatures = (fs: ReturnType<typeof unblockedFeatures>["features"]): string =>
  fs
    .map((g, i) => {
      const c = [`${g.buildable.length} buildable of ${g.open} open`, g.blocked && `${g.blocked} blocked`];
      const tail = [...c, g.planning && `${g.planning} needs-planning`].filter(Boolean).join(" · ");
      return `${i + 1}. ${g.feature === null ? "no feature label" : `feature/${g.feature}`}   ${tail}`;
    })
    .join("\n\n");
