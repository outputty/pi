---
name: plan
description: 'Plans one ticket with the user and files it. Use on "plan this", "let''s plan", or planning an idea, ticket number or prototype branch.'
---

# plan

Plans an idea, `needs-planning`/`parked` ticket, or `prototype/<name>` branch into a `ready` ticket.

## Steps

- [ ] 1. **Principles first**: read `principles.md` and the docs named in `CLAUDE.md`/`AGENTS.md`. If the idea contradicts a principle, say so in your first reply - **quote the conflicting principle line** and the conflicting part first - and make resolving it the **first decision**: keep the principle and adapt the idea, or agree a **new principle** (landed first in its own PR, with new terms added to **Language**, before filing).
- [ ] 2. **Load context**: for a ticket `#<n>`, open with the **Why** and **What** of its last `needs-planning:` comment, and read its kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`) for why it was planned as it was; for `prototype/<name>`, treat its diff tests as requirements and each `TODO: stub` as a decision.
- [ ] 3. **XY check** ([references/xy-check.md](references/xy-check.md)): write the goal (X) and ask (Y) as end-to-end examples. Run **Constraints** on each constraint X or Y inherits. List three explicit branches as the first decision (least work first): **Refuse the case**, **Drop Y**, and **Build Y**.
- [ ] 4. **Decision tree & interview** ([references/decision-tree.md](references/decision-tree.md), the `questions` skill from `@outputty/piqa`): open every round with a short ASCII decision tree (`✓` settled, `→` asked now, `○` waiting) and ask **all independent ready decisions** in one round, each with its own `ask` call in the shape the `questions` skill gives, a follow-up with `parent` set; keep researching while they are open, and take each final answer as it arrives. Reuse existing repo patterns without asking how, and decide ticket organization (size, order, stacking, gating, priority, closing) yourself.
  - When `principles.md` settles a choice, decide it yourself, record it under **Settled by principle** with the line it rests on, and ask the user nothing about it; when following it adds scope, decide yourself whether it joins this ticket or a follow-up ticket.
  - Show each question on the user's own program: the call they write and what it does now and after. A type test, a test file or an internal call is never a question's example.
- [ ] 5. **Spike examples & settled state**: whenever spiking or proposing a design, show one concrete runnable **end-state example** covering existing cases with its command/output, proved as a fact. Build each spike on a local branch `spike/<slug>-<name>`, never pushed or deleted, and list every spike branch under `## Spikes` in the scratch file with what it proved and its fact ids. Before proposing a new method, option or verb, run the composition of existing calls that does the same job and show both side by side; propose the new surface only for what the composition cannot do. Keep a **Settled** list in the scratch file; after compaction, re-read it and the user's first message before the next round.
- [ ] 6. **End-state-only ticket**: `## Solution` and `## Implementation criteria` state **end state and concrete usage examples only** - never include file paths, symbols, seams, test commands, or implementation steps ("how"), even if mentioned during the interview. Every criterion has a failing-before / passing-after case.
  - **Edge cases**: for each input of the Solution, list its boundary cases (empty, missing or null, wrong type, several at once, each engine or layout it reaches, the existing behaviour it keeps) and decide each outcome from the facts, `principles.md` or an `ask`; each becomes a line under **Edge cases** and a criterion. A builder or a review deciding one is a planning miss.
  - **Touches**: on the Base branch, map with `path:line`, found through the language server (`lsp refs`, `callers` and `callees` for TypeScript), the helpers the change reuses, the sibling paths that must behave the same, the pinned tests that must stay green and the doc lines that state the behaviour. Paths live here, never in the Solution.
- [ ] 7. **Conflict check & review**: once every question is answered, review without asking the user to approve the draft (their answers are the approval):
  - **Fresh Base**: `git fetch origin <base>`, then point `tmp/base-check` at `origin/<base>` (`git worktree add tmp/base-check origin/<base>`, or `git -C tmp/base-check checkout --detach origin/<base>` when it exists), so every check reads the code the build will see.
  - **Proved facts**: run `node scripts/others.mjs <plans-dir> <slug>` and `node scripts/facts.mjs plans/<slug>.md`, and list the draft's lines that no proved fact backs.
  - **Gather**: start, all at once, one read-only `subagent({ agent: "scout", model: "claude-bridge/claude-sonnet-5-5:low", task })` per question below and one per 10 items from `others.mjs`. Each reads `tmp/base-check`, answers only its question and returns at most 12 facts, each with its `file:line` and quoted line or its command and output, and the draft line it bears on. The questions: is the Solution or an Edge case stale against the code; which edge case is missing, given what landed on the Base since **Drafted against**; does every criterion fail before and pass after; is the Solution end state only, and is every **Touches** line right; which open ticket or PR edits the same files.
  - **Judge**: settle non-behavioral conflicts yourself and list every open ticket or PR that edits the same files under **Conflicts** with which lands first (`None` when there is none), then start one `subagent({ agent: "oracle", model: "claude-bridge/claude-opus-5-5:high", task, options: { context: "fresh" } })` (`claude-bridge/claude-fable-5-2:high` when the draft's Complexity is `high`) briefed with the draft, `principles.md`, `facts.mjs`'s output, the uncovered lines and the gathered facts: a gathered fact is given, so the judge reads code or runs a command only to check a fact it doubts or a question no fact answers. Wait for its completion message.
  - Apply every finding that corrects the draft yourself and go straight on to step 8: ask the user only about a finding that would change a decision they made, never for approval of the corrected draft.
- [ ] 8. **Verify on Base, then file**: on the ticket's Base branch (`git fetch origin <base> && git worktree add tmp/base-check origin/<base>`), run the Today example and every command and script the ticket names, and confirm every path in **Touches** exists; fix each line that fails, or the plan rests on code the build never sees. File the ticket (`tracker` skill) with **Base**, **Drafted against** (the Base commit you verified), **How to validate**, **Edge cases**, **Touches**, **Conflicts**, blockers, and priority. File split tickets the same way, each with its own Implementation criteria and **How to validate**, post the plan record as one comment, move the scratch file to `plans/filed/<slug>.md` with the first line `Tickets: #<n> …`, and stop.

## Constraints

Run it on each constraint the plan inherits, from `principles.md`, a ticket, a past benchmark or the prompt, before a design rests on it.

- Enter it in the fact table's `constraints` with its text, where it was set, and the facts that show whether it fits this case.
- For a past benchmark, show from facts whether it fits this context: the same workload, code path and data. Then ask the user with `ask` whether it is usable here and whether it matters, and record the answer word for word with `usable`.
- Ask the user with `ask` what establishes ground truth for this plan: the command, data or check that shows it worked. Enter the answer as a constraint.
- When the design copies an existing API shape, such as a builder that repeats its verb at each level, enter that shape as a constraint with where it comes from, and ask whether to keep it.
- A constraint the user drops leaves the plan, and no spike measures it.

## Facts

Every claim a reply rests on is a fact in the fact table: the scratch file's block opened with ` ```json facts `, in the shape of [references/facts.md](references/facts.md).

- Before each reply, run `node scripts/facts.mjs plans/<slug>.md` from the repo. State only proved facts, each with its id, and show the rows the reply uses with their proof and status.
- Give each fact a `scope`: `today` for what the code does now, `end` for what a spike shows the design can do. A `today` fact limits the plan only as a conflict with existing code: before saying the end state cannot do something, prove it with an `end` fact.
- Keep the scratch file in the shape of [references/plan-file.md](references/plan-file.md): `facts.mjs` fails while a section is missing.
- An unproved fact becomes a question or a spike, never a claim.
- A later run that contradicts an earlier fact is the first line of the reply.

## Objections

- Object only with a principle, implementation or performance objection, entered in the fact table with the facts that prove it. Leave an objection about order, schedule, delay or effort out of the reply.
- Before a reply that objects, run `node scripts/objection.mjs plans/<slug>.md`. Show only the objections it keeps, with their facts; with none kept, write `Objection: none`.
- A performance objection rests on a perf fact: a spike on a benchmark the user accepted under **Constraints**, measured before and after.
- When the classifier's prompt or model changes, run `node scripts/objection-agreement.mjs 10` and keep the change only when every case in `scripts/objection-cases.json` matches its label in 10 of 10 runs.

## Auto mode

- When the task or the first message says `auto`, run the Steps without the user: `ask` nothing, and settle each decision from `principles.md`, the facts and spikes, or the ticket's earlier plan record and comments, recording each under **Settled** with its source.
- Stop at the first decision that changes what the user sees or ships and that none of those settles: list every such open question in the scratch file under **Open**, file nothing, and end with one line, `NEEDS USER #<n>: <each question in one clause>`.
- When every decision is settled, run steps 6 to 8 as written and end with one line, `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`.
- When the first message says `resume`, the session is a fork of an auto run: read the scratch file, ask the user only its **Open** questions with `ask`, then run steps 6 to 8.

## Do

- Never end a turn with only a status while a step can run: call the next tool in the same turn. End the turn only while an answer or a running subagent is awaited; its arrival wakes you.
- Plan every new ticket this session raises here, whether the user asks for one, a spike settles one, or the work splits: write it in the template's whole shape, verified on Base, and file it with `tickets.mjs file`, so it is `ready` without another plan session. Only what this session cannot settle goes under its **Assumptions**, which files it `needs-planning`.

- Edit repo files only for an agreed `principles.md` PR and on spike branches; never build code during planning.
- Keep **Attempted** as one line per dropped branch/option and why it was ruled out.
