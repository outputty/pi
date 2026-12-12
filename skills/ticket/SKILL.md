---
name: ticket
description: "Builds one ticket, or one layer of a stack ticket, to a reviewed PR with its docs layer last: starts one review, fixes what it finds, and returns the PR and what it delivered. Run by the builder a build coordinator starts."
---

# ticket

Builds ticket `#<n>` (or `layer <k>` of a `stack` ticket) into a reviewed PR, posts its report on the PR and returns one line to the coordinator. Your task names `layer <k> of <m>` only for a stack: `<run>` is `#<n>` without it and `#<n> L<k> of <m>` with it, so a ticket of one layer names no layer anywhere. Your todo list is your plan: keep it current with the `todo` tool from the first step to the return. Scripts live in `../build/scripts/` (`layer.mjs`, `checks.mjs`, `drift.mjs`, `cleanup.mjs`, `feed.mjs`) and the repo's own tracker skill, `.agents/skills/tracker/references/` (`tickets.mjs`, `board.mjs`).

## Steps

- [ ] 1. Read the ticket (body, labels, comments). Its **Done when** checks (on an older ticket, its Implementation criteria and **How to validate**) are your whole bar: add no check, gate or scope above them. Run each one on your branch before editing, except the full gate (`pnpm check` or the repo's own), which the plan already ran on Base, and keep its failing output as the baseline. Its **Files** (an older ticket's **Touches**) say where to start; search only for what they do not name. Before you change what a function takes, returns or does, list its callers through the language server (`lsp refs` or `callers` for TypeScript) and update each one in the same commit. Create one todo per Done when check (yours alone for a layer), then one per remaining step below (rulings, claim, docs, validation, classifier, self-check, review, report), each `blockedBy` what it needs. Complete a check's todo only with its real output in `metadata`. On a `spike` ticket, run the spike, comment findings, and finish.
- [ ] 2. The coordinator ran `drift.mjs` before starting you, so the plan was read on your Base. When a premise still breaks, send the ticket back per [references/blocked.md](references/blocked.md) (only send back when the ticket has no runnable check or a premise breaks); otherwise settle open rulings via [references/blocked.md](references/blocked.md) (`Inferred: <ruling> - <source>`) and defer out-of-scope work as a `ready` ticket.
- [ ] 3. Claim with `tickets.mjs claim <n>` and move with `board.mjs move <n> "in progress"`. Start the branch from the ticket's **Base** per [references/branches-and-prs.md](references/branches-and-prs.md).
- [ ] 4. Build criteria in order (for a `stack` ticket, cohesive layers per [references/build-layer.md](references/build-layer.md); keep commits focused and separate refactors/cleanups from new behaviour, stating **why** in every commit message; treat ~400 lines as a soft guideline and honor user consolidation steers). Commit through the pre-commit hook and record milestones with `feed.mjs add <n> <event> "<one line>"`.
- [ ] 5. **Quick tests**: after each edit, run only the tests it reaches, in seconds: the test file you changed, or the repo's related-tests command (`pnpm check:changed` where `package.json` has it, else `pnpm vitest related <files> --run`). Run the whole suite or the full gate only in step 6. On a `stack` ticket, run format/lint per layer and defer `typecheck` and type-level tests until **after the last layer**, unless the ticket is about aligning typechecks.
- [ ] 6. **Final/top PR only** (skip on intermediate stack layers):
  - Write the docs layer last (`documentation` skill), updating the user docs the change affects and recording any rule departure in `CLAUDE.md`/`AGENTS.md`. Docs are output: no check, gate or review runs against them.
  - Run every **Done when** check (an older ticket's Implementation criteria and **How to validate**) and paste real outputs into the PR's **Solution**. Push, then run `node ../build/scripts/gate.mjs --base origin/<base>`: the one run of the full gate, which tells a new failure from one the Base already prints and records a pass the merge reuses while your head stays the same.
  - Run the merge classifier on Haiku: `gh pr diff <pr> > tmp/pr-<pr>.diff && pi -p --no-session --model claude-bridge/claude-haiku-5-5 @tmp/pr-<pr>.diff "Report exactly three lines on this diff: Public API change, Possibly breaking functionality, Major refactor."`
- [ ] 7. **Self-check before the review**: for each name the diff renames or removes, `git grep -n "<old name>"` prints nothing outside the CHANGELOG, and the PR body is rewritten from the code, so it never describes an earlier design.
- [ ] 8. **Review**, once: `subagent({ agent: "review", task: "PR <pr>, ticket <n>", label: "<run> review" })`, then `bg_wait` for it. The review runs on Opus, finds and edits nothing; you fix, and no re-review follows. A review child that ends `failed`, or whose output has no `VERDICT:` line (such as a usage-limit reply), runs again once. Read its last line:
  - `VERDICT: HALT`: send the ticket back per [references/blocked.md](references/blocked.md#principles-halt).
  - `VERDICT: PASS`: fix every finding it reports, one commit per axis that names the findings it fixes, run the checks and tests of the files you touched, push, and rewrite the PR body from the code. Ask the coordinator per Do about each finding that `needs a ruling`, and apply the ruling yourself.
- [ ] 9. Report per [references/report.md](references/report.md): post the full report as a PR comment, then return one line and nothing else, `VERDICT: PASS <run> PR <pr> - <what shipped>` or `HALT <n> - <why>`.

## Do

- Leave merging and `READY` handoffs to the coordinator.
- Hold for a failing run only when it is new at your head: `checks.mjs` and `gate.mjs` tell it from one the Base already prints. Report a failure the Base already has in one line of your report, and leave it to its own ticket.
- You alone report to the coordinator; your review agent reports only to you. Each time one of your todos starts and when the review returns, send one present-tense line: `intercom({ action: "send", to: "<coordinator>", message: "<run>: <what is happening now>" })`, such as `#12: fixing 3 review findings`, or `#12 L1 of 2: fixing 3 review findings` in a stack.
- When you cannot go on, add a todo for the question and ask the coordinator with `contact_supervisor({ reason: "need_decision", message })` per [references/blocked.md](references/blocked.md#questions); its reply is `ANSWER: <ruling>`.
- Ship tests and docs in the PR of the code they cover, never as a layer of their own.
- Start no subagent other than the `review` agent, never ask the user directly, and never start a session of your own.
