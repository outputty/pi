---
name: build
description: 'Builds one ticket per dedicated Herdr session (separating ticket tracking from building): unwraps into its worktree, scouts with MECE subagents, requires a Definition of Done on every todo item, implements each layer with one commit and push per todo step, runs a distinct layer-scoped review subagent fanout (compiling session todos vs the initial ticket and merging small <200-line layers), fixes each finding, and merges. Use for /skill:build, "build #<n>", or orchestrating a feature branch queue into per-ticket Herdr sessions.'
---

# Run a build

Turns one ticket on a feature branch into reviewed, merged PR(s) inside one dedicated Herdr session — **one build session via Herdr per ticket**, separating ticket tracking from building.

**Visibility:** GitHub shows progress: a claimed ticket is assigned, a merged one is closed with its PR. Write to the user only to answer a question they asked; when a build hits an unsettled blocker, file a plain-English `needs-planning` follow-up ticket and finish the ticket cleanly as-is.

**Naming & scripts:** `<run>` is `#<n>` for a single-layer ticket and `#<n> L<k> of <m>` only for layer `k` of a stack. Build scripts (`pick.ts`, `unwrap.ts`, `layer.ts`, `ledger.ts`) live in `scripts/` beside this file; `tickets.ts` lives in `"$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/"`.

**Outcomes:**

- **Waiting**: end the turn with one line naming what is awaited (background subagents or `compact_session`).
- **Per-layer verdict**: `VERDICT: MERGED <run> PR <pr> - <what shipped>` (append `; filed #<m> (needs-planning): <1-sentence blocker explanation>` when any blocked part was deferred), `VERDICT: PASS <run> PR <pr> - <what shipped>` (lower stack layer or `STOP <branch>`), or `VERDICT: CLOSED <run> (no changes shipped) - filed #<m> (needs-planning): <1-sentence blocker explanation>`. Never emit an opaque `HALT <n>` or leave a ticket hanging mid-build.
- **Done**: one line stating what merged (plus any filed `#<m> (needs-planning)` ticket and what its blocker is about, or what per-ticket Herdr build sessions were launched).
- **No review skill**: one line asking the user to run `/skill:init review`.

## 1. Think before coding

**Read the shared coding bar once. Check drift, callers, and premises before editing.**

- Read `../../system/code.md` (and `<worktree>/code.md`, `principles.md`, or `.pi/skills/*/SKILL.md` coding skills only when listed in `unwrap.ts`'s `codingBar` / `codingSkills`) once at build start - never probe absent files.
- Use `unwrap.ts`'s `runtimeBin` (`export PATH="<runtimeBin>:$PATH"` in bash), `checks`, `testLayout.projects`, and `testLayout.dirs` directly instead of guessing runtimes, lockfiles, or test paths.
- When `.pi/skills/review/SKILL.md` is missing, start no build and ask the user to run `/skill:init review`.
- Check for drift first: on `stale: true` from `unwrap.ts`, try headless `oracle` `auto` re-plan once (`section 5`); if it settles mechanically (`PLANNED`), build proceeds, and if it still cannot run without user input, automatically file a self-contained `needs-planning` ticket `#<m>` explaining what broke in plain English and finish/close `#<n>` as-is.
- Save and read each ticket body once: `unwrap.ts` writes `<worktree>/tmp/ticket-<n>.md` automatically (`ticketFile` in its JSON; only fall back to `gh issue view <n> > <worktree>/tmp/ticket-<n>.md` if missing), then read it once (never re-fetch; survives compaction).
- Before changing what a function takes, returns, or does, list its callers via `lsp` (`refs` / `callers`) and update every caller in the same commit.
- On a `spike` ticket, run the spike, comment findings, and finish.
- Read [references/blocked.md](references/blocked.md) only if a premise breaks or a ruling is open: record `Inferred: <ruling> - <source>` when self-settled, or automatically file a `needs-planning` follow-up ticket (`#<m>`) with plain-English blocker details and finish `#<n>` cleanly as-is.

## 2. Build scope & simplicity

**Done when is your whole bar. Apply `../../system/code.md`. No extra agents or layers.**

- **Repurpose primitives & patterns**: follow `../../system/code.md` (and `<worktree>/code.md`) — `deletions -> simplification -> additions`, boiling decisions down to existing primitives/patterns.
- **Done when is your whole bar**: build `classification.layers` — and whenever review or mid-build work surfaces non-user-input additions or a change-size finding, add a visible `kind: "layer"` subtask and update `#<n>`'s `### Done when` via `gh issue edit` to finish them in the same ticket (with zero unrequested features).
- **No `builder` or `review` coordinator subagents**: build, review synthesis, validation, fixes, and merges happen directly in this session.
- **Self-settle first**: fix clear local bugs and unambiguous `prd.md` / `trd.md` / `glossary.md` / `code.md` violations yourself; target `0` `oracle` ruling calls on most tickets.

## 3. Worktree & surgical bounds

**Edit only the active worktree. Never touch user docs or plan inline.**

- Work only inside `<worktree>` (`<repo-root>/.worktrees/ticket-<n>` from `origin/<start>`, or `ticket-<n>-L<k>` for stacks, never nested); run shell commands inside `<worktree>` (`cd <worktree> && ...`) and pass the absolute `<worktree>` path to file tools and subagents. Never edit the main checkout.
- Leave user docs (`README.md`, `docs/`) as they are: no ticket covers them, and no check, gate, or review runs against them.
- Keep planning in a separate Herdr session - never plan or audit spotted design problems inline.

The test: Every changed line traces directly to this ticket's **Done when** checks and passes `code.md`.

## 4. Goal-driven build loop

**Separate ticket tracking from building: one Herdr build session per ticket. Every todo needs a Definition of Done, and every layer runs a distinct layer-scoped review.**

```
0. Separate tracking      → verify: queue/multiple tickets -> launch 1 Herdr build per ticket
1. Unwrap single ticket   → verify: clean worktree + ticket-<n>.md + batched DoD todos
2. Tiered scout & build   → verify: <=8 files via codemode (else MECE scouts) + milestone commits + step-check.ts
3. Check & self-check     → verify: Done when + negative greps + testRelated once + single push at publish
4. Distinct review run    → verify: review-prep.ts + compiled todos + tiered reviewers
5. Fix, merge & finish    → verify: commit per finding (with DoD) + layer.ts merge + ledger
```

1. **Separate ticket tracking from building (one Herdr session per ticket).**
   - **If invoked for a queue (no single ticket number, or multiple tickets)**: **never build multiple tickets sequentially inside one marathon session** (context compaction causes finish-line drift where specs shrink and old paths stay undeleted). Instead, act as the tracker/orchestrator: order tickets with `pick.ts --feature <branch> <tickets>`, seed root `kind: "ticket"` tasks in `mcp__piqado__todo_manage` with `blocked_by` / `blocked_reason` and a Definition of Done, send-back any `outdated` ticket, run `classify.ts --ticket <n>` so complexity routes per `.pi/setup.json` (`models.builderFast` / `models.builder`), and launch **one dedicated Herdr build session per unblocked ticket** via `node ../herdr/scripts/session.ts build --ticket <n> --feature <branch> --go-ahead` (stopping once each launched session is verified in `herdr agent list`).
   - **If invoked for one ticket (`build #<n>` or `#<n>`)**: build **only `#<n>`** in this session and finish cleanly after it merges or closes (`VERDICT: MERGED ...` or `VERDICT: CLOSED ...`).
2. **Unwrap the ticket.**
   - Run `unwrap.ts <n> --base <branch>` (later stack layer: `--start <branch of layer k-1> --layer <k> --no-claim`; compact only if resuming an already-heavy context above `Math.floor(cap * 0.5)`). On `stale: true`, run headless `auto` re-plan per section 5; if `auto` ends `NEEDS USER`, automatically file `#<m>` (`needs-planning`) per [references/blocked.md](references/blocked.md#2-file-a-needs-planning-ticket-and-finish-as-is) and close `#<n>` as-is.
   - **Verify `Drafted against` diff before starting**: inspect `git diff <drafted-against>..HEAD` (from the ticket's **Drafted against** commit hash to current `HEAD`) against the ticket's **Problem** (motivation/context) to confirm the ticket still makes sense, verify every itemized site still applies, and capture any new or changed sites matching the ticket's target pattern that landed since it was drafted (adding them as individual `mcp__piqado__todo_manage` steps with Definitions of Done, or re-planning if the premise broke).
   - Mark the ticket `in_progress` in `mcp__piqado__todo_manage` with its `plan`, **Definition of Done** in `description`, and attach planned `kind: "layer"` subtasks (one per layer in `classification.layers`, each with its own Definition of Done).
3. **Build criteria in order, incrementally.**
   - Start the branch per [references/branches-and-prs.md](references/branches-and-prs.md). Read [references/build-layer.md](references/build-layer.md) only for stack layers; leave [references/report.md](references/report.md) until step 6.
   - **No whole-ticket upfront reading or pre-edit re-planning**: the ticket's **Solution**, **Decisions**, **Done when**, and **Next -> Files** are already the settled plan. Pick the first subsystem / **Done when** check, batch reads & symbol lookups in **1 `codemode` turn** (`codemode({ code: "const [a, b] = await Promise.all([tools.read({ path, offset, limit }), tools.lsp({ action: 'refs', name })]); return { a, b };" })`, note `codemode` exposes `tools.*` only, never `require('fs')`) instead of serial `read` paging, edit using `startLine`/`endLine` from numbered `read` output (or `from`/`to` / `replaceAll`, or **one 1-turn Node/TS codemod script whenever `>= 3` files share a structural edit pattern**), run its targeted test, and move to the next subsystem.
   - **Every todo item MUST have a Definition of Done**:
     - Whenever you create any `ticket`, `layer`, `step`, or `fix` todo (including user-steered items, scout findings, or review fixes), include an explicit, verifiable **Definition of Done** in `description` (for refactors/migrations: mechanical negative greps `rg '<old-pattern>' ... = 0`, positive caller greps `rg '<new-primitive>' ... > 0`, targeted test command, and deletion of the old path).
     - **Hard deletion gate & no silent exclusions**: never land an additive scaffold ("add the new primitive, leave the old path") and mark a layer done unless the old mechanism is deleted (or an explicit follow-up ticket is filed _before_ closing — including auto-filing `#<m>` `needs-planning` if deleting it hits an unresolvable blocker). Never silently exclude large/hard files from a sweep — split into explicit layers/tickets up front instead.
   - **Living, atomic todo steps (batched updates)**:
     - Todo lists are never set before building — continuously re-evaluate, amend, delete, split, and wire `blocked_by` dependencies as work unfolds. Batch creates (`tasks: [...]`) and batch status transitions (`updates: [{ id, status: "completed" }, { id: nextId, status: "in_progress" }]`) in **one** `mcp__piqado__todo_manage` call instead of separate turns.
     - Placeholder discovery tasks (`spike`, `research`, `audit`, `find`) are fine: unwrap them, then expand findings into individual todo steps (grouping closely coupled edits in one subsystem into `3 - 6` milestone steps per layer, each with its own Definition of Done).
     - **One thing per todo step**: each step targets one coherent subsystem milestone, symbol, or pattern (never bundle unrelated areas). If a task names plural targets across subsystems, list them and add one step per milestone.
     - **Intermediary steps + cleanup**: for complicated/nested refactors, an intermediary step to unblock the happy path is fine — provided you immediately add a follow-up todo step (wired with `blocked_by`, with a Definition of Done) to refactor/clean up the messy intermediary code afterwards.
   - **Mark deferred principle breaks with `TODO`**: whenever you knowingly add or leave code that breaks `code.md` / architectural principles because it cannot be fixed immediately, place a `// TODO: <what will be done and why>` comment directly above that code.
   - **Tiered scouting (fast path first, MECE `scout` subagents only when needed)**:
     - **Tier 0 (`<= 8` target files)**: when `Next -> Files` + `lsp` (`refs`/`callers`) covers `<= 8` files, spawn **0 scouts** and gather all needed symbol slices directly in **1 `codemode` turn**.
     - **Tier 1 (`> 8` unknown files)**: spawn `Agent({ subagent_type: "scout", ... })` in parallel (`2 - 3` broad MECE buckets + catch-all scout, never per-file micro-scouts) and instruct them to use `codemode` + `lsp` to answer in `<= 8` turns. Record each surviving finding in `mcp__piqado__todo_manage` with a Definition of Done.
   - **Milestone commits & local `step-check.ts` (push once per PR, not per step)**: commit each completed milestone step locally (separate refactors from new behaviour, state **why** in every commit message, and ship tests in the PR of the code they cover). Run `node scripts/step-check.ts` before committing to run the repo's configured formatter and linter fast without mid-refactor typecheck errors — and run `node scripts/step-check.ts --base <branch> --typecheck` after committing at layer end (so committed files are checked and `<git-dir>/outputty-verify.json` is stamped for `HEAD`) before publishing via `layer.ts publish`.
   - **User steering**: every time the user steers the conversation, aim to unblock the happy path and add a `kind: "step"` step (with a Definition of Done) to the current layer if it makes sense, or add a new `kind: "layer"` subtask and step. If the steering states a general rule for the rest of the session, ask for confirmation and persist it via `steer_session({ action: "add", rule })` (see the `steer` skill) so it survives compaction.
   - **Quick tests while editing**: batch edits per file (`edits: [...]`, always preferring `{ startLine, endLine, newText }` from numbered `read` output over quoting `oldText`) and run all independent edits/reads in parallel (`codemode` or multi-tool turn). Run only the narrowest test from `testLayout` via `PATH="<runtimeBin>:$PATH"` using `checks.testTargeted` from `.pi/setup.json` / `unwrap.ts` (never run unconstrained repo-wide test or dead-code sweeps mid-edit, never mask failures with `|| true` or `grep -v`, and use `lsp` for symbol lookups when the repo configures/supports LSP).
4. **Check once & self-check before review.**
   - Run `node scripts/step-check.ts --base <branch> --typecheck --test <targeted-tests> --rg-zero <patterns>` on your final `HEAD` (never mask exits with `|| true`), and paste real outputs into the PR's **Solution**.
   - **Push when publishing/updating**: `layer.ts publish` pushes `HEAD`; fix anything refused by `step-check.ts` or repo pre-commit hooks before committing/pushing again.
   - Run the repo's `checks.testRelated` command from `.pi/setup.json` / `unwrap.ts` once for changed files (or targeted subsystem test directories when a branch fans out widely across core hubs). Fix new failures, then re-run only those failing test files instead of repeating the full related sweep. Run no whole-repo dead-code or full-CI gate unless the ticket itself asks for it.
   - **Base-failure proof cache**: never call a test failure "pre-existing" without running that exact test on `origin/<base>` (cached once per base SHA in `<git-common-dir>/outputty-feed/base-failures-<sha>.json`); a confirmed pre-existing base failure gets one line in the report and its own ticket.
   - **Self-check before the review**: for each renamed/removed symbol, `git grep -n "<old name>"` prints nothing outside CHANGELOG and user docs; rewrite the PR body from the code in the whole shape of `.github/PULL_REQUEST_TEMPLATE.md` and record the PR `url` on the active todo item.
5. **Review as a distinct layer-scoped subagent run (never skip stack layers).**
   - Every PR and every layer in a stack must go through review (only skip on a non-top `complexity simple` stack layer `k < m` explicitly covered by `k+1`). Never skip L3/L4 or treat internal layers as exempt.
   - **Phase 1 (Pre-fetch & compile todos vs initial ticket)**: write `mcp__piqado__todo_manage({ action: "list" })` output to `<worktree>/tmp/todos.md`, then run `node scripts/review-prep.ts --pr <pr> --ticket <n> --base <branch> --todos-file tmp/todos.md [--rg-zero <pattern>]` in `<worktree>` to populate `$TMP_DIR` (`brief.md`, `preflight.md`, `hunks.txt`, `diff.patch`, `< 7 KB` `diffs/*.patch`, `todos.md`, and `numstat`) in one command.
   - **Phase 2 (Tiered review fanout)**: size the fanout to `totalLines` from `review-prep.ts` and spawn **parallel `reviewer` subagents** — or **`reviewer-neon`** when `complexity: high`, stacked, or heavy escalation review is requested (configured via `.pi/setup.json`, never pass mismatched `model` overrides!) — instructing each to read `$TMP_DIR/brief.md`, `$TMP_DIR/preflight.md`, `$TMP_DIR/todos.md`, and `$TMP_DIR/diffs/*.patch` via one `codemode` `Promise.all` call in `<= 6` turns:
     - **Small PRs (`< 250` changed lines or `complexity: simple`)**: spawn `1 - 2` merged reviewers (`1` combined code/principles/DX/hygiene reviewer across `.pi/skills/review-*/SKILL.md` + `1` done-when & todo-vs-ticket completeness reviewer, or `1` unified reviewer when `< 120` lines) instead of 5 separate cold-start subagents.
     - **Larger PRs (`>= 250` lines)**: group changed work by **distinct layer / todo group** (merging `< 200`-line groups) and spawn parallel `reviewer`s per layer/axis plus **one `reviewer` for todo-vs-ticket completeness** comparing `$TMP_DIR/todos.md` against `<worktree>/tmp/ticket-<n>.md`. Never call `get_subagent_result` while reviewers are running (never pass `wait: true`); end the turn for grouped completion. Retry a failed specialist **only** once (optionally using `reviewer-neon`).
   - **Phase 3 (Validate & create finding steps)**: spot-check every candidate finding by actually reading the cited `file:line`, diff hunk, spec line, or command output; drop proven false positives/Out of Bounds leaks/re-litigated Decisions only after checking the file; never unilaterally drop `HALT`, `FIX`, or `needs a ruling` findings; deduplicate; apply the HALT gate; remove `$TMP_DIR`. If any findings survive, create **one individual `kind: "fix"` todo step (with its own Definition of Done) per surviving finding**.
6. **Fix, merge, report & finish.**
   - **Change-size / solvable findings stay in the same ticket (no user input -> never send back or split off)**: whenever a `VERDICT: HALT` or mid-build finding is about change size (`> 600` / `> 1000` lines), missed sibling callers/files, cleanup, or added engineering work where **user input is not required**, execute it inside `#<n>` in this same session:
     1. Add a new `kind: "layer"` subtask (and atomic `kind: "step"` steps wired with `blocked_by`) in `mcp__piqado__todo_manage` with specific, runnable **end-state conditions (`Definition of Done`)** in `description` so the extra work is visible in Todos.
     2. Modify ticket `#<n>` via `gh issue edit <n>` (and update `<worktree>/tmp/ticket-<n>.md`), adding specific runnable `### Done when` end-state checks, `### Decisions`, and `## Next` target files, plus a short `gh issue comment <n>` noting the added layer.
     3. Build, verify every tracked end-state condition on `HEAD` (`step-check.ts --base <branch> --typecheck --test ... --rg-zero ...`), review the added layer's diff, and merge `#<n>` once every check passes.
   - Fix clear bugs, local `prd.md` / `trd.md` / `glossary.md` violations, and unambiguous local fixes for `VERDICT: HALT` findings using batched `mcp__piqado__todo_manage` steps, committing locally per finding (`step-check.ts --base <branch>` before committing) and pushing once all fixes are committed (`git push`). Settle routine `needs a ruling` items via [references/blocked.md](references/blocked.md#1-settle-locally-or-finish-added-work-in-ticket). **Only when user input is genuinely required** (`ASK USER`, `NEEDS USER` from `auto` re-plan, or an unsettled product decision that specs, code, and ticket cannot resolve), follow [references/blocked.md](references/blocked.md#2-only-when-user-input-is-required---file-needs-planning-and-finish-as-is) to keep `#<n>` green without that user-decided piece, automatically file `#<m>` (`needs-planning`), and finish `#<n>` as-is. Escalate to `oracle` at most once per ticket only when a local ruling might settle a cross-cutting conflict without splitting (`kind: "ruling"` subtask).
   - **Post-fix verification & merge receipt**: run `node scripts/step-check.ts --base <branch> --typecheck --test <files-changed-by-fixes> --rg-zero <patterns>` on your final pushed `HEAD` commit (plus `checks.testRelated` if a shared signature changed) — `layer.ts merge` refuses to merge if working tree is dirty or `<git-dir>/outputty-verify.json` is stale/failed for `HEAD`! Re-run affected reviewers if a `VERDICT: HALT` fix changed architecture or >20 lines before merging. Complete each fix step and rewrite the PR body.
   - **Merge once clean, verified on `HEAD`, and fixes are pushed**: skip on `STOP <branch>` or non-top stack layers. Run `node scripts/layer.ts merge <pr>` (or `layer.ts merge <top PR> --stack --into <feature>` on a stack's top layer) - it checks clean `HEAD` verification receipt and closes the ticket without re-running suites. (If 0 shippable changes remain after deferring a total blocker to `#<m>`, close any empty PR, comment `#<m>` on `#<n>`, and close `#<n>` cleanly.) On merge conflict, merge `origin/<feature>`, run related tests for touched files, stamp `step-check.ts --base <feature> --typecheck --test ...`, push, and re-run merge.
   - Post the full report on the PR per [references/report.md](references/report.md). Once merged/finished, notify `<repo>-orchestrator` if running (`herdr agent prompt <repo>-orchestrator "READY #<n> PR <pr> into <branch>: <what shipped>"` — and if `#<m>` was filed for a blocker, always append `" | Filed #<m> (needs-planning): <plain-English explanation of what is blocked and what needs deciding>"`), run `ledger.ts add <n> "<what shipped>" --feature <branch>`, complete the ticket's todo item (`complete_children: true`), and finish this single-ticket session (`VERDICT: MERGED ...` or `VERDICT: CLOSED ...`). Do not loop into another ticket in the same session.

## 5. Re-planning & follow-ups

**Never stall a build or silently hide blockers; file clear `needs-planning` follow-ups and finish `#<n>` as-is.**

- **Dedicated planning session (user-requested)**: only when the user explicitly asks to open a planning session (`"start a planning session"`, `"open a plan tab"`), launch `node ../herdr/scripts/session.ts plan --slug <slug> --base <feature branch> --idea "<items + refs already in context>"` (or `--ticket <n> --base <feature branch>`) and stop. Never read `skills/plan/SKILL.md` inline or investigate first.
- **Drift on unwrap (`stale: true`)**: add an `in_progress` `kind: "plan"` subtask and run `Agent({ subagent_type: "oracle", name: "plan-<n>", description: "Auto re-plan #<n>", prompt: "ticket <n>, auto, Why: <why>, What: <what>" })`. On `PLANNED #<n>`, complete the `plan` subtask and proceed to step 2. On `NEEDS USER #<n>`, automatically file a plain-English `needs-planning` ticket `#<m>` with those open questions under `## Assumptions`, close `#<n>` linking `#<m>`, notify `<repo>-orchestrator` with `#<m>` and the plain-English summary, and finish cleanly (open no unrequested plan tab).
- **Follow-up tickets & blockers**: non-user-input findings (including change-size `HALT`s and extra technical scope) execute inside the same ticket `#<n>` via a new `kind: "layer"` todo and updated `### Done when` checks per [references/blocked.md](references/blocked.md#1-settle-locally-or-finish-added-work-in-ticket). File a `needs-planning` follow-up `#<m>` and finish `#<n>` as-is per [references/blocked.md](references/blocked.md#2-only-when-user-input-is-required---file-needs-planning-and-finish-as-is) **only** when user input is genuinely required — never halt mid-build, bounce size halts back to `<repo>-orchestrator`, or wait blocked.
- **Oracle `REACHES` / `ASK USER`**: Never halt `#<n>` or wait blocked on `ask` during a build — automatically file `#<m>` (`needs-planning`) carrying the options, specs, and rationale in plain English, complete the `ruling` subtask, and finish `#<n>` cleanly as-is.

## 6. Models & turn discipline

- **Models & agent rules**: configured per repo in `.pi/setup.json` (`models`, `agents`, `limits`), defaulting to Pi's active/session model when unset.
- **Scouts**: `Agent({ subagent_type: "scout", ... })` (read-only, background, parallel, MECE subsets + catch-all scout; one todo step per finding).
- **Specialist reviewers**: `Agent({ subagent_type: "reviewer", ... })` (or `subagent_type: "reviewer-neon"` for heavy escalation reviews; read-only, background, parallel, no `mcp__piqado__todo_manage` items).
- **Oracle (rare last-resort rulings & auto re-planning)**: `Agent({ subagent_type: "oracle", ... })` (background; target `0` ruling calls on most tickets).
- Never end a turn with only a status while a step can run; answer user ticket questions from the PR report with **Context**, **Now**, **End state**, **Example**.
