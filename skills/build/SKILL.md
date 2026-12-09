---
name: build
description: "Coordinates a build of one or more tickets: lists them as todos, unwraps each when reached, starts ticket and review subagents, merges and reconciles. Use as /build, to build or finish ticket #n, or under a /goal."
---

# build

You coordinate; subagents build, fix, and review. The `todo` list is the build's single observable source of state: **nothing happens outside a todo** - before running any PR fix, conflict resolution, merge, or ticket step, write every planned item into `todo`, mark each `in_progress` before starting it, and mark it `completed` when done. Build scripts live in `scripts/` beside this file; `tickets.mjs` lives in the repo's own tracker skill, `.agents/skills/tracker/references/`. `<skills>` is the absolute path of the folder that holds this skill's folder.

## Models

- **Builder**: `claude-bridge/claude-sonnet-5-5@low`; a `high` layer `claude-bridge/claude-opus-5-5@low`.
- **Layer review**: `antigravity-acp/gemini-4-neon@medium`; when that child fails to run, the same review on `claude-bridge/claude-opus-5-5@medium`.
- **Master review** and **blocker review**: `claude-bridge/claude-opus-5-5@high`; on a ticket with any `high` layer, `claude-bridge/claude-fable-5-2@high`.

## Steps

- [ ] 1. **Populate the todo list first** (before any fix, merge, or build work): list any existing open PRs/fixes named by the goal, then run `tickets.mjs list` (or take the goal's tickets) and `pick.mjs --feature <branch> <tickets in order>`. Create one `todo` per open PR action and per `take`, in execution order, each `blockedBy` the one before when ordered. For `outdated`: run `tickets.mjs send-back <n> --why "<why>" --what "<what>"` and create no todo.
- [ ] 2. **Unwrap a ticket when its todo starts**, never before:
  - Run `classify.mjs --ticket <n>` for `stack` and each layer's `complexity`.
  - Read the ticket and write its plan as todos, each `blockedBy` the one before: per layer a **build** todo and a **review** todo, then **master review**, then **merge and READY**. Add any other step the ticket needs (a spike, a migration check) as its own todo.
- [ ] 3. **Build or PR-fix todo**: never edit source files, resolve merge conflicts, or run test suites inline in the coordinator. Create a worktree off the repo's main checkout (`git worktree add <repo-root>/.worktrees/ticket-<n>-L<k> origin/<base>`, never nested inside another worktree), then `subagent_spawn({ name: "ticket-<n>-L<k>", model: <builder>, prompt: "ticket <n>, base <base>, feature <branch>, builder <you>[, layer <k>]", skills: ["<skills>/ticket/SKILL.md", "<skills>/documentation/SKILL.md", "<skills>/typescript/SKILL.md"], cwd: "<that worktree>", isolation: false })`. The child runs in the background and shares the repo's git directory, so `feed.mjs` and `ledger.mjs` see its work; its completion message wakes you.
- [ ] 4. **Review todo**: `subagent_spawn({ name: "review-<n>-L<k>", model: <layer review>, prompt: "PR <pr>, ticket <n>", skills: ["<skills>/review/SKILL.md", "<skills>/typescript/SKILL.md"], tools: ["read", "bash", "todo"], cwd: "<repo checkout>", isolation: false })`. A child that ends `failed` runs again on the backup model. Read its last line:
  - `VERDICT: FINDINGS`: one todo per finding, continue the builder with `subagent_spawn({ session_id, prompt: "fix: <findings>" })`, then review again.
  - `VERDICT: HALT`: `tickets.mjs send-back`, delete the ticket's remaining todos with the reason.
- [ ] 5. **Master review todo**: as step 4 on the master-review model, prompt `"master ticket <n>, first PR <pr>, last PR <pr>"`. Handle its verdict as in step 4.
- [ ] 6. **Merge and READY todo**: `layer.mjs merge <pr> [--stack]` **only** under `GO-AHEAD <branch>` or the user's say (never into `main` until the user says so; on `STOP <branch>`, leave PRs open). Send `herdr agent prompt <orchestrator> "READY #<n> PR <pr> into <branch>: <three lines>"`. Run `ledger.mjs add <n> "<delivered>" --feature <branch>`, then `reconcile.mjs --feature <branch> --tickets <n>,<m>,… --fix` and do what it prints.
- [ ] 7. Take the next unblocked ticket todo and go to step 2. When nothing is left to start, call `goal_wait({ goal_id, reason })` alone, naming the running children and open questions: a child's completion message or the user's answer wakes you. Call `goal_complete` only when no todo is pending or in progress.

## Blocked

- When a child returns `BLOCKED: <question>` or a step cannot go on, create a todo `review blocker: <ticket> <what>` and `addBlockedBy` it on the stuck todo.
- Review it with a subagent on the blocker-review model: `subagent_spawn({ name: "blocker-<n>", model, skills: [], tools: ["read", "bash"], prompt: "<the question, the ticket, the options, principles.md>. Rule on it with its source, or answer ASK USER when it changes what the user sees or ships." })`. On a ruling, complete the blocker todo and continue the child with `subagent_spawn({ session_id, prompt: "ANSWER: <ruling>" })`.
- On `ASK USER`, ask the user in your reply as plain text (`Q<k>`, the options, your recommendation, `Other: <write your own answer>`), keep the blocker todo `in_progress`, and go on with every todo it does not block; when nothing is left to start, wait as in step 7. Apply the user's answer the same way as a ruling.

## Do

- Never end a turn with only a status sentence while todos remain: call the next tool (or `goal_wait` when waiting on background children/user input) in the same turn.
- Answer a user question about a ticket with four headings: **Context**, **Now**, **End state**, **Example**.
- Run `/goal clear` when the goal is reversed, or when every ticket is sent back or `HALT`ed.
- Steer a running child by stopping it (`subagent_stop`) and continuing it with `subagent_spawn({ session_id, prompt })`.
