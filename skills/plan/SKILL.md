---
name: plan
description: 'Plans one ticket with the user inside a dedicated plan session, proves it on Base and files it. Use for /skill:plan, "plan this", "let''s plan", or when an idea, a ticket number or a prototype branch needs planning; to start a new planning session from a build or other session, use the herdr skill instead of planning inline.'
---

# Plan a ticket with the user

Plans an idea, a `needs-planning`/`parked` ticket, or a `prototype/<name>` branch into a `ready` ticket. The builder reads that ticket cold, so it carries only what the builder cannot find in the repo or `principles.md`, and every claim rests on a fact that ran.

## Outcomes

- **Filed**: the ticket is filed and the scratch file kept under `plans/filed/` (step 8).
- **Auto, settled**: `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`.
- **Auto, open**: `NEEDS USER #<n>: <each question in one clause>`.

## Edit scope

Edit repo files only for an agreed `principles.md` PR and on spike branches; never build code during planning.

## Steps

1. **Read `principles.md` first and open a `todo` tree (interactive sessions).** In an interactive plan session, create a `kind: "plan"` task in `todo` with subtasks for context/facts, interview/spikes, Base verification, and filing (skip `todo` in `Auto mode`). If the idea contradicts a principle, say so in your first reply - **quote the conflicting principle line** and the conflicting part first - and make resolving it the **first decision**: keep the principle and adapt the idea, or agree a **new principle** (landed first in its own PR, with new terms added to **Language**, before filing).
2. **Load context.** For a ticket `#<n>`, open with the **Why** and **What** of its last `needs-planning:` comment, and read its kept plan file (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`) for why it was planned as it was; for `prototype/<name>`, treat its diff tests as requirements and each `TODO: stub` as a decision.
3. **Run the XY check ([references/xy-check.md](references/xy-check.md)).** Write the goal (X) and ask (Y) as end-to-end examples. Run **Constraints** on each constraint X or Y inherits. List three explicit branches as the first decision (least work first): **Refuse the case**, **Drop Y**, and **Build Y**.
4. **Interview in rounds, each opened by the decision tree ([references/decision-tree.md](references/decision-tree.md), the `questions` skill from `@outputty/piqa`).** Open every round with a short ASCII decision tree (`✓` settled, `→` asked now, `○` waiting) and ask **all independent ready decisions** in one round, each with its own `ask` call in the shape the `questions` skill gives, a follow-up with `parent` set; keep researching while they are open, and take each final answer as it arrives. Ask only what no run can settle, a product or preference call, and settle every other fork with a spike (step 5). Reuse existing repo patterns without asking how, and decide ticket organization (size, order, stacking, gating, priority, closing) yourself.
   - When `principles.md` settles a choice, decide it yourself, record it under **Settled by principle** with the line it rests on, and ask the user nothing about it; when following it adds scope, decide yourself whether it joins this ticket or a follow-up ticket.
   - Show each question on the user's own program: the call they write and what it does now and after. A type test, a test file or an internal call is never a question's example.
5. **Prove each design with a spike example and keep the settled state.** Whenever spiking or proposing a design, show one concrete runnable **end-state example** covering existing cases with its command/output, proved as a fact. Build each spike on a local branch `spike/<slug>-<name>`, never pushed or deleted, and list every spike branch under `## Spikes` in the scratch file with what it proved and its fact ids. Before proposing a new method, option or verb, run the composition of existing calls that does the same job and show both side by side; propose the new surface only for what the composition cannot do. Keep a **Settled** list in the scratch file; after compaction, re-read it and the user's first message before the next round.
6. **Draft a minimal ticket in the ticket template's shape.** Carry only what the builder cannot find in the repo or `principles.md`.
   - **Problem**: the goal in one or two sentences. **Solution**: the user's program once this ships, run as is, with its output.
   - **Done when**: the first check runs the Solution's program as the user would, in a test or a command, and prints the output the Solution shows; a check runs code, and no ticket covers the user docs; then every requirement as one runnable check that fails on Base today and passes after: a named test with its output, or a command with its output. Each edge case you decided (empty, missing or null, wrong type, several at once, each engine or layout, the behaviour it keeps) is a check here or a line under **Decisions**. This list is the builder's whole bar. Name no repo-wide gate, such as `pnpm check` or the whole suite, as a check: the builder runs the typecheck and the tests related to its change.
   - **Decisions**: only the rulings the code and `principles.md` do not settle. **Next**: the files the change lands in, as paths found through the language server (`lsp refs`, `callers` and `callees` for TypeScript), then Base and Drafted against.
   - Leave out a narrative of today, a repo overview, `path:line` maps, quoted code and implementation steps: the builder finds what a search finds.
7. **Prove the draft on Base.** Once every question is answered, prove the draft without asking the user to approve the draft (their answers are the approval). `git fetch origin <base>`, point `tmp/base-check` at `origin/<base>` (`git worktree add tmp/base-check origin/<base>`, or `git -C tmp/base-check checkout --detach origin/<base>` when it exists), run `node scripts/facts.mjs plans/<slug>.md` and run every **Done when** check there. Each must fail, or print today's output, as the ticket says: rewrite a check that already passes or cannot run. Run `node scripts/others.mjs <plans-dir> <slug>` and make each open ticket that must land first a blocker. No reviewer reads the draft: a check that ran is its review.
8. **File the ticket and stop.** File it (`tracker` skill) with its blockers and priority, **Drafted against** being the Base commit you ran the checks on. File split tickets the same way, post the plan record as one comment, move the scratch file to `plans/filed/<slug>.md` with the first line `Tickets: #<n> …`, and stop.

When the change touches one or two files, the approach is obvious and nothing is left to decide, skip steps 3 to 5: write the ticket, prove it on Base and file it.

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

- When the task or the first message says `auto`, check the ticket first before auditing the repo: if it already has unresolved **Assumptions** or lacks real runnable **Done when** checks (such as a `needs-planning` stub), stop immediately - record those open questions under **Open** in the scratch file, file nothing, and end with one line, `NEEDS USER #<n>: <each question in one clause>`.
- Otherwise re-align the ticket without the user: run steps 2, 6, 7 and 8 only, `ask` nothing, and start no subagent. Settle each decision from `principles.md`, the facts, or the ticket's earlier plan record and comments, recording each under **Settled** with its source; spike only when a Done when check cannot run on Base. Rewrite only the lines the Why breaks (**Files**, the Done when outputs, **Decisions**, **Drafted against**) and update the ticket in place with `gh issue edit` in place of filing a new one. Never file a `needs-planning` ticket from `Auto mode`.
- Stop at the first decision that changes what the user sees or ships and that none of those settles: list every such open question in the scratch file under **Open**, file nothing, and end with one line, `NEEDS USER #<n>: <each question in one clause>`.
- When every decision is settled, end with one line, `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`.
- When the first message says `resume`, the session is a fork of an auto run: read the scratch file, ask the user only its **Open** questions with `ask`, then run steps 6 to 8.

## Guardrails

- Never end a turn with only a status while a step can run: call the next tool in the same turn. End the turn only while an answer or a running subagent is awaited; its arrival wakes you.
- Plan every new ticket this session raises here, whether the user asks for one, a spike settles one, or the work splits: write it in the template's whole shape, verified on Base, and file it with `tickets.mjs file --feature feature/<slug>`, the feature it targets, so it is `ready` without another plan session. Only what this session cannot settle goes under its **Assumptions**, which files it `needs-planning`.
- Keep **Attempted** as one line per dropped branch/option and why it was ruled out.
