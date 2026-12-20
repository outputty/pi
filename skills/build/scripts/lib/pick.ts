type S = string;
type B = boolean;
type Base = { number: number; closed?: B; onFeature?: B };
export type PickTicketInfo = Base & { openBlockers: number[]; gone: S[]; paths: S[] };
export type PickSkip = { ticket: number; reason: "done" | "blocked" | "outdated" | "overlap"; why: S };
const READ_ONLY = new Set(["prd.md", "trd.md", "glossary.md", "code.md", "README.md", "AGENTS.md", "CLAUDE.md"]);
export const isEditableOverlapPath = (p: S): B => !READ_ONLY.has(p) && !p.startsWith("docs/");
export function orchestratePick(infos: readonly PickTicketInfo[]): { take: number[]; skip: PickSkip[] } {
  const [taken, skip]: [PickTicketInfo[], PickSkip[]] = [[], []];
  for (const i of infos) {
    const ov = taken.find((o) => i.paths.some((p) => isEditableOverlapPath(p) && o.paths.includes(p)));
    const ovPath = ov && i.paths.find((p) => isEditableOverlapPath(p) && ov.paths.includes(p));
    let rej: Omit<PickSkip, "ticket"> | null = null;
    if (i.closed || i.onFeature) rej = { reason: "done", why: "closed, or its PR merged into the feature branch" };
    else if (i.openBlockers.length)
      rej = { reason: "blocked", why: `open blockers ${i.openBlockers.map((n) => `#${n}`).join(", ")}` };
    else if (i.gone.length) rej = { reason: "outdated", why: `${i.gone.join(", ")} gone from the feature branch` };
    else if (ovPath) rej = { reason: "overlap", why: `${ovPath} is also in #${ov!.number}, which starts first` };
    if (rej) skip.push({ ticket: i.number, ...rej });
    else taken.push(i);
  }
  return { take: taken.map((i) => i.number), skip };
}
