---
name: init
description: "Sets up a repo for outputty under pi: checks the pi packages and logins, copies the repo templates, and drafts the repo's AGENTS.md and principles.md with its owner. Run once per repo."
disable-model-invocation: true
---

# init

The outputty package supplies the skills, and its `system/rules.md` is every pi session's and subagent's user-level `AGENTS.md`; init sets up the machine once and each repo once. `<root>` is the outputty package, two folders up from this skill's folder.

## Steps

- [ ] 1. Check the machine: `pi list` shows `npm:@outputty/pi` (else `PI_SERVER_NODE_VERSION=24.23.0 pi install npm:@outputty/pi`), which brings `@tigorhutasuhut/pi-rules`, `pi-claude-bridge`, `pi-antigravity-acp-provider`, `pi-better-subagents`, `@juicesharp/rpiv-ask-user-question`, `@juicesharp/rpiv-todo`, `@narumitw/pi-goal`, `pi-background-tasks`, `pi-lens` and `pi-web-access`; `herdr integration status` shows `pi` current (else `herdr integration install pi`); `claude auth status` is logged in, and `pi --list-models` lists `claude-bridge/claude-sonnet-5-5` and `antigravity-acp/gemini-4-neon`. Print each missing piece with the command that adds it, and stop until the user has run them.
- [ ] 2. Link the rules: `~/.pi/agent/AGENTS.md` is a symlink to `<root>/system/rules.md`, so every pi process, subagents included, reads them and a `git pull` of the package updates them. Each file in `<root>/templates/rules/` is linked into `~/.pi/agent/rules/`, and `<root>/templates/rules.json` to `~/.pi/agent/rules.json`, which leaves Claude Code's user rules out of pi. outputty's extension creates each missing link when pi starts; to create one by hand: `ln -s <root>/system/rules.md ~/.pi/agent/AGENTS.md`, `mkdir -p ~/.pi/agent/rules && ln -s <root>/templates/rules/typescript.md ~/.pi/agent/rules/typescript.md`, `ln -s <root>/templates/rules.json ~/.pi/agent/rules.json`; when another file is there, show it and replace it only on the user's yes.
- [ ] 3. Check the subagent wiring in `~/.pi/agent/settings.json`: `piBetterHarness.subagents.providerExtensions` maps `claude-bridge` to `["npm:pi-claude-bridge", "npm:@tigorhutasuhut/pi-rules"]` and `antigravity-acp` to `["npm:pi-antigravity-acp-provider", "npm:@tigorhutasuhut/pi-rules"]`, and `toolExtensions` maps `todo` to `npm:@juicesharp/rpiv-todo`, so a child loads its model, the rules and its todo list. Check that `~/.pi/agent/auth.json` gives `claude-bridge` the `env` `CLAUDE_CODE_SAFE_MODE=1`, so Claude Code's own plugins, hooks and output style stay out of pi. Show each missing entry and write it only on the user's yes.
- [ ] 4. Copy repo-level templates when absent: `<root>/templates/ISSUE_TEMPLATE/task.md` and `<root>/templates/PULL_REQUEST_TEMPLATE.md` → `.github/`, and `<root>/templates/githooks/pre-commit` → `.githooks/pre-commit` (executable; set `git config core.hooksPath .githooks` unless the repo already configures hooks). An existing copy that differs is an offer: print the diff and apply only on the user's yes.
- [ ] 5. Ensure `plans/.gitkeep` exists, and `plans/` and `.worktrees/` are ignored.
- [ ] 6. Read the repo (docs, entry points, tests, lint/typecheck commands, git history, existing `AGENTS.md`/`CLAUDE.md`) and draft the repo's `AGENTS.md` with **Where things live**, **Language**, and **This repo**; write only on the user's yes.
- [ ] 7. If the repo has no root `principles.md`, draft it from issues, PRs, and docs and write only on the user's yes.
- [ ] 8. Create tracker labels (`ready`, `priority:high`, `priority:low`, `needs-planning`, `spike`, `stack`, `no-stack`, `high`, `parked`) and record the GitHub Project board IDs under **This repo**.
- [ ] 9. Run every command cited in the drafted `AGENTS.md` before opening the `chore/outputty-init` PR.

## Do

- Treat every copied template as owned by the project; on a re-run, show template diffs as offers and merge only the ones the user accepts.
