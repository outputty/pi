---
name: plan
description: 'Plans one ticket with the user inside a dedicated plan session, proves it on Base and files it. Use for /skill:plan, "plan this", "let''s plan", or when an idea, a ticket number or a prototype branch needs planning; to start a new planning session from a build or other session, use the herdr skill instead of planning inline.'
---

# Plan a ticket with the user

Turns an idea, a `needs-planning`/`parked` ticket, or a `prototype/<name>` branch into a `ready` ticket. The builder reads it cold, so carry only what the repo and `prd.md` / `trd.md` / `glossary.md` do not already say, and prove every claim by running it.

**Outcomes:**

- **Filed**: ticket filed and scratch file moved to `plans/filed/` (step 8).
- **Auto, settled**: `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`.
- **Auto, open**: `NEEDS USER #<n>: <each question in one clause>`.

**Edit scope:** Edit repo files only for an agreed `prd.md` / `trd.md` / `glossary.md` PR and on spike branches; never build code during planning.

## 1. Think before designing (steps 1–3)

**Don't assume. Surface spec conflicts, constraints, and simpler alternatives first.**

1. **Read `prd.md`, `trd.md`, and `glossary.md` first and open a `todo_manage` tree (interactive sessions).** Create a `kind: "plan"` task in `todo_manage` with subtasks for context, interview/spikes, Base verification, and filing (skip `todo_manage` in `Auto mode`). If the idea contradicts `prd.md`, `trd.md`, or `glossary.md`, quote the conflicting line first and resolve it before anything else: adapt the idea, or land the spec/glossary update in its own PR before filing.
2. **Load context.** For `#<n>`, open with the **Why** and **What** of its last `needs-planning:` comment and read its kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`). For `prototype/<name>`, treat its diff tests as requirements and each `TODO: stub` as a decision. Keep a lightweight scratch file in `plans/<slug>.md` ([references/plan-file.md](references/plan-file.md)).
   - **Scan for `TODO`s**: run `rg -n "TODO\b"` across the target files/subsystem and related modules, and decide whether each relevant `TODO` should be resolved as part of this ticket (folding chosen ones into **Done when** / **Next -> Files**, or noting why they remain separate).
3. **Run the XY check ([references/xy-check.md](references/xy-check.md)).** Write goal (X) and ask (Y) as end-to-end examples, verify any inherited constraint or benchmark against current code, and offer three branches least work first: **Refuse the case**, **Drop Y**, **Build Y**.

Fast path: When the change touches one or two files, the approach is obvious and nothing is left to decide, skip steps 3 to 5: write the ticket, prove it on Base and file it.

## 2. Ask only what no run can settle (step 4)

**Don't guess product calls. Don't ask what code, spikes, or `prd.md` / `trd.md` / `glossary.md` settle.**

4. **Interview in rounds, each opened by an ASCII decision tree ([references/decision-tree.md](references/decision-tree.md), the `questions` skill).**
   - Mark `✓` settled, `→` asked now, `○` waiting, and ask **all independent ready decisions** in one round (one `ask` call each, `parent` for follow-ups); keep researching while open.
   - Ask only what no run can settle, a product or preference call; settle technical forks with a spike (step 5).
   - Reuse existing repo patterns without asking how (it is better to be consistently wrong than inconsistently correct), and decide ticket organization (size, order, stacking, gating, priority, closing) yourself.
   - When `prd.md`, `trd.md`, or `glossary.md` settles a choice, decide it yourself, record it under **Settled by spec** with its line, and ask nothing about it; decide yourself whether added scope joins this ticket or a follow-up.
   - Show each question on the user's own program (now vs after). A type test, a test file or an internal call is never a question's example.

## 3. Simplicity first - prove with spikes (step 5)

**Compose existing surfaces before inventing new ones. Prove end states by running them.**

5. **Prove each non-trivial design with a runnable spike.**
   - Show one concrete runnable **end-state example** covering existing cases with its real command and output.
   - Before proposing a new method, option, or verb, run the composition of existing calls that does the same job and show both side by side; add new surface only for what composition cannot do.
   - Build each spike on a local branch `spike/<slug>-<name>` (never pushed or deleted) and record it under `## Spikes` in `plans/<slug>.md` with what it proved.
   - Keep **Settled** and **Attempted** (one line per dropped option and why) updated in `plans/<slug>.md`; after compaction, re-read **Settled** and the user's first message first.

## 4. Goal-driven ticket - meat only (steps 6–8)

**Define verifiable Done when checks. Prove them on Base. File and stop.**

```
6. Draft minimal ticket → verify: only Problem, Solution, Done when, Decisions, Files
7. Prove on Base        → verify: every Done when fails on origin/<base> + others.mjs
8. File & archive       → verify: tickets.mjs file + scratch moved to plans/filed/
```

6. **Draft a minimal ticket in the ticket template's shape.**
   - **Problem**: the goal **and motivation** (why this ticket was created, what prompted it, and the exact context at draft time) so a future builder checking `Drafted against` knows whether the ticket still makes sense. **Solution**: the user's program once this ships, run as is, with its output.
   - **Done when**: the first check runs the Solution's program as the user would, in a test or command, printing the Solution's output; a check runs code, and no ticket covers the user docs; then every requirement as one runnable check that fails on Base today and passes after. Each decided edge case is a check here or a line under **Decisions**. This list is the builder's whole bar. Name no repo-wide gate (`pnpm check`, whole suite): the builder runs typecheck and related tests.
   - **Decisions**: only rulings the code and `prd.md` / `trd.md` / `glossary.md` do not settle. **Next**: the target file paths found through the language server (`lsp refs`, `callers` and `callees` for TypeScript), then Base and Drafted against.
   - Leave out a narrative of today, a repo overview, `path:line` maps, quoted code and implementation steps: the builder finds what a search finds.
7. **Prove the draft on Base.** Once every question is answered, prove the draft without asking the user to approve the draft (their answers are the approval):
   - `git fetch origin <base>`, point `tmp/base-check` at `origin/<base>` (`git worktree add tmp/base-check origin/<base>`, or `git -C tmp/base-check checkout --detach origin/<base>`), and run every **Done when** check there. Each must fail, or print today's output, as the ticket says: rewrite any check that already passes or cannot run.
   - Run `node scripts/others.mjs <plans-dir> <slug>` and make each open ticket that must land first a blocker.
   - No reviewer reads the draft: a check that ran is its review.
8. **File the ticket and stop.**
   - File it (and any split or newly raised tickets) with `tickets.mjs file --feature feature/<slug>` (`tracker` skill), with blockers, priority, and **Drafted against** set to the verified Base commit. Put only unsettled items under **Assumptions** (which files `needs-planning`).
   - Post the plan record as one comment, move the scratch file to `plans/filed/<slug>.md` with first line `Tickets: #<n> …`, and stop.
   - Never end a turn with only a status while a step can run; end the turn only while awaiting an answer or running subagent.

## Auto mode

**Re-align mechanically; stop at the first undecided product choice.**

- When the task or first message says `auto`, inspect the ticket first: if it already has unresolved **Assumptions** or lacks real runnable **Done when** checks (such as a `needs-planning` stub), stop immediately - record open questions under **Open** in `plans/<slug>.md`, file nothing, and end with one line, `NEEDS USER #<n>: <each question in one clause>`.
- Otherwise re-align the ticket without the user: run steps 2, 6, 7 and 8 only, `ask` nothing, and start no subagent. Settle decisions from `prd.md`, `trd.md`, `glossary.md`, code, or prior plan comments (record under **Settled** with source); spike only when a Done when check cannot run on Base. Rewrite only lines the Why breaks (**Files**, Done when outputs, **Decisions**, **Drafted against**) and update the ticket in place with `gh issue edit` in place of filing a new one. Never file a `needs-planning` ticket from `Auto mode`.
- Stop at the first decision that changes what the user sees or ships and is not settled above: list open questions under **Open** in `plans/<slug>.md`, file nothing, and end with one line, `NEEDS USER #<n>: <each question in one clause>`.
- When every decision is settled, end with one line, `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`.
- When the first message says `resume`, the session is a fork of an auto run: read the scratch file, ask only its **Open** questions with `ask`, then run steps 6 to 8.
