# The build report

Post the full report on the PR and keep the session's outcome to one line.

1. Write `<worktree>/tmp/report.md` (omit empty sections):
   - **PR**: `<PR URL>` (bottom PR URL for a stack)
   - **Criteria**: command + real output per derived positive/negative check (`tmp/review-verify.mjs`) and ticket **Outcomes** run on final `HEAD` (never stale pre-review or pre-fix outputs)
   - **Review**: verdict, HALT ruling if any, findings fixed, and any unfixed/deferred blockers with `#<m> (needs-planning)` link (`skipped (simple)` only on a covered `simple` lower layer)
   - **Delivered**: three lines of what shipped
   - **Inferences / follow-ups**: `Inferred:`, `Amended:`, `Deferred:` entries (with plain-English blocker summary and `#<m>` for every `needs-planning` follow-up)
   - **Skipped / unchecked**: one line of anything not run or checked
2. Post on the PR via `node scripts/fleet.ts notify --pr <pr> --comment-file <worktree>/tmp/report.md --message "READY #<n> PR #<pr>"`.
3. Record one outcome line: `VERDICT: MERGED <run> PR <pr> - <what shipped>` (append `; filed #<m> (needs-planning): <plain-English blocker>` when deferred), `VERDICT: PASS <run> PR <pr> - <what shipped>`, `VERDICT: CLOSED <run> - <already fixed on <base> | no changes shipped - filed #<m> (needs-planning): <plain-English blocker>>`, or `VERDICT: NEEDS-USER <run> - premise conflicts with <spec>:<line>` (`<run>` is `#<n>` or `#<n> L<k> of <m>` in a stack).
