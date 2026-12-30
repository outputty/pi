---
name: init
description: 'Sets up a repo for outputty under pi: checks the machine and config, copies templates, and drafts AGENTS.md, prd.md, trd.md, and glossary.md. Reviews use @outputty/pi''s shared review skill directly. Use for /skill:init or "set up outputty here".'
disable-model-invocation: true
---

# Set up a repo for outputty

Sets up the machine once and each repo once for `@outputty/pi`. `<root>` is the package directory, two folders up from this skill's folder. Reviews use `@outputty/pi`'s shared `review` skill directly against the repo's live specs and config — do not create repo-local review skills or helper scripts.

**Edit scope:** Copied templates belong to the project; on a re-run, print diffs as offers and apply only what the user accepts.

## 1. Check machine & user config

**Verify prerequisites first. Never overwrite existing user config without consent.**

- Run `outputty init check` (pass `--cwd <repo-root>` when running outside repo root). It verifies `pi`, `herdr`, and any models configured in `.pi/setup.json` / `.pi/setup.local.json`. Print any `machine` check that is not `ok` with its `fix`, and stop until resolved.
- Ensure rule symlinks exist (`extensions/links.ts` creates missing ones on pi start, or run `outputty init check --link` to link `~/.pi/agent/AGENTS.md` -> `<root>/system/rules.md` and `~/.pi/agent/rules.json` -> `<root>/templates/rules.json`). If another file is there (`conflict`), show it and replace only on the user's yes.
- From the same `outputty init check` output, show every `missing` `config` entry (`claude-bridge` safe mode in `auth.json` with `CLAUDE_CODE_SAFE_MODE=1`, `settings.json` `hideThinkingBlock: false`, and `@tintinweb/pi-subagents` defaults in `subagents.json`). On yes, run `outputty init check --write` (adds missing entries only, keeps `.bak`, refuses invalid JSON). Show `differs` entries and leave them untouched.

## 2. Copy repo templates, write `.pi/setup.json` & ignore scratch paths

**Install missing templates only; offer diffs for existing ones.**

- Run `outputty init scaffold` to preview, then `outputty init scaffold --write` to copy missing templates (`<root>/templates/ISSUE_TEMPLATE/task.md` and `<root>/templates/PULL_REQUEST_TEMPLATE.md` -> `.github/`), ensure `plans/.gitkeep` exists, add `plans/`, `.worktrees/`, `tmp/`, and `.pi/setup.local.json` to `.gitignore`, and write `.pi/package.json` (`{ "type": "module" }`) when the repo uses `"type": "commonjs"`. For existing templates reported as `differs`, print the diff and apply only what the user accepts. Ensure `.pi/setup.json` and `.pi/skills/` are **not** gitignored.
- Run `outputty init detect` to inspect the repo's ecosystem, build/test tools, source roots, existing `.pi/setup.json` / `.pi/setup.local.json`, pre-commit hook, `.gitignore` gaps, and LSP command.
- Walk through and write `.pi/setup.json` on the user's yes (keeping personal/machine overrides in gitignored `.pi/setup.local.json`):
  - **Toolchain & layout:** `ecosystem`, `worktree.link`, `env` (`pathPrepend`, `node`), `sourceRoots`, `docsRoots`, `codingBar`, `test` (`roots`, `projects`, `extraArgs`), `lintExtensions`, `typecheckExtensions`, `checks` (`format`, `formatCheck`, `lint`, `lintOne`, `typecheck`, `testTargeted`, `testRelated`, `bootstrapHint`), and optional `lsp` (`{ command, extensions, languageIds }` or `false`).
  - **Models (`models`):** optional per-workflow overrides (`builder`, `builderFast`, `planner`, `researcher`, `proto`, `orchestrator`, `classifier`, `thinking: { ... }`, plus `build`/`plan`/`research`/`prototype` aliases). Leave `{}` when the repo should inherit the user's active pi model, or ask via `ask` which `<provider>/<model>` entries to pin.
  - **Agents (`agents`):** shared `agents.rules` (appended to every spawned subagent), `agents.oracleMaxRulings` (default `1`), and optional per-role overrides (`reviewer`, `reviewer-neon`, `oracle`, `scout` with `{ model, thinking, rules }`). Ask via `ask` for any repo-specific subagent rules or role models.
  - **Limits (`limits`):** optional overrides (`compactAtTokens`, `compactPromptMaxBytes`, `toolOutputMaxBytes`).
  - **Skills (`skills`):** optional coding skills (`skills.coding`, e.g. `.pi/skills/typescript/SKILL.md`). Reviews use `@outputty/pi`'s shared `review` skill directly.
- Whenever custom `models` or `agents.*.model` entries were added in `.pi/setup.json` or `.pi/setup.local.json`, re-run `outputty init check --cwd .` so every configured model is verified against `pi --list-models`.
- Set up `.githooks/pre-commit` individually for this repo instead of copying a generic hook: ask what staged checks the repo wants (`format`, `lint`, stray-file checks), preview with `outputty init pre-commit`, then run `outputty init pre-commit --write` (writes `.githooks/pre-commit`, sets mode `0o755`, and configures `core.hooksPath` when unset; edit `.githooks/pre-commit` to customize further).
- If the repo uses language-specific rules beyond `system/code.md` (for instance copying `<root>/skills/typescript/SKILL.md` or authoring `.pi/skills/<lang>/SKILL.md`), offer to add them under `.pi/skills/` and list them under `skills.coding` in `.pi/setup.json`.

## 3. Draft AGENTS.md, prd.md, trd.md, glossary.md & labels

**Keep project docs short, non-overlapping, and owner-approved.**

- Read entry points, tests, lint/typecheck commands, and any existing `AGENTS.md`/`CLAUDE.md`; draft a concise `AGENTS.md` (under ~3 KB: **Where things live**, **Toolchain**, **This repo** - no glossary wall, nothing duplicating `prd.md`, `trd.md`, `glossary.md`, or `docs/`). Write only on the user's yes.
- When absent, draft three root source-of-truth documents from issues, PRs, and docs (writing only on the user's yes), each owning one non-overlapping concern:
  - `prd.md`: example-driven dev-tool spec with `## Vision & Non-Goals`, `## Core Workflows` (illustrative north-star examples, not test-gated so it can illustrate unsolved problems), and `## User-Observable Guarantees`.
  - `trd.md`: technical architecture invariants (package topology & module boundaries, core architecture/DI model, execution lifecycle & state machine, engine/data-plane contracts).
  - `glossary.md`: concise canonical definitions of the repo's domain terms.
- Mention optional `<repo>/code.md` only if the repo has repo-specific coding conventions extending `@outputty/pi`'s `system/code.md`.
- Bootstrap standard tracker labels (`ready`, `priority:high`, `priority:low`, `needs-planning`, `spike`, `stack`, `no-stack`, `high`, `parked`; `feature:<slug>` is created on first feature ticket) by running `outputty init labels`. Create no project board.

## 4. Verify & hand over

**Run every command cited in `AGENTS.md` before opening the PR.**

- Run every command listed in `AGENTS.md` and verify it passes.
- Commit on a dedicated branch (`chore/outputty-init`) and open a PR in `.github/PULL_REQUEST_TEMPLATE.md` shape with the proof run under **How to verify**.
- Tell the user the repo is initialized and that builds and reviews use `@outputty/pi`'s shared `review` skill directly against the repo's live specs (`prd.md`, `trd.md`, `glossary.md`, `code.md`, `AGENTS.md`, `.oxlintrc.json`).
