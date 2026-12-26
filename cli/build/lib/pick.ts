type S = string;
type B = boolean;
type Base = { number: number; closed?: B; onFeature?: B };
export type PickTicketInfo = Base & { openBlockers: number[]; areas: S[] };
export type PickSkip = { ticket: number; reason: "done" | "blocked" | "overlap"; why: S };
export const areasOverlap = (a: S, b: S): B => {
  const [x, y] = [a.trim().toLowerCase(), b.trim().toLowerCase()];
  return Boolean(x && y && (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)));
};
export function orchestratePick(infos: readonly PickTicketInfo[]): { take: number[]; skip: PickSkip[] } {
  const [taken, skip]: [PickTicketInfo[], PickSkip[]] = [[], []];
  for (const i of infos) {
    let ov: { area: S; ticket: number } | undefined;
    for (const o of taken) {
      const a = i.areas.find((x) => o.areas.some((y) => areasOverlap(x, y)));
      if (a) {
        ov = { area: a, ticket: o.number };
        break;
      }
    }
    let rej: Omit<PickSkip, "ticket"> | null = null;
    if (i.closed || i.onFeature) rej = { reason: "done", why: "closed, or its PR merged into the feature branch" };
    else if (i.openBlockers.length)
      rej = { reason: "blocked", why: `open blockers ${i.openBlockers.map((n) => `#${n}`).join(", ")}` };
    else if (ov) rej = { reason: "overlap", why: `area ${ov.area} overlaps with #${ov.ticket}, which starts first` };
    if (rej) skip.push({ ticket: i.number, ...rej });
    else taken.push(i);
  }
  return { take: taken.map((i) => i.number), skip };
}
