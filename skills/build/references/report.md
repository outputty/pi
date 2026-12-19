# The build report

Post the full report on the PR and keep the session's outcome to one line.

1. Write `<worktree>/tmp/report.md` (omit empty sections):
   - **PR**: `<PR URL>` (bottom PR URL for a stack)
   - **Criteria**: command + real output per **Done when** check run on final `HEAD` (never stale pre-review or pre-fix outputs)
   - **Review**: verdict, HALT ruling if any, findings fixed, and any unfixed with ruling applied (`skipped (simple)` only on a covered `simple` lower layer)
   - **Delivered**: three lines of what shipped
   - **Inferences / follow-ups**: `Inferred:`, `Amended:`, `Deferred:` entries
   - **Skipped / unchecked**: one line of anything not run or checked
2. Post on the PR: `gh pr comment <pr> --body-file <worktree>/tmp/report.md`.
3. Record one outcome line: `VERDICT: MERGED <run> PR <pr> - <what shipped>`, `VERDICT: PASS <run> PR <pr> - <what shipped>`, or `HALT <n> - <why>` (`<run>` is `#<n>` or `#<n> L<k> of <m>` in a stack).
