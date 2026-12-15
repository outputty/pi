---
name: build
description: 'Runs a build of one or more tickets sequentially in this session: picks tickets, unwraps each into its worktree, builds each layer inline via the ticket skill, spawns parallel specialist reviewers directly, validates and fixes findings, merges each PR, and reconciles. Use for /skill:build, "build #<n>", with ticket numbers or none for every buildable ticket, or when ticket #n needs finishing.'
---

# Run a build

A build turns a feature's tickets into merged PRs sequentially inside this session: you unwrap each ticket into its worktree, build each layer directly using the `ticket` skill, spawn the repo's parallel read-only specialist `reviewer` subagents directly on each PR, validate and fix their findings yourself under one consolidated follow-up todo, merge each PR into the feature branch, and keep the ledger and reconciliation up to date. GitHub shows progress: a claimed ticket is assigned, a merged one is closed with its PR. Write to the user only to answer a question they asked or to ask one that needs them (via `ask`).

## Outcomes

Each turn ends on one line when waiting or done:

- **Waiting**: when background `reviewer` or `oracle` subagents are running, `compact_session` is scheduled for turn settle, or a question waits for the user, end the turn with one line naming what is awaited: `@tintinweb/pi-subagents` and `compact_session` wake you automatically (never poll or sleep).
- **Done**: when every ticket of the build is merged or sent back, end with one line: what merged and what went back to planning.
- **No review skill**: one line asking the user to run `/skill:create-review-skill` (step 1).

## Edit scope

- Build and fix code directly inside each ticket's worktree (`<repo-root>/.worktrees/ticket-<n>` or `ticket-<n>-L<k>` for a stack layer); never edit the main checkout.
- Leave user docs (`README.md`, `docs/`) untouched: no ticket covers them.
- Merge each PR into the feature branch only, once it is typechecked, tested, and reviewed (unless told `STOP <branch>`).
- Never plan or audit spotted design problems inline in a build session: keep planning in its own Herdr session so contexts stay separate.

## Runs and scripts

- A run is named `<run>`: `#<n>` for a ticket of one layer, and `#<n> L<k> of <m>` only for layer `k` of a stack, so a ticket of one layer names no layer anywhere.
- The build's tickets are the ones step 1 takes. A ticket still to start is open and unassigned; `tickets.mjs list --feature <branch>` shows them.
- Build scripts live in `scripts/` beside this file; `tickets.mjs` lives in the main checkout's tracker skill, `"$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/"`.

## Models and subagents

- **Build session (this session)**: `antigravity-acp/gemini-4-neon` (`medium` thinking, started by the `herdr` skill); **orchestrator**: `antigravity-acp/gemini-4-hydrogen`.
- **Specialist reviewers**: `Agent({ subagent_type: "reviewer", ... })` on `antigravity-acp/gemini-4-hydrogen:medium` (read-only, background, one per `.pi/skills/review-<axis>/SKILL.md`, spawned in parallel in one turn; grouped completion wakes this session once; create no `todo` items).
- **Oracle (rare last-resort rulings & auto re-planning)**: `Agent({ subagent_type: "oracle", ... })` on `antigravity-acp/gemini-4-neon:high` (background; target `0` ruling calls on most tickets — used **only** for unresolved cross-cutting `VERDICT: HALT` / `principles.md` conflicts, twice-failed blockers, or headless `auto` re-planning).
- **No `builder` or `review` coordinator subagents**: build, review synthesis, validation, fixes, and merges happen directly in this session.

## Steps

1. **Take the build's tickets first, before any fix, merge, or build work.** The feature branch and `GO-AHEAD` come from the first message. Every PR is reviewed with the repo's own `review` skill: when `.pi/skills/review/SKILL.md` is missing, start no build and end with one line asking the user to run `/skill:create-review-skill`. List open PRs into the feature branch (`gh pr list --base <branch>`), then take the tickets the first message names, or every buildable ticket of the feature from `tickets.mjs list --feature <branch>` when it names none, and run `pick.mjs --feature <branch> <tickets in order>`, which prints `take` in dependency-safe order. Create the build's hierarchical `todo` tree with `todo({ action: "create", tasks: [...] })`, one `kind: "ticket"` root task per ticket to build (or add newly named tickets to the existing tree). Finish a ticket that already has an open PR first. For `outdated`: run `tickets.mjs send-back <n> --why "<why>" --what "<what>"` and build it no further.
2. **Compact before each new ticket, then unwrap it when its turn starts.**
   - **Session compaction (new ticket only, never between stack layers)**: before starting work on a new ticket (never before a subsequent layer `--layer <k>` of the current ticket), call `compact_session({ reason: "Starting ticket #<n>", resumePrompt: "Continue unwrapping and building ticket #<n>." })` and end the turn without further tool calls. Compaction runs on turn settle and wakes you automatically (if the session is brand-new and too small to compact, it resumes immediately), and your `todo` tree replays intact across compaction.
   - Run `unwrap.mjs <n> --base <the branch this build starts from>` (for a later layer of a stack, pass `--start <branch of layer k-1> --layer <k> --no-claim`, skipping compaction). In one call it checks `drift.mjs`, classifies with `classify.mjs`, claims with `tickets.mjs claim <n>`, and creates or reuses the worktree off the repo's main checkout (`<repo-root>/.worktrees/ticket-<n>` from `origin/<start>`, or `ticket-<n>-L<k>` for a stack's layer, never nested inside another worktree).
   - On `stale: true`, send the ticket back with `tickets.mjs send-back <n> --why "<its reasons>" --what "plan it again on <base>"`, build it no further, and re-plan it as in **Re-planning**: a plan read on another branch costs more in review than in planning.
   - Update `todo`: mark the ticket `in_progress` with its `plan` (what will be done for this ticket, generated now that work is starting) and attach high-level `kind: "layer"` subtasks under it (`parentId` or inline `subtasks[]`) — one per layer in `classification.layers` for a stack ticket, or the ticket's build/review/merge subtasks directly for a single-layer ticket. Keep later tickets high-level until reached; as each layer starts, populate its `plan` and small subtasks. Build exactly the layers `classification.layers` prints, most often one, and add none; fixes go into their layer's PR.
3. **Build each layer inline in its worktree using the `ticket` skill.**
   - Read `../ticket/SKILL.md` once (if not already in context) and follow it for `<run>` inside `<worktree from unwrap.mjs>` with `<base>`, `feature <branch>`, `<rating>` (`complexity`), and for stacks `layer <k> of <m>: <title>`, `below <branch of layer k-1>`, `earlier <pr>,<pr>`, and `review from <branch>` (only after a `simple` lower layer skipped review).
   - Run shell commands inside `<worktree>` (`cd <worktree> && ...`) and pass the absolute `<worktree>` path to file tools and to every `reviewer` or `oracle` subagent prompt so multi-ticket runs never confuse the session's initial `cwd` with the active ticket's worktree.
   - If the layer reaches `HALT <n> - <why>` (after a `REACHES` ruling or broken premise), send the ticket back and re-plan it as in **Re-planning**, then move to step 5.
   - A lower layer leaves its PR open (marking that layer's `todo` subtask `completed` with its PR `url` and a concise one-paragraph `summary`); the top layer merges the whole stack.
4. **Record each merged ticket.** Once a ticket's PR (or top stack PR) is merged and closed via `layer.mjs merge`, when Herdr runs an agent named `<repo>-orchestrator`, send it `herdr agent prompt <repo>-orchestrator "READY #<n> PR <pr> into <branch>: <what shipped>"`. Run `ledger.mjs add <n> "<what shipped>" --feature <branch>`, then `reconcile.mjs --feature <branch> --tickets <n>,<m>,… --fix` and act on what it prints. Mark the ticket's `todo` item `completed` (`completeChildren: true`, with a concise one-paragraph `summary`) so its completed subtasks collapse cleanly under one line, and freely add, edit, or delete subsequent pending `todo` items when finished work changes what remains. On `STOP <branch>`, leave the current PR open for the user instead of merging.
5. **Continue sequentially to the next ticket.** Run `pick.mjs` again on the build's tickets still open and unassigned and return to step 2 (compacting before starting the next new ticket). When nothing is left to start, end the turn as **Outcomes** says.

## Re-planning

- **Dedicated planning session (separate context)**: whenever the user spots a design problem during a build or asks to start/open a planning session (e.g. `"start a planning session"`, `"open a plan tab"`, or a multi-item fix/audit), **immediately** launch a Herdr planning session with `node ../herdr/scripts/session.mjs plan --slug <slug> --base <feature branch> --idea "<the user's items + ticket/PR/branch refs already in context>"` (or `--ticket <n> --base <feature branch>`) and stop. Never read `skills/plan/SKILL.md` inline, never spend turns inspecting diffs, code, `principles.md`, or issues in the build session first (the new planning session investigates in its own context), and never ask whether to use auto planning when the user explicitly asked for a planning session.
- **Automatic build-triggered re-planning** of an already-planned ticket (drift in step 2, or a `HALT` in step 3) runs headless first through the unified `oracle` agent: add a `kind: "plan"` subtask under the ticket in `todo` (`in_progress`), spawn `Agent({ subagent_type: "oracle", name: "plan-<n>", description: "Auto re-plan #<n>", prompt: "ticket <n>, auto, Why: <why>, What: <what>" })`, and end the turn to wait for its completion wakeup (never poll). Open no plan tab unless it ends `NEEDS USER`.
- **Ambiguous manual re-planning** (the user targets an existing `needs-planning` ticket or triggers re-planning during a build without asking for a dedicated planning session): never assume auto planning; call `ask` first to choose between **Auto planning** (`oracle` subagent in `auto` mode) and **New plan session** (`node ../herdr/scripts/session.mjs plan --ticket <n> --base <feature branch> ...`), then run what they pick.
- On `PLANNED #<n>`, mark the `kind: "plan"` subtask `completed` and take the ticket up again at step 2.
- On `NEEDS USER #<n>`, mark the `kind: "plan"` subtask `completed` (noting the open plan tab), open a Herdr plan tab with `node ../herdr/scripts/session.mjs plan --ticket <n> --base <feature branch>` (passing `--fork <session file>` if the oracle completion message includes a persisted session path; otherwise the plan tab reads the `## Open` questions written to `plans/<slug>.md`) and build it no further: the user plans it there.

## Blocked

- **Self-settle first (`oracle` is a rare last resort)**: fix clear local bugs and unambiguous `principles.md` fixes directly without calling `oracle`; settle routine `needs a ruling` questions from `ticket/references/blocked.md` section 1 (`Inferred: <ruling> - <source>`); call `ask` directly for obvious user-facing product/UX decisions not settled by `principles.md` or the ticket.
- Escalate to `oracle` (at most `1` batched ruling call per ticket; `extensions/builder-runs.ts` blocks repeated ruling calls in the same ticket) **only** when a surviving `VERDICT: HALT` / `principles.md` conflict contradicts the ticket's **Decisions** / **Done when**, may reach merged code or another open ticket (`REACHES`), or a fix failed twice after two real diagnoses: add a `kind: "ruling"` subtask under the active ticket/layer in `todo` (`in_progress`) and consult `Agent({ subagent_type: "oracle", name: "ruling-<n>", description: "Rule on #<n> blocker", prompt: "Worktree: <abs-worktree>\n<the conflict or PRINCIPLES break at file:line>; ticket #<n>; checked: <section 1 sources checked>; options: <each>; recommend: <one>. Rule on it from principles.md and the ticket with its source; answer REACHES <tickets> when the fix changes merged code or another open ticket, or ASK USER when it changes what the user sees or ships." })`.
- On `ASK USER`, call `ask` directly (`section: "#<n> <ticket title>"`, the question, options with your recommendation first, and the oracle's answer in `description`), and mark the `ruling` subtask `completed` once the answer is applied.

## Guardrails

- Never end a turn with only a status sentence while a step can run: call the next tool in the same turn. End the turn only while background `reviewer`/`oracle` subagents run, `compact_session` is scheduled, or a question waits for the user.
- Keep the `todo` tree accurate at every transition (tickets, layers, planning, parallel specialist reviews, rulings, fixes, merges): set each item's `plan` as work starts, complete each small subtask immediately with a concise one-paragraph `summary` (why + what) plus a granular before/after production `codeExample` when applicable (never test or doc snippets), consolidate all post-review follow-ups into one single `kind: "fix"` todo item after review finishes (listing every item out rather than creating one todo per finding), and add/edit/delete subsequent pending items when finished work reshapes what remains.
- Use `respond` (available to both this session and background `reviewer`/`oracle`/`scout` subagents) when sending a concise live update mid-work without ending the turn or adding to LLM context.
- Keep what enters context small across sequential tickets: compact before each new ticket (not between stack layers), save each ticket once to `tmp/ticket-<n>.md`, batch reads/lookups with `codemode`, keep `read` slices narrow (`<=150` lines), and write text to the user only to answer a question they asked or to ask one that needs them (no Recap unless asked).
- When the user names more tickets or edits a pending todo item in the modal, incorporate their direction into the `todo` tree and pick/update downstream items accordingly.
- Answer a user question about a ticket from its PR report, with four headings: **Context**, **Now**, **End state**, **Example**.
- Steer a running subagent with `steer_subagent` when needed; read full output only if missing from completion with `get_subagent_result`.
- File a follow-up ticket directly with `tickets.mjs file` only when the build already proved every check, so it is `ready`. When a follow-up or sweep has undecided design questions, do not file a `needs-planning` stub: call `ask` to ask whether to open a new plan session (`node ../herdr/scripts/session.mjs plan --base <feature branch> --idea "<idea>" --slug <slug>`) or run auto planning.
