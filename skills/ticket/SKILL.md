---
name: ticket
description: "Builds one ticket, or one layer of a stack ticket, to a reviewed PR with its docs layer last: starts review subagents, fixes their findings until the review passes, and returns the PR and what it delivered. Run by the builder a build coordinator starts."
---

# ticket

Builds ticket `#<n>` (or `layer <k>` of a `stack` ticket) into a reviewed PR and returns a standalone summary to the coordinator. Your todo list is your plan: keep it current with the `todo` tool from the first step to the return. Scripts live in `../build/scripts/` (`layer.mjs`, `checks.mjs`, `drift.mjs`, `cleanup.mjs`, `feed.mjs`) and the repo's own tracker skill, `.agents/skills/tracker/references/` (`tickets.mjs`, `board.mjs`).

## Steps

- [ ] 1. Read the ticket (body, labels, comments) and run its **How to validate** before editing. Create one todo per Implementation criterion (yours alone for a layer), then one per remaining step below (drift, claim, docs, validation, classifier, review, master review when the task names `master <model>`, report), each `blockedBy` what it needs. Complete a criterion's todo only with its real output in `metadata`. On a `spike` ticket, run the spike, comment findings, and finish.
- [ ] 2. Run `drift.mjs <n>` against its **Drafted against** commit. If a path a premise depends on is gone, send the ticket back per [references/blocked.md](references/blocked.md) (only send back when **How to validate** is missing or a premise breaks); otherwise settle open rulings via [references/blocked.md](references/blocked.md) (`Inferred: <ruling> - <source>`) and defer out-of-scope work as a `ready` ticket.
- [ ] 3. Claim with `tickets.mjs claim <n>` and move with `board.mjs move <n> "in progress"`. Start the branch from the ticket's **Base** per [references/branches-and-prs.md](references/branches-and-prs.md).
- [ ] 4. Build criteria in order (for a `stack` ticket, cohesive layers per [references/build-layer.md](references/build-layer.md); keep commits focused and separate refactors/cleanups from new behaviour, stating **why** in every commit message; treat ~400 lines as a soft guideline and honor user consolidation steers). Commit through the pre-commit hook and record milestones with `feed.mjs add <n> <event> "<one line>"`.
- [ ] 5. **Typecheck timing**: on a `stack` ticket, run format/lint per layer and defer `typecheck` and type-level tests until **after the last layer** — unless the ticket is specifically about aligning typechecks, in which case run `typecheck` on every layer.
- [ ] 6. **Final/top PR only** (skip on intermediate stack layers):
  - Write the docs layer last (`documentation` skill), updating changed user docs, re-running changed snippets, and recording any rule departure in `CLAUDE.md`/`AGENTS.md`.
  - Run every Implementation criterion and **How to validate** and paste real outputs into the PR's **Solution**.
  - Run the merge classifier on Haiku: `gh pr diff <pr> > tmp/pr-<pr>.diff && pi -p --no-session --model claude-bridge/claude-haiku-5-5 @tmp/pr-<pr>.diff "Report exactly three lines on this diff: Public API change, Possibly breaking functionality, Major refactor."`
- [ ] 7. **Review**: `subagent({ agent: "review", task: "PR <pr>, ticket <n>", label: "#<n> L<k> review" })`, then `bg_wait` for it. A review child that ends `failed` runs again with `model: "claude-bridge/claude-opus-5-5:medium"`. Read its last line:
  - `VERDICT: FINDINGS`: one todo per finding, fix and push them, then start a new review. When the same finding comes back after two fixes, ask the coordinator per Do.
  - `VERDICT: HALT`: send the ticket back per [references/blocked.md](references/blocked.md#principles-halt).
  - `VERDICT: PASS`: go on.
- [ ] 8. **Master review**, when the task names `master <model>`: `subagent({ agent: "review", model: "<model>", task: "master ticket <n>, first PR <first>, last PR <last>", label: "#<n> master review" })`, handled as step 7.
- [ ] 9. Return to the coordinator per [references/report.md](references/report.md): PR link, criteria outputs, the 3 classifier lines (on final PR), each review's verdict, 3 delivered lines, inferences, follow-ups, one line of what was skipped/unchecked, and the last line `VERDICT: PASS` or `HALT <n>`.

## Do

- Leave merging and `READY` handoffs to the coordinator.
- You alone report to the coordinator; your review agents report only to you. Each time one of your todos starts and each time a review returns, send one present-tense line: `intercom({ action: "send", to: "<coordinator>", message: "#<n> L<k> of <m>: <what is happening now>" })`, such as `#12 L1 of 2: review round 2, fixing 3 findings`.
- When you cannot go on, add a todo for the question and ask the coordinator with `contact_supervisor({ reason: "need_decision", message })` per [references/blocked.md](references/blocked.md#questions); its reply is `ANSWER: <ruling>`.
- Ship tests and docs in the PR of the code they cover, never as a layer of their own.
- Start no subagent other than the `review` agent, never ask the user directly, and never start a session of your own.
