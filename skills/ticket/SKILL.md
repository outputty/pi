---
name: ticket
description: 'Builds one ticket, or one layer of a stack ticket, to a reviewed PR: starts one review, fixes what it finds, and returns the PR and what it delivered. Use for /skill:ticket, "ticket <n>, base <base>, feature <branch>", or when a build coordinator starts a builder, which runs it.'
---

# Build one ticket to a reviewed PR

Builds ticket `#<n>` (or `layer <k>` of a `stack` ticket) into a reviewed PR, posts its report on the PR and returns one line to the coordinator. The coordinator re-reads every word it receives, so the full report lives on the PR. Your task names `layer <k> of <m>` only for a stack, with `: <what the layer builds>` after it: `<run>` is `#<n>` without it and `#<n> L<k> of <m>` with it, so a ticket of one layer names no layer anywhere. `layer.mjs` lives in `../build/scripts/`; `tickets.mjs` lives in the main checkout's tracker skill, `"$(git rev-parse --path-format=absolute --git-common-dir)/../.agents/skills/tracker/references/"`, since a worktree on an older base may lack it.

When your task names `batch <a>,<b>,…`, those tickets share files, so you build them in that order as the layers of one stack in your one worktree, ticket k as layer k: run steps 1-8 for each ticket in turn, its branch from the base for the first and from the branch below for each later one (`layer.mjs publish --stack --layer <k> --below <branch below>`), its own PR naming `Closes #<ticket>`, its own review with `earlier <pr>,…` of the tickets below, and its own report on its PR. Then run step 9 once, from the top PR with `--stack --into <feature>`, which merges the stack and closes every ticket, and return `VERDICT: MERGED #<a>,#<b>,… PR <top pr> - <what shipped>`. When a ticket halts, stop the batch and return `HALT <n> - <why>; not built: #<…>`.

## Outcomes

Return one line and nothing else (step 10):

- `VERDICT: MERGED <run> PR <pr> - <what shipped>` after step 9.
- `VERDICT: PASS <run> PR <pr> - <what shipped>` for a PR left open.
- `HALT <n> - <why>`.

## Edit scope

- Leave the user docs (`README.md`, `docs/`) as they are: no ticket covers them, and no check, gate or review runs against them.
- Start no subagent other than the `review` agent and the `oracle` that rules for you, never ask the user directly, and never start a session of your own.
- Leave claiming and `READY` handoffs to the coordinator; you merge your own PR, and the coordinator never does.

## Steps

1. **Read the ticket once: `gh issue view <n> --json title,body,labels,comments`.** Its **Done when** checks are your whole bar: add no check, gate or scope above them; a layer builds only what its task line names. Its **Files** say where to start; search only for what they do not name. Before you change what a function takes, returns or does, list its callers through the language server (`lsp refs` or `callers` for TypeScript) and update each one in the same commit. On a `spike` ticket, run the spike, comment findings, and finish.
2. **Send back only a ticket whose premise still breaks.** The coordinator ran `drift.mjs` and claimed the ticket before starting you. When a premise still breaks, send the ticket back per [references/blocked.md](references/blocked.md) (only send back when the ticket has no runnable check or a premise breaks); otherwise settle open rulings via [references/blocked.md](references/blocked.md) (`Inferred: <ruling> - <source>`) and defer out-of-scope work as a `ready` ticket.
3. **Start the branch from your task's base per [references/branches-and-prs.md](references/branches-and-prs.md).**
4. **Build criteria in order.** When your task names a layer, follow [references/build-layer.md](references/build-layer.md). Keep commits focused and separate refactors from new behaviour, stating **why** in every commit message. Commit through the pre-commit hook.
5. **Quick tests while editing.** After each edit, run only the tests it reaches: the test file you changed, or the repo's related-tests command (`pnpm check:changed` where `package.json` has it, else `pnpm vitest related <files> --run`). Run no typecheck, format, lint, whole suite or gate while editing.
6. **Checks, once, when the code is done and before the review.**
   - Run every **Done when** check (yours alone for a layer) and paste the real outputs into the PR's **Solution**.
   - Push: the repo's pre-push hook checks format and lint on the files the push sends. When it refuses, fix what it names and push again. The TypeScript line after each `edit` is your typecheck.
   - Then run the repo's typecheck once (`pnpm typecheck`) and the tests related to every file your branch changes (`pnpm vitest related $(git diff --name-only origin/<base>...HEAD) --run`), and fix every new failure: by the time the PR merges it is typechecked and tested, and the merge only merges. Run no knip and no full `pnpm check`: knip is a task of its own. Record any rule departure in `CLAUDE.md`/`AGENTS.md`.
   - Hold for a failing test only when it is new at your head: a test the base already fails gets one line of your report and its own ticket.
7. **Self-check before the review.** For each name the diff renames or removes, `git grep -n "<old name>"` prints nothing outside the CHANGELOG and the user docs, and the PR body is rewritten from the code in the whole shape of `.github/PULL_REQUEST_TEMPLATE.md`, so it never describes an earlier design; `layer.mjs` refuses to publish or merge a body that lacks one of its parts.
8. **Review once, with the repo's own `review` skill in `.pi/skills/review/`.** Start `subagent({ agent: "review", task: "PR <pr>, ticket <n>[, from <branch>][, earlier <pr>,<pr>]", label: "<run> review", async: true })`, with `from <branch>` when your task names `review from <branch>` and `earlier <pr>,<pr>` when it names the earlier layers' PRs, then `bg_wait` for it. When your task rates the layer `complexity simple` and it is not the top layer (`layer <k> of <m>` with k below m), skip the review: the next layer's review reads this layer's diff, and your report says `Review: skipped (simple)`. A review child that ends `failed`, or whose output has no `VERDICT:` line (such as a usage-limit reply), runs again once with `model: "antigravity-acp/gemini-4-neon:high"`: when Opus is unavailable, the review runs on Neon at high effort. Read its last line:
   - `VERDICT: HALT`: change no code before a ruling. Your next call starts an oracle per [references/blocked.md](references/blocked.md#3-principles-halt); apply its ruling, then fix the other findings as on `PASS`.
   - `VERDICT: PASS`: fix every finding it reports, one commit per axis that names the findings it fixes. Get a ruling from an oracle the same way for each finding that `needs a ruling`, and apply it yourself.
   - After the fixes, run the typecheck and the tests related to the files you touched, push, and rewrite the PR body from the code. No re-review follows.
9. **Merge once the review passed (or its ruling is applied) and its fixes are pushed.** Skip it when the coordinator told you to leave the PR open or your layer is below a stack's top, whose PR the top layer merges. Run `node ../build/scripts/layer.mjs merge <pr>`, or `layer.mjs merge <top PR> --stack --into <feature>` on a stack's top layer. It merges and closes your ticket; it runs no checks. On a merge conflict, merge `origin/<feature>`, run the tests related to the files it touched, push, and run it again.
10. **Report per [references/report.md](references/report.md).** Post the full report as a PR comment, then return one line and nothing else, as **Outcomes** lists.

## Guardrails

- You alone report to the coordinator, with your verdict line; your review agent reports only to you.
- When you cannot go on, get a ruling from an oracle per [references/blocked.md](references/blocked.md#6-questions). Ask the coordinator with `contact_supervisor({ reason: "need_decision", message })` only on an oracle's `ASK USER`: the coordinator surfaces only questions the user must answer. Its reply is `ANSWER: <ruling>`.
- Ship tests in the PR of the code they cover, never as a layer of their own.
