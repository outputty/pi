# @outputty/pi

## 0.70.1

### Patch Changes

- Optimize planning sessions (spec-grounded Step 0 capped at 2 rounds, Step 8 `Agent({ resume })` unlock on `HALT` fixes, pre-review symbol/draft verification, and banning per-file micro-subagent fan-outs) and require Step 0 / `ask` presentations to show the exact problem in plain language plus a clear example for every option.

## 0.70.0

### Minor Changes

- Add deterministic diff-scoped AST complexity and changed-function docstring gate (`outputty build complexity`, integrated into `review-prep` and `fan-out --mode review`).

## 0.69.0

### Minor Changes

- Move the review framework into `@outputty/pi` as a single package-owned `review` skill, inline unified diff hunk parsing in `review-prep`, update `system/code.md` docstring requirements for changed functions, and remove per-repo `.pi/skills/review*` and `hunks.ts` scaffolding.

## 0.68.2

### Patch Changes

- Fix `isPlanDraftEdit("codemode")` false positive in `extensions/builder-runs.ts` so reading `tmp/*.md` and calling `tools.github_ticket({ action: "edit" | "batch" })` inside `codemode` does not reset the adversarial review unlock (`s.pr = false`).

## 0.68.1

### Patch Changes

- Fix planning session `github_ticket` filing lock so editing `plans/<slug>.md` scratch files or invoking `reviewer` / `reviewer-neon` via `codemode` or before `s.plan` flips no longer leaves filing blocked after adversarial review passes.

## 0.68.0

### Minor Changes

- Add scoped `.pi/rules/**/*.md` glob/size validation, `review-prep` scoped rule injection, decoupled `outputty build friction` logging/clustering, read-only post-PASS `friction-reviewer` agent, and `/skill:maintain-rules` (`deletion -> simplification -> addition`, `oxlint`/`--rg-zero` escalation, and non-circular evals), while consolidating `steer_session` to user-confirmed preferences.

## 0.67.0

### Minor Changes

- Formalize ISO 24495-1:2023 plain language and ASD-STE100 technical English rules, add two-pass documentation and justifying-example docstring standards, sync chat answers (`mcp__piqado__answer_question`) and superseded questions (`mcp__piqado__drop_question`) on the `piqado` board, and fix laygo builder inefficiencies (`bin/outputty` PATH shim, ref-aware `.pi/setup.json` loading in `herdr session`, pnpm workspace `node_modules` worktree linking, `--ticket` on `pr-draft validate`, unparked queue refresh, and `builder-runs` todo state restoration).

## 0.66.2

### Patch Changes

- Allow `scout` model/thinking overrides (while keeping `.pi/setup.json` defaults) and auto-notify `<repo>-orchestrator` on `github_pr_stack` `merge` with unnamed-pane fallback.

## 0.66.1

### Patch Changes

- Read fan-out model and thinking defaults from `.pi/setup.json` (`models.researcher` / `agents.<role>`) and configure `planner` and `researcher` models in `.pi/setup.json`.

## 0.66.0

### Minor Changes

- Add `outputty init scaffold`, `outputty init labels`, `outputty init check --link`, `outputty proto` (`start`, `stubs`, `publish`), and `outputty research publish` subcommands and update `skills/init/`, `skills/prototype/`, and `skills/research/` docs.

## 0.65.0

### Minor Changes

- Add `outputty build close-ticket`, `outputty build post-report`, `outputty build layer start`, and `review-prep --clean` subcommands and update `skills/build/` docs.

## 0.64.0

### Minor Changes

- Embed GitHub issue tracking (`github_ticket`) and PR stack management (`github_pr_stack`) directly in the Pi extension via `@octokit/rest` with reactive `pi.events` -> `piqado` todo sync, removing per-repo `tracker` templates and `gh` / `gh stack` CLI wrappers.
- Convert `skills/*/scripts` and `skills/lib` into unified `outputty` CLI under `cli/` with `citty`, `tinyglobby`, `picomatch`, and `es-module-lexer`.

## 0.63.0

### Minor Changes

- Extract shared skill helpers (`cli.ts`, `fs.ts`, `shell.ts`, `env.ts`, `setup.ts`) into `skills/lib/` and add `citty`, `tinyglobby`, `picomatch`, and `es-module-lexer` dependencies.

## 0.62.0

### Minor Changes

- Add depth-N import-graph Mega Fan-Out (`fan-out.ts`, `--mode review` in `init/SKILL.md`) and 11 deterministic workflow scripts across `build`, `plan`, and `herdr`.

## 0.61.0

### Minor Changes

- Apply the Socratic method in the plan skill when testing user ideas, steering, and feedback.

## 0.60.1

### Patch Changes

- Fix plan reviewer guard false-positives on script/subagent-generated drafts and JSON batch manifests, auto-sync `ready` / `needs-planning` labels on `tickets.ts edit` and `tickets.ts batch`, and require one dedicated subagent per ticket when rewriting other tickets during planning.

## 0.60.0

### Minor Changes

- Shift tickets to rewrite-first behavioral contracts and move fresh-spec planning, obsolete/spec-conflict gates, and runnable positive/negative verification into Build Pre-flight:

  - Replace draft-time `Files:`, `Drafted against:`, `tmp/base-check`, and shell-based `Done when` checks with desired-state `## Solution` examples, conceptual `### Outcomes` (positive + required negative outcomes for updates/refactors/deletions), and coarse `- Area:` scheduling tags.
  - Remove `skills/build/scripts/drift.ts` and switch `pick.ts` parallel scheduling to coarse `Area:` overlap checks (`areasOverlap`).
  - Add Build Pre-flight (`tmp/preflight-plan.md` + `tmp/review-verify.mjs` proved failing on Base before coding), with explicit obsolete-ticket handling (`VERDICT: CLOSED` when already fixed on Base; `VERDICT: NEEDS-USER` with `ask` + `send-back` + orchestrator notification when current `prd.md`/`trd.md`/`glossary.md` contradicts the ticket premise).
  - Mechanically gate repo edits in `extensions/builder-runs.ts` behind `tmp/preflight-plan.md`, embed `tmp/preflight-plan.md` into `review-prep.ts` bundles, and instruct `reviewer`/`reviewer-neon` to audit both rewrite cleanliness and complete deletion.

## 0.59.0

### Minor Changes

- Harden build, plan, review, Piqado, steering, and compaction loops and restore dropped safety gates:

  - **Build & merge loop hardening**: Keep implementation and review fixes in the warm build session (disallow `general-purpose`/`builder`/`review`/`plan` subagents), remove all subagent turn limits, enforce `VERDICT: MERGED`/`CLOSED` in `<repo>-builder-<k>` panes unless `STOP <branch>` is explicitly passed (preserving `GO-AHEAD`/`STOP` across compaction), pass `--merge` explicitly to `gh stack merge --yes --merge`, and honor `models.thinking.builderFast` in Herdr `plan-session.ts`.
  - **Verification & git safety restorations**: Restore runtime ecosystem detection fallback (`setup.ts`) and auto-oxlint on edits without `.pi/setup.json`, preserve failing receipts across `review-prep.ts --since`, stop `ensureWorktree` from resetting unpushed branch commits (`-B`), refuse overwriting invalid JSON in `init/scripts/check.ts`, close shell wrapper bypasses (`timeout`/`corepack`/`npx --yes`/`bash -c`), apply `set -o pipefail` on `| tail` without SIGPIPE 141 on `| head`, guard symlinked `node_modules` installs, and support `--cwd`, `--priority`, and clean exit-2 arg errors across scripts.
  - **Piqado v2, TUI panel & steering restorations**: Force `mcp__piqado__ask` `blocking: false`, restore `@Q<n>` bare focus and freeform `task.steer` targeting the question's task (`qTaskId`), restore SSE `context.requested -> context.respond`, `discussion.message`, `Last-Event-ID` resume, `agent_end -> task.update_summary`, full `/piqado` + `/todos` + `ctrl+shift+{t,e,h}` controls, panel wrapping/markers/null-safety, non-git `cwd-<hash>.json` steering isolation, `OUTPUTTY_STEERING_DIR`, legacy pre-0.58 migration, and `session_before_compact` rule preservation.
  - **Compaction, codemode, LSP & respond**: Add mid-run `turn_end` hard-cap compaction (`1.4x` with error cooldown loop-breaker), skip inline byte caps and line prefixes on nested `codemode` `tools.read`/`tools.bash`, add Planner Step 0 iterative `Agent({ resume })` depth challenge, and fix depth-2 `respond` routing when `getSessionId` is empty.

## 0.58.6

### Patch Changes

- Raise default subagent turn caps in `extensions/builder-runs.ts` and `skills/init/scripts/detect.ts` so deep reviews and multi-file worker migrations have ample headroom (`reviewer`: `40`, `reviewer-neon`: `50`, `general-purpose`/`builder` workers: `60`).

## 0.58.5

### Patch Changes

- Accelerate builds, fix `codemode` friction, and add tamper-visible `tmp/review-verify.mjs` validation loops:
  - Raise `codemode` inline output cap to `24 KB` (`CODEMODE_MAX_BYTES`) while keeping `bash`/`read` at `8.5 KB`, and inject the exact QuickJS VM contract (`tools.*` plain strings, `ALL_TOOLS` object array, `Promise.allSettled`) into `toolGuidelines.codemode`.
  - Upgrade `unwrap.ts` to generate a 1-turn kickoff bundle (`tmp/build-brief-<n>.md`) with scoped `Drafted against` drift on ticket target files, file line counts, `Done when` lines, and repo checks.
  - Report net LOC delta and flag stripped docstrings (`docStrippedFiles`) locally in `step-check.ts --base` and `review-prep.ts` preflight.
  - Auto-cap worker `Agent` (`general-purpose`/`builder`) `max_turns` at `24` (configurable via `limits.workerMaxTurns`), and tighten build check cadence around live LSP/Oxlint edit diagnostics.
  - Auto-discover and run `<worktree>/tmp/review-verify.mjs` (or `--verify-script`) in both `step-check.ts` and `review-prep.ts`, failing receipts/preflight on non-zero exit and embedding the script source + output verbatim into `preflight.md` and `inline-bundle.md` for scoped Round 2+ review.

## 0.58.4

### Patch Changes

- Cut build token burn and enforce live todo tracking across builds:
  - Auto-cap reviewer `max_turns` (`16` for `reviewer`, `20` for `reviewer-neon`, configurable via `limits.reviewerMaxTurns`), default Round 1 review to `<= 3` grouped `reviewer`s, and add `--since <sha>` + `inline-bundle.md` in `review-prep.ts` for 1-call bundle loading and scoped Round 2+ Ralph fix re-validation.
  - Keep clean `VERDICT: PASS` reviewer replies `<= 280` chars so `<task-notification>` arrives untruncated, and batch truncated `get_subagent_result` calls in 1 `codemode` turn.
  - Lower default `compactAtTokens` from `750_000` to `350_000`, set `CI=true` in `buildChildEnv`, and inherit `<mainRepo>/.pi/setup.local.json` inside git worktrees.
  - Mechanically require `mcp__piqado__todo_manage({ action: "update", todo_id, status })` before `git commit`, `layer.ts publish`, `review-prep.ts`, and `reviewer` spawns whenever code was edited (plus strip leading `#` on `todo_id`).

## 0.58.3

### Patch Changes

- Restore per-worktree Piqado project isolation in `extensions/outputty/status.ts` so every build and plan worktree gets its own isolated Piqado project and todos while steering rules remain shared across the repository.

## 0.58.2

### Patch Changes

- Share the main repository Piqado project across git worktrees (`mainRepoRootOf`), enforce atomic step todo creation before any code edit in build sessions, enable live subagent widget visibility (`widgetMode: "all"`), allow worker subagent delegation in build sessions' Ralph loop, restore `steer_session` `promptSnippet`, and enforce orchestrator active-todo updates on ticket completion.

## 0.58.1

### Patch Changes

- Restore the unified clickable 3-tab Outputty TUI panel (`Questions · Todos · Steering`) with orange unread indicators, clickable checkbox question answers, hierarchical todo tree (`[▾ steps]` / `[▾ done]` / scroll), steering rule toggles, `/todos`, and `ctrl+shift+t` / `ctrl+shift+h` over Piqado v2.

## 0.58.0

### Minor Changes

- Consolidate extensions into a single event-driven DI composition root, cut codebase by 72%, add Goal-oriented Ralph Loop with atomic step gates, enforce universal old-thing-is-gone checks and adversarial plan review before filing, and fix build/herdr script bugs.

  - **Single DI + Event-Driven Composition Root**: unified `extensions/index.ts` assembling `OutputtyDeps` over `pi.events` (`OUTPUTTY_EVENTS` + `@tintinweb/pi-subagents` lifecycle events), replacing 9 separate entrypoints and 14 legacy Onion/CQRS modules with 3 concise `extensions/outputty/` modules (`piqado.ts`, `steering.ts`, `status.ts`), `vscode-jsonrpc/node` LSP, `eventsource` SSE, `shell-quote`, `semver`, and `write-file-atomic` (cutting total extension + script LOC from 12,425 to 3,458, zero `globalThis` mutable state).
  - **Goal-Oriented Ralph Loop & Atomic Step Granularity**: `skills/build/SKILL.md`, `agents/reviewer*.md`, and `extensions/builder-runs.ts` treat tickets as Goals, require atomic `kind: "step"` decomposition with verifiable DoDs (`LAYER_NEEDS_STEPS_REFUSED`, `STEP_MISSING_DOD_REFUSED`, `STEP_TOO_COARSE_REFUSED`), require independent validators to return explicit itemized feedback added as `kind: "fix"` todos under the same task, and block `layer.ts merge` after any code edit until re-validated (`MERGE_NEEDS_VALIDATOR_REFUSED`).
  - **Universal "Old Thing Is Gone" Rule & Mandatory Adversarial Plan Review**: `system/rules.md`, `system/code.md`, `skills/plan/SKILL.md`, `skills/build/SKILL.md`, `agents/reviewer*.md`, and `templates/ISSUE_TEMPLATE/task.md` treat surviving old files/symbols/shims/mechanisms on any update, refactor, or deletion as an automatic failure; `templates/skills/tracker/references/lib/ticket.ts` refuses filing `ready` update/refactor/deletion tickets without runnable old-code absence checks; `extensions/builder-runs.ts` mechanically blocks `tickets.ts file` / `tickets.ts batch` in plan sessions until an adversarial reviewer validates the latest draft (`PLAN_NEEDS_REVIEWER_REFUSED`).
  - **Build & Herdr Script Bug Fixes**: filtered metadata bullets (`Files:`, `Base:`, `Drafted against:`) out of stack layer titles in `skills/build/scripts/classify.ts`; reused active `ticket-<n>` worktree in `skills/build/scripts/unwrap.ts` when invoked without `--layer`; passed `setup.worktree.link` to `ensureWorktree` in `skills/herdr/scripts/session.ts`; handled `--help`/`-h` cleanly in `skills/build/scripts/lib/shell.ts` and `layer.ts`; surfaced error lines ahead of warnings in `skills/build/scripts/review-prep.ts` `preflight.md`.

## 0.57.4

### Patch Changes

- Fix top build-session bottlenecks and Piqado MCP/codemode friction: auto-inject repo runtime/Node/pnpm PATH into `bash`, block hanging root `find` scans and redundant reviewer `git diff` / whole-repo test sweeps, strip `#` from todo IDs, accept `### How to verify:` and enforce `HEAD` verification receipts in `layer.ts`, bundle ticket comments + cached base failures + 1-turn `codemode` snippets in `review-prep.ts` / `unwrap.ts`, tighten reviewer outputs to `<= 30` lines with explicit `VERDICT:`, and clarify `codemode` (`ALL_TOOLS`, `await searchTools()`, `read_mcp_resource`) in `system/rules.md` and `extensions/outputty/`.

## 0.57.3

### Patch Changes

- Absorb change-size halts and non-user-input scope additions in the same ticket: add a visible `kind: "layer"` todo with runnable end-state conditions, update the ticket's `### Done when` via `gh issue edit`, prevent size-only `VERDICT: HALT` rejections from reviewers, and reserve `needs-planning` follow-ups solely for genuine user-input blockers.

## 0.57.2

### Patch Changes

- Remove the open-question tool execution block and auto-compaction deferral: keep open `piqado` questions visible in the UI widget and as advisory context in `before_agent_start`, leaving it up to the agent and user whether to answer, drop, or proceed.

## 0.57.1

### Patch Changes

- Never halt builds over unresolved blockers: automatically file a plain-English `needs-planning` follow-up ticket, keep the active PR green, finish the current ticket as-is, and relay the filed ticket number and blocker explanation to `<repo>-orchestrator`.

## 0.57.0

### Minor Changes

- Migrate extensions, skills, templates, and tests to pure erasable TypeScript (`erasableSyntaxOnly: true`), make all repo checks/LSP/models/subagent rules configurable via `.pi/setup.json` (and `/skill:init`), refactor `extensions/outputty/` into Onion Architecture (`domain/`, `adapters/`, `services/`) with strict CQRS `{ queries, commands }` factories across all extensions, and rewrite `README.md` with full architecture and extension docs.

## 0.56.0

### Minor Changes

- Harden build, plan, and review loops from 73-session audit: resolve `.nvmrc` Node `>=26` and `node_modules/.bin` PATH automatically (`env.mjs`, `unwrap.mjs`, `step-check.mjs`, `review-prep.mjs`, `herdr/session.mjs`), exclude symlinked `node_modules`, inspect committed changes and stamp `HEAD` verification receipts (`verify.mjs`) enforced by `layer.mjs merge`, bundle `todos.md`, `preflight.md`, coding-bar paths, and test layouts in `review-prep.mjs`, add `reviewer-neon` for Neon-high reviews with override/check-masking guards in `builder-runs.ts`, append instant single-file `oxlint` diagnostics in `file-changes.ts`, and normalize `#todo-` IDs in `extensions/outputty/`.

## 0.55.0

### Minor Changes

- Harden build, plan, and review loops from 73-session audit: resolve `.nvmrc` Node `>=26` and `node_modules/.bin` PATH automatically (`env.mjs`, `unwrap.mjs`, `step-check.mjs`, `review-prep.mjs`, `herdr/session.mjs`), exclude symlinked `node_modules`, inspect committed changes and stamp `HEAD` verification receipts (`verify.mjs`) enforced by `layer.mjs merge`, bundle `todos.md`, `preflight.md`, coding-bar paths, and test layouts in `review-prep.mjs`, add `reviewer-neon` for Neon-high reviews with override/check-masking guards in `builder-runs.ts`, append instant single-file `oxlint` diagnostics in `file-changes.ts`, and normalize `#todo-` IDs in `extensions/outputty/`.

## 0.54.0

### Minor Changes

- Unify `piqado` and `session-steering` into `extensions/outputty/` with a single 3-tab widget (`Questions · Todos · Steering`), orange attention flags, immediate TUI question surfacing, open-question execution blocking, 86400s MCP timeout, and clean UUID-free todo tree rendering.

## 0.53.1

### Patch Changes

- Enable depth-2 nested `Agent` delegation (`maxSubagentDepth: 2`, `maxConcurrentNested: 0`) in `skills/init/scripts/check.mjs` so coordinator subagents can fan out nested child agents while `scout`, `reviewer`, and `oracle` stay flat via `allowed_subagents: none`.

## 0.53.0

### Minor Changes

- Prefix `read` output with 1-based line numbers (`<line>: `), suggest `startLine`/`endLine` on `oldText` misses, steer `read`/`edit` in build sessions toward `codemode` and line ranges, default `step-check.mjs` to fast format+lint with opt-in `--typecheck`, split `review-prep.mjs` diffs into `<= 7 KB` `diffs/*.patch` chunks, and route `simple`/`standard` builders to `gemini-4-hydrogen`.

## 0.52.0

### Minor Changes

- Accelerate planning, building, and reviewing loops with cached LSP diagnostics, `startLine`/`endLine` range edits, batched `todo` updates and status aliases, one-call `step-check.mjs` and `review-prep.mjs` scripts, parallelized `tickets.mjs` blocker lookups and `batch` operations, `codemode`-first tiered scouting/reviewing, and milestone local commits before PR publish.

## 0.51.1

### Patch Changes

- Consolidate the `deletions -> simplification -> additions` coding bar into `system/code.md` and wire `plan`, `build`, `prototype`, `research`, `typescript`, `reviewer`, and `oracle` to it while tightening `skills/plan/SKILL.md`.

## 0.51.0

### Minor Changes

- Unify `Steering`, `Questions`, and `Todos` widget headers with `○`/`●` attention indicators and `[▸ show]`/`[▾ hide]` collapse toggles, and add checkbox-based enable/disable toggling, word wrapping, and scrolling to `session-steering`.
- Require builders to verify `git diff <drafted-against>..HEAD` against ticket `Problem` motivation before starting, and require `plan` tickets to capture motivation/draft context in `Problem`.

## 0.50.1

### Patch Changes

- Add `TODO` comment rule for deferred principle breaks in `system/code.md` and `skills/build/SKILL.md`, require reviewers in `agents/reviewer.md` to request removal or a `TODO` with high-level steering, and scan `TODO`s during planning in `skills/plan/SKILL.md`.

## 0.50.0

### Minor Changes

- Separate ticket tracking from per-ticket Herdr build sessions, require verifiable Definitions of Done on every todo item, and run layer-scoped Hydrogen review subagents (merging <200-line layers) plus todo-vs-ticket completeness validation.

## 0.49.1

### Patch Changes

- Register the `todo` tool in `extensions/piqado/index.ts` backed by `PiqadoClient` so sessions have `todo` active without external MCP config.

## 0.49.0

### Minor Changes

- Add collapsible steering widget above editor, clickable todo filter/scroll badges, and green/yellow/gray todo status colors.

## 0.49.0

### Minor Changes

- Add collapsible steering widget above editor, clickable todo filter/scroll badges, and green/yellow/gray todo status colors.

## 0.48.0

### Minor Changes

- Add scrollable todo widget with finished-todo hiding (`Ctrl+Shift+H`, `/todos hide-done`, `/todos scroll`, mouse wheel) and persistent out-of-repo session steering (`extensions/session-steering.ts`, `/steer`, `steer_session` tool, `steer` skill) with footer token counter and automatic post-compaction prompt injection.

## 0.47.1

### Patch Changes

- Capture living, atomic todo steering rules in `build` skill: continuously re-evaluate/amend/wire `blocked_by`, unwrap placeholder discovery tasks (`spike`/`research`/`audit`/`find`) into individual finding steps, keep each todo step scoped to one specific symbol/helper/pattern, and pair complicated intermediary steps with a follow-up cleanup step.

## 0.47.0

### Minor Changes

- Bundle the `piqado` v2 extension (`extensions/piqado/`) and standalone `respond` extension (`extensions/respond.ts`), replacing `@outputty/piqa`, `extensions/todo.ts`, and `xstate` with `piqado`'s MCP 2.0 server (`ask`, `reopen_question`, `write_summary`, `session_attach`, `task_activate`, `todo_manage`, `sync_run`, SEP-2640 skills), scoped `/v2/events` SSE delta patching, live collapsible `aboveEditor` todo tree widget, `/piqado` & `/todos` commands, and automatic agent steering on TUI plan edits; update `plan`, `build`, `research`, `reviewer`, `AGENTS.md`, and `README.md` to use `todo_manage`.

## 0.46.3

### Patch Changes

- Improve build session efficiency: raise default auto-compaction threshold to 750k tokens and skip forced between-ticket compaction below half cap, symlink `node_modules` into unwrapped worktrees, cache `classifyIssue` results, infer open PRs in `layer.mjs merge`, use `./node_modules/.bin/*` directly in subagents, enforce MECE scout fanout with individual todo steps per finding, and commit + push after every todo step.

## 0.46.2

### Patch Changes

- Accelerate `skills/build/scripts/pick.mjs` (~27x faster, 54.4s -> 2.0s on 15 tickets) by fetching `origin/<feature>`, merged PR bodies, issues, and blockers concurrently and running `checkDrift({ skipFetch: true })` in-process only for unblocked open tickets; update `skills/build/SKILL.md` to prefer `lsp` symbol navigation and direct `./node_modules/.bin/tsrs` / `./node_modules/.bin/vitest` invocations over `corepack pnpm` wrapper overhead during iteration and review fixes.

## 0.46.1

### Patch Changes

- Eliminate build-session bottlenecks: bound concurrent LSP post-edit diagnostics to 12 importers with a 4s wall-clock budget, add an in-flight guard and 120s cooldown to auto-compaction to prevent double/triple compaction storms after reviewer bursts, block monolithic `review`/`builder` subagents and `get_subagent_result({ wait: true })` inside build sessions, and cap reviewer report length with batched-edit/narrow-test build guidance.

## 0.46.0

### Minor Changes

- Evolve `init`, `plan`, `build`, `reviewer`, `oracle`, `pick.mjs`, `system/`, and `templates/` from `principles.md` to `prd.md`, `trd.md`, and `glossary.md`.

## 0.45.4

### Patch Changes

- Migrate from `pi-antigravity` to `@estebanforge/pi-antigravity-bridge` (`^1.23.4`, `extensions/index.ts`) across `package.json`, `skills/build/scripts/lib/model-call.mjs`, `README.md`, and tests.

## 0.45.3

### Patch Changes

- Instruct `askModel` in `skills/build/scripts/lib/model-call.mjs` not to call any tools or inspect files so `pi-antigravity` (`agy acp`) classifier calls answer strictly from the prompt and output only the JSON object.

## 0.45.2

### Patch Changes

- Migrate from `pi-antigravity-acp-provider` (`antigravity-acp/...`, `extensions/index.ts`) to `pi-antigravity` (`antigravity/...`, `src/index.ts`) across `package.json`, agents, skills, `model-call.mjs`, `plan-session.mjs`, `init/scripts/check.mjs`, `extensions/context-cap.ts`, `README.md`, and tests.

## 0.45.1

### Patch Changes

- Fix `todo` tool silently disappearing from Antigravity's `pi-bridge` MCP toolset by replacing `Type.Record(Type.String(), Type.Unknown())` (`~kind: "Record"` / `patternProperties`) with `Type.Object({}, { additionalProperties: true })` in `extensions/todo.ts`, and suppress `pi-advisor-flow` upfront-planning guidelines and `ask_advisor` calls inside build sessions in `extensions/builder-runs.ts` + `skills/build/SKILL.md` so builders edit incrementally instead of reading the whole repo up front.

## 0.45.0

### Minor Changes

- Rebuild `extensions/todo.ts` as an XState v5 state-machine application with distinct pages (`OverlayPage`, `TaskListPage`, `TaskDetailPage`) and reusable components under `extensions/todo/`:

  - Add blockable tickets/tasks (`blockedBy` + external `blockedReason`, inherited parent blocking, auto-unblocking on completion) with traffic-light highlighting (active green, next pending/unblocked yellow, blocked/completed gray).
  - Distinguish planned tasks/subtasks (`ticket`, `layer`, `plan`, `ruling`, `research`) from runtime progress steps (`steps[]`, `step`, nested `review`/`fix`) and add separate runtime step collapsing (`Ctrl+Shift+E`, clickable `[▾ steps]` heading toggle, `s` in `/todos`, `includeSteps: false` in `list`, and `collapseSteps` / `collapseStepsKey` in `~/.pi/agent/todo.json`).
  - Set `widgetMode: "off"` in `skills/init/scripts/check.mjs` so only the below-editor FleetView renders during parallel reviews.

## 0.44.0

### Minor Changes

- Fit `antigravity-acp` compaction payloads under the 180 KB server limit in `extensions/context-cap.ts`; allow one-shot `lsp` calls without `file` and route bare `find` / `rg` lookups to the active sibling worktree in `extensions/lsp.ts` and `extensions/symbol-searches.ts`; extract the shared coding bar into `system/code.md` (extended by optional `<repo>/code.md`) with Karpathy principles, repurposing primitives, pattern consistency, justified abstractions, and competing-pattern escalation; rewrite all skills and agents in Karpathy's concise numbered style while trimming `system/rules.md`; consolidate skills from 12 to 9 (`ticket` -> `build`, `audit` -> `review` folder audit mode, `create-review-skill` -> `init` / `/skill:init review`); remove stale Claude machine checks from `skills/init/scripts/check.mjs`; and remove legacy `reconcile.mjs`, `plan` fact/objection scripts, and single-caller script micro-files (`lib/closing.mjs`, `lib/pr-body.mjs`, `lib/ledger.mjs`).

## 0.43.3

### Patch Changes

- Resolve each edited, queried, or searched file's git worktree root in `extensions/lsp.ts` and `extensions/symbol-searches.ts` (with bounded LRU server eviction and an optional `worktree` parameter on `lsp`) so inline builds in `.worktrees/build-loop` receive edit-time TypeScript diagnostics and working LSP lookups inside sibling `.worktrees/ticket-*` worktrees; tighten mid-edit test/check guidance in `skills/ticket/SKILL.md`; and swap `build` and `build-loop` sessions from Hydrogen to `antigravity-acp/gemini-4-neon` (`medium` thinking).

## 0.43.2

### Patch Changes

- Keep specialist `reviewer` subagents read-only with `todo` disallowed so the build session consolidates all surviving post-review findings into one single follow-up `kind: "fix"` todo, render PR links in the todo overlay, `/todos`, and modal as compact clickable `PR #<number>` labels instead of the full URL, and keep tests, typechecks, linters, formatters, and checks synchronous in `bash` instead of `bg_run` (rewriting `bg_run`'s prompt guideline and blocking non-watch test/check commands in `bg_run`).

## 0.43.1

### Patch Changes

- Keep completed subtasks grouped under active parent tasks in the todo overlay and replace `[layer]` with clickable OSC 8 PR URLs (`url` field on `todo` items, `url` output from `layer.mjs publish`, and `PR #<n>` git-origin resolution).

## 0.43.0

### Minor Changes

- Migrate subagents to `@tintinweb/pi-subagents`, build inline with ticket-boundary compaction, add hierarchical live-progress `todo` tracking with outcome/steering modal, add mid-work `respond` live updates for agents and subagents, allow `reviewer` subagents to file `todo` items directly onto the parent tree, and configure Antigravity ACP to disable built-in file tools (`toolActivity: "full"`).

## 0.42.0

### Minor Changes

- Support 3-phase parallel multi-skill PR reviews (`builder -> review -> review` workers loading `.pi/skills/review-*/SKILL.md`) with zero repo-local `.pi/agents/` files: upgrade `agents/review.md` into a dual-mode read-only review agent (`allowedAgents: review`, Neon coordinator + Hydrogen specialist-skill workers), default `PI_SUBAGENT_MAX_DEPTH=3` in `extensions/subagents.ts` and `skills/init/scripts/check.mjs`, and update `skills/create-review-skill` with reusable `references/hunks.mjs` and `references/fanout.js` scripts to scaffold `.pi/skills/review/` and `.pi/skills/review-<axis>/SKILL.md` skills.

## 0.41.1

### Patch Changes

- Update `skills/init/scripts/check.mjs` to keep thinking visible (`hideThinkingBlock: false`) and hide tool activity (`hideToolActivity: true`) in `~/.pi/agent/settings.json`.

## 0.41.0

### Minor Changes

- Add `extensions/tool-activity.ts` for opt-in hidden tool activity mode (`hideToolActivity` in `~/.pi/agent/settings.json`, toggled with `Ctrl+Shift+O` or `/tool-activity`), hiding model-initiated tool calls, results, failures, and tool images in live output and session replay while keeping assistant text visible and revealing preserved activity collapsed.

## 0.40.5

### Patch Changes

- Break Antigravity's 700 KB `CHECKPOINT` read-amnesia loop and fix two builder-level bugs: return a top preview plus compact line-numbered symbol/heading outline on wide `offset=1` reads of large code/markdown files and append a non-blocking session read-budget warning past 350 KB in `extensions/bash-output.ts`; document the ~8.5 KB inline cap and outline behavior in `extensions/file-changes.ts`; skip `PI_SUBAGENT_CHILD=1` and guard stale-`ctx` callbacks in `extensions/context-cap.ts`; filter branch refs, scoped packages, API identifiers, and read-only docs out of `pathsIn` / `pick.mjs` overlap checks; and add incremental editing and lazy reference loading guidance to `agents/builder.md` and `skills/ticket/SKILL.md`.

## 0.40.4

### Patch Changes

- Remove rules and tool blockers enforcing `read`/`write`/`edit` over `bash` or a single `edit` call per file: delete `extensions/one-edit-per-file.ts`, drop bash write refusal and built-in `read`/`write`/`edit` prompt guidelines in `extensions/file-changes.ts`, and remove the corresponding rules from `system/rules.md` and `agents/builder.md`.

## 0.40.3

### Patch Changes

- Speed up builder and review runs: raise `extensions/bash-output.ts` `MAX_BYTES` to `8_500`, drop its premature 200-line cliff, save cut `bash`/`codemode` outputs to disk, and surface failure lines from the cut middle; tighten `skills/ticket/SKILL.md` to run `vitest related` at most once before review (with `--reporter=dot`) and scope post-review tests to review-fix files; add parallel/`codemode`/saved-output rules to `agents/builder.md` and `agents/review.md`.

## 0.40.2

### Patch Changes

- Bump `@outputty/piqa` to `^0.11.0` so piqa question agents run on Neon and round summaries run on Hydrogen instead of Claude.

## 0.40.1

### Patch Changes

- Keep mid-build planning in dedicated Herdr sessions: block reading `skills/plan/SKILL.md` inline after a session starts a builder, add `--base` and main-checkout worktree resolution to `skills/herdr/scripts/session.mjs`, instruct coordinators/rules to launch Herdr planning sessions immediately without pre-investigation, and set `hideThinkingBlock: true` in `init` config checks.

## 0.40.0

### Minor Changes

- Replace all remaining Claude model calls with Gemini (`antigravity-acp/gemini-4-neon` for planner, plan/research sessions, and blocker oracle rulings; `antigravity-acp/gemini-4-hydrogen` for builders, classifiers, objection checks, audit scouts, research subagents, and prototype sessions), add single-call `unwrap.mjs` ticket unwrapping, and cap `bash`/`read`/`bg_wait` outputs inline below Antigravity's truncation cutoff.

## 0.39.0

### Minor Changes

- Switch build coordinator and plan/prototype sessions to Hydrogen, layer reviews to Neon, and blocker oracle rulings to Fable with Neon fallback.

## 0.38.0

- Slim `system/rules.md`, drop the `Other:` contradiction with `@outputty/piqa`, and stop duplicating tool guidelines already registered by `file-changes.ts` and `lsp.ts`.
- Set `inheritGlobalContext: false` on `builder`, `planner`, and `review` subagents so interactive reply formatting (`## Recap`, `**Objection:**`, `## Questions`) stays out of subagent runs, while inlining minimal security, principles, and code rules.
- Drop the redundant `templates/rules/typescript.md` path rule (agents already load the `typescript` skill) and stop loading repo `.claude/rules` from `templates/rules.json`.
- Fix `extensions/file-changes.ts` so `=>`/`>=`/`->` inside `bash` commands are not mistaken for file redirects, and treat absolute `.../tmp/` paths and `.../outputty-builders` as scratch.
- Remove non-standard `argument-hint` frontmatter from `audit`, `prototype`, and `research` skills, and enforce Pi Agent Skills frontmatter validation in `__tests__/pi-package.test.mjs`.

## 0.37.0

- A ticket's Done when names no repo-wide gate such as `pnpm check`; a builder meets a leftover gate line with its typecheck and related tests.
- The second `edit` in a row of the same file is refused once, asking for every remaining change in one call.

## 0.36.0

- One ticket is one builder and one PR: batches are gone. A ticket that shares a file with one already started waits for its merge.

## 0.35.0

- A builder gets its rulings from an oracle it starts, applies them itself, and asks the build session only an oracle's `ASK USER`, which the session puts to the user.
- The build keeps no todo list: GitHub shows each ticket's state, and the session writes only to answer or ask a question.

## 0.34.0

- Builders get only the tools they call (`read`, `bash`, `edit`, `write`, `lsp`, `subagent`, `bg_wait`, `contact_supervisor`), so Neon reads no definition of a tool it never uses.
- A `bash` output over 200 lines is cut to its first 20 and last 40 lines, with a line naming how many went.

## 0.33.0

- Builders run on `antigravity-acp/gemini-4-neon` at medium effort; the review stays on Opus 5.5.

## 0.32.0

- Each repo writes its own review skill with `/skill:create-review-skill`, which asks the user how a review should go first and stores it in `.pi/skills/review/`; the review agent reads it, and a build starts no builder without it. The package's `review` skill is removed.
- Every skill is written in the pstack format: a sentence-case title, a why paragraph, numbered steps that open with a bold sentence, and Outcomes, Edit scope and What to hand back sections.

## 0.31.0

- "Show me tickets" lists the features with a buildable ticket now: `tickets.mjs features` prints each with its buildable, blocked and needs-planning counts, the most buildable first.

## 0.30.0

- A merge only merges: `layer.mjs merge` links a stack, merges it and closes its tickets, with no gate and no lock. The builder runs the typecheck once and the tests related to its changed files before its review, and runs no knip and no full `pnpm check`. `gate-priority.ts` is removed.
- Every ticket carries a `feature:<slug>` label for the feature branch it targets: `tickets.mjs file` requires `--feature`, `tickets.mjs tag` labels an existing ticket, `tickets.mjs list --feature` filters, and a build with no ticket numbers takes its feature's tickets alone. The project board and `board.mjs` are removed.
- `layer.mjs publish` and `merge` refuse a PR body that lacks a part of `.github/PULL_REQUEST_TEMPLATE.md`.

## 0.29.0

### Minor Changes

- `pick.mjs` groups tickets that share files into batches of up to 3; one builder builds a batch in order as one stack, one PR, review and report per ticket, and merges it once, closing every ticket.
- One builder runs at a time unless the build's first message names `builders <k>`.
- A review whose Opus run fails or returns no verdict runs again on `antigravity-acp/gemini-4-neon:high`.

## 0.28.0

### Minor Changes

- At most 3 builders run in a repo at once: a subagent call that starts a fourth is refused, and the build starts the next ticket when a builder returns.
- While a merge gate runs, a subagent's tests, typecheck and build wait for it (`extensions/gate-priority.ts`), keeping their session, label and context.

## 0.27.1

### Patch Changes

- `layer.mjs merge` runs one merge gate at a time across the repo's worktrees, through a lock in the git common directory; several gates at once on one machine slowed each from about 2 minutes to 4-13 and failed tests under load.

## 0.27.0

### Minor Changes

- Every builder merges its own PR through `layer.mjs merge` once its review passes, with no `merge` flag; the build coordinator never merges. It sends READY, keeps the ledger and reconcile, and on `STOP` has running builders leave their PRs open.

## 0.26.0

### Minor Changes

- Under `GO-AHEAD` the build coordinator starts each builder with `merge`. After its review and fixes, the builder runs `layer.mjs merge`, which gates its head, merges and closes the ticket, and returns `VERDICT: MERGED`. The coordinator keeps READY, the ledger and reconcile.

## 0.25.0

### Minor Changes

- The build's blocker review runs on Opus at high effort, and on Fable 5.2 only for a ticket the user labels `fable` by hand, in place of every ticket with a `high` layer.

## 0.24.0

### Minor Changes

- A builder runs its Done when checks and pushes; the repo's pre-push hook checks format and lint on the files the push sends, the TypeScript line after each edit is its typecheck, and `layer.mjs merge` runs the whole gate once. `checks.mjs` and the `gate.mjs` command are gone; the review runs none of these checks.

## 0.23.5

### Patch Changes

- The `builder` agent has no `bg_run`, `bg_run_pi_attested`, `bg_status`, `bg_logs` or `bg_kill`, so it runs its gate in the foreground. A builder that started the gate in the background ended its turn to wait, which ended its run with no PR, review or verdict.

## 0.23.4

### Patch Changes

- The build coordinator restarts a failed, timed-out, gate-failed or blocked builder with a new `subagent` call that keeps its label, model and worktree, never `resume`: a resumed run lost its `#<n>` label and kept the model it first ran on.

## 0.23.3

### Patch Changes

- The `builder` agent runs up to 90 minutes (`timeoutMs: 5400000`), like `planner` and `review`; pi-subagents' 30-minute default stopped builders mid-run, their review included.

## 0.23.2

### Patch Changes

- The `builder` agent has no `ask_advisor`, so pi-advisor-flow no longer tells it to consult the advisor before a plan or before declaring success. A review finding it cannot address goes to the coordinator's ruling through `contact_supervisor`, as before.

## 0.23.1

### Patch Changes

- `lsp` and the edit and search reports use the repo's own TypeScript 7 `tsc`, else the global one (`npm install -g typescript@7`), so a worktree with no node_modules yet is served.
- A `subagent` workflow (`tasks` or `chain`) that starts builders is refused with the call per builder, so each builder keeps its own id and `#<n>` label.

## 0.23.0

### Minor Changes

- A `bash` search for one symbol (`rg`, `grep` or `git grep`, such as `rg -n 'stateFor\(' src`) ends with where the symbol is declared and its signature, from the repo's TypeScript 7 server; a search for text is left as it came back. Builders searched for identifiers 987 times in 131 runs and called `lsp` once.
- `lsp` hovers come back as markdown, so a signature no longer runs into its doc comment.

## 0.22.1

### Patch Changes

- `sed -i` and `perl -i` on files under `tmp/` and other scratch paths run again; an in-place edit is refused only when it names a repo file, and the refusal names that file.

## 0.22.0

### Minor Changes

- After an `edit` or `write` to a TypeScript file, the session's TypeScript 7 server checks that file and the files that import it, and the result ends with the errors the change added, else the ones left, else "no errors". Builders ran the whole typecheck 524 times in 131 runs to learn this; the server answers in milliseconds.
- The language server is sent a file again when it changed on disk, so `lsp` lookups after an edit see the new text.

## 0.21.0

### Minor Changes

- `edit` takes `replaceAll: true` to change every occurrence of `oldText`, and `from`/`to` to replace a block without quoting it; both expand into the exact edits pi's built-in `edit` applies, so its diff and checks stay.
- A `bash` command that writes a file outside `tmp/`, `/tmp`, `$TMPDIR` or `/dev` (a redirect, `tee`, `sed -i`, `perl -i`, or a `python`/`node`/`ruby`/`perl` script that opens a file to write) is refused, with the `edit` call to use instead. Builders made 89% of their file writes through bash in 131 runs.

## 0.20.2

### Patch Changes

- `layer.mjs merge --stack` links the layer chain as a GitHub stack before it merges, so layers opened without `layer.mjs publish` merge too.
- A builder opens every PR with `layer.mjs publish`, with `--stack --layer <k>` whenever its task names a layer; `branches-and-prs.md` no longer names `gh pr create`.

## 0.20.1

### Patch Changes

- `checks.mjs` and the gate tell a new error from the commit the head forked from, not the base's tip, so a fix the base gained later makes no error on an open branch read as new.
- The review runs every Done when check again; only format, lint and typecheck are left to the builder's outputs.
- A builder returns `PASS` after a halted review whose ruling it applied.

## 0.20.0

### Minor Changes

- A builder runs only the tests each edit reaches while editing, and format, lint and typecheck once through `checks.mjs` when the code is done, before its review, and once more after the fixes; the review runs none of them again. The stack rule that put off the typecheck to the last layer is gone.
- On a review `VERDICT: HALT` the builder's next call is `contact_supervisor` with `PRINCIPLES`, and it changes no code before the ruling. The review runs every axis on a HALT, so the builder fixes the rest after the ruling.
- The coordinator claims the ticket and moves it to in progress at unwrap, and passes each layer's title from `classify.mjs` as `layer <k> of <m>: <title>`. The builder reads the ticket with one `gh issue view --json` call and finds `tickets.mjs` in the main checkout, since a worktree on an older base may lack the tracker.
- Removed: the builder's todo per Done when check (9 calls in 131 runs), its milestone `intercom` lines (the builder now excludes `intercom`), `coordinator <id>` in its task, the Haiku merge classifier nobody read, and the baseline run of the Done when checks.

## 0.19.3

### Patch Changes

- `layer.mjs merge --stack --into <feature branch>` stops the walk at the feature branch, which may have its own open PR into main; the walk used to land on main and refuse.
- The builder starts its review with `async: true`, so the review's `lsp` tool loads on the first launch; `review.md` drops the unused `todo` tool.

## 0.19.2

### Patch Changes

- A principles HALT is ruled by the blocker review and fixed in the build, the ruling recorded under the ticket's **Decisions**; the ticket goes back to planning only on `ASK USER` or `REACHES <tickets>`. Auto mode re-aligns a ticket in four steps (load context, rewrite the lines that broke, prove on Base, update the ticket in place) and starts no subagent.

## 0.19.1

### Patch Changes

- Each layer's review reads the earlier layers' review findings and rulings first (`earlier <pr>,<pr>`), reports none of them again, and holds its layer to each ruling.

## 0.19.0

### Minor Changes

- A layer the classifier rates `simple`, below the top of a stack, skips its review; the next layer's review reads every layer since the last review (`review from <branch>`). The top layer, and a ticket of one layer, is always reviewed. In the last build none of the 9 HALTs fell on a `simple` layer. `classify.mjs` appends each rating to `outputty-feed/classify.jsonl` so the next builds can count review verdicts by rating.

## 0.18.1

### Patch Changes

- Restores the rule "Plan the edits, then apply them in one go": with 0.18.0's rewrite, builders at effort low edited through bash (15 and 19 edits, 0 in codemode) where the original line kept them in codemode (11 and 14 edits).
- Corrections to 0.18.0's notes: the last build's builders made no `feed.mjs` calls (the 239 counted text matches across older transcripts), and its replay ran on a snapshot taken before the cleanup commit, with review wording that did not ship.

## 0.18.0

### Minor Changes

- Fixes from `/claude-api prompt-audit` and `harness-audit`: builders keep one todo per Done when check instead of a todo per step, send an intercom line per milestone instead of per todo, and batch edits in codemode without pre-planning every edit; a subagent whose skill fixes its last line ends with no Recap; the planner may start scouts and oracles; stale step numbers and rule labels are fixed.
- Removed: the old ticket shape (Implementation criteria, How to validate, Touches, Edge cases) from every skill and the tracker, which files and reads Done when alone (`hasDoneWhen`); `feed.mjs`, which builders wrote 239 times in one build and nothing read; `cleanup.mjs`; the review's todo list; "copy this checklist into your first reply".
- Measured on the #2154 L3 replay: 17 and 17 of 21 held-out tests at 1.02M weighted each, against 18 and 16 at 1.04M and 1.03M on 0.17.2. Builders stay at effort `low`: `medium` scored 17 and 17 at 1.40M and 1.26M.

## 0.17.3

### Patch Changes

- The merge gate fails a head that exits non-zero with no error line while the base passes; before, such a crash read as a pre-existing failure and merged. The gate reports how many new failures it found.

## 0.17.2

### Patch Changes

- No plan or builder works on the user docs: the builder has no docs layer and no documentation skill and leaves `README.md` and `docs/` as they are, and the plan reads `principles.md` only and files no doc work.

## 0.17.1

### Patch Changes

- Docs are output: a plan's checks run code and read a doc only when the doc is what the ticket delivers, the docs layer re-runs no snippets, and the review reads no doc as the spec and reports none as a finding.

## 0.17.0

### Minor Changes

- Verification after pstack: `layer.mjs merge` runs the repo's whole gate at the PR's head and refuses a new failure (`gate.mjs` runs it in its own worktree, tells new failures from the Base's, and records a pass per commit, which the builder's one gate run in step 6 supplies). The review names the one fact a change is safe because of and proves it with a run, looking where a reference search stops. A ticket's first Done when check runs its Solution's program. A builder holds only for a failure new at its head.

## 0.16.1

### Patch Changes

- Builders keep tests quick: after each edit they run only the tests it reaches (`pnpm check:changed` or `vitest related`), skip the full gate in the baseline, and run it once before the review.

## 0.16.0

### Minor Changes

- Planning and review follow Lauren Tan's pstack in a lighter form. A ticket carries its goal, the user's program, **Done when** checks (the builder's whole bar), **Decisions** and its files. The plan spikes what a run can settle, runs every check on a fresh Base in place of the draft review, and skips the interview for a one- or two-file change. The builder runs the checks first as its baseline. The review keeps only findings a run or a quote proves. The rules add four habits: goal first, settle by running, prove it works, encode repeated corrections. Older tickets still build and file.

## 0.15.1

### Patch Changes

- The rules name the tool for each job: `edit` for every change to a file (never python or `sed -i` through `bash`), `read` for reading one, the edits planned and then applied in one `codemode` script, independent calls in one reply, and `codemode` for a chain of steps.

## 0.15.0

### Minor Changes

- Drops the bundled `context-mode` extension and its skills. Its `ctx_*` tools and output cuts are gone; pi's `codemode` covers running code that keeps large output out of the context.

## 0.14.0

### Minor Changes

- The plan skill's draft review points `tmp/base-check` at the current Base, re-proves the draft's facts with Sonnet-low scouts in parallel (one per question), and gives them to one Opus judge as given. The judge reads code only for a fact it doubts or a question no fact answers.

## 0.13.0

### Minor Changes

- Every session looks a symbol up through its language's server (`lsp` for TypeScript and JavaScript) and keeps `rg` for text; the review, ticket and plan skills name it at the steps that navigate code. `lsp` refuses other languages' files.

## 0.12.0

### Minor Changes

- A ticket the build sends back is planned headless first by a `planner` subagent in the plan skill's auto mode. Only a run that ends `NEEDS USER` opens a plan tab, forked from the run with `session.mjs plan --ticket <n> --fork <session file>`, which asks just the open questions.

## 0.11.4

### Patch Changes

- Depends on `@outputty/piqa` 0.10.0: a section's checks and spikes run in a background subagent the user can see.

## 0.11.3

### Patch Changes

- Depends on `@outputty/piqa` 0.9.0: a question's and a section's agent read every question of the session, with its answer and discussion.

## 0.11.2

### Patch Changes

- A plan session files once every question is answered, with no draft approval, applies the oracle review's corrections itself, and ends a turn only while it awaits an answer or a subagent.

## 0.11.1

### Patch Changes

- `drift.mjs` calls a ticket stale only for a path that existed at its draft commit and is gone, not for a spike branch, an API name or a bare file name. The plan skill decides a choice `principles.md` settles without asking, and shows each question on the user's own program.

## 0.11.0

### Minor Changes

- Building and fixing run on Sonnet 5.5 for every layer, and the code review on Opus 5.5: the review reports each finding with the fix it needs and edits nothing, and the builder fixes them. A high layer no longer switches its builder to Opus, and the review no longer runs on Neon.

## 0.10.0

### Minor Changes

- An `lsp` tool navigates TypeScript code by symbol name through the repo's TypeScript 7 `tsc --lsp`: find, symbols, def, refs, impls, hover, callers and callees. It reports no diagnostics.

## 0.9.2

### Patch Changes

- A build session started with the herdr `build` or `build-loop` case runs on Sonnet 5.5 at low thinking, not medium.

## 0.9.1

### Patch Changes

- A ticket of one layer names no layer: its builder's label, progress lines, verdict, worktree and commits say `#<n>`; `L<k> of <m>` appears only for a stack's layer.

## 0.9.0

### Minor Changes

- A build session runs `/skill:build` without goal mode: it takes the tickets it names, or every buildable one, ends its turn while builders run, and starts each wave as merges unblock it. `@narumitw/pi-goal`, the `--goal` flag of the herdr build cases and the tracker's goal lines are removed.

## 0.8.1

### Patch Changes

- Depends on `@outputty/piqa` ^0.8.0: answers wait for their section, a section's agent on Sonnet does the section's checks and spikes and reports back, question agents run on Sonnet, and `ask` refuses an example with a relative import.

## 0.8.0

### Minor Changes

- 8620533: A build runs one review per PR that investigates and fixes in the same pass: the `review` agent fixes each finding on the PR's branch, pushes, and ends `VERDICT: PASS` or `HALT`. The re-review loop and the master review are gone; a finding the review leaves unfixed for want of a ruling goes to the coordinator as a question.

## 0.7.3

### Patch Changes

- 6f6b5ec: Ships @outputty/piqa 0.6.0: the questions window's summary page lists every discussion round, the newest first, and opens one on a click.

## 0.7.2

### Patch Changes

- 04f6179: Ships @outputty/piqa 0.5.0: the questions window's summary page opens with the reply that closed the session's latest turn.

## 0.7.1

### Patch Changes

- 9379e53: Ships @outputty/piqa 0.4.1: a session that asks no question loads neither the questions window nor its page renderer.

## 0.7.0

### Minor Changes

- 4e21900: The build coordinator receives one verdict line per builder, whose full report goes on the PR, and shows progress through the todo list only; a settled session past `OUTPUTTY_CONTEXT_CAP` (200k) compacts; a stack's layers open as GitHub stacked PRs and merge once with `layer.mjs merge <top PR> --stack`.

## 0.6.0

### Minor Changes

- 6e278c3: A ticket that comes up during a plan or a build is filed `ready` when it is settled: the tracker's new `tickets.mjs file` labels a ticket `ready` when nothing is left under **Assumptions**, `needs-planning` when its open questions are listed there, and refuses a stub with no Implementation criteria or How to validate. The plan skill plans every new ticket its session raises; the build and builders file follow-ups the same way.

## 0.5.0

### Minor Changes

- Planning settles what reviews kept finding. A ticket carries **Edge cases** (each boundary case with its decided outcome), **Touches** (a `path:line` map of helpers to reuse, sibling paths, pinned tests and doc lines) and **Conflicts**, and the plan is verified on the ticket's Base before filing, with **Drafted against** the Base commit. The build session runs `drift.mjs` before starting a builder and sends a stale ticket back. Builders run a self-check (old names, docstrings, comments, PR body, edge-case tests) before each review, a review after a fix reads only the fix commits, and a review without a `VERDICT` line, such as a usage-limit reply, reruns on the backup model.

## 0.4.5

### Patch Changes

- A ticket is one PR, tests and docs included, unless it is labelled `stack` or the classifier estimates more than 1000 changed lines outside tests and docs; a larger change stacks in the fewest layers of about 600 lines. A bug fix or a limited feature is always one PR, and docs are never a layer of their own.

## 0.4.4

### Patch Changes

- The agent that builds a layer is named `builder` (`agents/builder.md`), so the running agents list reads `builder · #1749 L7`; it still follows the `ticket` skill. Its task line drops the unused `builder <name>` field.

## 0.4.3

### Patch Changes

- Takes `@outputty/piqa` 0.4.0 and loads its `questions` skill, which replaces the plan skill's own question guide: every session with piqa now learns how to ask, not only plan sessions.

## 0.4.2

### Patch Changes

- Every question to the user goes through piqa's `ask`: the build session asks a blocker the blocker review could not settle in the questions window, under the ticket's section, instead of in the terminal, and the rules say so for every session.

## 0.4.1

### Patch Changes

- Each ticket agent runs as its own `subagent` call labelled with its ticket and layer, `#<n> L<k>`, and its reviews `#<n> L<k> review`, so the running agents list names the ticket each one builds.
- A session resumed from before pi-subagents was installed gets `subagent` and `subagent_supervisor` again: outputty's extension turns them on before each agent run in a top-level session, and leaves a subagent's tools to its agent file.

## 0.4.0

### Minor Changes

- Builds run on `pi-subagents` and `pi-intercom` in place of `pi-better-subagents`. The package ships `ticket` and `review` agents: each layer's ticket agent starts its own review, fixes the findings until the review passes, runs the master review on the last layer, and alone reports to the build session: a line over `intercom` at each step, and its questions with `contact_supervisor`; review agents report only to it. The build session's todo list holds the tickets alone, `#<n> <title>`: in progress with the ticket agent's latest line, struck through once merged. Init no longer writes `piBetterHarness` settings, since background children load pi's extensions and providers themselves.

- Takes `@outputty/piqa` 0.3.0: agents offer clickable choices, folded exchanges read as one line of what they did, the summary page lists each ticket as an executive summary, and the window's sidebar resizes and collapses. The plan skill's question guide writes the summary as ticket cards.

## 0.3.1

### Patch Changes

- Takes `@outputty/piqa` 0.2.1: sibling follow-ups no longer wait for each other, the session drops a replaced question with `drop_question`, answers on the user's word with `answer_question` and closes the window with `close_questions`, and plain-code examples show as code blocks. The plan skill's question guide drops a replaced question and records answers given in the conversation.

## 0.3.0

### Minor Changes

- Takes `@outputty/piqa` 0.2.0: a click answers, the question's agent answers for you, answers wait for their follow-ups, and sections and an executive summary open as pages. The plan skill's question guide asks in sections that unblock their own work, with a preamble, and keeps the summary with `write_summary`.

## 0.2.3

### Patch Changes

- Release through changesets: a merge to main publishes to npm, tags v<version> and creates the GitHub Release.
