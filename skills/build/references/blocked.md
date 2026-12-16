# When the build cannot go on

How the build session settles open rulings, amends/defers scope, handles `HALT`, or sends a ticket back.

## 1. Settle a ruling

**Check existing sources before asking or escalating.**

Check in order:

1. Following open, unparked tickets (blocked by this one, same stack, or touching its files/terms).
2. Merged PRs, the ledger, and sibling code at `file:line` (match existing patterns).
3. A `Recommend:` in the ticket or its kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`; ticket wins).
4. A quick runnable check if measurement settles it; otherwise pick the simpler shape and defer the rest.

Record `Inferred: <ruling> - <source>` in the PR's Assumptions and report. Leave a capability allowed unless refusing/validating it is a provable bug or explicitly requested.

## 2. Amend or defer

- **Amend** small work serving the ticket's goal: `gh issue edit`, comment what changed, record `Amended: <what> - <why>`.
- **Defer** edge cases, hardening, pre-existing defects, or out-of-scope work: file with `tickets.mjs file` (`ready` when decided, `--blocked-by` if needed) and record `Deferred: <part> - #<m>`.

## 3. Specs and review halt

**Fix local bugs directly. Reserve `oracle` for cross-cutting conflicts.**

- Fix clear bugs and unambiguous local `prd.md`, `trd.md`, or `glossary.md` violations directly without calling `oracle`.
- Settle routine questions via section 1 (`Inferred: <ruling> - <source>`), or call `ask` directly for unsettled user-facing choices.
- Escalate to `oracle` **only as a rare last resort** (at most `1` batched ruling call per ticket) when a blocking conflict contradicts ticket **Decisions** / **Done when**, may change merged code or another open ticket (`REACHES`), or a fix failed twice after two real diagnoses: start `Agent({ subagent_type: "oracle", name: "ruling-<n>", description: "Rule on #<n> halt", prompt: "Worktree: <abs-worktree>\n<conflict at file:line>; ticket #<n>; checked: <section 1 sources>; options: <each>; recommend: <one>. Rule from prd.md, trd.md, glossary.md, and the ticket; answer REACHES <tickets> when the fix changes merged code or another open ticket, or ASK USER when it changes what the user sees or ships." })`.
- Apply a **Ruling** on the same branch (`gh issue edit` under **Decisions**, `Amended: <ruling> - <source>`). On **`REACHES <tickets>`**, send the ticket back (section 4). **`ASK USER`**: call `ask` directly (`section: "#<n> <ticket title>"`) and wait for the answer.

## 4. Send back or pause mid-build

- **Send back**: `tickets.mjs send-back <n> --why "<premise/ruling at file:line>" --what "<remaining work, choice needed, tickets touched>"`, then re-plan per the `build` skill (`HALT <n>`).
- **Code differs from plan**: if criteria still hold, continue; if part can ship, ship it and defer the rest (section 2); if nothing can ship, push work, comment state, label `needs-planning`, and stop; on an unseverable false premise, close PR(s) and send back.
- **Unanswered `ask`**: finish untouched parts and record `BLOCKED: <question>`. Work owned by a following ticket stays there (`left to #<m>: <the part>`).
