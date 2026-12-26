export type StackPrLike = { number?: number; headRefName: string; baseRefName: string };
export function chainFrom<T extends StackPrLike>(prs: readonly T[], topBranch: string, base: string): T[] {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]));
  const chain: T[] = [];
  for (let b = topBranch; b !== base;) {
    const pr = byHead.get(b);
    if (!pr) throw new Error(`no open PR for branch ${b} between ${topBranch} and ${base}`);
    chain.unshift(pr);
    b = pr.baseRefName;
  }
  return chain;
}
export function requireLayerOnChain(chain: readonly StackPrLike[], layer: number): void {
  const msg = `layer ${layer} has ${chain.length - 1} open layer PR(s) under it, not ${layer - 1}: start it from the layer below and publish with --below <that branch>`;
  if (chain.length !== layer) throw new Error(msg);
}
export function bottomBase(prs: readonly StackPrLike[], topBranch: string, into?: string): string {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]));
  let b = topBranch;
  while (b !== into && byHead.has(b)) b = byHead.get(b)!.baseRefName;
  return b;
}
export function restackPlan(chain: readonly StackPrLike[], changed: string): Array<{ branch: string; onto: string }> {
  const i = chain.findIndex((pr) => pr.headRefName === changed);
  if (i < 0) throw new Error(`branch ${changed} is not in the chain`);
  return chain.slice(i + 1).map((pr) => ({ branch: pr.headRefName, onto: pr.baseRefName }));
}
