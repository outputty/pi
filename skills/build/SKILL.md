---
name: build
description: 'Coordinates a build of one or more tickets: picks them, unwraps each when reached, starts a builder per layer that builds, reviews, fixes and merges it, and reconciles. Use for /skill:build, "build #<n>", with ticket numbers or none for every buildable ticket, or when ticket #n needs finishing.'
---

# Coordinate a build

A build turns a feature's tickets into merged PRs. You coordinate: you start builders and keep them unblocked; builders build, review, fix and merge, and report to you. GitHub shows the progress: a claimed ticket is assigned, a merged one is closed with its PR. Write to the user only to ask a question that needs them.

## Outcomes

Each turn ends on one line:

- **Waiting**: when nothing is left to start, end the turn with one line naming the running children and open questions: a child's completion message, its question or the user's answer wakes you.
- **Done**: when every ticket of the build is merged or sent back, end with one line: what merged and what went back to planning.
- **No review skill**: one line asking the user to run `/skill:create-review-skill` (step 1).

## Edit scope

Never edit source files, resolve merge conflicts, run test suites, or plan/audit spotted design problems inline in the coordinator, and you never merge a PR: each builder merges its own, into the feature branch only, once it is typechecked, tested and reviewed. Keep planning in its own Herdr session so contexts stay separate.

## Runs and scripts

- A run is named `<run>`: `#<n>` for a ticket of one layer, and `#<n> L<k> of <m>` only for layer `k` of a stack, so a ticket of one layer names no layer anywhere.
- The build's tickets are the ones step 1 takes. A ticket still to start is open and unassigned; `tickets.mjs list --feature <branch>` shows them.
- Build scripts live in `scripts/` beside this file; `tickets.mjs` lives in the main checkout's tracker skill, `"$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/"`.

## Models

- **Build session & orchestrator**: `antigravity-acp/gemini-4-hydrogen` (`low` thinking for build sessions, started by the herdr skill).
- **Builder**: the `builder` agent's own `antigravity-acp/gemini-4-hydrogen:medium`, for every layer, a `high` one included; pass no `model` to a builder.
- **Review**: the `review` agent's own `antigravity-acp/gemini-4-neon:medium`, which the builder starts; it coordinates parallel read-only `review` workers (`antigravity-acp/gemini-4-hydrogen:medium`) loading the repo's `.pi/skills/review-*` specialist skills, validates their findings, and the builder fixes.
- **Blocker review**, the oracle a builder starts for a ruling and yours for a step that cannot go on: `antigravity-acp/gemini-4-neon:high`.

## Steps

1. **Take the build's tickets first, before any fix, merge or build work.** The feature branch and `GO-AHEAD` come from the first message. Every PR is reviewed with the repo's own `review` skill: when `.pi/skills/review/SKILL.md` is missing, start no builder and end with one line asking the user to run `/skill:create-review-skill`. List the open PRs into the feature branch (`gh pr list --base <branch>`), then take the tickets the first message names, or every buildable ticket of the feature from `tickets.mjs list --feature <branch>` when it names none, and run `pick.mjs --feature <branch> <tickets in order>`, which prints `take`: each taken ticket is one builder and one PR, and a ticket that shares a file with one started before it waits for its merge. Record how many builders run at once: `printf <k> > "$(git rev-parse --path-format=absolute --git-common-dir)/outputty-builders"`, with `<k>` 1 unless the first message names `builders <k>`. A ticket an open PR belongs to is finished first. For `outdated`: run `tickets.mjs send-back <n> --why "<why>" --what "<what>"` and build it no further.
2. **Unwrap a ticket when it starts, never before.**
   - Run `unwrap.mjs <n> --base <the branch this build starts from>` (for a later layer of a stack, pass `--start <branch of layer k-1> --layer <k> --no-claim`). In one call it checks `drift.mjs`, classifies with `classify.mjs`, claims with `tickets.mjs claim <n>`, and creates or reuses the worktree off the repo's main checkout (`<repo-root>/.worktrees/ticket-<n>` from `origin/<start>`, or `ticket-<n>-L<k>` for a stack's layer, never nested inside another worktree).
   - On `stale: true`, send the ticket back with `tickets.mjs send-back <n> --why "<its reasons>" --what "plan it again on <base>"`, start no builder, and re-plan it as in **Re-planning**: a plan read on another branch costs more in review than in planning.
   - Its layers run in order, one builder each: build exactly the layers `classification.layers` prints, most often one, and add none; a fix goes into its layer's PR.
3. **Build each ticket with its own builder.**
   - Start `subagent({ agent: "builder", task: "ticket <n>, base <base>, feature <branch>, complexity <rating>[, layer <k> of <m>: <title>][, below <branch of layer k-1>][, review from <branch>][, earlier <pr>,<pr>]", cwd: "<worktree from unwrap.mjs>", label: "<run>" })`.
   - In that task, `layer <k> of <m>: <title>` is only for a stack, `<rating>` and `<title>` the layer's `complexity` and `title` from `classify.mjs`, `earlier <pr>,<pr>` the PRs of the ticket's earlier layers, from their verdict lines, and `review from <branch>` only after a layer that skipped its review: a `simple` layer below the top skips it, so the next layer's review reads from the branch of the last layer whose review ran, or from `<base>` when none ran.
   - Start each layer with its own `subagent` call, never one workflow for several, so each run keeps its own id and its status row its ticket id.
   - The child runs in the background and shares the repo's git directory, so `ledger.mjs` sees its work. It fixes what its one review finds; its completion message wakes you with its one verdict line; its full report is a comment on its PR.
4. **Read the verdict line and act on it alone.** It is `VERDICT: MERGED <run> PR <pr> - <what shipped>` `VERDICT: PASS <run> PR <pr> - <what shipped>` or `HALT <n> - <why>`.
   - On `MERGED` the builder merged its PR and closed its ticket: go to step 5.
   - Act on that line alone: never read a builder's output with `subagent_result`; when you need more, such as to answer the user, read the report on its PR with `gh pr view <pr> --comments`.
   - On `HALT <n>` the builder has sent the ticket back, after a `REACHES` ruling or a broken premise: re-plan it as in **Re-planning**.
   - A child that ends `failed` or timed out is restarted: a new `subagent` call with its agent, model, label and worktree, and its task plus `, continue: your worktree and branch hold earlier partial work; read git status, the diff and any open PR, then finish`. Never `resume` a builder: a resumed run loses its label and keeps the model it first ran on.
   - A lower layer's `PASS` leaves its PR open: the top layer's builder merges the whole stack.
5. **Record each ticket the `MERGED` line names.** When herdr runs an agent named `<repo>-orchestrator`, send it `herdr agent prompt <repo>-orchestrator "READY #<n> PR <pr> into <branch>: <what shipped>"`, taking `<what shipped>` from the `MERGED` line. Run `ledger.mjs add <n> "<what shipped>" --feature <branch>`, then `reconcile.mjs --feature <branch> --tickets <n>,<m>,… --fix` and do what it prints. On `STOP <branch>`, steer each running builder to leave its PR open and return `PASS`; such a PR waits for the user.
6. **Start the next ticket when a builder returns its verdict.** Run `pick.mjs` again on the build's tickets still open and unassigned and go to step 2 for every `take`, one builder per ticket, at most the number recorded in step 1 at once: a further builder is refused. When nothing is left to start, end the turn as **Outcomes** says.

## Re-planning

- **Dedicated planning session (separate context)**: whenever the user spots a design problem during a build or asks to start/open a planning session (e.g. `"start a planning session"`, `"open a plan tab"`, or a multi-item fix/audit), **immediately** launch a Herdr planning session with `node ../herdr/scripts/session.mjs plan --slug <slug> --base <feature branch> --idea "<the user's items + ticket/PR/branch refs already in context>"` (or `--ticket <n> --base <feature branch>`) and stop. Never read `skills/plan/SKILL.md` inline, never spend turns inspecting diffs, code, `principles.md`, or issues in the build session first (the new planning session investigates in its own context), and never ask whether to use auto planning when the user explicitly asked for a planning session.
- **Automatic build-triggered re-planning** of an already-planned ticket (drift in step 2, or a builder `HALT` in step 4) runs headless first: `subagent({ agent: "planner", task: "ticket <n>, auto, Why: <why>, What: <what>", label: "#<n> plan" })`. Open no plan session yourself for automatic re-planning unless it ends `NEEDS USER`.
- **Ambiguous manual re-planning** (the user targets an existing `needs-planning` ticket or triggers re-planning during a build without asking for a dedicated planning session): never assume auto planning; call `ask` first to choose between **Auto planning** (`planner` subagent) and **New plan session** (`node ../herdr/scripts/session.mjs plan --ticket <n> --base <feature branch> ...`), then run what they pick.
- On `PLANNED #<n>`, take the ticket up again at step 2.
- On `NEEDS USER #<n>`, open the plan tab that continues the run with the herdr skill's `node ../herdr/scripts/session.mjs plan --ticket <n> --base <feature branch> --fork <the run's Session file>`, from its completion message, and build it no further: the user plans it there.

## Blocked

- A builder rules on its own questions with an oracle it starts, and asks you only an oracle's `ASK USER`, with `contact_supervisor` (`need_decision`). Ask the user with `ask` (`section: "#<n> <ticket title>"`, the question, the options with the builder's recommendation first, and the oracle's answer in `description`), go on with every ticket it does not block, and answer the builder with `subagent_supervisor({ action: "reply", replyTo, message: "ANSWER: <the user's answer>" })`. A builder whose question went unanswered returns `BLOCKED: <question>`; restart it as in step 4 with `continue: ANSWER: <answer>`.
- When a step of your own cannot go on, rule on it on the blocker-review model: `subagent({ agent: "oracle", model: "antigravity-acp/gemini-4-neon:high", task: "<the question, the ticket, the options, principles.md>. Rule on it with its source, or answer ASK USER when it changes what the user sees or ships.", options: { context: "fresh" } })`. If it fails or returns no ruling, run it again once. On `ASK USER`, ask the user with `ask` as above.

## Guardrails

- Answer a builder's `contact_supervisor` question before any other step: a waiting builder holds up its ticket.
- Never end a turn with only a status sentence while a ticket can start: call the next tool in the same turn. End the turn only while children run or a question waits for the user.
- Every turn re-reads the whole context, so keep what enters it small: write text to the user only to answer a question they asked or to ask one that needs them, with no Recap unless they ask for one.
- When the user names more tickets, add them to the build and pick them as in step 1.
- Answer a user question about a ticket from the report on its PR, with four headings: **Context**, **Now**, **End state**, **Example**.
- Steer a running child with `subagent({ action: "steer", id, message })`.
- File a follow-up ticket directly with `tickets.mjs file` only when the build already proved every check, so it is `ready`. When a follow-up or sweep has undecided design questions, do not file a `needs-planning` stub: call `ask` to ask whether to open a new plan session (`node ../herdr/scripts/session.mjs plan --base <feature branch> --idea "<idea>" --slug <slug>`) to plan it outright into `ready` ticket(s) or run auto planning.
