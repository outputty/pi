---
name: ticket
description: "Builds one ticket, or one layer of a stack ticket, to a reviewed PR with its docs layer last: starts one review, fixes what it finds, and returns the PR and what it delivered. Run by the builder a build coordinator starts."
---

# ticket

Builds ticket `#<n>` (or `layer <k>` of a `stack` ticket) into a reviewed PR, posts its report on the PR and returns one line to the coordinator. Your task names `layer <k> of <m>` only for a stack: `<run>` is `#<n>` without it and `#<n> L<k> of <m>` with it, so a ticket of one layer names no layer anywhere. Your todo list is your plan: keep it current with the `todo` tool from the first step to the return. Scripts live in `../build/scripts/` (`layer.mjs`, `checks.mjs`, `drift.mjs`, `cleanup.mjs`, `feed.mjs`) and the repo's own tracker skill, `.agents/skills/tracker/references/` (`tickets.mjs`, `board.mjs`).

## Steps

- [ ] 1. Read the ticket (body, labels, comments) and run its **How to validate** before editing. Read its **Edge cases**, **Touches** and **Conflicts** first: **Touches** is your map, so read those paths before any search of your own. Before you change what a function takes, returns or does, list its callers through the language server (`lsp refs` or `callers` for TypeScript) and update each one in the same commit. Create one todo per Implementation criterion (yours alone for a layer), then one per remaining step below (rulings, claim, docs, validation, classifier, self-check, review, report), each `blockedBy` what it needs. Complete a criterion's todo only with its real output in `metadata`. On a `spike` ticket, run the spike, comment findings, and finish.
- [ ] 2. The coordinator ran `drift.mjs` before starting you, so the plan was read on your Base. When a premise still breaks, send the ticket back per [references/blocked.md](references/blocked.md) (only send back when **How to validate** is missing or a premise breaks); otherwise settle open rulings via [references/blocked.md](references/blocked.md) (`Inferred: <ruling> - <source>`) and defer out-of-scope work as a `ready` ticket.
- [ ] 3. Claim with `tickets.mjs claim <n>` and move with `board.mjs move <n> "in progress"`. Start the branch from the ticket's **Base** per [references/branches-and-prs.md](references/branches-and-prs.md).
- [ ] 4. Build criteria in order (for a `stack` ticket, cohesive layers per [references/build-layer.md](references/build-layer.md); keep commits focused and separate refactors/cleanups from new behaviour, stating **why** in every commit message; treat ~400 lines as a soft guideline and honor user consolidation steers). Commit through the pre-commit hook and record milestones with `feed.mjs add <n> <event> "<one line>"`.
- [ ] 5. **Typecheck timing**: on a `stack` ticket, run format/lint per layer and defer `typecheck` and type-level tests until **after the last layer** — unless the ticket is specifically about aligning typechecks, in which case run `typecheck` on every layer.
- [ ] 6. **Final/top PR only** (skip on intermediate stack layers):
  - Write the docs layer last (`documentation` skill), updating changed user docs, re-running changed snippets, and recording any rule departure in `CLAUDE.md`/`AGENTS.md`.
  - Run every Implementation criterion and **How to validate** and paste real outputs into the PR's **Solution**.
  - Run the merge classifier on Haiku: `gh pr diff <pr> > tmp/pr-<pr>.diff && pi -p --no-session --model claude-bridge/claude-haiku-5-5 @tmp/pr-<pr>.diff "Report exactly three lines on this diff: Public API change, Possibly breaking functionality, Major refactor."`
- [ ] 7. **Self-check before the review**, so the review spends nothing on it:
  - For each name the diff renames or removes, `git grep -n "<old name>"` prints nothing outside the CHANGELOG.
  - Every unit the diff changes has its docstring rewritten per [references/build-layer.md](references/build-layer.md), and each comment beside a changed line describes the code as it is now.
  - The PR body is rewritten from the code, so it never describes an earlier design.
  - Every **Edge cases** line has its test.
- [ ] 8. **Review**, once: `subagent({ agent: "review", task: "PR <pr>, ticket <n>", label: "<run> review" })`, then `bg_wait` for it. The review runs on Opus, finds and edits nothing; you fix, and no re-review follows. A review child that ends `failed`, or whose output has no `VERDICT:` line (such as a usage-limit reply), runs again once. Read its last line:
  - `VERDICT: HALT`: send the ticket back per [references/blocked.md](references/blocked.md#principles-halt).
  - `VERDICT: PASS`: fix every finding it reports, one commit per axis that names the findings it fixes, run the checks and tests of the files you touched, push, and rewrite the PR body from the code. Ask the coordinator per Do about each finding that `needs a ruling`, and apply the ruling yourself.
- [ ] 9. Report per [references/report.md](references/report.md): post the full report as a PR comment, then return one line and nothing else, `VERDICT: PASS <run> PR <pr> - <what shipped>` or `HALT <n> - <why>`.

## Do

- Leave merging and `READY` handoffs to the coordinator.
- You alone report to the coordinator; your review agent reports only to you. Each time one of your todos starts and when the review returns, send one present-tense line: `intercom({ action: "send", to: "<coordinator>", message: "<run>: <what is happening now>" })`, such as `#12: fixing 3 review findings`, or `#12 L1 of 2: fixing 3 review findings` in a stack.
- When you cannot go on, add a todo for the question and ask the coordinator with `contact_supervisor({ reason: "need_decision", message })` per [references/blocked.md](references/blocked.md#questions); its reply is `ANSWER: <ruling>`.
- Ship tests and docs in the PR of the code they cover, never as a layer of their own.
- Start no subagent other than the `review` agent, never ask the user directly, and never start a session of your own.
