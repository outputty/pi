/** Pure PR-chain helpers for stacked PRs chained by `baseRefName` and `headRefName`. */

export type StackPrLike = { number?: number; headRefName: string; baseRefName: string };

/**
 * Walks open PRs from `topBranch` down to `base`, returning the chain bottom-up.
 *
 * @example
 * const chain = chainFrom(openPrs, "feature/foo-2", "feature/foo");
 */
export function chainFrom<T extends StackPrLike>(prs: readonly T[], topBranch: string, base: string): T[] {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]));
  const seen = new Set<string>();
  const chain: T[] = [];
  for (let branch = topBranch; branch !== base;) {
    if (seen.has(branch)) throw new Error(`cycle detected in PR chain at branch ${branch}`);
    seen.add(branch);
    const pr = byHead.get(branch);
    if (!pr) throw new Error(`no open PR for branch ${branch} between ${topBranch} and ${base}`);
    chain.unshift(pr);
    branch = pr.baseRefName;
  }
  return chain;
}

/**
 * Verifies that `chain` has exactly `layer` PRs beneath `base`.
 *
 * @example
 * requireLayerOnChain(chain, 2);
 */
export function requireLayerOnChain(chain: readonly StackPrLike[], layer: number): void {
  const msg = `layer ${layer} has ${chain.length - 1} open layer PR(s) under it, not ${layer - 1}: start it from the layer below and publish with below: "<that branch>"`;
  if (chain.length !== layer) throw new Error(msg);
}

/**
 * Resolves the bottom-most target base branch of a PR chain.
 *
 * @example
 * const target = bottomBase(openPrs, "feature/foo-2", "feature/foo");
 */
export function bottomBase(prs: readonly StackPrLike[], topBranch: string, into?: string): string {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]));
  const seen = new Set<string>();
  let branch = topBranch;
  while (branch !== into && byHead.has(branch) && !seen.has(branch)) {
    seen.add(branch);
    branch = byHead.get(branch)!.baseRefName;
  }
  return branch;
}

/**
 * Computes the rebase plan for all PRs above `changed` in `chain`.
 *
 * @example
 * const plan = restackPlan(chain, "feature/foo-1");
 */
export function restackPlan(chain: readonly StackPrLike[], changed: string): Array<{ branch: string; onto: string }> {
  const index = chain.findIndex((pr) => pr.headRefName === changed);
  if (index < 0) throw new Error(`branch ${changed} is not in the chain`);
  return chain.slice(index + 1).map((pr) => ({ branch: pr.headRefName, onto: pr.baseRefName }));
}
