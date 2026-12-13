# The build report

The full report goes on the PR, where the user and later sessions read it; the coordinator gets one line, because every word it receives is re-read on each of its later turns.

1. Write `tmp/report.md` (omit empty sections):
   - **PR**: `<PR URL>` (for a `stack` ticket, the bottom PR's URL)
   - **Criteria**: command + real output for each **Done when** check
   - **Review**: its verdict, the ruling on a `HALT`, the findings it fixed, and each one it left unfixed with the ruling applied; `skipped (simple)` on a `simple` layer below the top
   - **Delivered**: three lines of what shipped
   - **Inferences / follow-ups**: `Inferred:`, `Amended:`, `Deferred:` entries
   - **Skipped / unchecked**: one line of what was not run or checked
2. Post it on the PR: `gh pr comment <pr> --body-file tmp/report.md`.
3. Return exactly one line and nothing else: `VERDICT: MERGED <run> PR <pr> - <what shipped, one sentence>` once you merged it, else `VERDICT: PASS <run> PR <pr> - <what shipped, one sentence>`, where `<run>` is `#<n>`, or `#<n> L<k> of <m>` in a stack, when the review passed, or halted and its ruling is applied, or `HALT <n> - <why, one sentence>`. A batch returns one line for all its tickets: `VERDICT: MERGED #<a>,#<b>,… PR <top pr> - …`, or `HALT <n> - <why>; not built: #<…>`.
