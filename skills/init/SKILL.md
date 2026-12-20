---
name: init
description: 'Sets up a repo for outputty under pi: checks the machine and config, copies templates, drafts AGENTS.md, prd.md, trd.md, and glossary.md, and generates the repo''s direct-fanout review playbook (.pi/skills/review/) and specialist skills (.pi/skills/review-<axis>/SKILL.md). Use for /skill:init, /skill:init review, "set up outputty here", or when a build stops because the repo has no review skill.'
disable-model-invocation: true
---

# Set up a repo for outputty

Sets up the machine once and each repo once for `@outputty/pi`, including the repo's review playbook and specialist skills. `<root>` is the package directory, two folders up from this skill's folder.

**Modes:**

- `/skill:init` - full repo onboarding (sections 1 through 5).
- `/skill:init review` - create or regenerate `.pi/skills/review/` and `.pi/skills/review-*/` only (jump straight to section 4, then section 5).

**Edit scope:** Copied templates belong to the project; on a re-run, print diffs as offers and apply only what the user accepts.

## 1. Check machine & user config

**Verify prerequisites first. Never overwrite existing user config without consent.**

- Run `node scripts/check.ts` (from this skill's folder; pass `--cwd <repo-root>` when running outside repo root). It verifies `pi`, `herdr`, and any models configured in `.pi/setup.json` / `.pi/setup.local.json`. Print any `machine` check that is not `ok` with its `fix`, and stop until resolved.
- Ensure rule symlinks exist (`extensions/links.ts` creates missing ones on pi start; manual commands: `ln -s <root>/system/rules.md ~/.pi/agent/AGENTS.md` and `ln -s <root>/templates/rules.json ~/.pi/agent/rules.json`, which excludes `.claude/rules/`). If another file is there, show it and replace only on the user's yes.
- From the same `check.ts` output, show every `missing` `config` entry (`claude-bridge` safe mode in `auth.json` with `CLAUDE_CODE_SAFE_MODE=1`, `settings.json` `hideThinkingBlock: false` / `hideToolActivity: true`, and `@tintinweb/pi-subagents` defaults in `subagents.json`). On yes, run `node scripts/check.ts --write` (adds missing entries only, keeps `.bak`). Show `differs` entries and leave them untouched.

## 2. Copy repo templates, write `.pi/setup.json` & ignore scratch paths

**Install missing templates only; offer diffs for existing ones.**

- Copy when absent (print diff and ask before updating existing files):
  - `<root>/templates/skills/tracker/` → `.agents/skills/tracker/` (repo tracker skill, including its `package.json` `{ "type": "module" }` so `.ts` scripts run inside any repo)
  - `<root>/templates/ISSUE_TEMPLATE/task.md` and `<root>/templates/PULL_REQUEST_TEMPLATE.md` → `.github/`
- Run `node scripts/detect.ts` (from this skill's folder) to inspect the repo's ecosystem, build/test tools, source roots, existing `.pi/setup.json` / `.pi/setup.local.json`, pre-commit hook, `.gitignore` gaps, and LSP command.
- Walk through and write `.pi/setup.json` on the user's yes (keeping personal/machine overrides in gitignored `.pi/setup.local.json`):
  - **Toolchain & layout:** `ecosystem`, `worktree.link`, `env` (`pathPrepend`, `node`), `sourceRoots`, `docsRoots`, `codingBar`, `test` (`roots`, `projects`, `extraArgs`), `lintExtensions`, `typecheckExtensions`, `checks` (`format`, `formatCheck`, `lint`, `lintOne`, `typecheck`, `testTargeted`, `testRelated`, `bootstrapHint`), and optional `lsp` (`{ command, extensions, languageIds }` or `false`).
  - **Models (`models`):** optional per-workflow overrides (`builder`, `builderFast`, `planner`, `researcher`, `proto`, `orchestrator`, `classifier`, `thinking: { ... }`, plus `build`/`plan`/`research`/`prototype` aliases). Leave `{}` when the repo should inherit the user's active pi model, or ask via `ask` which `<provider>/<model>` entries to pin.
  - **Agents (`agents`):** shared `agents.rules` (appended to every spawned subagent), `agents.oracleMaxRulings` (default `1`), and optional per-role overrides (`reviewer`, `reviewer-neon`, `oracle`, `scout` with `{ model, thinking, rules }`). Ask via `ask` for any repo-specific subagent rules or role models.
  - **Limits (`limits`):** optional overrides (`compactAtTokens`, `compactPromptMaxBytes`, `toolOutputMaxBytes`).
  - **Skills (`skills`):** coding skills (`skills.coding`, e.g. `.pi/skills/typescript/SKILL.md`) and review entrypoint (`skills.review`, default `.pi/skills/review/SKILL.md`).
- Whenever custom `models` or `agents.*.model` entries were added in `.pi/setup.json` or `.pi/setup.local.json`, re-run `node scripts/check.ts --cwd .` so every configured model is verified against `pi --list-models`.
- Set up `.githooks/pre-commit` individually for this repo instead of copying a generic hook: ask what staged checks the repo wants (`format`, `lint`, stray-file checks), draft or generate it from `.pi/setup.json` (`node scripts/pre-commit.ts` to preview, `--write` or edit to customize), mark it executable, and set `git config core.hooksPath .githooks` unless hooks are already configured.
- If the repo uses language-specific rules beyond `system/code.md` (for instance copying `<root>/skills/typescript/SKILL.md` or authoring `.pi/skills/<lang>/SKILL.md`), offer to add them under `.pi/skills/` and list them under `skills.coding` in `.pi/setup.json`.
- Ensure `plans/.gitkeep` exists and `.gitignore` includes `plans/`, `.worktrees/`, `tmp/`, and `.pi/setup.local.json`. Ensure `.pi/setup.json` and `.pi/skills/` are **not** gitignored. If the target repo uses `"type": "commonjs"`, also write `.pi/package.json` (`{ "type": "module" }`) so `.pi/skills/**/*.ts` scripts run cleanly on Node.

## 3. Draft AGENTS.md, prd.md, trd.md, glossary.md & labels

**Keep project docs short, non-overlapping, and owner-approved.**

- Read entry points, tests, lint/typecheck commands, and any existing `AGENTS.md`/`CLAUDE.md`; draft a concise `AGENTS.md` (under ~3 KB: **Where things live**, **Toolchain**, **This repo** - no glossary wall, nothing duplicating `prd.md`, `trd.md`, `glossary.md`, or `docs/`). Write only on the user's yes.
- When absent, draft three root source-of-truth documents from issues, PRs, and docs (writing only on the user's yes), each owning one non-overlapping concern:
  - `prd.md`: example-driven dev-tool spec with `## Vision & Non-Goals`, `## Core Workflows` (illustrative north-star examples, not test-gated so it can illustrate unsolved problems), and `## User-Observable Guarantees`.
  - `trd.md`: technical architecture invariants (package topology & module boundaries, core architecture/DI model, execution lifecycle & state machine, engine/data-plane contracts).
  - `glossary.md`: concise canonical definitions of the repo's domain terms.
- Mention optional `<repo>/code.md` only if the repo has repo-specific coding conventions extending `@outputty/pi`'s `system/code.md`.
- Create tracker labels (`ready`, `priority:high`, `priority:low`, `needs-planning`, `spike`, `stack`, `no-stack`, `high`, `parked`; `feature:<slug>` is created on first feature ticket). Create no project board.

## 4. Set up the repo's review playbook & specialist skills

**Ask the user first, before reading source. Three minimal artefacts, zero overlap, zero `.pi/agents/` files.**

Run this section when `.pi/skills/review/SKILL.md` is missing or when invoked as `/skill:init review`.

### 4a. Ask the user first, before reading the code

Ask with `ask`, one question per call, offering no repo-derived defaults yet:

- **Proof:** what must a review prove before a PR merges, and with which checks?
- **Axes:** which independent specialist lenses should run in parallel (e.g. done-when + breakage, architecture + `trd.md`, DX/public API + `prd.md`, hygiene + simplicity/surgical diff)?
- **Blocking:** which finding tags trigger `VERDICT: HALT`, and which stay `VERDICT: PASS` as fixes?
- **Out of bounds:** what should a review ignore because something else owns it (user docs, formatting, linter `"error"` rules, builder gates)?
- **Budget:** how long may one review take (or no limit)?

Read the confirmed answers back as one short list, write `tmp/review-brief.md`, and build only on what they confirmed.

### 4b. Read the repo against the answers

- **Rules & linter boundaries:** read `prd.md`, `trd.md`, `glossary.md`, optional `code.md` (extending `@outputty/pi`'s `system/code.md`), `AGENTS.md`/`CLAUDE.md`, `.pi/setup.json`, and linter/typecheck/pre-push configs; list linter `"error"` rules so specialists never duplicate them, and note `"warn"` rules new lines must not grow.
- **Public API & surfaces:** check package manifests / exports, public entrypoints, wire/storage schemas, and parity siblings.
- **Checks:** verify the exact commands that prove the brief (targeted tests, build prereqs, scripts) and note what passing output looks like.
- Ask the user only what cannot be observed from code. If the checkout fails to build or checks fail to run, fix or report it before writing anything.

### 4c. Write the skills and helper script

Write three artefacts under `.pi/skills/` with no placeholders, ensure `.pi/skills/` is **not** gitignored, and create **no `.pi/agents/` files** (`@outputty/pi`'s `agents/reviewer.md` runs in untrusted worktrees, stays read-only, and creates no `mcp__piqado__todo_manage` items):

1. **Hunk helper script** `.pi/skills/review/scripts/hunks.ts`:
   - Copy [references/hunks.ts](references/hunks.ts), make it executable, and adapt `userDocs` for any repo-specific out-of-bounds paths.
2. **Specialist review skills** `.pi/skills/review-<axis>/SKILL.md` (one per confirmed axis, typically 3-4):
   - Frontmatter: `name: review-<axis>` and a concise `description` naming scope, tags, and HALT/PASS role. Never set `disable-model-invocation: true` on specialist skills.
   - Give each specialist its own **Strict Out of Bounds** (zero overlap with linter `"error"` rules, builder gates, user docs, or sibling specialists), concrete commands to run in the prompt's `Worktree`, and exact output (`Done when` + `Fact` + `Findings` for done-when/breakage; `Findings` for others).
   - Reference `@outputty/pi`'s `system/code.md` (and optional `<repo>/code.md` override) instead of duplicating coding-standard prose in each specialist skill, citing `code.md:<line>` for violations (primitives reuse, pattern consistency, justified abstractions, competing patterns, surgical diffs). Instruct public API/DX specialists to audit against `prd.md:<n>` + `glossary.md`, and architectural/DI specialists to audit against `trd.md:<n>` + `glossary.md`.
   - State clearly that the reviewer edits nothing, creates no `mcp__piqado__todo_manage` items, and spawns no subagents.
3. **Review playbook** `.pi/skills/review/SKILL.md`:
   - Frontmatter: write `.pi/skills/review/SKILL.md` with frontmatter `name: review` and a description naming the repo, specialist skills, HALT gate, PR review trigger, and folder audit mode.
   - **Out of bounds:** user docs, builder-only sweeps (whole-repo test/dead-code gates), and linter `"error"` rules. Cite `$TMP_DIR/preflight.md` for configured typecheck, lint, and `--rg-zero` outputs instead of claiming `skipped - owned by the builder`.
   - **Phase 1 - Pre-fetch shared context (once):** run `review-prep.ts --pr <pr> --ticket <n> --base <branch> --todos-file tmp/todos.md` inside `<worktree>` to populate `$TMP_DIR` with `diff.patch`, `<= 7 KB` `diffs/*.patch` chunks, `hunks.txt`, `todos.md`, `preflight.md`, and `brief.md` (`## Coding Bar & Specs` + `## Environment & Test Paths`).
   - **Phase 2 - Direct parallel specialist fanout:** list every `.pi/skills/review-<axis>/SKILL.md` axis so the build session spawns all of them in **one turn** with `Agent({ subagent_type: "reviewer", name: "review-<axis>", description: "PR <pr> <axis> review", prompt: "Worktree: <abs-worktree>\nSkill: <abs-worktree>/.pi/skills/review-<axis>/SKILL.md\nPR: <pr>, Ticket: #<n>, tmpDir: <$TMP_DIR>\nLoad the bundle via the codemode snippet in brief.md in 1 turn, honor Ticket Comments & Known Base Failures, keep output <= 30 lines / <= 1,200 chars, edit nothing and create no todos, and always end with VERDICT: PASS or VERDICT: HALT." })` (use `subagent_type: "reviewer-neon"` when `complexity: high`, stacked, or heavy escalation is requested - actual model/thinking/rules come from `.pi/setup.json`), then ends its turn for grouped completion wakeup. Retry a failed specialist **only** once (optionally using `reviewer-neon`).
   - **Phase 3 - Validate, create finding steps, fix & re-verify:** spot-check every candidate finding by actually reading `file:line`, diff hunk, `prd.md:<n>`, `trd.md:<n>`, `glossary.md:<n>`, or command output; drop proven false positives, Out of Bounds leaks, size-only halts, and re-litigated Decisions; deduplicate (higher severity + combined proof); order by priority; apply the HALT gate; remove `$TMP_DIR` (`rm -rf "$TMP_DIR"`). Create **one individual `kind: "fix"` todo step (with its own Definition of Done) per surviving finding**, fix clear local bugs and `prd.md` / `trd.md` / `glossary.md` violations directly (one commit per finding), settle routine `needs a ruling` items via `blocked.md` section 1, and whenever a non-user-input `VERDICT: HALT` or added engineering work needs execution, add a new `kind: "layer"` todo with specific runnable end-state conditions, update `#<n>` via `gh issue edit`, and complete it in the same ticket. Defer into `#<m>` (`needs-planning`) and finish `#<n>` as-is (`blocked.md` section 2) **only** when user input is genuinely required.
   - **Folder audit mode (standalone read-only audit):** when invoked on file/folder paths instead of a PR (e.g. `/skill:review src/foo` or `"audit src/foo"`), skip PR pre-fetch and fan out the same `.pi/skills/review-<axis>/SKILL.md` specialists in parallel over the named paths against `system/code.md`, optional `<repo>/code.md`, `prd.md`, `trd.md`, `glossary.md`, and `AGENTS.md`, validate findings, ask unclear cases via `ask`, and return findings with `file:line` plus an ordered refactor plan without editing files.
   - **Finding line format:** `<tag> <file:line> - <what> - proof: <command and output, or quoted line> - fix: <the change>` (add `- needs a ruling` if unsettled by the ticket).
   - **Verdict:** `VERDICT: HALT` when a surviving finding blocks the merge as the brief defines blocking, else `VERDICT: PASS`.

Copy these build contract lines verbatim into `.pi/skills/review/SKILL.md`:

- The review input is `PR <pr>, ticket <n>[, from <branch>][, earlier <pr>,<pr>]`.
- Specialist `reviewer` subagents edit nothing in the repository worktree, create no `mcp__piqado__todo_manage` items, spawn no subagents, and ask the user nothing.
- The build session runs this playbook directly: it pre-fetches shared context (`review-prep.ts`), fans out parallel `reviewer` (or `reviewer-neon`) subagents (one per `.pi/skills/review-*/SKILL.md`), validates their findings, creates an individual `kind: "fix"` todo step per surviving finding, fixes clear local findings and settles routine rulings itself, escalates to `oracle` only as a rare last resort on unresolved cross-cutting HALT conflicts, and re-verifies on final `HEAD` (`step-check.ts --base <branch> --typecheck --test ...`).
- Re-run affected reviewers whenever a `VERDICT: HALT` fix alters architecture or >20 lines before merging.

### 4d. Prove the review playbook on a merged PR

- A skill never run is a draft. Run the full playbook end-to-end on a recent merged PR (`tmpDir` pre-fetch → parallel `reviewer` fanout → validate/deduplicate → cleanup → verdict).
- Show the report and ask whether its findings match what the user would flag; fix discrepancies and re-run until they match.

## 5. Verify & hand over

**Run every command cited in `AGENTS.md` before opening the PR.**

- Run every command listed in `AGENTS.md` and verify it passes.
- Commit on a dedicated branch (`chore/outputty-init`, or `chore/review-skill` for `/skill:init review`) and open a PR in `.github/PULL_REQUEST_TEMPLATE.md` shape with the proof run under **How to verify**.
- Tell the user every build now reviews directly with `.pi/skills/review/` and `.pi/skills/review-*/` and they tune reviews by editing them.
