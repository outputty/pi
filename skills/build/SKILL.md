---
name: build
description: "Coordinates a build of one or more tickets: lists them as todos, unwraps each when reached, starts a builder per layer that builds, reviews and fixes it, merges and reconciles. Use as /build, to build or finish ticket #n, or under a /goal."
---

# build

You coordinate; builders build, review and fix, and report to you. The `todo` list shows the user the build's tickets and nothing else: one todo per ticket, its subject `#<n> <ticket title>`. A ticket is `in_progress` while a builder works on it, with `activeForm` set to that agent's latest progress line; `completed` once merged and `READY`; `deleted` with the reason when sent back or halted; `pending` otherwise. Layers, reviews, merges, fixes and blockers are never todos of their own. Build scripts live in `scripts/` beside this file; `tickets.mjs` lives in the repo's own tracker skill, `.agents/skills/tracker/references/`.

## Models

- **Builder**: the `builder` agent's own `claude-bridge/claude-sonnet-5-5:low`; a `high` layer `claude-bridge/claude-opus-5-5:low`.
- **Layer review**: the `review` agent's own `antigravity-acp/gemini-4-neon:medium`, which the builder starts.
- **Master review** and **blocker review**: `claude-bridge/claude-opus-5-5:high`; on a ticket with any `high` layer, `claude-bridge/claude-fable-5-2:high`.

## Steps

- [ ] 1. **Populate the todo list first** (before any fix, merge, or build work): list any existing open PRs/fixes named by the goal, then run `tickets.mjs list` (or take the goal's tickets) and `pick.mjs --feature <branch> <tickets in order>`. Create one `todo` per ticket in execution order (a `take`, or the ticket an open PR named by the goal belongs to), each `blockedBy` the one before when ordered. For `outdated`: run `tickets.mjs send-back <n> --why "<why>" --what "<what>"` and create no todo.
- [ ] 2. **Unwrap a ticket when its todo starts**, never before:
  - Run `drift.mjs <n> --base <the branch this build starts from>`. On `stale: true`, send the ticket back with `tickets.mjs send-back <n> --why "<its reasons>" --what "plan it again on <base>"`, delete its todo with the reason and start no builder: a plan read on another branch costs more in review than in planning.
  - Run `classify.mjs --ticket <n>` for `stack` and each layer's `complexity`.
  - Mark the ticket's todo `in_progress`. Its layers run in order, one builder each: build exactly the layers `classify.mjs` prints, most often one, and add none; a fix goes into its layer's PR.
- [ ] 3. **Build each layer**: never edit source files, resolve merge conflicts, or run test suites inline in the coordinator. Create a worktree off the repo's main checkout (`git worktree add <repo-root>/.worktrees/ticket-<n>-L<k> origin/<base>`, never nested inside another worktree), then `subagent({ agent: "builder", task: "ticket <n>, base <base>, feature <branch>, coordinator <id>[, layer <k> of <m>][, master <model>]", cwd: "<that worktree>", label: "#<n> L<k>" })`, where `<id>` is this session's ID from `intercom({ action: "status" })`, adding `model` for a `high` layer. Start each layer with its own `subagent` call, never one workflow for several, so each run keeps its own id and its status row its ticket id. Give `master <master-review model>` to the ticket's last layer alone. The child runs in the background and shares the repo's git directory, so `feed.mjs` and `ledger.mjs` see its work. It reviews its own PR, fixes the findings and reviews again until the review passes, runs the master review on the last layer, and sends you a line with `intercom` at each step; its completion message wakes you with its report. Each line sets its ticket todo's `activeForm`, such as `L2 of 3: review round 2, fixing 3 findings`; it needs no reply.
- [ ] 4. **Read the report**: its last line is `VERDICT: PASS` or `HALT <n>`. On `HALT <n>` the builder has sent the ticket back: delete the ticket's todo with the reason. A child that ends `failed` runs again with `subagent({ action: "resume", id, message: "go on" })`.
- [ ] 5. **Merge and READY**: `layer.mjs merge <pr> [--stack]` **only** under `GO-AHEAD <branch>` or the user's say (never into `main` until the user says so; on `STOP <branch>`, leave PRs open). Send `herdr agent prompt <orchestrator> "READY #<n> PR <pr> into <branch>: <three lines>"`. Run `ledger.mjs add <n> "<delivered>" --feature <branch>`, then `reconcile.mjs --feature <branch> --tickets <n>,<m>,… --fix` and do what it prints. Mark the ticket's todo `completed`.
- [ ] 6. Take the next unblocked ticket and go to step 2. When nothing is left to start, call `goal_wait({ goal_id, reason })` alone, naming the running children and open questions: a child's completion message, its `intercom` line or the user's answer wakes you. Call `goal_complete` only when no todo is pending or in progress.

## Blocked

- When a child asks with `contact_supervisor` (`need_decision`), or a step cannot go on, set the ticket todo's `activeForm` to `blocked: <what>`.
- Review it on the blocker-review model: `subagent({ agent: "oracle", model, task: "<the question, the ticket, the options, principles.md>. Rule on it with its source, or answer ASK USER when it changes what the user sees or ships.", options: { context: "fresh" } })`. On a ruling, answer the child with `subagent_supervisor({ action: "reply", replyTo, message: "ANSWER: <ruling>" })`. A child whose question went unanswered returns `BLOCKED: <question>`; continue it with `subagent({ action: "resume", id, message: "ANSWER: <ruling>" })`.
- On `ASK USER`, ask the user with `ask` (`section: "#<n> <ticket title>"`, the question, the options with your recommendation first, and the blocker review's ruling in `description`), keep the ticket `in_progress`, and go on with every ticket it does not block; when nothing is left to start, wait as in step 6. The answer wakes you; apply it the same way as a ruling.

## Do

- Never end a turn with only a status sentence while todos remain: call the next tool (or `goal_wait` when waiting on background children/user input) in the same turn.
- Answer a user question about a ticket with four headings: **Context**, **Now**, **End state**, **Example**.
- Run `/goal clear` when the goal is reversed, or when every ticket is sent back or `HALT`ed.
- Steer a running child with `subagent({ action: "steer", id, message })`.
- File a follow-up ticket with `tickets.mjs file` in the template's whole shape, from what the build already proved, so it is `ready`; list only what is undecided under its **Assumptions**.
