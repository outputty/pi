---
name: build
description: 'Builds one ticket per dedicated Herdr session (separating ticket tracking from building): unwraps into its worktree, scouts with MECE subagents, requires a Definition of Done on every todo item, implements each layer with one commit and push per todo step, runs a distinct layer-scoped Hydrogen review subagent fanout (compiling session todos vs the initial ticket and merging small <200-line layers), fixes each finding, and merges. Use for /skill:build, "build #<n>", or orchestrating a feature branch queue into per-ticket Herdr sessions.'
---

# Run a build

Turns one ticket on a feature branch into reviewed, merged PR(s) inside one dedicated Herdr session — **one build session via Herdr per ticket**, separating ticket tracking from building.

**Visibility:** GitHub shows progress: a claimed ticket is assigned, a merged one is closed with its PR. Write to the user only to answer a question they asked or to ask one that needs them (via `ask`).

**Naming & scripts:** `<run>` is `#<n>` for a single-layer ticket and `#<n> L<k> of <m>` only for layer `k` of a stack. Build scripts (`pick.mjs`, `unwrap.mjs`, `layer.mjs`, `ledger.mjs`) live in `scripts/` beside this file; `tickets.mjs` lives in `"$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/"`.

**Outcomes:**

- **Waiting**: end the turn with one line naming what is awaited (background subagents, `compact_session`, or `ask`).
- **Per-layer verdict**: `VERDICT: MERGED <run> PR <pr> - <what shipped>`, `VERDICT: PASS <run> PR <pr> - <what shipped>` (lower stack layer or `STOP <branch>`), or `HALT <n> - <why>`.
- **Done**: one line stating what merged (or what per-ticket Herdr build sessions were launched) and what went back to planning.
- **No review skill**: one line asking the user to run `/skill:init review`.

## 1. Think before coding

**Read the shared coding bar once. Check drift, callers, and premises before editing.**

- Read `../../system/code.md` (and `<worktree>/code.md` when present) once at build start - it is the shared coding bar with `reviewer` (don't invent new code, repurpose primitives; reuse existing patterns; justify every abstraction; surface competing patterns via `ask` + immediate cleanup; surgical diffs).
- When `.pi/skills/review/SKILL.md` is missing, start no build and ask the user to run `/skill:init review`.
- Check for drift first: on `stale: true` from `unwrap.mjs`, send the ticket back immediately - a plan read on another branch costs more in review than in planning.
- Save and read each ticket body once: `mkdir -p <worktree>/tmp && gh issue view <n> > <worktree>/tmp/ticket-<n>.md`, then read `<worktree>/tmp/ticket-<n>.md` (never re-fetch; survives compaction).
- Before changing what a function takes, returns, or does, list its callers via `lsp` (`refs` / `callers`) and update every caller in the same commit.
- On a `spike` ticket, run the spike, comment findings, and finish.
- Read [references/blocked.md](references/blocked.md) only if a premise breaks or a ruling is open: record `Inferred: <ruling> - <source>` when self-settled, or call `ask` directly if a choice changes what the user sees or ships and neither `prd.md` / `trd.md` / `glossary.md` nor the ticket settles it.

## 2. Build scope & simplicity

**Done when is your whole bar. Reuse primitives and patterns. No extra agents or layers.**

- **Repurpose primitives & patterns**: follow `../../system/code.md` (and `<worktree>/code.md`) - don't invent new code or patterns when a repo primitive or solution exists; justify every abstraction; surface competing patterns via `ask` as a blocker, finish as-is, and immediately follow up with a cleanup.
- **Done when is your whole bar**: build only `classification.layers` (most often one) with zero unrequested features, gates, or layers.
- **No `builder` or `review` coordinator subagents**: build, review synthesis, validation, fixes, and merges happen directly in this session.
- **Self-settle first**: fix clear local bugs and unambiguous `prd.md` / `trd.md` / `glossary.md` / `code.md` violations yourself; target `0` `oracle` ruling calls on most tickets.

## 3. Worktree & surgical bounds

**Edit only the active worktree. Never touch user docs or plan inline.**

- Work only inside `<worktree>` (`<repo-root>/.worktrees/ticket-<n>` from `origin/<start>`, or `ticket-<n>-L<k>` for stacks, never nested); run shell commands inside `<worktree>` (`cd <worktree> && ...`) and pass the absolute `<worktree>` path to file tools and subagents. Never edit the main checkout.
- Leave user docs (`README.md`, `docs/`) as they are: no ticket covers them, and no check, gate, or review runs against them.
- Keep planning in a separate Herdr session - never plan or audit spotted design problems inline.

The test: Every changed line traces directly to this ticket's **Done when** checks and passes `code.md`.

## 4. Goal-driven build loop

**Separate ticket tracking from building: one Herdr build session per ticket. Every todo needs a Definition of Done, and every layer runs a distinct layer-scoped Hydrogen review.**

```
0. Separate tracking      → verify: queue/multiple tickets -> launch 1 Herdr build per ticket
1. Unwrap single ticket   → verify: clean worktree + ticket-<n>.md + DoD on every todo
2. Scout & build steps    → verify: MECE scouts + DoD + commit & push per todo step + delete old paths
3. Check & self-check     → verify: Done when + negative greps + vitest related once
4. Distinct review run    → verify: compiled todos vs ticket + layer-scoped Hydrogen reviewers (<200L merged)
5. Fix, merge & finish    → verify: commit & push per finding (with DoD) + layer.mjs merge + ledger
```

1. **Separate ticket tracking from building (one Herdr session per ticket).**
   - **If invoked for a queue (no single ticket number, or multiple tickets)**: **never build multiple tickets sequentially inside one marathon session** (context compaction causes finish-line drift where specs shrink and old paths stay undeleted). Instead, act as the tracker/orchestrator: order tickets with `pick.mjs --feature <branch> <tickets>`, seed root `kind: "ticket"` tasks in `todo` with `blocked_by` / `blocked_reason` and a Definition of Done, send-back any `outdated` ticket, and launch **one dedicated Herdr build session per unblocked ticket** via `node ../herdr/scripts/session.mjs build --ticket <n> --feature <branch> --go-ahead` (stopping once each launched session is verified in `herdr agent list`).
   - **If invoked for one ticket (`build #<n>` or `#<n>`)**: build **only `#<n>`** in this session and finish after it merges (`VERDICT: MERGED ...`).
2. **Unwrap the ticket.**
   - Run `unwrap.mjs <n> --base <branch>` (later stack layer: `--start <branch of layer k-1> --layer <k> --no-claim`; compact only if resuming an already-heavy context above `Math.floor(cap * 0.5)`). On `stale: true`, send the ticket back (`tickets.mjs send-back <n> --why "<reasons>" --what "plan it again on <base>"`) and re-plan per section 5.
   - **Verify `Drafted against` diff before starting**: inspect `git diff <drafted-against>..HEAD` (from the ticket's **Drafted against** commit hash to current `HEAD`) against the ticket's **Problem** (motivation/context) to confirm the ticket still makes sense, verify every itemized site still applies, and capture any new or changed sites matching the ticket's target pattern that landed since it was drafted (adding them as individual `todo` steps with Definitions of Done, or re-planning if the premise broke).
   - Mark the ticket `in_progress` in `todo` with its `plan`, **Definition of Done** in `description`, and attach planned `kind: "layer"` subtasks (one per layer in `classification.layers`, each with its own Definition of Done).
3. **Build criteria in order, incrementally.**
   - Start the branch per [references/branches-and-prs.md](references/branches-and-prs.md). Read [references/build-layer.md](references/build-layer.md) only for stack layers; leave [references/report.md](references/report.md) until step 6.
   - **No whole-ticket upfront reading or pre-edit re-planning**: the ticket's **Solution**, **Decisions**, **Done when**, and **Next -> Files** are already the settled plan. Pick the first subsystem / **Done when** check, use `lsp` (`refs`, `callers`, `def`, `symbols`, `find`) instead of `rg` + repeated full-file `read` to jump straight to TypeScript symbols, read only the 1-3 files it directly touches, make the edit, run its targeted test, and then move to the next subsystem.
   - **Every todo item MUST have a Definition of Done**:
     - Whenever you create any `ticket`, `layer`, `step`, or `fix` todo (including user-steered items, scout findings, or review fixes), include an explicit, verifiable **Definition of Done** in `description` (for refactors/migrations: mechanical negative greps `rg '<old-pattern>' ... = 0`, positive caller greps `rg '<new-primitive>' ... > 0`, targeted test command, and deletion of the old path).
     - **Hard deletion gate & no silent exclusions**: never land an additive scaffold ("add the new primitive, leave the old path") and mark a layer done unless the old mechanism is deleted (or an explicit follow-up ticket is filed _before_ closing). Never silently exclude large/hard files from a sweep — split into explicit layers/tickets up front instead.
   - **Living, atomic todo steps (continuously evolving)**:
     - Todo lists are never set before building — continuously re-evaluate, amend, delete, split, and wire `blocked_by` dependencies as work unfolds.
     - Placeholder discovery tasks (`spike`, `research`, `audit`, `find`) are fine: unwrap them (using MECE scouts), then expand every finding into its own individual todo step (with its own Definition of Done).
     - **One thing per todo step**: each step must target **one** specific symbol, helper, or pattern to fix/delete/improve/create (never bundle multiple targets into one umbrella todo). If a task names plural targets or a broad area, its first step is to list out all individual targets and add each as its own todo step.
     - **Intermediary steps + cleanup**: for complicated/nested refactors, an intermediary step to unblock the happy path is fine — provided you immediately add a follow-up todo step (wired with `blocked_by`, with a Definition of Done) to refactor/clean up the messy intermediary code afterwards.
   - **Mark deferred principle breaks with `TODO`**: whenever you knowingly add or leave code that breaks `code.md` / architectural principles because it cannot be fixed immediately, place a `// TODO: <what will be done and why>` comment directly above that code.
   - **Always use MECE `scout` subagents**: whenever you need to locate or understand code, spawn `Agent({ subagent_type: "scout", ... })` in parallel rather than doing broad searches yourself. Use as many scouts as needed (do not limit yourself), keeping each scout tightly focused on a small subset of tasks/files. Apply the **MECE** principle (Mutually Exclusive, Collectively Exhaustive): give each scout a distinct, non-overlapping scope, and **always include a catch-all scout** that looks for anything not covered by the other scouts. Record each individual finding made by a scout (or any other agent) as its own individual step in `todo` with a Definition of Done.
   - **Always be committing and pushing**: **each todo step is its own commit** (separate refactors from new behaviour, state **why** in every commit message, commit through pre-commit, and ship tests in the PR of the code they cover) to maintain a full audit trail. **Push to GitHub after every commit** (`git push` / `git push -u origin HEAD` on the first push of a branch) — the pre-push hook validates types (as well as format and lint) and tells you if something went wrong so you can fix it right away, removing the need to run manual typechecks all the time.
   - **User steering**: every time the user steers the conversation, aim to unblock the happy path and add a `kind: "step"` step (with a Definition of Done) to the current layer if it makes sense, or add a new `kind: "layer"` subtask and step. If the steering states a general rule for the rest of the session, ask for confirmation and persist it via `steer_session({ action: "add", rule })` (see the `steer` skill) so it survives compaction.
   - **Quick tests while editing**: batch multiple edits to the same file into one `edit` call (`edits: [...]`) and finish editing all coupled files in a subsystem before running tests. Run only the narrowest test it reaches directly via `./node_modules/.bin/vitest run <single-test-file> -t "<test name>"` (avoid `corepack pnpm` wrapper overhead when `./node_modules/.bin` exists). Never run `vitest run --project <name>` without a specific test file/dir, never run `vitest related` over all changed files mid-edit, nor multi-directory `vitest run` globs or chained Done-when commands. Run no manual typecheck, format, lint, whole suite, or gate while editing (read the `TypeScript after this change` footer on `edit`/`write`, and rely on the post-commit `git push` hook to validate types). Use `lsp` (`refs`, `callers`, `def`) for TypeScript symbol lookups instead of `rg`.
4. **Check once & self-check before review.**
   - Run every **Done when** check (including mechanical negative greps `rg '<old-pattern>' = 0` for any refactor/deletion) and paste real outputs into the PR's **Solution**.
   - **Push to GitHub after every commit**: the repo's pre-push hook checks format and lint on the files the push sends (plus incremental typecheck on affected projects). Fix anything refused, commit, and push again.
   - Run the tests related to every file your branch changes once (`./node_modules/.bin/vitest related --project laygo $(git diff --name-only origin/<base>...HEAD) --run --reporter=dot`, omitting `--project` only when the repo has no `laygo` project). When a branch touches >8 `src/` files or shared kernel hubs (where `vitest related` fans out across >50 files), run targeted subsystem test directories (`./node_modules/.bin/vitest run --project laygo <dirs>`) instead of the whole-repo sweep. Fix new failures (using `-u` immediately for deliberate snapshot updates), then re-run only those failing test files instead of repeating the full `vitest related` sweep. A Done when line naming a whole gate (e.g. "`pnpm check` passes") is met by the pre-push hook and these tests. Run no knip and no full `pnpm check`: knip is a task of its own.
   - Hold for a failing test only when it is new at your head: a pre-existing base failure gets one line in the report and its own ticket.
   - **Self-check before the review**: for each renamed/removed symbol, `git grep -n "<old name>"` prints nothing outside CHANGELOG and user docs; rewrite the PR body from the code in the whole shape of `.github/PULL_REQUEST_TEMPLATE.md` and record the PR `url` on the active `todo` item.
5. **Review as a distinct layer-scoped Hydrogen subagent run (never skip on sub-layers).**
   - Every PR and layer must go through review (only skip if `complexity simple` on a non-top stack layer `k < m` explicitly reviewed by layer `k+1`). Never treat internal/sub-layers as exempt.
   - **Phase 1 (Pre-fetch & compile todos vs initial ticket)**: run `.pi/skills/review/SKILL.md` Phase 1 in `<worktree>` to populate `/tmp/<repo>-review-pr-<pr>.XXXXXX` (`$TMP_DIR`) with `diff.patch`, `hunks.txt`, and `brief.md`. Export **all session todos** (`todo({ action: "list" })`) and their Definitions of Done into `$TMP_DIR/todos.md`, and compute per-layer/todo-group changed line counts (`git diff --numstat origin/<base>...HEAD`).
   - **Phase 2 (Layer-scoped Hydrogen review fanout)**: group changed work by **distinct layer / todo group**, merging small layers (`< 200` changed lines) together so each reviewer evaluates a meaningful slice. Spawn **parallel `reviewer` (`antigravity/gemini-4-hydrogen:medium`) subagents** in one turn:
     - **One `reviewer` per distinct layer / merged small-layer group** (evaluating that group's files against its todos' Definitions of Done, `code.md`, `.pi/skills/review-*/SKILL.md` axes, negative greps, and running its own targeted validation tests/commands).
     - **One `reviewer` for todo-vs-ticket completeness**: compiles all session todos in `$TMP_DIR/todos.md`, compares them against `<worktree>/tmp/ticket-<n>.md` (the initial ticket), uses `scout`/read/grep to verify every requirement in the ticket was captured and actually built (no dropped specs, no silent file exclusions, no additive-only scaffolds with undeleted old paths), and runs independent validation checks. Never call `get_subagent_result` while reviewers are running (never pass `wait: true`); end the turn for grouped completion. Retry a failed specialist **only** once (optionally on `antigravity/gemini-4-neon`).
   - **Phase 3 (Validate & create finding steps)**: spot-check every candidate finding against `file:line`, diff hunks, `prd.md:<n>`, `trd.md:<n>`, `glossary.md:<n>`, or command output; drop false positives, unproven claims, Out of Bounds leaks, and re-litigated Decisions; deduplicate; apply the HALT gate; remove `$TMP_DIR`. If any findings survive, create **one individual `kind: "fix"` todo step (with its own Definition of Done) per surviving finding**.
6. **Fix, merge, report & finish.**
   - Fix clear bugs, local `prd.md` / `trd.md` / `glossary.md` violations, and unambiguous `VERDICT: HALT` findings one todo step at a time, making **one commit per todo step** (naming the fixed finding) and **pushing to GitHub after every commit**. Settle routine `needs a ruling` items via [references/blocked.md](references/blocked.md#1-settle-a-ruling); call `ask` directly for unsettled user-facing choices; escalate to `oracle` only as a rare last resort (at most `1` batched call per ticket, `kind: "ruling"` subtask) per [references/blocked.md](references/blocked.md#3-specs-and-review-halt).
   - Verify review fixes narrowly: run tests only for files changed by review fixes (`./node_modules/.bin/vitest run <targeted test files>`, or `vitest related <review-fix-files> --run --reporter=dot` only when a shared signature changed - never re-run `origin/<base>...HEAD` across the whole branch). Commit and push after each fix step (letting the pre-push hook validate types), complete each fix step and the review todos, and rewrite the PR body. No re-review follows.
   - **Merge once the review passed (or its ruling is applied) and fixes are pushed**: skip on `STOP <branch>` or non-top stack layers. Run `node scripts/layer.mjs merge <pr>` (or `layer.mjs merge <top PR> --stack --into <feature>` on a stack's top layer) - it merges and closes the ticket without re-running checks. On merge conflict, merge `origin/<feature>`, run related tests for touched files, push, and re-run merge.
   - Post the full report on the PR per [references/report.md](references/report.md). Once merged, notify `<repo>-orchestrator` if running (`herdr agent prompt <repo>-orchestrator "READY #<n> PR <pr> into <branch>: <what shipped>"`), run `ledger.mjs add <n> "<what shipped>" --feature <branch>`, complete the ticket's `todo` item (`complete_children: true`), and finish this single-ticket session (`VERDICT: MERGED ...`). Do not loop into another ticket in the same session.

## 5. Re-planning & follow-ups

**Separate contexts for design work; auto-plan drift before asking the user.**

- **Dedicated planning session (separate context)**: when the user spots a design problem or asks to open a planning session (`"start a planning session"`, `"open a plan tab"`, multi-item fix/audit), **immediately** launch `node ../herdr/scripts/session.mjs plan --slug <slug> --base <feature branch> --idea "<items + refs already in context>"` (or `--ticket <n> --base <feature branch>`) and stop. Never read `skills/plan/SKILL.md` inline, never investigate first, and never ask whether to use auto planning.
- **Automatic build-triggered re-planning** (drift or `HALT`): add an `in_progress` `kind: "plan"` subtask, spawn `Agent({ subagent_type: "oracle", name: "plan-<n>", description: "Auto re-plan #<n>", prompt: "ticket <n>, auto, Why: <why>, What: <what>" })`, and wait. Open no plan tab unless it ends `NEEDS USER`.
- **Ambiguous manual re-planning** (user targets a `needs-planning` ticket without asking for a dedicated session): call `ask` first to choose between **Auto planning** and **New plan session** (`node ../herdr/scripts/session.mjs plan --ticket <n> --base <feature branch> ...`).
- **On `PLANNED #<n>`**: complete the `kind: "plan"` subtask and return to step 2. **On `NEEDS USER #<n>`**: complete it, open `node ../herdr/scripts/session.mjs plan --ticket <n> --base <feature branch>` (adding `--fork <session file>` if provided), and stop building `#<n>`.
- **Follow-up tickets**: file directly with `tickets.mjs file` only when every check is proved (`ready`). When a follow-up has undecided design questions, do not file a `needs-planning` stub: call `ask` to pick a new plan session or auto planning.
- **Oracle `ASK USER`**: On `ASK USER`, call `ask` directly (`section: "#<n> <ticket title>"`, recommendation first, oracle rationale in `description`), then apply and complete the `ruling` subtask.

## 6. Models & turn discipline

- **Build session (this session)**: `antigravity/gemini-4-neon` (`medium` thinking); **orchestrator**: `antigravity/gemini-4-hydrogen`.
- **Scouts**: `Agent({ subagent_type: "scout", ... })` on `antigravity/gemini-4-hydrogen:medium` (read-only, background, parallel, MECE subsets + catch-all scout; one todo step per finding).
- **Specialist reviewers**: `Agent({ subagent_type: "reviewer", ... })` on `antigravity/gemini-4-hydrogen:medium` (read-only, background, parallel, no `todo` items).
- **Oracle (rare last-resort rulings & auto re-planning)**: `Agent({ subagent_type: "oracle", ... })` on `antigravity/gemini-4-neon:high` (background; target `0` ruling calls on most tickets).
- Never end a turn with only a status while a step can run; answer user ticket questions from the PR report with **Context**, **Now**, **End state**, **Example**.
