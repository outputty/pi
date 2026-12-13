# When the build cannot go on

What a builder does when a ruling is open, a principles finding stands, a premise breaks, or a question comes up.

## 1. Settle a ruling

Settle an open ruling from these sources in order:

1. Following open, unparked tickets (blocked by this one, others in its stack, or naming its files/terms): their Done when checks and Solution.
2. Past work: merged PRs, the ledger, and sibling code at `file:line`.
3. A `Recommend:` in the ticket or its plan record.
4. The kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`). The ticket wins over it.

A ruling on whether to refuse, validate, or warn about a capability stays allowed unless it is a provable bug or the user asked to fix it. Record `Inferred: <ruling> - <source>` in the PR's Assumptions and your return. When a quick command measures which option wins, run it and record the winner. Otherwise take the simpler shape and defer the rest.

## 2. Amend or defer

- **Amend** small work serving the ticket's goal: update criteria/Solution with `gh issue edit`, comment what changed, and record `Amended: <what> - <why>`.
- **Defer** liberally (edge cases, hardening, locks, pre-existing defects, undecided rulings, out-of-scope findings, parts that unblock other tickets): remove from this ticket, file with `tickets.mjs file` in the template's whole shape (`ready` when decided, open questions under **Assumptions** for `needs-planning`, `--blocked-by` this ticket if needed), and record `Deferred: <part> - #<m>`.
- A `principles.md` finding is ruled by an oracle and fixed in the build (section 3); it goes to planning only on `REACHES` and to the user only on `ASK USER`.

## 3. Principles halt

When a `principles.md` finding stands (review `VERDICT: HALT` or your own reading), get a ruling before you change code and keep building: start `subagent({ agent: "oracle", model: "claude-bridge/claude-fable-5-2:high", task: "<the question or PRINCIPLES <the principle line, or the rule the review names> at <file:line>>; ticket #<n>; options: <each fix>; recommend: <one>. Rule on it from principles.md and the ticket with its source; answer REACHES <tickets> when the fix changes merged code or another open ticket, or ASK USER when it changes what the user sees or ships.", label: "<run> ruling", async: true })`, then `bg_wait`. If the oracle run fails or returns no ruling (such as a usage-limit reply), run it again once with `model: "antigravity-acp/gemini-4-neon:high"`.

- **Ruling**: apply on the same branch, re-run Done when checks, add `<ruling> - <source>` under **Decisions** (`gh issue edit`), and record `Amended: <ruling> - <source>`.
- **`REACHES <tickets>`**: send the ticket back (section 4) and return `HALT <n>`.
- **`ASK USER`**: On `ASK USER`, a ruling only the user can make, ask the coordinator with `contact_supervisor({ reason: "need_decision", message: "ASK USER <the question>; options: <each>; recommend: <one>; oracle: <its answer>" })`, leave dependent code untouched, and apply its `ANSWER: <ruling>`.

## 4. Send a ticket back

Run `tickets.mjs send-back <n> --why "<premise/ruling with ticket line or file:line>" --what "<remaining work, choice needed, tickets touched>"`, then return `HALT <n>`.

## 5. Blocked mid-build

When code differs from the plan, check the kept plan file against Done when checks:

- Criteria still hold: build on.
- Part can ship: ship it, defer the rest (section 2), wrap up.
- Nothing can ship: commit/push work so far, comment state and blocker, label `needs-planning`, return.
- Unseverable false premise: comment findings, close the PR (all layer PRs for a stack), send back (section 4), return.

## 6. Questions

Check following open, unparked tickets first; work owned by a following ticket stays there (close this one with `left to #<m>: <the part>`). Otherwise start an oracle (section 3) when a fix fails twice after two real diagnoses (include both diagnoses, PR, layers pushed, options, recommendation). On `ASK USER`, ask the coordinator; if unanswered, finish untouched parts and return `BLOCKED: <question>`.
