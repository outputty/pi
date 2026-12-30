---
name: maintain-rules
description: Secondary rule and oxlint maintenance workflow. Processes recurring friction clusters (count >= 2) using deletion -> simplification -> addition, updates .pi/rules/**/*.md and oxlint/structural checks in a dedicated maintenance PR, and runs non-circular evals.
---

# Maintain scoped rules and oxlint checks

Runs as a **dedicated maintenance PR** (never inside a feature ticket PR) when `outputty build friction list` surfaces recurring friction (`count >= 2`), stale/broken `.pi/rules/**/*.md` globs, or mechanical issues ready for `oxlint` / `--rg-zero`.

## 1. Inspect friction & existing rules

1. Run `outputty build friction list` to see recurring friction clusters (`count >= 2`) and any existing `.pi/rules/**/*.md` / `AGENTS.md` validation issues (`> 3 KB` or zero-match `paths:` globs).
2. Read the affected `.pi/rules/**/*.md`, root `AGENTS.md` (which must hold only project-level core principles, never package specifics), and `.oxlintrc.json` / `.pi/setup.json`.

## 2. Apply `deletion -> simplification -> addition`

Process every cluster in strict order — **never add a rule blindly**:

1. **Delete first**:
   - Remove obsolete rules, rules whose `paths:` globs match 0 files, rules whose friction kept recurring despite the rule (proven ineffective), and prose rules that are now enforced mechanically.
2. **Simplify & hoist second**:
   - Merge overlapping `.pi/rules/**/*.md` entries.
   - If the same correction applies across 2+ sibling subfolders, hoist it by widening the `paths:` glob (or moving it to a shared `.pi/rules/<general>.md`) instead of duplicating it.
   - Keep every rule file `<= 3 KB`.
3. **Add last (mechanical first, prose second)**:
   - **Mechanical escalation order** (stop at the cheapest layer that catches the bug):
     1. `--rg-zero` pattern or structural invariant test in `__tests__/`.
     2. Built-in `oxlint` rule in `.oxlintrc.json` (verify 0 unexpected repo-wide regressions first).
     3. Custom `oxlint` JS plugin rule **only** when syntax-aware checking is required; prove it runs well under `1,000 ms` (leaving headroom under `extensions/file-changes.ts`'s 3 s `lintOne` cap).
   - **Prose rule in `.pi/rules/<area>.md`** only when mechanical enforcement cannot express the constraint. Always include repo-relative `paths:` frontmatter globs (e.g. `paths: ["packages/foo/**"]`).

## 3. Non-circular evals (mandatory before opening PR)

1. **Glob & budget validation**: run `outputty build friction validate` and confirm `ok: true` (every `paths:` glob matches `>= 1` repo file, no leading `/` or `./`, and every file is `<= 3 KB`).
2. **Mechanical rule eval**: prove the new `oxlint` rule / `--rg-zero` / test **fails** on a positive violating fixture (or the historical failing code) and **passes** on a negative clean fixture plus full repo `checks.lint` / `pnpm test`.
3. **Prose rule eval**:
   - Confirm entry gate: backed by `>= 2` friction entries (`--proof`) or an explicit user correction.
   - For high-impact rules, run a clean A/B check (`scout` / `reviewer` on the minimal failing diff snippet with vs without the rule) to confirm the rule actually changes the decision.
4. **Ship**: run `pnpm format:check` and `pnpm test`, open one dedicated maintenance PR, and merge cleanly.
