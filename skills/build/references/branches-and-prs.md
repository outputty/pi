# Branches and PRs

Commands for branches, stacked PRs, and closing tickets via `outputty build layer` (`cli/build/layer.ts`).

- **Start branch**: `outputty build layer start --ticket <n> --base <base> [--slug <slug>]` (creates `feature/<slug>-<ticket#>` from `origin/<base>`).
- **Stack layers**: layer 1 uses `outputty build layer start --ticket <n> --base <base> --layer 1 [--slug <slug>]`; layer `k > 1` uses `outputty build layer start --ticket <n> --base <base> --layer <k> --below <below branch>`. Let GitHub show the stack (name no lower layer in PR body).
- **Publish PR**: `outputty build layer publish --base <feature branch> --title "<title>" --body-file tmp/pr.md` (add `--stack --layer <k>` and `--below <below branch>` from layer 2). Follow `.github/PULL_REQUEST_TEMPLATE.md`, one paragraph per line.
- **Closing**: include `Closes #<n>` in the ticket's PR (top PR only for stacks), nowhere else; `github_pr_stack({ action: "merge" })` closes the issue when merging into a feature branch.
- **Helpers**: inspect PR chains with `github_pr_stack({ action: "chain", base: "<base>", top: "<branch>" })`; check stubs with `git diff origin/main...HEAD | grep '^+.*TODO: stub'`.
