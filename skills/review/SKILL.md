---
name: review
description: Shared package-owned review contract and standalone read-only audit skill. Covers all five review lenses (done-when/breakage, principles/DI, DX/API with docstrings audit, semantic hygiene/style, and complexity) against live repo specs (prd.md, trd.md, glossary.md, code.md, AGENTS.md, .oxlintrc.json). Use for /skill:review <paths>, /skill:review --base <branch>, or as the lens contract for parallel reviewer subagents.
---

# Review code and diffs against live repo specs

Shared review contract for `@outputty/pi`. Reviewers edit nothing, create no `mcp__piqado__todo_manage` items, and spawn no subagents.

## 1. Live specs and out-of-bounds

Read `@outputty/pi`'s `../../system/code.md` alongside the target repository's existing live files on every run (zero repo-local `review.md` override files and zero `.pi/skills/review*` folders):

- `prd.md`, `trd.md`, `glossary.md`, `code.md`, `AGENTS.md`, `.oxlintrc.json` (read only files that exist; in PR bundles, `brief.md` lists exact paths under `## Coding Bar & Specs`).

**Strict out of bounds:**

- User documentation (`README.md`, `docs/`).
- Formatting and linter `"error"` rules already enforced by `.oxlintrc.json` or the repo formatter.
- Unconstrained whole-repo test or dead-code sweeps (use `Environment & Test Paths` from `brief.md` or targeted tests only).

## 2. Five review lenses

Size-tiered build reviews (`skills/build/SKILL.md` Phase 2) group these five lenses into `1` unified reviewer (`< 120` lines), `1-2` merged reviewers (`< 250` lines or `complexity: simple`), or up to `3` parallel lens-grouped reviewers (`>= 250` lines):

### Lens 1: Done-when and breakage

- Verify every behavioral Outcome (positive desired states and negative legacy mechanisms eliminated) in the ticket or request against `diffs/*.patch`, `tmp/preflight-plan.md`, `tmp/review-verify.mjs`, and `todos.md`.
- Check all callers (`lsp` `refs` / `callers`), public entrypoints, wire/storage schemas, edge cases, and targeted tests.
- **Hard deletion gate:** if any replaced or deleted file, symbol, compat shim, parallel path, or legacy mechanism still exists (or was renamed/relocated to dodge a grep), emit `VERDICT: HALT`.

### Lens 2: Principles and DI

- Enforce `system/code.md` (and `<worktree>/code.md`), `trd.md`, and `glossary.md`: `deletions -> simplification -> additions`, primitives reuse, pattern consistency, justified abstractions, CQS (orchestrators vs queries/commands), guard clauses, and no speculative `try/catch` or competing patterns.
- Require `// TODO: <what will be done and why>` directly above any knowingly deferred principle break; emit `VERDICT: HALT` on any `// TODO:` used to dodge a broken contract or test.

### Lens 3: DX, API, and docstrings audit

- Audit public API ergonomics, CLI/config UX, error messages, and `prd.md` + `glossary.md` alignment.
- **Dedicated docstrings audit:** read the deterministic changed-functions manifest (from `outputty build complexity` / `preflight.md` when present, or every changed function in the diff) for **all** changed functions — both **exported and internal**:
  - Missing or stripped docstrings on any changed function trigger `VERDICT: HALT`.
  - Audit every `UNCHANGED` or `UPDATED` docstring for **ASD-STE100** clarity, a **why-first** opening, a realistic `@example` where warranted (never toy input permutations), no redundant `@param` / `@returns` tags that restate the signature, and accuracy against the updated signature and body.

### Lens 4: Semantic hygiene and style

- Account for every diff hunk in `hunks.txt` (flagging dead code, unrelated edits, or unjustified hunks).
- Audit why-not-what comments (ASD-STE100) and whole-word domain naming (including sort comparators, never `a`/`b`).
- Leave lintable style rules to the repo's `.oxlintrc.json` and formatter.

### Lens 5: Complexity

- Dedicated review lens that runs `outputty build complexity --base <branch>` (or reads its identical embedded output in `preflight.md` when already run by `review-prep`).
- Verify hard-fail hotspot or large-delta breaches (`VERDICT: HALT`) and judge minor positive deltas and hotspots to decide whether added complexity is justified or must be simplified before merge.

## 3. Standalone `/skill:review` modes

PR review orchestration (Phase 1-3 `review-prep`, parallel fan-out, `kind: "fix"` loop) lives in `skills/build/SKILL.md`. Standalone `/skill:review` supports two read-only modes:

- **Path / folder audit (`/skill:review <path...>`):** skip PR pre-fetch and fan out read-only `reviewer` subagents in parallel across the named paths using the five lenses and live repo specs above. Spot-check findings against `file:line`, ask unclear cases via `ask`, and return prioritized findings (`file:line`) plus an ordered refactor plan without editing files.
- **Branch-level review (`/skill:review --base <branch>`):** drive a diff + import-graph scoped review via `outputty research fan-out init --mode review --base <branch> --state tmp/review-fan-out.json --topic "<branch> -> <base>"` (pass `--horizontal` only when the user explicitly asks for an unrelated-module sweep). Spawn each level's `reviewer` agents in parallel, advance via `outputty research fan-out advance`, validate findings against `file:line` and runnable checks, and emit prioritized findings with ordered fixes without editing files.

## 4. Verdict and output format

- **Clean pass:** `<= 280` chars (`VERDICT: PASS` + 1-line check proof, no boilerplate).
- **Findings / HALT:** `<= 30` lines and `<= 1,200` chars; list each finding with `file:line`, concrete defect, exact fix, and a **runnable mechanical check**; end the final line with `VERDICT: PASS` or `VERDICT: HALT`.
