---
name: build
description: 'Coordinates a build of one or more tickets: lists them as todos, unwraps each when reached, starts a builder per layer that builds, reviews, fixes and merges it, and reconciles. Use for /skill:build, "build #<n>", with ticket numbers or none for every buildable ticket, or when ticket #n needs finishing.'
---

# Coordinate a build

A build turns a feature's tickets into merged PRs. You coordinate: you unblock builders quickly and show the user the progress through the todo list; builders build, review and fix, and report to you.

## Outcomes

Each turn ends on one line:

- **Waiting**: when nothing is left to start, end the turn with one line naming the running children and open questions: a child's completion message, its question or the user's answer wakes you.
- **Done**: when no todo is pending or in progress, end with one line: what merged and what went back to planning.
- **No review skill**: one line asking the user to run `/skill:create-review-skill` (step 1).

## Edit scope

Never edit source files, resolve merge conflicts, or run test suites inline in the coordinator, and you never merge a PR: each builder merges its own, into the feature branch only, once it is typechecked, tested and reviewed.

## Todo list and runs

- The `todo` list shows the user the build's tickets and nothing else: one todo per ticket, its subject `#<n> <ticket title>`. Layers, reviews, merges, fixes and blockers are never todos of their own.
- A ticket is `in_progress` while a builder works on it, with `activeForm` `building`, or `L<k> of <m>: building` in a stack; `completed` once merged and `READY`; `deleted` with the reason when sent back or halted; `pending` otherwise.
- A run is named `<run>`: `#<n>` for a ticket of one layer, and `#<n> L<k> of <m>` only for layer `k` of a stack, so a ticket of one layer names no layer anywhere.
- Build scripts live in `scripts/` beside this file; `tickets.mjs` lives in the main checkout's tracker skill, `"$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/"`.

## Models

- **Builder**: the `builder` agent's own `antigravity-acp/gemini-4-neon:medium`, for every layer, a `high` one included; pass no `model` to a builder.
- **Review**: the `review` agent's own `claude-bridge/claude-opus-5-5:medium`, which the builder starts; it finds, and the builder fixes on Sonnet.
- **Blocker review**: `claude-bridge/claude-opus-5-5:high`; on a ticket labelled `fable`, `claude-bridge/claude-fable-5-2:high`. Only the user adds that label, by hand, to a ticket of very high complexity.

## Steps

1. **Populate the todo list first, before any fix, merge or build work.** The feature branch and `GO-AHEAD` come from the first message. Every PR is reviewed with the repo's own `review` skill: when `.pi/skills/review/SKILL.md` is missing, start no builder and end with one line asking the user to run `/skill:create-review-skill`. List the open PRs into the feature branch (`gh pr list --base <branch>`), then take the tickets the first message names, or every buildable ticket of the feature from `tickets.mjs list --feature <branch>` when it names none, and run `pick.mjs --feature <branch> <tickets in order>`, which prints `batches`: the tickets of a batch share files, and one builder builds them in order as one stack. Record how many builders run at once: `printf <k> > "$(git rev-parse --path-format=absolute --git-common-dir)/outputty-builders"`, with `<k>` 1 unless the first message names `builders <k>`. Create one `todo` per ticket in execution order (a `take`, or the ticket an open PR belongs to), each `blockedBy` the one before when ordered. For `outdated`: run `tickets.mjs send-back <n> --why "<why>" --what "<what>"` and create no todo.
2. **Unwrap a batch when it starts, never before.** Take each of its tickets in turn:
   - Run `drift.mjs <n> --base <the branch this build starts from>`. On `stale: true`, send the ticket back with `tickets.mjs send-back <n> --why "<its reasons>" --what "plan it again on <base>"`, start no builder, and re-plan it as in **Re-planning**: a plan read on another branch costs more in review than in planning.
   - Run `classify.mjs --ticket <n>` for `stack` and each layer's `complexity`.
   - Claim it with `tickets.mjs claim <n>`, and mark its todo `in_progress`. Its layers run in order, one builder each: build exactly the layers `classify.mjs` prints, most often one, and add none; a fix goes into its layer's PR.
3. **Build each batch with one builder.**
   - A batch of several tickets is one builder, in the worktree `ticket-<first ticket>` off `<base>`, with the task `batch <a>,<b>,<c>, base <base>, feature <branch>` and the label `#<a> #<b> #<c> <short title>`; it builds each ticket as one layer of a stack, one PR each, and merges the stack once.
   - A batch of one ticket builds its layers as follows. Create a worktree off the repo's main checkout (`git worktree add <repo-root>/.worktrees/ticket-<n> origin/<start>`, or `ticket-<n>-L<k>` for a stack's layer, never nested inside another worktree, where `<start>` is `<base>` for layer 1 and the branch of layer `<k-1>` for a later layer), then `subagent({ agent: "builder", task: "ticket <n>, base <base>, feature <branch>, complexity <rating>[, layer <k> of <m>: <title>][, below <branch of layer k-1>][, review from <branch>][, earlier <pr>,<pr>]", cwd: "<that worktree>", label: "<run>" })`.
   - In that task, `layer <k> of <m>: <title>` is only for a stack, `<rating>` and `<title>` the layer's `complexity` and `title` from `classify.mjs`, `earlier <pr>,<pr>` the PRs of the ticket's earlier layers, from their verdict lines, and `review from <branch>` only after a layer that skipped its review: a `simple` layer below the top skips it, so the next layer's review reads from the branch of the last layer whose review ran, or from `<base>` when none ran.
   - Start each layer with its own `subagent` call, never one workflow for several, so each run keeps its own id and its status row its ticket id.
   - The child runs in the background and shares the repo's git directory, so `ledger.mjs` sees its work. It fixes what its one review finds; its completion message wakes you with its one verdict line; its full report is a comment on its PR.
4. **Read the verdict line and act on it alone.** It is `VERDICT: MERGED <run> PR <pr> - <what shipped>` (`<run>` is `#<a>,#<b>,#<c>` for a batch), `VERDICT: PASS <run> PR <pr> - <what shipped>` or `HALT <n> - <why>`.
   - On `MERGED` the builder merged its PR and closed its ticket: go to step 5.
   - Act on that line alone: never read a builder's output with `subagent_result`; when you need more, such as to answer the user, read the report on its PR with `gh pr view <pr> --comments`.
   - A batch builder that halts returns `HALT <n> - <why>; not built: #<…>`: set the tickets not built back to `pending` for the next pick.
   - On `HALT <n>` the builder has sent the ticket back, after an `ASK USER` or `REACHES` ruling or a broken premise: re-plan it as in **Re-planning**.
   - A child that ends `failed` or timed out is restarted: a new `subagent` call with its agent, model, label and worktree, and its task plus `, continue: your worktree and branch hold earlier partial work; read git status, the diff and any open PR, then finish`. Never `resume` a builder: a resumed run loses its label and keeps the model it first ran on.
   - A lower layer's `PASS` leaves its PR open: the top layer's builder merges the whole stack.
5. **Hand each ticket the `MERGED` line names on as READY.** Send `herdr agent prompt <orchestrator> "READY #<n> PR <pr> into <branch>: <what shipped>"`, taking `<what shipped>` from the `MERGED` line. Run `ledger.mjs add <n> "<what shipped>" --feature <branch>`, then `reconcile.mjs --feature <branch> --tickets <n>,<m>,… --fix` and do what it prints. Mark the ticket's todo `completed`. On `STOP <branch>`, steer each running builder to leave its PR open and return `PASS`; such a PR waits for the user.
6. **Start the next batch when a builder returns its verdict.** Run `pick.mjs` again on the pending tickets and go to step 2 for every `take`, one builder per batch, at most the number recorded in step 1 at once: a further builder is refused. When nothing is left to start, or no todo is pending or in progress, end the turn as **Outcomes** says.

## Re-planning

- A ticket sent back to planning is planned headless first: `subagent({ agent: "planner", task: "ticket <n>, auto, Why: <why>, What: <what>", label: "#<n> plan" })`, with its todo `in_progress` and `activeForm` `re-planning`. Open no plan session yourself.
- On `PLANNED #<n>`, set the todo back to `pending` and take the ticket up again at step 2.
- On `NEEDS USER #<n>`, open the plan tab that continues the run with the herdr skill's `node scripts/session.mjs plan --ticket <n> --fork <the run's Session file>`, from its completion message, and delete the todo with the questions as the reason: the user plans it there.

## Blocked

- When a child asks with `contact_supervisor` (`need_decision`), or a step cannot go on, set the ticket todo's `activeForm` to `blocked: <what>`.
- Review it on the blocker-review model: `subagent({ agent: "oracle", model, task: "<the question, the ticket, the options, principles.md>. Rule on it with its source, or answer ASK USER when it changes what the user sees or ships.", options: { context: "fresh" } })`. A `PRINCIPLES` question is a review's principles finding: the task adds "Rule from principles.md; answer REACHES <tickets> when the fix changes merged code or another open ticket", and the builder applies the ruling on its branch, so the ticket stays in the build. On a ruling, answer the child with `subagent_supervisor({ action: "reply", replyTo, message: "ANSWER: <ruling>" })`. A child whose question went unanswered returns `BLOCKED: <question>`; restart it as in step 4 with `continue: ANSWER: <ruling>`.
- On `ASK USER`, ask the user with `ask` (`section: "#<n> <ticket title>"`, the question, the options with your recommendation first, and the blocker review's ruling in `description`), keep the ticket `in_progress`, and go on with every ticket it does not block; when nothing is left to start, wait as **Outcomes** says. The answer wakes you; apply it the same way as a ruling.

## Guardrails

- Answer a builder's `contact_supervisor` question before any other step: a waiting builder holds up its ticket.
- Never end a turn with only a status sentence while a todo can start: call the next tool in the same turn. End the turn only while children run or a question waits for the user.
- Every turn re-reads the whole context, so keep what enters it small: update a todo in the same turn as the tool call of the step it records, and show progress through the todo list alone: write text to the user only to answer a question they asked, with no Recap unless they ask for one.
- When the user names more tickets, add their todos and pick them as in step 1.
- Answer a user question about a ticket from the report on its PR, with four headings: **Context**, **Now**, **End state**, **Example**.
- Steer a running child with `subagent({ action: "steer", id, message })`.
- File a follow-up ticket with `tickets.mjs file` in the template's whole shape, from what the build already proved, so it is `ready`; list only what is undecided under its **Assumptions**.
