---
name: plan
description: 'Plans one ticket with the user inside a dedicated plan session, proves it on Base and files it. Use for /skill:plan, "plan this", "let''s plan", or when an idea, a ticket number or a prototype branch needs planning; to start a new planning session from a build or other session, use the herdr skill instead of planning inline.'
---

# Plan a ticket with the user

Turns an idea, a `needs-planning`/`parked` ticket, or a `prototype/<name>` branch into a `ready` ticket. Carry only what the repo and specs do not already say, and prove every claim by running it.

**Edit scope:** Edit repo files only for an agreed `prd.md` / `trd.md` / `glossary.md` PR and on spike branches; never build code during planning.

## 1. Find the root problem, then design (steps 0–3)

**Don't assume. Find how deep the problem goes before any research, then surface spec conflicts, constraints, and deletions.**

0. **Problem depth first, via an iteratively challenged subagent (before any codebase research)**: read **only** the problem statement (the request, or the ticket's **Problem** / last `needs-planning:` comment) - no code, specs, or `rg` yet. Assume the ask is a surface symptom of a deeper mechanism, abstraction, data model, or invariant whose fix redefines the problem.
   - **Round 1**: spawn `Agent({ subagent_type: "reviewer-neon", ... })` (or `reviewer` if unavailable) with a prompt starting `Plan depth analysis` and containing **only** the raw problem statement, the repo path, and the spec paths (`prd.md`, `trd.md`, `glossary.md`, `code.md`). Ask it to redefine the problem at the deepest layer, strictly biased **`deletion -> simplification -> addition`**: what can be deleted so the problem ceases to exist, then simplified, and only then added. End the turn for its notification.
   - **Challenge rounds (up to 2 more, `Agent({ resume: "<agentId>", prompt })`)**: push back assuming its last answer is still not deep enough, challenging every assumption inherited from the statement and the prior round: _"What upstream abstraction, data model, or boundary lets us delete or simplify this whole mechanism so the problem ceases to exist?"_ From round 2 on, require it to verify each deeper hypothesis against `prd.md` / `trd.md` / `glossary.md` / `code.md` and real code (`lsp`, one `codemode` batch) with `file:line`. Stop when going deeper hits a hard spec or external boundary, two rounds converge with no deeper deletion/simplification rung, or after 3 rounds.
   - **Record and present before scope**: write the rounds and the resulting **Depth Ladder** (ordered strictly `deletion -> simplification -> addition`, literal ask last) under `## Problem Depth` in `plans/<slug>.md` ([references/plan-file.md](references/plan-file.md)), verify any rung you rely on yourself, and show the ladder to the user (first `ask` round) **before** proposing any scope or depth of change. Steps 1–9 plan the picked rung, not the raw ask.
1. **Read specs & coding bar first**: read `prd.md`, `trd.md`, `glossary.md`, `../../system/code.md`, and `<repo>/code.md` (when present). In interactive sessions, open a `kind: "plan"` task in `mcp__piqado__todo_manage` (context, interview/spikes, Base check, filing). Quote and resolve any spec contradiction before anything else.
2. **Load context**: for `#<n>`, read the last `needs-planning:` comment (**Why** / **What**) and its filed plan (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`). For `prototype/<name>`, treat diff tests as requirements and `TODO: stub` as decisions. Run `rg -n "TODO\b"` on target and adjacent modules to decide which `TODO`s belong in this ticket. Keep a scratch file at `plans/<slug>.md` ([references/plan-file.md](references/plan-file.md)).
   - **Codebase pattern sweeps via `codemode` / script**: when auditing multiple modules or plugins for a pattern, run **one** `codemode` or Node AST/`rg` script instead of spawning per-file `scout` subagents (never spawn `N` scouts for `N` files).
3. **Run the XY check ([references/xy-check.md](references/xy-check.md)) on the picked Depth Ladder rung**: write goal (X) and ask (Y) as end-to-end examples, verify inherited constraints against code, and offer three branches least work first: **Refuse the case**, **Drop Y**, **Build Y**.

Fast path: only after Step 0 converged on the literal ask as the root (no deletion or simplification rung above it), when the change touches one or two files, the approach is obvious, and nothing is open, skip steps 3–5. Never skip Step 0 or its `## Problem Depth` record.

## 2. Ask only what no run can settle (step 4)

**Don't guess product calls. Don't ask what code, spikes, or `prd.md` / `trd.md` / `glossary.md` settle.**

4. **Interview in rounds, each opened by an ASCII decision tree ([references/decision-tree.md](references/decision-tree.md), `ask` / `piqado`).**
   - Mark `✓` settled, `→` asked now, `○` waiting; ask **all independent ready decisions** in one round (one `ask` call each, `parent` for follow-ups) and keep researching while open.
   - Settle technical forks with a spike (step 5); record spec-settled choices under **Settled by spec** with line number. Reuse existing patterns without asking (it is better to be consistently wrong than inconsistently correct), and decide ticket sizing/stacking/scope splits yourself.
   - Show every question on the user's own program (now vs after) — never a type test, test file, or internal call.

## 3. Simplicity first & aggressive deletion on updates/deletions (step 5)

**Apply `../../system/code.md` (`deletions -> simplification -> additions`). For any update, refactor, or deletion, prove the old thing is gone. Prove end states by running them.**

5. **Inventory what is being removed first, challenge every new abstraction, then prove non-trivial designs with a spike.**
   - **Aggressive deletion inventory (mandatory for any update, change, refactor, replacement, migration, or deletion)**: before designing the new behavior, enumerate **every old file, symbol, behavior, compat shim, adapter bridge, and underlying mechanism** being replaced or removed under `## Deletions` in `plans/<slug>.md` (verified via `lsp` / `rg`; write `"None"` only for pure greenfield additions). Never design an additive facade, parallel path, or bridge that leaves old code alive. Ban the **underlying mechanism** (e.g. `AsyncLocalStorage`, legacy bridge, old config/flag/format, class/wrapper pattern) repo-wide - not just one variable name a builder can cosmetically rename or relocate.
   - Before pitching any new plugin, modifier, or pattern, search existing primitives (`lsp` / `rg`) and show runnable `// before` vs `// after` code proving why `code.md`'s deletion, folding, and existing composition cannot solve it.
   - Build spikes on local `spike/<slug>-<name>` (never pushed or deleted), log them under `## Spikes` in `plans/<slug>.md`, and keep **Settled** / **Attempted** current (re-read **Settled** and the user's first message first after compaction).

## 4. Goal-driven ticket - meat only (steps 6–9)

**Define verifiable Done when checks. Prove them on Base. Review adversarially. File and stop.**

6. **Draft a minimal ticket** (leave out narratives of today, repo overviews, `path:line` maps, quoted code, and implementation steps):
   - **Problem**: goal **and motivation** (why it was created and draft-time context so a builder checking `Drafted against` knows if it still holds). **Solution**: the user's runnable program once shipped, with output.
   - **Done when**: first check runs **Solution** as the user would; every requirement is one **runnable** check (never prose-only!) that fails on Base today and passes after (no user docs, no slow repo-wide lint/bundle gate). Edge cases live here or under **Decisions**.
   - **Mandatory old-thing-is-gone checks on any update or deletion (automatic failure)**: for any ticket that updates, changes, replaces, migrates, refactors, or deletes existing code or behavior, **proving the new thing works is only half the bar - existence of the old thing is an automatic failure** even if the new implementation is sound and passes tests. `### Done when` MUST include runnable checks proving:
     1. **Deleted/replaced files are gone**: `test ! -e <old-path>` for every removed/replaced/split file.
     2. **Old symbols, flags/configs, AND mechanisms return 0 matches repo-wide** (across the whole source root so code cannot be moved next door or cosmetically renamed): `` `rg -n '<old-symbols-and-mechanisms>' <src-root>` returns 0 matches ``.
     3. **Replacement owns real callers (anti-theater)**: a runnable positive check proving production callers use the new implementation rather than leaving a hollow facade beside the old code.
     4. **Runnable net-deletion / size command** (when shrinking/dissolving): an actual runnable `node -e` / `git diff --numstat` / `wc -l` command, never a prose bullet.
   - **Decisions**: only rulings specs and code don't settle. **Next**: target file paths via `lsp`, **Complexity** (`simple`, `standard`, or `high`), plus **Base** and **Drafted against**.
7. **Prove on Base** (user's answers are product approval; Step 8 runs the adversarial draft review before filing):
   - `git fetch origin <base>`, point `tmp/base-check` at `origin/<base>` (`git worktree add tmp/base-check origin/<base>` or `git -C tmp/base-check checkout --detach origin/<base>`, linking any `worktree.link` deps and prepending `env` `PATH` per `.pi/setup.json`), and run **every** **Done when** check (including every `test ! -e`, repo-wide `rg = 0`, positive caller, and size/LOC command) in **one batched runner invocation** inside `cd tmp/base-check` — rewrite any that already pass, fail to run, or are prose-only.
   - **Re-check Base after any Turn-2 / pushback scope edit**: whenever follow-up edits add or broaden tickets, re-run the updated **Done when** checks inside `tmp/base-check` before removing it.
   - Run `node scripts/others.ts <plans-dir> <slug>` and wire blockers for open tickets that must land first (`--blocked-by`, reading `.ticket` / JSON output cleanly instead of leaving unlinked `blocked` notes).
8. **Adversarial plan review (mandatory before filing)**:
   - Write each draft ticket body to `tmp/ticket-<slug>.md` (or `tmp/issue.md`), then spawn an independent adversarial reviewer (`Agent({ subagent_type: "reviewer-neon", ... })`, or `reviewer` if `reviewer-neon` is unavailable) passing the draft ticket file path(s), `plans/<slug>.md`, and the user's original intent / settled decisions. Spawn a **fresh** reviewer after the latest draft edit: the Step 0 depth agent and resumed agents never unlock filing.
   - The adversarial reviewer audits: (a) **intent fidelity** (all user goals, settled decisions, and `prd.md`/`trd.md`/`glossary.md`/`code.md` constraints captured with zero silent softening), (b) **old-thing-is-gone completeness** (for any update, refactor, or deletion: runnable `test ! -e`, repo-wide `rg ... = 0` banning both old names AND underlying mechanisms, anti-theater positive caller check, and runnable size/net-deletion check where relevant), (c) **ticket structure & Base-check honesty** (every `Done when` check is runnable, fails on Base, passes after, and cannot be gamed by cosmetic renames or side-car dumping), and (d) **depth fidelity** (the ticket fixes the picked `## Problem Depth` rung, never silently falling back to the surface patch).
   - If the reviewer returns `VERDICT: HALT`, fix **every** surviving feedback item in the draft(s), re-verify updated `Done when` checks on `tmp/base-check`, and re-run the adversarial reviewer until `VERDICT: PASS`. (`extensions/builder-runs.ts` mechanically blocks `tickets.ts file` / `tickets.ts batch` in plan sessions until a reviewer spawned after a `tmp/*.md` draft edit has validated the latest draft.)
9. **File and stop**:
   - File with `tickets.ts file --feature feature/<slug>` (`tracker` skill; refuses `ready` update/refactor/deletion tickets that lack runnable old-code non-existence checks), setting blockers, priority, **Drafted against** (verified Base commit), and only unsettled items under **Assumptions**. Never mark the `plan` todo item `completed` while any `ask` question remains `open`. When filing, updating, or closing multiple tickets at once, use `tickets.ts batch --file <ops.json>` (or one `node` script) in a single `bash` call — never spawn `general-purpose` subagents to run `gh` commands.
   - Post the plan record as one comment, move the scratch file to `plans/filed/<slug>.md` (removing temporary `tmp/` scripts before stopping) with first line `Tickets: #<n> …`, and stop. Never end a turn with only a status while a step can run.

## Auto mode

**Re-align mechanically; stop at the first undecided product choice.**

- On `auto`: if the ticket has unresolved **Assumptions**, lacks runnable **Done when** checks, or its filed plan records an open/unpicked `## Problem Depth` rung, stop immediately (Auto mode never re-runs Step 0; legacy filed plans written before Step 0 existed still re-align mechanically). Otherwise run steps 2, 6, 7, and 9 only (`ask` nothing, spawn no subagents), settling from specs/code/prior plan comments (spike only if a check cannot run on Base), rewriting only broken lines, and updating in place via `gh issue edit` (never file `needs-planning`).
- Stop at the first unsettled user-facing choice: record open items under **Open** in `plans/<slug>.md`, file nothing, and end with `NEEDS USER #<n>: <each question in one clause>`. When all decisions settle, end with `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`.
- On `resume` (forked from `auto`): read the scratch file, ask only its **Open** questions via `ask`, then run steps 6–9.
