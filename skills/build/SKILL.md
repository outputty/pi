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

- Read `../../system/code.md` (and `<worktree>/code.md` or `principles.md` only when listed in `unwrap.mjs`'s `codingBar`) once at build start - never probe absent `code.md` files.
- Use `unwrap.mjs`'s `nodeBin` (`export PATH="<nodeBin>:$PATH"` in bash), `testLayout.projects`, and `testLayout.dirs` directly instead of probing `nvm`, `pnpm`, or guessing `--project` / `__tests__/` paths.
- When `.pi/skills/review/SKILL.md` is missing, start no build and ask the user to run `/skill:init review`.
- Check for drift first: on `stale: true` from `unwrap.mjs`, send the ticket back immediately - a plan read on another branch costs more in review than in planning.
- Save and read each ticket body once: `unwrap.mjs` writes `<worktree>/tmp/ticket-<n>.md` automatically (`ticketFile` in its JSON; only fall back to `gh issue view <n> > <worktree>/tmp/ticket-<n>.md` if missing), then read it once (never re-fetch; survives compaction).
- Before changing what a function takes, returns, or does, list its callers via `lsp` (`refs` / `callers`) and update every caller in the same commit.
- On a `spike` ticket, run the spike, comment findings, and finish.
- Read [references/blocked.md](references/blocked.md) only if a premise breaks or a ruling is open: record `Inferred: <ruling> - <source>` when self-settled, or call `ask` directly if a choice changes what the user sees or ships and neither `prd.md` / `trd.md` / `glossary.md` nor the ticket settles it.

## 2. Build scope & simplicity

**Done when is your whole bar. Apply `../../system/code.md`. No extra agents or layers.**

- **Repurpose primitives & patterns**: follow `../../system/code.md` (and `<worktree>/code.md`) — `deletions -> simplification -> additions`, boiling decisions down to existing primitives/patterns.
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
1. Unwrap single ticket   → verify: clean worktree + ticket-<n>.md + batched DoD todos
2. Tiered scout & build   → verify: <=8 files via codemode (else MECE scouts) + milestone commits + step-check.mjs
3. Check & self-check     → verify: Done when + negative greps + vitest related once + single push at publish
4. Distinct review run    → verify: review-prep.mjs + compiled todos + tiered Hydrogen reviewers
5. Fix, merge & finish    → verify: commit per finding (with DoD) + layer.mjs merge + ledger
```

1. **Separate ticket tracking from building (one Herdr session per ticket).**
   - **If invoked for a queue (no single ticket number, or multiple tickets)**: **never build multiple tickets sequentially inside one marathon session** (context compaction causes finish-line drift where specs shrink and old paths stay undeleted). Instead, act as the tracker/orchestrator: order tickets with `pick.mjs --feature <branch> <tickets>`, seed root `kind: "ticket"` tasks in `todo` with `blocked_by` / `blocked_reason` and a Definition of Done, send-back any `outdated` ticket, run `classify.mjs --ticket <n>` so `simple`/`standard` tickets auto-route to `hydrogen`, and launch **one dedicated Herdr build session per unblocked ticket** via `node ../herdr/scripts/session.mjs build --ticket <n> --feature <branch> --go-ahead` (stopping once each launched session is verified in `herdr agent list`).
   - **If invoked for one ticket (`build #<n>` or `#<n>`)**: build **only `#<n>`** in this session and finish after it merges (`VERDICT: MERGED ...`).
2. **Unwrap the ticket.**
   - Run `unwrap.mjs <n> --base <branch>` (later stack layer: `--start <branch of layer k-1> --layer <k> --no-claim`; compact only if resuming an already-heavy context above `Math.floor(cap * 0.5)`). On `stale: true`, send the ticket back (`tickets.mjs send-back <n> --why "<reasons>" --what "plan it again on <base>"`) and re-plan per section 5.
   - **Verify `Drafted against` diff before starting**: inspect `git diff <drafted-against>..HEAD` (from the ticket's **Drafted against** commit hash to current `HEAD`) against the ticket's **Problem** (motivation/context) to confirm the ticket still makes sense, verify every itemized site still applies, and capture any new or changed sites matching the ticket's target pattern that landed since it was drafted (adding them as individual `todo` steps with Definitions of Done, or re-planning if the premise broke).
   - Mark the ticket `in_progress` in `todo` with its `plan`, **Definition of Done** in `description`, and attach planned `kind: "layer"` subtasks (one per layer in `classification.layers`, each with its own Definition of Done).
3. **Build criteria in order, incrementally.**
   - Start the branch per [references/branches-and-prs.md](references/branches-and-prs.md). Read [references/build-layer.md](references/build-layer.md) only for stack layers; leave [references/report.md](references/report.md) until step 6.
   - **No whole-ticket upfront reading or pre-edit re-planning**: the ticket's **Solution**, **Decisions**, **Done when**, and **Next -> Files** are already the settled plan. Pick the first subsystem / **Done when** check, batch reads & symbol lookups in **1 `codemode` turn** (`codemode({ code: "const [a, b] = await Promise.all([tools.read({ path, offset, limit }), tools.lsp({ action: 'refs', name })]); return { a, b };" })`, note `codemode` exposes `tools.*` only, never `require('fs')`) instead of serial `read` paging, edit using `startLine`/`endLine` from numbered `read` output (or `from`/`to` / `replaceAll`, or **one 1-turn Node/TS codemod script whenever `>= 3` files share a structural edit pattern**), run its targeted test, and move to the next subsystem.
   - **Every todo item MUST have a Definition of Done**:
     - Whenever you create any `ticket`, `layer`, `step`, or `fix` todo (including user-steered items, scout findings, or review fixes), include an explicit, verifiable **Definition of Done** in `description` (for refactors/migrations: mechanical negative greps `rg '<old-pattern>' ... = 0`, positive caller greps `rg '<new-primitive>' ... > 0`, targeted test command, and deletion of the old path).
     - **Hard deletion gate & no silent exclusions**: never land an additive scaffold ("add the new primitive, leave the old path") and mark a layer done unless the old mechanism is deleted (or an explicit follow-up ticket is filed _before_ closing). Never silently exclude large/hard files from a sweep — split into explicit layers/tickets up front instead.
   - **Living, atomic todo steps (batched updates)**:
     - Todo lists are never set before building — continuously re-evaluate, amend, delete, split, and wire `blocked_by` dependencies as work unfolds. Batch creates (`tasks: [...]`) and batch status transitions (`updates: [{ id, status: "completed" }, { id: nextId, status: "in_progress" }]`) in **one** `todo` call instead of separate turns.
     - Placeholder discovery tasks (`spike`, `research`, `audit`, `find`) are fine: unwrap them, then expand findings into individual todo steps (grouping closely coupled edits in one subsystem into `3 - 6` milestone steps per layer, each with its own Definition of Done).
     - **One thing per todo step**: each step targets one coherent subsystem milestone, symbol, or pattern (never bundle unrelated areas). If a task names plural targets across subsystems, list them and add one step per milestone.
     - **Intermediary steps + cleanup**: for complicated/nested refactors, an intermediary step to unblock the happy path is fine — provided you immediately add a follow-up todo step (wired with `blocked_by`, with a Definition of Done) to refactor/clean up the messy intermediary code afterwards.
   - **Mark deferred principle breaks with `TODO`**: whenever you knowingly add or leave code that breaks `code.md` / architectural principles because it cannot be fixed immediately, place a `// TODO: <what will be done and why>` comment directly above that code.
   - **Tiered scouting (fast path first, MECE `scout` subagents only when needed)**:
     - **Tier 0 (`<= 8` target files)**: when `Next -> Files` + `lsp` (`refs`/`callers`) covers `<= 8` files, spawn **0 scouts** and gather all needed symbol slices directly in **1 `codemode` turn**.
     - **Tier 1 (`> 8` unknown files)**: spawn `Agent({ subagent_type: "scout", ... })` in parallel (`2 - 3` broad MECE buckets + catch-all scout, never per-file micro-scouts) and instruct them to use `codemode` + `lsp` to answer in `<= 8` turns. Record each surviving finding in `todo` with a Definition of Done.
   - **Milestone commits & local `step-check.mjs` (push once per PR, not per step)**: commit each completed milestone step locally (separate refactors from new behaviour, state **why** in every commit message, and ship tests in the PR of the code they cover). Run `node scripts/step-check.mjs` before committing to auto-format (`prettier --write`) and lint (`oxlint`) fast without mid-refactor `tsrs` errors — and run `node scripts/step-check.mjs --base <branch> --typecheck` after committing at layer end (so committed files are checked and `<git-dir>/outputty-verify.json` is stamped for `HEAD`) before publishing via `layer.mjs publish` (the repo's pre-push hook checks format and lint on the files the push sends).
   - **User steering**: every time the user steers the conversation, aim to unblock the happy path and add a `kind: "step"` step (with a Definition of Done) to the current layer if it makes sense, or add a new `kind: "layer"` subtask and step. If the steering states a general rule for the rest of the session, ask for confirmation and persist it via `steer_session({ action: "add", rule })` (see the `steer` skill) so it survives compaction.
   - **Quick tests while editing**: batch edits per file (`edits: [...]`, always preferring `{ startLine, endLine, newText }` from numbered `read` output over quoting `oldText`) and run all independent edits/reads in parallel (`codemode` or multi-tool turn). Run only the narrowest test from `testLayout` via `PATH="<nodeBin>:$PATH" ./node_modules/.bin/vitest run <single-test-file> -t "<test name>"` (pass `--maxWorkers=2` for container/DB suites, avoid `corepack pnpm`, and never mask failures with `|| true` or `grep -v`). Never run unconstrained `vitest run --project <name>` without a specific test dir, never run `vitest related` mid-edit, and use `lsp` (`refs`, `callers`, `def`) for TypeScript symbol lookups instead of `rg`.
4. **Check once & self-check before review.**
   - Run `node scripts/step-check.mjs --base <branch> --typecheck --test <targeted-tests> --rg-zero <patterns>` on your final `HEAD` (never mask exits with `|| true`), and paste real outputs into the PR's **Solution**.
   - **Push when publishing/updating**: `layer.mjs publish` pushes `HEAD` (where the repo's pre-push hook checks format and lint on the files the push sends, plus incremental typecheck). Fix anything refused locally with `step-check.mjs` before pushing again.
   - Run the tests related to every file your branch changes once (`./node_modules/.bin/vitest related --project laygo $(git diff --name-only origin/<base>...HEAD) --run --reporter=dot`, omitting `--project` only when the repo has no `laygo` project). When a branch touches >8 `src/` files or shared kernel hubs (where `vitest related` fans out across >50 files), run targeted subsystem test directories (`./node_modules/.bin/vitest run --project laygo --maxWorkers=2 <dirs>`) instead of the whole-repo sweep. Fix new failures (using `-u` immediately for deliberate snapshot updates), then re-run only those failing test files instead of repeating the full `vitest related` sweep. A Done when line naming a whole gate (e.g. "`pnpm check` passes") is met by the pre-push hook and these tests. Run no knip and no full `pnpm check`: knip is a task of its own.
   - **Base-failure proof cache**: never call a test failure "pre-existing" without running that exact test on `origin/<base>` (cached once per base SHA in `<git-common-dir>/outputty-feed/base-failures-<sha>.json`); a confirmed pre-existing base failure gets one line in the report and its own ticket.
   - **Self-check before the review**: for each renamed/removed symbol, `git grep -n "<old name>"` prints nothing outside CHANGELOG and user docs; rewrite the PR body from the code in the whole shape of `.github/PULL_REQUEST_TEMPLATE.md` and record the PR `url` on the active `todo` item.
5. **Review as a distinct layer-scoped subagent run (never skip stack layers).**
   - Every PR and every layer in a stack must go through review (only skip on a non-top `complexity simple` stack layer `k < m` explicitly covered by `k+1`). Never skip L3/L4 or treat internal layers as exempt.
   - **Phase 1 (Pre-fetch & compile todos vs initial ticket)**: write `todo({ action: "list" })` output to `<worktree>/tmp/todos.md`, then run `node scripts/review-prep.mjs --pr <pr> --ticket <n> --base <branch> --todos-file tmp/todos.md [--rg-zero <pattern>]` in `<worktree>` to populate `$TMP_DIR` (`brief.md`, `preflight.md`, `hunks.txt`, `diff.patch`, `< 7 KB` `diffs/*.patch`, `todos.md`, and `numstat`) in one command.
   - **Phase 2 (Tiered review fanout)**: size the fanout to `totalLines` from `review-prep.mjs` and spawn **parallel `reviewer` (`antigravity/gemini-4-hydrogen:medium`) subagents** — or **`reviewer-neon`** (`antigravity/gemini-4-neon:high`) when `complexity: high`, stacked, or Neon-high review is requested (never pass `model` overrides to `reviewer`!) — instructing each to read `$TMP_DIR/brief.md`, `$TMP_DIR/preflight.md`, `$TMP_DIR/todos.md`, and `$TMP_DIR/diffs/*.patch` via one `codemode` `Promise.all` call in `<= 6` turns:
     - **Small PRs (`< 250` changed lines or `complexity: simple`)**: spawn `1 - 2` merged reviewers (`1` combined code/principles/DX/hygiene reviewer across `.pi/skills/review-*/SKILL.md` + `1` done-when & todo-vs-ticket completeness reviewer, or `1` unified reviewer when `< 120` lines) instead of 5 separate cold-start subagents.
     - **Larger PRs (`>= 250` lines)**: group changed work by **distinct layer / todo group** (merging `< 200`-line groups) and spawn parallel `reviewer`s per layer/axis plus **one `reviewer` for todo-vs-ticket completeness** comparing `$TMP_DIR/todos.md` against `<worktree>/tmp/ticket-<n>.md`. Never call `get_subagent_result` while reviewers are running (never pass `wait: true`); end the turn for grouped completion. Retry a failed specialist **only** once (optionally using `reviewer-neon`).
   - **Phase 3 (Validate & create finding steps)**: spot-check every candidate finding by actually reading the cited `file:line`, diff hunk, spec line, or command output; drop proven false positives/Out of Bounds leaks/re-litigated Decisions only after checking the file; never unilaterally drop `HALT`, `FIX`, or `needs a ruling` findings; deduplicate; apply the HALT gate; remove `$TMP_DIR`. If any findings survive, create **one individual `kind: "fix"` todo step (with its own Definition of Done) per surviving finding**.
6. **Fix, merge, report & finish.**
   - Fix clear bugs, local `prd.md` / `trd.md` / `glossary.md` violations, and unambiguous `VERDICT: HALT` findings using batched `todo` steps, committing locally per finding (`step-check.mjs --base <branch>` before committing) and pushing once all fixes are committed (`git push`). Settle routine `needs a ruling` items via [references/blocked.md](references/blocked.md#1-settle-a-ruling); call `ask` directly for unsettled user-facing choices; escalate to `oracle` only as a rare last resort (at most `1` batched call per ticket, `kind: "ruling"` subtask) per [references/blocked.md](references/blocked.md#3-specs-and-review-halt).
   - **Post-fix verification & merge receipt**: run `node scripts/step-check.mjs --base <branch> --typecheck --test <files-changed-by-fixes> --rg-zero <patterns>` on your final pushed `HEAD` commit (plus `vitest related` if a shared signature changed) — `layer.mjs merge` refuses to merge if working tree is dirty or `<git-dir>/outputty-verify.json` is stale/failed for `HEAD`! Re-run affected reviewers if a `VERDICT: HALT` fix changed architecture or >20 lines before merging. Complete each fix step and rewrite the PR body.
   - **Merge once clean, verified on `HEAD`, and fixes are pushed**: skip on `STOP <branch>` or non-top stack layers. Run `node scripts/layer.mjs merge <pr>` (or `layer.mjs merge <top PR> --stack --into <feature>` on a stack's top layer) - it checks clean `HEAD` verification receipt and closes the ticket without re-running suites. On merge conflict, merge `origin/<feature>`, run related tests for touched files, stamp `step-check.mjs --base <feature> --typecheck --test ...`, push, and re-run merge.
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
- **Specialist reviewers**: `Agent({ subagent_type: "reviewer", ... })` on `antigravity/gemini-4-hydrogen:medium` (or `subagent_type: "reviewer-neon"` on `antigravity/gemini-4-neon:high` for high-complexity/stack/requested escalations; read-only, background, parallel, no `todo` items).
- **Oracle (rare last-resort rulings & auto re-planning)**: `Agent({ subagent_type: "oracle", ... })` on `antigravity/gemini-4-neon:high` (background; target `0` ruling calls on most tickets).
- Never end a turn with only a status while a step can run; answer user ticket questions from the PR report with **Context**, **Now**, **End state**, **Example**.
