/** The shape of a stack of PRs: which PR sits on which, found from the PRs' own base branches. */

export interface StackPrLike {
  number?: number;
  headRefName: string;
  baseRefName: string;
}

/** The open PRs, bottom to top, walked down from the top branch through each PR's base until `base`. */
export function chainFrom<T extends StackPrLike>(prs: readonly T[], topBranch: string, base: string): T[] {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]));
  const chain: T[] = [];
  let branch = topBranch;
  while (branch !== base) {
    const pr = byHead.get(branch);
    // A branch with no open PR breaks the chain, so linking or rebasing it would skip a layer.
    if (!pr) throw new Error("no open PR for branch " + branch + " between " + topBranch + " and " + base);
    chain.unshift(pr);
    branch = pr.baseRefName;
  }
  return chain;
}

/** Refuses a stack layer whose PR does not sit on the layer below, which GitHub cannot link into one stack. */
export function requireLayerOnChain(chain: readonly StackPrLike[], layer: number): void {
  // Layer k of a stack has the k - 1 layers under it as open PRs; fewer means it was opened on the base.
  if (chain.length === layer) return;
  throw new Error(
    `layer ${layer} has ${chain.length - 1} open layer PR(s) under it, not ${layer - 1}: start it from the layer below and publish with --below <that branch>`,
  );
}

/**
 * The branch the walk down from `topBranch` ends on: the base of the lowest PR that has a PR under it, or `into` when the
 * walk reaches it first.
 *
 * Examples:
 *   bottomBase(prs, "t-l2", "feature/x") -> "feature/x", even when feature/x has its own open PR into main.
 */
export function bottomBase(prs: readonly StackPrLike[], topBranch: string, into: string): string {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]));
  let branch = topBranch;
  // A feature branch has its own PR into main, so the walk stops at the branch the build merges into.
  while (branch !== into && byHead.has(branch)) branch = byHead.get(branch)!.baseRefName;
  return branch;
}

/** What to rebase after a lower layer changed: each branch above it, bottom to top, onto the branch below it. */
export function restackPlan(
  chain: readonly StackPrLike[],
  changedBranch: string,
): Array<{ branch: string; onto: string }> {
  const index = chain.findIndex((pr) => pr.headRefName === changedBranch);
  // A changed branch outside the chain has nothing above it to rebase.
  if (index < 0) throw new Error("branch " + changedBranch + " is not in the chain");
  return chain.slice(index + 1).map((pr) => ({ branch: pr.headRefName, onto: pr.baseRefName }));
}
