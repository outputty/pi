# Branches and PRs

The commands a builder starts its branch, opens its PR and closes its ticket with. `layer.mjs` opens and links every PR, so the stack shows on GitHub.

- Start the build branch from the base your task names: `git fetch origin <base>`, then `git switch -c feature/<slug>-<ticket#> origin/<base>`.
- Open each PR with `node ../build/scripts/layer.mjs publish --base <feature branch> --title "<title>" --body-file tmp/pr.md`, adding `--stack --layer <k>` when your task names a layer and `--below <the task's below branch>` from layer 2: it pushes, opens the PR once (a layer's PR on the layer below) and links the stack on GitHub. It refuses a layer that does not sit on the layer below. Follow `.github/PULL_REQUEST_TEMPLATE.md` for the body, one paragraph per line.
- Name `Closes #<n>` in the ticket's PR (a stack of one ticket: the top PR only; a batch: each ticket's own PR), and no closing word next to `#<n>` in any other PR body. GitHub closes the ticket only when the PR reaches the default branch, so `layer.mjs merge` closes it when the PR merges into a feature branch.
- List a ticket's PRs: `gh pr list --state all --search "#<n>" --json number,title,state,isDraft,mergeable`. Close a PR and delete its branch: `gh pr close <pr#> --delete-branch`.
- List the stubs the branch added, which prints nothing when none is left: `git diff origin/main...HEAD | grep '^+.*TODO: stub'`.

## A layer

- Start layer 1 from the base: `git switch -c feature/<slug>-<ticket#>-l1 origin/<base>`; start each later layer from the prompt's `below` branch: `git switch -c feature/<slug>-<ticket#>-l<k> origin/<below>`.
- Stack a ticket whose prompt names a `layer`, and let GitHub show the stack: a PR body names no layer below it.
