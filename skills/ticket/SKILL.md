---
name: ticket
description: "Builds one ticket, or one layer of a stack ticket, to a PR ready for review with its docs layer last, and returns the PR and what it delivered. Run by a build coordinator's ticket subagent."
---

# ticket

Builds ticket `#<n>` (or `layer <k>` of a `stack` ticket) into a PR ready for review and returns a standalone summary to the coordinator. Your todo list is your plan: keep it current with the `todo` tool from the first step to the return. Scripts live in `../build/scripts/` (`layer.mjs`, `checks.mjs`, `drift.mjs`, `cleanup.mjs`, `feed.mjs`) and the repo's own tracker skill, `.agents/skills/tracker/references/` (`tickets.mjs`, `board.mjs`).

## Steps

- [ ] 1. Read the ticket (body, labels, comments) and run its **How to validate** before editing. Create one todo per Implementation criterion (yours alone for a layer), then one per remaining step below (drift, claim, docs, validation, classifier, report), each `blockedBy` what it needs. Complete a criterion's todo only with its real output in `metadata`. On a `spike` ticket, run the spike, comment findings, and finish.
- [ ] 2. Run `drift.mjs <n>` against its **Drafted against** commit. If a path a premise depends on is gone, send the ticket back per [references/blocked.md](references/blocked.md) (only send back when **How to validate** is missing or a premise breaks); otherwise settle open rulings via [references/blocked.md](references/blocked.md) (`Inferred: <ruling> - <source>`) and defer out-of-scope work as a `ready` ticket.
- [ ] 3. Claim with `tickets.mjs claim <n>` and move with `board.mjs move <n> "in progress"`. Start the branch from the ticket's **Base** per [references/branches-and-prs.md](references/branches-and-prs.md).
- [ ] 4. Build criteria in order (for a `stack` ticket, cohesive layers per [references/build-layer.md](references/build-layer.md); keep commits focused and separate refactors/cleanups from new behaviour, stating **why** in every commit message; treat ~400 lines as a soft guideline and honor user consolidation steers). Commit through the pre-commit hook and record milestones with `feed.mjs add <n> <event> "<one line>"`.
- [ ] 5. **Typecheck timing**: on a `stack` ticket, run format/lint per layer and defer `typecheck` and type-level tests until **after the last layer** — unless the ticket is specifically about aligning typechecks, in which case run `typecheck` on every layer.
- [ ] 6. **Final/top PR only** (skip on intermediate stack layers):
  - Write the docs layer last (`documentation` skill), updating changed user docs, re-running changed snippets, and recording any rule departure in `CLAUDE.md`/`AGENTS.md`.
  - Run every Implementation criterion and **How to validate** and paste real outputs into the PR's **Solution**.
  - Run the merge classifier on Haiku: `gh pr diff <pr> > tmp/pr-<pr>.diff && pi -p --no-session --model claude-bridge/claude-haiku-5-5 @tmp/pr-<pr>.diff "Report exactly three lines on this diff: Public API change, Possibly breaking functionality, Major refactor."`
- [ ] 7. Return to the coordinator per [references/report.md](references/report.md): PR link, criteria outputs, the 3 classifier lines (on final PR), 3 delivered lines, inferences, follow-ups, and one line of what was skipped/unchecked.

## Do

- Leave merging and `READY` handoffs to the coordinator.
- When you cannot go on, add a todo for the question, do the steps it does not touch, then return `BLOCKED: <question>` ([references/blocked.md](references/blocked.md#questions)); the coordinator continues this conversation with the answer.
- Never ask the user directly and never start a session of your own.
