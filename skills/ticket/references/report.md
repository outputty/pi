# The build report

The full report goes on the PR, where the user and later sessions read it; keep the session's own outcome to one line so later tickets in the same build session stay light.

1. Write `<worktree>/tmp/report.md` (omit empty sections):
   - **PR**: `<PR URL>` (for a `stack` ticket, the bottom PR's URL)
   - **Criteria**: command + real output for each **Done when** check
   - **Review**: its verdict, the ruling on a `HALT`, the findings fixed, and each one left unfixed with the ruling applied; `skipped (simple)` on a `simple` layer below the top
   - **Delivered**: three lines of what shipped
   - **Inferences / follow-ups**: `Inferred:`, `Amended:`, `Deferred:` entries
   - **Skipped / unchecked**: one line of what was not run or checked
2. Post it on the PR: `gh pr comment <pr> --body-file <worktree>/tmp/report.md`.
3. Record one outcome line and continue the build (or return that line alone when run standalone via `/skill:ticket`): `VERDICT: MERGED <run> PR <pr> - <what shipped, one sentence>` once merged, else `VERDICT: PASS <run> PR <pr> - <what shipped, one sentence>`, where `<run>` is `#<n>`, or `#<n> L<k> of <m>` in a stack, when the review passed or halted and its ruling is applied, or `HALT <n> - <why, one sentence>`.
