# When the build hits a blocker

How the build session settles what it can locally, absorbs non-user-input scope/size findings inside the same ticket `#<n>` (never bouncing back to `<repo>-orchestrator`), and only files a `needs-planning` follow-up when genuine **user input** is required.

## 1. Settle locally or finish added work in-ticket

**Never halt `#<n>` or send it back to the orchestrator unless user input is required.**

### Settle routine rulings from existing sources

Check in order:

1. Following open, unparked tickets (blocked by this one, same stack, or touching its files/terms).
2. Merged PRs, the ledger, and sibling code at `file:line` (match existing patterns).
3. A `Recommend:` in the ticket or its kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`; ticket wins).
4. A quick runnable check if measurement settles it; otherwise pick the simpler shape.

Record `Inferred: <ruling> - <source>` in the PR's Assumptions and report. Leave a capability allowed unless refusing/validating it is a provable bug or explicitly requested.

### Absorb change-size halts and non-user-input scope in `#<n>`

Whenever a review `VERDICT: HALT` or mid-build discovery is caused by **change size** (`> 600` / `> 1000` lines), missed sibling callers/files, cleanup, refactoring, or extra technical scope where **user input is not required**, execute those changes inside **the same ticket `#<n>`**:

1. **Add a visible `kind: "layer"` todo (with specific end-state conditions)**: create a new `kind: "layer"` subtask under `#<n>`'s ticket item in `mcp__piqado__todo_manage` (plus atomic `kind: "step"` subtasks, wired with `blocked_by`), writing concrete, runnable **end-state conditions (`Definition of Done`)** in `description` (e.g., exact test command, positive caller grep `rg ... > 0`, negative grep `rg ... = 0`, typecheck/lint check) so progress and completion criteria stay visible and verifiable.
2. **Update Pre-flight artifacts (and `#<n>` only if behavioral outcomes/decisions changed)**: append the added runnable checks to `<worktree>/tmp/review-verify.mjs` and `<worktree>/tmp/preflight-plan.md`, update `#<n>` via `gh issue edit <n>` only if behavioral `### Outcomes` or `### Decisions` changed, and post a brief `gh issue comment <n>` recording the added layer (never call `tickets.ts send-back`).
3. **Execute, check, review, and finish `#<n>`**: implement the new layer in this session (committing milestones on the branch, or extending a stack `L<k+1>` on `#<n>` via `layer.ts` when needed), verify every tracked end-state condition on `HEAD` with `step-check.ts`, review the new layer, and merge `#<n>` only once all end-state checks pass.

## 2. Only when user input is required - file `needs-planning` and finish as-is

**Use this section ONLY when user input / a product decision is genuinely required** (`ASK USER`, `NEEDS USER` from `auto` re-plan, or an unresolved product/UX trade-off that `prd.md`, `trd.md`, `glossary.md`, code, and `#<n>` cannot settle). Never use this section for diff-size halts or solvable engineering work!

1. **Keep `#<n>` green and buildable**: omit or revert only the user-decided piece so `#<n>`'s `HEAD` compiles cleanly and passes `outputty build step-check --base <branch> --typecheck` + targeted tests + `checks.testRelated`. Never merge broken code.
2. **Draft a crystal-clear `needs-planning` ticket (`<worktree>/tmp/blocker.md`)**: write in plain English so the reader immediately knows **what user decision is needed**, why it blocked `#<n>`, and what options exist:
   - `## Problem`: 2-3 plain sentences stating what happened while building `#<n>` (link `#<n>` and PR URL if opened), **what product/design question needs the user**, and what `#<n>` shipped as-is.
   - `## Assumptions`: concrete bulleted open questions and candidate options (what each choice changes for the user). Listing non-empty items here makes `tickets.ts file` automatically apply `needs-planning`.
   - `## Solution` & `### Outcomes`: intended user-facing desired-state behavior and positive/negative outcomes to complete once decided.
   - `### Decisions`: `None` (or settled constraints from `prd.md` / `trd.md` / `glossary.md`).
   - `## Attempted`: exact `file:line` references, spec citations, ruling rationale, and command results already checked.
   - `## Next`: coarse `Area: <subsystem/domain>` and `Base: <feature branch>` (never `Files:` or `Drafted against:`).
3. **File `#<m>` automatically**:
   - Run `node "$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/tickets.ts" file --title "<plain-English summary of decision needed>" --body-file tmp/blocker.md --feature <feature branch>`.
   - Record `Deferred: <plain-English 1-sentence summary of decision needed> - #<m>` in `<worktree>/tmp/report.md` and the PR body.
4. **Finish `#<n>` cleanly as-is**:
   - **If `#<n>` has shippable changes on `HEAD`**: rewrite the PR body to reflect only what actually ships plus `Deferred: ... - #<m>`, run `outputty build step-check --base <branch> --typecheck --test ...`, push, merge via `outputty build layer merge`, update `outputty build ledger`, complete `#<n>`'s todo item (`complete_children: true`), and notify `<repo>-orchestrator`: `herdr agent prompt <repo>-orchestrator "READY #<n> PR <pr> into <branch>: <what shipped> | Filed #<m> (needs-planning): <plain-English summary of what user decision is needed>"`
   - **If zero changes in `#<n>` can ship safely** (e.g., total premise drift where `auto` ends `NEEDS USER`): close any empty/unmerged PR, comment `Closed as-is; deferred blocker to #<m> (needs-planning): <plain-English summary>` on `#<n>`, close `#<n>` (`gh issue close <n>`), complete `#<n>`'s todo item (`complete_children: true`), and notify `<repo>-orchestrator`: `herdr agent prompt <repo>-orchestrator "FINISHED #<n> (0 changes shipped) | Filed #<m> (needs-planning): <plain-English summary of what user decision is needed>"`

## 3. Specs, review HALT, and rare `oracle` rulings

**Execute non-user-input fixes in `#<n>`; defer to Section 2 only on `ASK USER` or irreconcilable cross-ticket `REACHES`.**

- Fix clear bugs, size/scope additions (via Section 1's new layer + ticket update), and unambiguous local `prd.md`, `trd.md`, or `glossary.md` violations directly inside `#<n>` without calling `oracle`.
- Settle routine questions via Section 1 (`Inferred: <ruling> - <source>`).
- Escalate to `oracle` **only as a rare last resort** (at most `1` batched ruling call per ticket, or skip when `oracleMaxRulings` is `0`): start `Agent({ subagent_type: "oracle", name: "ruling-<n>", description: "Rule on #<n> halt", prompt: "Worktree: <abs-worktree>\n<conflict at file:line>; ticket #<n>; checked: <section 1 sources>; options: <each>; recommend: <one>. Rule from prd.md, trd.md, glossary.md, and the ticket; answer REACHES <tickets> when the fix changes merged code or another open ticket, or ASK USER when it changes what the user sees or ships." })`.
- Apply a concrete **Ruling** inside `#<n>` (Section 1: update `#<n>` via `gh issue edit`, add a new `kind: "layer"` todo if substantial with specific end-state conditions, and finish in this session). Only on **`ASK USER`** (or **`REACHES <tickets>`** that requires user input across tickets) follow Section 2 to file `#<m>` (`needs-planning`) and finish `#<n>` as-is.
