# The build report

The full report goes on the PR, where the user and later sessions read it; the coordinator gets one line, because every word it receives is re-read on each of its later turns.

1. Write `tmp/report.md` (omit empty sections):
   - **PR**: `<PR URL>` (for a `stack` ticket, the bottom PR's URL)
   - **Criteria**: command + real output for each **Done when** check (an older ticket's Implementation criteria and **How to validate**)
   - **Classifier** _(final/top PR only)_: `Public API change`, `Possibly breaking functionality`, `Major refactor`
   - **Review**: its verdict, the findings it fixed, and each one it left unfixed with the ruling applied
   - **Delivered**: three lines of what shipped
   - **Inferences / follow-ups**: `Inferred:`, `Amended:`, `Deferred:` entries
   - **Skipped / unchecked**: one line of what was not run or checked
2. Post it on the PR: `gh pr comment <pr> --body-file tmp/report.md`.
3. Return exactly one line and nothing else: `VERDICT: PASS <run> PR <pr> - <what shipped, one sentence>`, where `<run>` is `#<n>`, or `#<n> L<k> of <m>` in a stack, when the last review passed, or `HALT <n> - <why, one sentence>`.
