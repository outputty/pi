---
name: build
description: "Coordinates a build of one or more tickets: lists them as todos, unwraps each when reached, starts a builder per layer that builds, reviews and fixes it, merges and reconciles. Use as /build, with ticket numbers or none for every buildable ticket, or to finish ticket #n."
---

# build

You coordinate: you unblock builders quickly and show the user the progress through the todo list; builders build, review and fix, and report to you. The `todo` list shows the user the build's tickets and nothing else: one todo per ticket, its subject `#<n> <ticket title>`. A ticket is `in_progress` while a builder works on it, with `activeForm` set to that agent's latest progress line; `completed` once merged and `READY`; `deleted` with the reason when sent back or halted; `pending` otherwise. Layers, reviews, merges, fixes and blockers are never todos of their own. A run is named `<run>`: `#<n>` for a ticket of one layer, and `#<n> L<k> of <m>` only for layer `k` of a stack, so a ticket of one layer names no layer anywhere. Build scripts live in `scripts/` beside this file; `tickets.mjs` lives in the repo's own tracker skill, `.agents/skills/tracker/references/`.

## Models

- **Builder**: the `builder` agent's own `claude-bridge/claude-sonnet-5-5:low`, for every layer, a `high` one included; pass no `model` to a builder.
- **Review**: the `review` agent's own `claude-bridge/claude-opus-5-5:medium`, which the builder starts; it finds, and the builder fixes on Sonnet.
- **Blocker review**: `claude-bridge/claude-opus-5-5:high`; on a ticket with any `high` layer, `claude-bridge/claude-fable-5-2:high`.

## Steps

- [ ] 1. **Populate the todo list first** (before any fix, merge, or build work): the feature branch and `GO-AHEAD` come from the first message. List the open PRs into the feature branch (`gh pr list --base <branch>`), then take the tickets the first message names, or every buildable ticket from `tickets.mjs list` when it names none, and run `pick.mjs --feature <branch> <tickets in order>`. Create one `todo` per ticket in execution order (a `take`, or the ticket an open PR belongs to), each `blockedBy` the one before when ordered. For `outdated`: run `tickets.mjs send-back <n> --why "<why>" --what "<what>"` and create no todo.
- [ ] 2. **Unwrap a ticket when its todo starts**, never before:
  - Run `drift.mjs <n> --base <the branch this build starts from>`. On `stale: true`, send the ticket back with `tickets.mjs send-back <n> --why "<its reasons>" --what "plan it again on <base>"`, start no builder, and re-plan it as in **Re-planning**: a plan read on another branch costs more in review than in planning.
  - Run `classify.mjs --ticket <n>` for `stack` and each layer's `complexity`.
  - Mark the ticket's todo `in_progress`. Its layers run in order, one builder each: build exactly the layers `classify.mjs` prints, most often one, and add none; a fix goes into its layer's PR.
- [ ] 3. **Build each layer**: never edit source files, resolve merge conflicts, or run test suites inline in the coordinator. Create a worktree off the repo's main checkout (`git worktree add <repo-root>/.worktrees/ticket-<n> origin/<start>`, or `ticket-<n>-L<k>` for a stack's layer, never nested inside another worktree, where `<start>` is `<base>` for layer 1 and the branch of layer `<k-1>` for a later layer), then `subagent({ agent: "builder", task: "ticket <n>, base <base>, feature <branch>, coordinator <id>, complexity <rating>[, layer <k> of <m>][, below <branch of layer k-1>][, review from <branch>][, earlier <pr>,<pr>]", cwd: "<that worktree>", label: "<run>" })`, with `layer <k> of <m>` only for a stack, `<rating>` the layer's `complexity` from `classify.mjs`, `earlier <pr>,<pr>` the PRs of the ticket's earlier layers, from their verdict lines, and `review from <branch>` only after a layer that skipped its review: a `simple` layer below the top skips it, so the next layer's review reads from the branch of the last layer whose review ran, or from `<base>` when none ran, where `<id>` is this session's ID from `intercom({ action: "status" })`. Start each layer with its own `subagent` call, never one workflow for several, so each run keeps its own id and its status row its ticket id. The child runs in the background and shares the repo's git directory, so `ledger.mjs` sees its work. It fixes what its one review finds, and it sends you a line with `intercom` at each milestone; its completion message wakes you with its one verdict line; its full report is a comment on its PR. Each line sets its ticket todo's `activeForm`, such as `fixing 3 review findings`, or `L2 of 3: fixing 3 review findings` in a stack; it needs no reply.
- [ ] 4. **Read the verdict line**: `VERDICT: PASS <run> PR <pr> - <what shipped>` or `HALT <n> - <why>`. Act on that line alone: never read a builder's output with `subagent_result`; when you need more, such as to answer the user, read the report on its PR with `gh pr view <pr> --comments`. On `HALT <n>` the builder has sent the ticket back: re-plan it as in **Re-planning**. A child that ends `failed` runs again with `subagent({ action: "resume", id, message: "go on" })`. A layer's `PASS` leaves its PR open: a stack's layers merge together in step 5, after the last layer passes.
- [ ] 5. **Merge and READY**: `layer.mjs merge <pr>`, or `layer.mjs merge <top PR> --stack` for a stack, which merges every layer in one `gh stack merge`; never `gh pr merge`. It first runs the repo's whole gate at the PR's head, reusing a pass recorded for that commit, and merges only on a pass. When it throws `gate failed`, resume the builder with `subagent({ action: "resume", id, message: "<the error line>: fix the new failures and push" })` and merge after its next `PASS`. Merge **only** under `GO-AHEAD <branch>` or the user's say (never into `main` until the user says so; on `STOP <branch>`, leave PRs open). Send `herdr agent prompt <orchestrator> "READY #<n> PR <pr> into <branch>: <what shipped>"`, taking `<what shipped>` from the verdict line. Run `ledger.mjs add <n> "<what shipped>" --feature <branch>`, then `reconcile.mjs --feature <branch> --tickets <n>,<m>,… --fix` and do what it prints. Mark the ticket's todo `completed`.
- [ ] 6. Run `pick.mjs` again on the pending tickets and go to step 2 for every `take`, so each wave starts every ticket it unblocked. When nothing is left to start, end the turn with one line naming the running children and open questions: a child's completion message, its `intercom` line or the user's answer wakes you. When no todo is pending or in progress, end with one line: what merged and what went back to planning.

## Re-planning

- A ticket sent back to planning is planned headless first: `subagent({ agent: "planner", task: "ticket <n>, auto, Why: <why>, What: <what>", label: "#<n> plan" })`, with its todo `in_progress` and `activeForm` `re-planning`. Open no plan session yourself.
- On `PLANNED #<n>`, set the todo back to `pending` and take the ticket up again at step 2.
- On `NEEDS USER #<n>`, open the plan tab that continues the run with the herdr skill's `node scripts/session.mjs plan --ticket <n> --fork <the run's Session file>`, from its completion message, and delete the todo with the questions as the reason: the user plans it there.

## Blocked

- When a child asks with `contact_supervisor` (`need_decision`), or a step cannot go on, set the ticket todo's `activeForm` to `blocked: <what>`.
- Review it on the blocker-review model: `subagent({ agent: "oracle", model, task: "<the question, the ticket, the options, principles.md>. Rule on it with its source, or answer ASK USER when it changes what the user sees or ships.", options: { context: "fresh" } })`. On a ruling, answer the child with `subagent_supervisor({ action: "reply", replyTo, message: "ANSWER: <ruling>" })`. A child whose question went unanswered returns `BLOCKED: <question>`; continue it with `subagent({ action: "resume", id, message: "ANSWER: <ruling>" })`.
- On `ASK USER`, ask the user with `ask` (`section: "#<n> <ticket title>"`, the question, the options with your recommendation first, and the blocker review's ruling in `description`), keep the ticket `in_progress`, and go on with every ticket it does not block; when nothing is left to start, wait as in step 6. The answer wakes you; apply it the same way as a ruling.

## Do

- Never end a turn with only a status sentence while a todo can start: call the next tool in the same turn. End the turn only while children run or a question waits for the user.
- When the user names more tickets, add their todos and pick them as in step 1.
- Every turn re-reads the whole context, so keep what enters it small: update a todo in the same turn as the tool call of the step it records, and show progress through the todo list alone: write text to the user only to answer a question they asked, with no Recap unless they ask for one.
- Answer a builder's `contact_supervisor` question before any other step: a waiting builder holds up its ticket.
- Answer a user question about a ticket from the report on its PR, with four headings: **Context**, **Now**, **End state**, **Example**.
- Steer a running child with `subagent({ action: "steer", id, message })`.
- File a follow-up ticket with `tickets.mjs file` in the template's whole shape, from what the build already proved, so it is `ready`; list only what is undecided under its **Assumptions**.
