---
name: init
description: 'Sets up a repo for outputty under pi: checks the pi packages and logins, copies the repo templates, and drafts the repo''s AGENTS.md and principles.md with its owner. Use for /skill:init, "set up outputty here", or when a repo has no outputty setup yet. Run once per repo.'
disable-model-invocation: true
---

# Set up a repo for outputty

The outputty package supplies the skills, and its `system/rules.md` is every pi session's and subagent's user-level `AGENTS.md`; init sets up the machine once and each repo once. `<root>` is the outputty package, two folders up from this skill's folder.

## Steps

1. **Check the machine.** Run `node scripts/check.mjs` (from this skill's folder). Print each `machine` check that is not `ok` with its `fix`, and stop until the user has run them.
2. **Link the rules.** `~/.pi/agent/AGENTS.md` is a symlink to `<root>/system/rules.md`, and `~/.pi/agent/rules.json` to `<root>/templates/rules.json`, which leaves Claude Code's user and repo `.claude/rules/` out of pi. outputty's extension creates each missing link when pi starts; to create one by hand: `ln -s <root>/system/rules.md ~/.pi/agent/AGENTS.md`, `ln -s <root>/templates/rules.json ~/.pi/agent/rules.json`; when another file is there, show it and replace it only on the user's yes.
3. **Check pi's config from the same output.** Show each `config` entry that is `missing` (`claude-bridge`'s entries in `auth.json` with `CLAUDE_CODE_SAFE_MODE=1`, `hideThinkingBlock: false` and `hideToolActivity: true` in `settings.json`, `@tintinweb/pi-subagents` defaults in `subagents.json`: `backgroundByDefault: true`, `defaultJoinMode: "smart"`, `workflowsEnabled: false`, `schedulingEnabled: false`, `maxSubagentDepth: 1`, `toolDescriptionMode: "compact"`, `fallbackSubagent: "none"`, and `antigravity-acp-provider/config.json`: `toolActivity: "full"` and `disabledTools` disabling Antigravity's built-in file tools `view_file`, `write_to_file`, `replace_file_content`, `multi_replace_file_content`, `read_file`, `write_file` so file operations route through Pi's native `read`/`write`/`edit` tools with live progress and diffs), and on the user's yes run `node scripts/check.mjs --write`, which adds only those and keeps a `.bak`. Show a `differs` entry and leave it.
4. **Copy the repo-level templates when absent.** `<root>/templates/skills/tracker/` → `.agents/skills/tracker/`, the repo's own tracker skill, which pi loads once the user trusts the repo; `<root>/templates/ISSUE_TEMPLATE/task.md` and `<root>/templates/PULL_REQUEST_TEMPLATE.md` → `.github/`, and `<root>/templates/githooks/pre-commit` → `.githooks/pre-commit` (executable; set `git config core.hooksPath .githooks` unless the repo already configures hooks). An existing copy that differs is an offer: print the diff and apply only on the user's yes.
5. **Ensure `plans/.gitkeep` exists, and `plans/` and `.worktrees/` are ignored.**
6. **Draft the repo's `AGENTS.md`.** Read the repo (entry points, tests, lint/typecheck commands, existing `AGENTS.md`/`CLAUDE.md`) and draft a short `AGENTS.md` (under ~3 KB: **Where things live**, **Toolchain**, and **This repo** — no glossary wall and nothing that duplicates `principles.md` or `docs/`); write only on the user's yes.
7. **Draft a root `principles.md` when the repo has none.** Draft it from issues, PRs, and docs and write only on the user's yes.
8. **Create the tracker labels.** `ready`, `priority:high`, `priority:low`, `needs-planning`, `spike`, `stack`, `no-stack`, `high`, `parked`; a `feature:<slug>` label is created when the first ticket of a feature is filed. Set up no project board.
9. **Offer `/skill:create-review-skill` when the repo has no `.pi/skills/review/SKILL.md`.** Every build reviews PRs with that skill.
10. **Run every command cited in the drafted `AGENTS.md` before opening the `chore/outputty-init` PR.**

## Edit scope

Every copied template is owned by the project; on a re-run, show template diffs as offers and merge only the ones the user accepts.
