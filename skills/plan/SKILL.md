---
name: plan
description: 'Plans one rewrite-first behavioral ticket with the user inside a dedicated plan session, updates specs when needed, reviews adversarially, and files it. Use for /skill:plan, "plan this", "let''s plan", or when an idea, a ticket number or a prototype branch needs planning; to start a new planning session from a build or other session, use the herdr skill instead of planning inline.'
---

# Plan a ticket with the user

Turns an idea, a `needs-planning`/`parked` ticket, or a `prototype/<name>` branch into a `ready` **rewrite-first behavioral ticket**. Carry only what the repo and specs do not already say — assume every build session will read `prd.md`, `trd.md`, `glossary.md`, and `code.md` anew on live Base, design a clean-slate rewrite, and derive all runnable positive + negative verification checks in Build Pre-flight.

**Edit scope:** Edit repo files only for an agreed `prd.md` / `trd.md` / `glossary.md` PR and on spike branches; never build code during planning.

## 1. Find the root problem, then design (steps 0–3)

**Don't assume. Find how deep the problem goes before any research, then surface spec conflicts, constraints, and deletions.**

0. **Problem depth first, via an iteratively challenged subagent (before any codebase research)**: read **only** the problem statement (the request, or the ticket's **Problem** / last `needs-planning:` comment) - no code, specs, or `rg` yet. Assume the ask is a surface symptom of a deeper mechanism, abstraction, data model, or invariant whose fix redefines the problem.
   - **Round 1**: spawn `Agent({ subagent_type: "reviewer-neon", ... })` (or `reviewer` if unavailable) with a prompt starting `Plan depth analysis` and containing **only** the raw problem statement, the repo path, and the spec paths (`prd.md`, `trd.md`, `glossary.md`, `code.md`). Ask it to redefine the problem at the deepest layer, strictly biased **`deletion -> simplification -> addition`**: what can be deleted so the problem ceases to exist, then simplified, and only then added. End the turn for its notification.
   - **Challenge rounds (up to 2 more, `Agent({ resume: "<agentId>", prompt })`)**: push back assuming its last answer is still not deep enough, challenging every assumption inherited from the statement and the prior round: _"What upstream abstraction, data model, or boundary lets us delete or simplify this whole mechanism so the problem ceases to exist?"_ From round 2 on, require it to verify each deeper hypothesis against `prd.md` / `trd.md` / `glossary.md` / `code.md` and real code (`lsp`, one `codemode` batch) with `file:line`. Stop when going deeper hits a hard spec or external boundary, two rounds converge with no deeper deletion/simplification rung, or after 3 rounds.
   - **Record and present before scope**: write the rounds and the resulting **Depth Ladder** (ordered strictly `deletion -> simplification -> addition`, literal ask last) under `## Problem Depth` in `plans/<slug>.md` ([references/plan-file.md](references/plan-file.md)), verify any rung you rely on yourself, and show the ladder to the user (first `ask` round) **before** proposing any scope or depth of change. Steps 1–9 plan the picked rung, not the raw ask.
1. **Read specs & coding bar first**: run `outputty plan context [--slug <slug>] [--ticket <n>]` to resolve `commonRoot`, `plansDir`, `filedDir`, `system/code.md`, repo specs, and `others` in one call, then read `prd.md`, `trd.md`, `glossary.md`, `system/code.md`, and `<repo>/code.md` (when present). In interactive sessions, open a `kind: "plan"` task in `mcp__piqado__todo_manage` (context, interview/spikes, review, filing). Quote and resolve any spec contradiction before anything else.
2. **Load context**: for `#<n>`, read the last `needs-planning:` comment (**Why** / **What**) and its filed plan (`rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`). For `prototype/<name>`, treat diff tests as requirements and `TODO: stub` as decisions. Keep a scratch file at `plans/<slug>.md` ([references/plan-file.md](references/plan-file.md)).
   - **Codebase pattern sweeps via `codemode` / script**: when auditing multiple source modules for a single known read-only pattern, run **one** `codemode` or Node AST/`rg` script instead of spawning per-file `scout` subagents (never spawn `N` scouts for `N` source files). (This does **not** apply to rewriting other tickets — see Step 6's mandatory **1 subagent per ticket** rule.)
   - **Deep branching codebase research (Mega fan-out)**: when planning needs multi-level root-cause discovery or the user asks for a fan-out / deep sweep, run `outputty research fan-out` ([guide](../research/references/fan-out.md); defaults to `2` levels, reading `models.researcher` / `models.thinking.researcher` from `.pi/setup.json` or inheriting the session model; user controls `depth`, `model`, and `thinking`) to initialize Level 1 axes, deduplicate surfaced findings across levels, and generate each next level's `scout` `Agent` specs.
3. **Run the XY check ([references/xy-check.md](references/xy-check.md)) on the picked Depth Ladder rung**: write goal (X) and ask (Y) as end-to-end examples, verify inherited constraints against code, and offer three branches least work first: **Refuse the case**, **Drop Y**, **Build Y**.

Fast path: only after Step 0 converged on the literal ask as the root (no deletion or simplification rung above it), when the user-facing change is small, the approach is obvious, and nothing is open, skip steps 3–5. Never skip Step 0 or its `## Problem Depth` record.

## 2. Ask only what no run can settle — and test ideas Socratically (step 4)

**Don't guess product calls. Don't agree by default. Don't ask what code, spikes, or `prd.md` / `trd.md` / `glossary.md` settle.**

4. **Interview in rounds, each opened by an ASCII decision tree ([references/decision-tree.md](references/decision-tree.md), `ask` / `piqado`), and apply the Socratic method to user ideas and steering.**
   - Mark `✓` settled, `→` asked now, `○` waiting; ask **all independent ready decisions** in one round (one `ask` call each, `parent` for follow-ups) and keep researching while open.
   - **Socratic check on user ideas, steering, and feedback (elenchus — never rubber-stamp)**: treat every user proposal, preference, or pushback as a hypothesis to test, not an automatic `✓`:
     1. **Verify claims first**: check any factual premise against real code (`path:line`), `prd.md`/`trd.md`/`glossary.md`, or a quick spike before reacting.
     2. **Surface tension and ask, don't flatter**: name the hidden assumption or trade-off, then ask a targeted Socratic question (via `ask` with `parent` when attached to a tree node) probing: (a) a concrete counterexample or edge case (_"If we do X, what happens when Y?"_), (b) contradiction with prior `## Settled` items or specs, or (c) the deletion/inversion test (_"What actually breaks if we drop X?"_).
     3. **Re-open and record**: mark a branch `✓` in `## Tree` / `## Settled` only after the user resolves the surfaced tension. When feedback changes or invalidates an earlier choice, move the dropped hypothesis to `## Attempted` (with why) and re-open affected downstream branches (`✓` -> `→` / `○`) before moving to Steps 5–6.
   - Settle technical feasibility forks with a spike (step 5); record spec-settled choices under **Settled by spec** with line number. Reuse existing patterns without asking, and decide ticket sizing/stacking/scope splits yourself.
   - Show every question on the user's own program (now vs after) — never a type test, test file, or internal call.

## 3. Update specs, name conceptual deletions & spike only when needed (step 5)

**Apply `../../system/code.md` (`deletions -> simplification -> additions`). Keep specs current so future build sessions rewrite cleanly against them.**

5. **Update specs, inventory conceptual deletions, and spike only undecided feasibility forks.**
   - **Update `prd.md` / `trd.md` / `glossary.md` when decisions change enduring truth**: because every build session reads `prd.md`, `trd.md`, and `glossary.md` anew before designing its rewrite, propose and apply agreed spec updates first (via `outputty plan spec-pr --base <base> --slug <slug> [--merge]` on user approval) whenever planning settles a new user-observable guarantee, architecture invariant, or domain term.
   - **Conceptual deletion inventory (mandatory for any update, change, refactor, replacement, migration, or deletion)**: before finalizing the solution, list **every legacy behavior, compat shim, fallback path, and underlying mechanism** being eliminated under `## Deletions` in `plans/<slug>.md` (write `"None"` only for pure greenfield additions). Describe what must cease to exist conceptually — do **not** hardcode brittle draft-time file paths or shell greps into the ticket (Build Pre-flight derives exact live `test ! -e` and repo-wide `rg = 0` checks against current Base).
   - Build spikes on local `spike/<slug>-<name>` (never pushed or deleted) only to prove non-trivial feasibility, log them under `## Spikes` in `plans/<slug>.md`, and keep **Settled** / **Attempted** current (re-read **Settled** and the user's first message first after compaction).

## 4. Rewrite-first behavioral ticket — meat only (steps 6–9)

**Give concrete desired-state examples and behavioral outcomes. Zero patch anchoring. Review adversarially. File and stop.**

6. **Draft a minimal rewrite-first ticket** (leave out narratives of today, repo overviews, internal file paths, `path:line` maps, draft-time shell greps, `Drafted against:`, and implementation steps):
   - **Problem**: user goal **and motivation** in 1–2 sentences (why it matters, assuming the builder reads fresh specs and designs a clean-slate rewrite).
   - **Assumptions**: open user-facing questions only (`None` when ready).
   - **Solution**: concrete **desired-state example(s)** of the user's program, CLI, or interface once shipped, with real expected output or behavior.
   - **Outcomes**: behavioral contract only (zero hardcoded shell `rg` / `test ! -e` commands, zero internal file paths; Build Pre-flight derives all runnable positive + negative checks from live Base and fresh specs):
     - **Positive**: user-observable behaviors and edge cases that must hold once shipped (starting with the desired-state `Solution` example(s)).
     - **Negative** (mandatory for any update, refactor, replacement, or deletion): every legacy behavior, compat shim, parallel path, or underlying mechanism that must cease to exist — **proving the new thing works is only half the bar; leaving the old mechanism alive is an automatic failure**.
   - **Decisions**: only product/UX rulings `prd.md` / `trd.md` / `glossary.md` do not settle.
   - **Attempted**: ruled-out approaches and why (`None` when none).
   - **Next**: coarse `- Area: <subsystem/domain>` (non-binding hint for `outputty build pick` parallel scheduling only; builders may rewrite any files needed), optional `- Complexity: simple|standard|high`, and `- Base: <branch>`. Never include `Files:` or `Drafted against:`.
   - **Rewriting other tickets during planning (mandatory 1 subagent per ticket)**: whenever planning requires rewriting, auditing, or updating other existing tickets (for example folding a new decision across sibling tickets or migrating open tickets to the rewrite-first contract), **spawn one dedicated subagent per ticket in parallel** (never rewrite `N` tickets sequentially in the main session or bulk-generate them inside one monolithic script). Each per-ticket subagent loads that ticket + fresh `prd.md`/`trd.md`/`glossary.md`/`code.md` + its subsystem code in a clean context, writes its draft to `tmp/rewrites/<n>.md` (or reports concrete `READY` vs `NEEDS-PLANNING` findings), and finishes cleanly.
7. **Wire blockers (no draft-time `tmp/base-check`)**:
   - Do **not** create `tmp/base-check` or run draft-time shell checks during planning — Build Pre-flight owns live-Base verification against fresh `prd.md` / `trd.md` / `glossary.md` / `code.md`.
   - Run `outputty plan others <plans-dir> <slug>` and wire blockers for open tickets that must land first (`--blocked-by`, reading `.ticket` / JSON output cleanly instead of leaving unlinked `blocked` notes).
8. **Adversarial plan review (mandatory before filing)**:
   - First run `outputty plan check-draft tmp/ticket-<slug>.md` to verify rewrite-first headings, `#### Negative` outcomes, `- Area:` / `- Base:`, and zero banned `Files:` / `Drafted against:` / `tmp/base-check` lines.
   - Write each draft ticket body to `tmp/ticket-<slug>.md` (or `tmp/rewrites/<n>.md` / `tmp/issue.md`), then spawn an independent adversarial reviewer (`Agent({ subagent_type: "reviewer-neon", ... })`, or `reviewer` if `reviewer-neon` is unavailable) passing the draft ticket file path(s), `plans/<slug>.md`, and the user's original intent / settled decisions. Spawn a **fresh** reviewer after the latest draft edit: the Step 0 depth agent and resumed agents never unlock filing.
   - The adversarial reviewer audits: (a) **intent & spec fidelity** (all user goals, settled decisions, and `prd.md`/`trd.md`/`glossary.md`/`code.md` rules captured with zero silent softening), (b) **desired-state & negative outcome completeness** (`## Solution` shows concrete user-facing desired-state example(s) with expected output, and for any update/refactor/deletion `### Outcomes` explicitly names the legacy behaviors and underlying mechanisms that must be eliminated), (c) **zero patch-anchoring** (no `Files:`, no `Drafted against:`, no internal `path:line` patch steps, and no hardcoded draft-time shell `rg`/`test ! -e` commands tying the builder to stale code), and (d) **depth fidelity** (the ticket fixes the picked `## Problem Depth` rung, never silently falling back to a surface patch).
   - If the reviewer returns `VERDICT: HALT`, fix **every** surviving feedback item in the draft(s) and re-run a fresh adversarial reviewer until `VERDICT: PASS`. (`extensions/builder-runs.ts` mechanically blocks `github_ticket` `create` / `edit` / `batch` in plan sessions until a fresh non-depth reviewer spawned after the latest draft edit has validated the drafts; writing a `*.json` batch manifest afterward does not invalidate the review.)
9. **File, edit, and stop**:
   - File new tickets with `github_ticket({ action: "create", feature: "feature/<slug>", ... })`, edit single tickets with `github_ticket({ action: "edit", number: <n>, ... })`, or apply multiple create/edit/close ops in one call with `github_ticket({ action: "batch", operations: [...] })` (refuses `ready` tickets with `Files:` / `Drafted against:`, lacking `### Outcomes`, or update/refactor/deletion tickets lacking **Negative** outcomes, and **automatically syncs `ready` / `needs-planning` labels from `## Assumptions`** on both `create` and `edit` so finished tickets never remain stuck as `needs-planning`). Never mark the `plan` todo item `completed` while any `ask` question remains `open`.
   - Post the plan record and archive cleanly with `outputty plan archive --slug <slug> --ticket <n>... --comment` (writes `Tickets: #<n>...` into `<commonRoot>/plans/filed/<slug>.md`, removes `plans/<slug>.md` and `tmp/` draft files, and comments on the tickets), and stop. Never end a turn with only a status while a step can run.

## Auto mode

**Re-align mechanically; stop at the first undecided product choice.**

- On `auto`: if the ticket has unresolved **Assumptions**, lacks clear **Outcomes**, or its filed plan records an open/unpicked `## Problem Depth` rung, stop immediately (Auto mode never re-runs Step 0; legacy filed plans written before Step 0 existed still re-align mechanically). Otherwise run steps 2, 6, and 9 only (`ask` nothing, spawn no subagents), settling from current specs/code/prior plan comments, rewriting stale patch instructions into rewrite-first behavioral outcomes, and updating in place via `github_ticket({ action: "edit" })` (never file `needs-planning`).
- Stop at the first unsettled user-facing choice: record open items under **Open** in `plans/<slug>.md`, file nothing, and end with `NEEDS USER #<n>: <each question in one clause>`. When all decisions settle, end with `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`.
- On `resume` (forked from `auto`): read the scratch file, ask only its **Open** questions via `ask`, then run steps 6–9.
