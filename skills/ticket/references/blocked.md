# When the build cannot go on

What a build session does when a ruling is open, a principles finding stands, a premise breaks, or a question comes up.

## 1. Settle a ruling

Settle an open ruling from these sources in order:

1. Following open, unparked tickets (blocked by this one, others in its stack, or naming its files/terms): their Done when checks and Solution.
2. Past work: merged PRs, the ledger, and sibling code at `file:line`.
3. A `Recommend:` in the ticket or its plan record.
4. The kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`). The ticket wins over it.

A ruling on whether to refuse, validate, or warn about a capability stays allowed unless it is a provable bug or the user asked to fix it. Record `Inferred: <ruling> - <source>` in the PR's Assumptions and your report. When a quick command measures which option wins, run it and record the winner. Otherwise take the simpler shape and defer the rest.

## 2. Amend or defer

- **Amend** small work serving the ticket's goal: update criteria/Solution with `gh issue edit`, comment what changed, and record `Amended: <what> - <why>`.
- **Defer** liberally (edge cases, hardening, locks, pre-existing defects, undecided rulings, out-of-scope findings, parts that unblock other tickets): remove from this ticket, file with `tickets.mjs file` in the template's whole shape (`ready` when decided, open questions under **Assumptions** for `needs-planning`, `--blocked-by` this ticket if needed), and record `Deferred: <part> - #<m>`.
- A local `principles.md` finding with a clear fix inside this PR is fixed directly by the build session (no `oracle`). Escalate to `oracle` (section 3) only when a finding genuinely conflicts with the ticket's **Decisions** / **Done when** or may touch merged code or another open ticket (`REACHES`).

## 3. Principles and review halt

Fix clear bugs and unambiguous local `principles.md` violations directly without calling `oracle`, and settle routine open questions yourself via section 1 first (recording `Inferred: <ruling> - <source>`). If a choice clearly changes what the user sees or ships and neither `principles.md` nor the ticket settles it, call `ask` directly without routing through `oracle`.

Escalate to `oracle` **only as a rare last resort** (target `0` calls on most tickets; batch any genuinely unresolved items into at most `1` call per ticket) when a blocking review finding or `principles.md` break contradicts the ticket's **Decisions** / **Done when** or may change merged code or another open ticket (`REACHES`): start `Agent({ subagent_type: "oracle", name: "ruling-<n>", description: "Rule on #<n> halt", prompt: "Worktree: <abs-worktree>\n<the conflict or PRINCIPLES <the principle line> at <file:line>>; ticket #<n>; checked: <what you checked in section 1>; options: <each fix>; recommend: <one>. Rule on it from principles.md and the ticket with its source; answer REACHES <tickets> when the fix changes merged code or another open ticket, or ASK USER when it changes what the user sees or ships." })` and end the turn to wait for its completion wakeup (never poll).

- **Ruling**: apply on the same branch, re-run Done when checks, add `<ruling> - <source>` under **Decisions** (`gh issue edit`), and record `Amended: <ruling> - <source>`.
- **`REACHES <tickets>`**: send the ticket back (section 4) and re-plan per the `build` skill (`HALT <n>`).
- **`ASK USER`**: call `ask` directly (`section: "#<n> <ticket title>"`, the question, options with your recommendation first, and the oracle's answer in `description`), leave dependent code untouched until the answer arrives, then apply the user's ruling.

## 4. Send a ticket back

Run `tickets.mjs send-back <n> --why "<premise/ruling with ticket line or file:line>" --what "<remaining work, choice needed, tickets touched>"`, then handle `HALT <n>` via the `build` skill's **Re-planning** section.

## 5. Blocked mid-build

When code differs from the plan, check the kept plan file against Done when checks:

- Criteria still hold: build on.
- Part can ship: ship it, defer the rest (section 2), wrap up.
- Nothing can ship: commit/push work so far, comment state and blocker, label `needs-planning`, stop this ticket.
- Unseverable false premise: comment findings, close the PR (all layer PRs for a stack), send back (section 4).

## 6. Questions

Check following open, unparked tickets and section 1 first; work owned by a following ticket stays there (close this one with `left to #<m>: <the part>`). For a clear user-facing product decision not settled by `principles.md` or the ticket, call `ask` directly. Reserve `oracle` (section 3, at most `1` ruling call per ticket) for a fix that failed twice after two real diagnoses (include both diagnoses, PR, layers pushed, options, recommendation) or an unresolved cross-ticket conflict; if `ask` is left unanswered, finish untouched parts and record `BLOCKED: <question>`.
