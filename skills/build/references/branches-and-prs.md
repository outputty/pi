# Branches and PRs

Commands for branches, stacked PRs, and closing tickets via `outputty build layer` (`cli/build/layer.ts`).

- **Start branch**: `git fetch origin <base> && git switch -c feature/<slug>-<ticket#> origin/<base>`.
- **Stack layers**: layer 1 uses `feature/<slug>-<ticket#>-l1` from `origin/<base>`; layer `k > 1` uses `feature/<slug>-<ticket#>-l<k>` from `origin/<below>`. Let GitHub show the stack (name no lower layer in PR body).
- **Publish PR**: `outputty build layer publish --base <feature branch> --title "<title>" --body-file tmp/pr.md` (add `--stack --layer <k>` and `--below <below branch>` from layer 2). Follow `.github/PULL_REQUEST_TEMPLATE.md`, one paragraph per line.
- **Closing**: include `Closes #<n>` in the ticket's PR (top PR only for stacks), nowhere else; `outputty build layer merge` closes the issue when merging into a feature branch.
- **Helpers**: list PRs with `gh pr list --state all --search "#<n>" --json number,title,state,isDraft,mergeable`; close with `gh pr close <pr#> --delete-branch`; check stubs with `git diff origin/main...HEAD | grep '^+.*TODO: stub'`.
