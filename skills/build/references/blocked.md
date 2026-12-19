# When the build hits a blocker

How the build session settles what it can locally, and otherwise automatically files a clear `needs-planning` follow-up ticket and finishes the active ticket `#<n>` cleanly as-is — **never halting or surfacing an unexplained blocker in the orchestrator**.

## 1. Settle a ruling locally first

**Check existing sources before filing a blocker.**

Check in order:

1. Following open, unparked tickets (blocked by this one, same stack, or touching its files/terms).
2. Merged PRs, the ledger, and sibling code at `file:line` (match existing patterns).
3. A `Recommend:` in the ticket or its kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`; ticket wins).
4. A quick runnable check if measurement settles it; otherwise pick the simpler shape and defer hardening/edge cases to a follow-up ticket.

Record `Inferred: <ruling> - <source>` in the PR's Assumptions and report. Leave a capability allowed unless refusing/validating it is a provable bug or explicitly requested.

## 2. File a `needs-planning` ticket and finish as-is

**Never halt `#<n>` or leave an opaque blocker behind.**

Whenever small in-scope adjustments fit `#<n>`, fix/amend directly on the branch (`gh issue edit`, comment what changed, `Amended: <what> - <why>`).

Whenever ANY part of `#<n>` hits an unresolvable blocker (`VERDICT: HALT` conflict, `REACHES` into merged code or another ticket, unsettled product/spec choice, `NEEDS USER` / `ASK USER` ruling, twice-failed fix, or unshippable subset):

1. **Keep `#<n>` green and buildable**: omit or revert only the broken/blocked subset so `#<n>`'s `HEAD` compiles cleanly and passes `step-check.ts --base <branch> --typecheck` + targeted tests + `checks.testRelated`. Never merge broken code.
2. **Draft a crystal-clear `needs-planning` ticket (`<worktree>/tmp/blocker.md`)**: write in plain English so the reader immediately knows **what the blocker is actually about**, why it blocked `#<n>`, and what needs deciding:
   - `## Problem`: 2-3 plain sentences stating what happened while building `#<n>` (link `#<n>` and PR URL if opened), **specifically what is blocked and why**, and what `#<n>` shipped (or left unshipped) as-is.
   - `## Assumptions`: concrete bulleted open questions and candidate options (what each choice changes for the user). Listing non-empty items here makes `tickets.ts file` automatically apply `needs-planning`.
   - `## Solution` & `### Done when`: intended user-facing behavior and check to restore/finish once decided (`<command> fails today; settled during planning`).
   - `### Decisions`: `None` (or settled constraints from `prd.md` / `trd.md` / `glossary.md`).
   - `## Attempted`: exact `file:line` references, spec citations, ruling rationale, and command failures already tried.
   - `## Next`: affected `Files:`, `Base: <feature branch>`, and `Drafted against: <HEAD SHA>`.
3. **File `#<m>` automatically**:
   - Run `node "$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/tickets.ts" file --title "<plain-English summary of blocker>" --body-file tmp/blocker.md --feature <feature branch>`.
   - Record `Deferred: <plain-English 1-sentence summary of blocker> - #<m>` in `<worktree>/tmp/report.md` and the PR body.
4. **Finish `#<n>` cleanly as-is**:
   - **If `#<n>` has shippable changes on `HEAD`**: rewrite the PR body to reflect only what actually ships plus `Deferred: ... - #<m>`, run `step-check.ts --base <branch> --typecheck --test ...`, push, merge via `layer.ts merge`, update `ledger.ts`, complete `#<n>`'s todo item (`complete_children: true`), and notify `<repo>-orchestrator`: `herdr agent prompt <repo>-orchestrator "READY #<n> PR <pr> into <branch>: <what shipped> | Filed #<m> (needs-planning): <plain-English summary of what the blocker is and what decision it needs>"`
   - **If zero changes in `#<n>` can ship safely** (e.g., total premise drift where `auto` ends `NEEDS USER`, or nothing compiles cleanly without the undecided call): close any empty/unmerged PR, comment `Closed as-is; deferred blocker to #<m> (needs-planning): <plain-English summary>` on `#<n>`, close `#<n>` (`gh issue close <n>`), complete `#<n>`'s todo item (`complete_children: true`), and notify `<repo>-orchestrator`: `herdr agent prompt <repo>-orchestrator "FINISHED #<n> (0 changes shipped) | Filed #<m> (needs-planning): <plain-English summary of what the blocker is and what decision it needs>"`

## 3. Specs, review HALT, and rare `oracle` rulings

**Fix local bugs directly; defer cross-cutting conflicts into `needs-planning` and finish as-is.**

- Fix clear bugs and unambiguous local `prd.md`, `trd.md`, or `glossary.md` violations directly without calling `oracle`.
- Settle routine questions via Section 1 (`Inferred: <ruling> - <source>`).
- Escalate to `oracle` **only as a rare last resort** (at most `1` batched ruling call per ticket, or skip straight to Section 2 when `oracleMaxRulings` is `0` or user input is clearly needed): start `Agent({ subagent_type: "oracle", name: "ruling-<n>", description: "Rule on #<n> halt", prompt: "Worktree: <abs-worktree>\n<conflict at file:line>; ticket #<n>; checked: <section 1 sources>; options: <each>; recommend: <one>. Rule from prd.md, trd.md, glossary.md, and the ticket; answer REACHES <tickets> when the fix changes merged code or another open ticket, or ASK USER when it changes what the user sees or ships." })`.
- Apply a concrete **Ruling** on the same branch (`gh issue edit` under **Decisions**, `Amended: <ruling> - <source>`) if it resolves cleanly without breaking shipped callers. On **`REACHES <tickets>`** or **`ASK USER`**, follow Section 2 immediately: file `#<m>` (`needs-planning`) carrying `oracle`'s findings, rationale, and options in plain English, and finish `#<n>` cleanly as-is.
