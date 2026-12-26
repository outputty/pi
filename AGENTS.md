# outputty for pi

The npm package `@outputty/pi`: `extensions/index.ts` is the single DI composition root attaching all event-driven modules onto Pi's `pi.events` bus, `skills/` holds the skills pi loads, declared under `package.json`'s `pi` key with the extensions of the pi packages it depends on, `system/rules.md` is the rules file every pi process reads once `<agentDir>/AGENTS.md` links to it (`extensions/links.ts` creates that link and `rules.json` when pi loads the package), and `system/code.md` is the shared coding bar read by `build`, `reviewer`, and repo `review-*` skills (extended by optional `<repo>/code.md`).

## Where things live

- Everything a user reads - the flow, the install, the sessions: `README.md`.
- What is open: the open tickets, each labelled `feature:<slug>`, managed via the `github_ticket` tool.
- Behaviour: `__tests__/`.
- Scratch: `tmp/` at the repo root, gitignored.

## Language

- **Build session** - a Herdr pane (`<repo>-builder-<k>`) configured via `.pi/setup.json` (or inheriting the user's active Pi model) that compacts before each new ticket, tracks tickets, layers, reviews, rulings, fixes, and re-planning in the hierarchical `mcp__piqado__todo_manage` tree (`extensions/outputty/`), builds its ticket in its worktree via the `build` skill, spawns parallel specialist reviewers directly, validates and fixes findings, merges each PR, keeps the ledger, and asks the user directly via `ask`.
- **Reviewer** - the `reviewer` and `reviewer-neon` (escalation role) agents in `agents/`: read-only subagents spawned directly in parallel by the build session (one per `.pi/skills/review-<axis>/SKILL.md`) via `@tintinweb/pi-subagents`; they edit nothing, create no `mcp__piqado__todo_manage` items, and spawn no subagents.
- **Oracle** - the `oracle` agent in `agents/`: a rare last-resort subagent (target `0` ruling calls on most tickets, capped at `1` per ticket by `extensions/builder-runs.ts` / `.pi/setup.json`) with two modes: (1) read-only rulings for unresolved cross-cutting HALT/`prd.md`/`trd.md`/`glossary.md` conflicts or twice-failed blockers, and (2) headless auto re-planning (`auto`) via the `plan` skill's Auto mode (opening a Herdr plan tab only when it ends `NEEDS USER`).
- **Scout** - the `scout` agent in `agents/`: a read-only subagent for parallel research questions and read-only code audits.
- **Complexity** - `simple`, `standard` or `high`, rated for each layer by `classify.ts`; the labels `stack`, `no-stack` and `high` override it.
- **Outcomes & Pre-flight** - a ticket's behavioral contract (positive desired states + negative legacy mechanisms to eliminate); Build Pre-flight reads fresh `prd.md`/`trd.md`/`glossary.md`/`code.md` on live Base and derives runnable checks in `tmp/preflight-plan.md` + `tmp/review-verify.mjs` proved failing on Base before coding.
- **Ticket**, **Layer**, **Stack**, **Halt** - as the `build` and `plan` skills use them.

## This repo

- **Before a commit**: `pnpm format:check` and `pnpm test`.
- **Version**: for each change to `skills/`, `system/`, `templates/` or `dependencies`, run `pnpm changeset` (patch for a fix, minor for new behaviour), then `pnpm changeset version` in the same PR; merging to `main` publishes to npm, tags `v<version>` and creates the GitHub Release through `.github/workflows/release.yml`.
- **Agents**: `agents/*.md` are `@tintinweb/pi-subagents` agent files, which `package.json`'s `pi.subagents.agents` declares.
- **Dependencies**: a pi package in `dependencies` has each of its `pi` entries listed twice in `package.json`, as `../../<package>/…` and `node_modules/<package>/…`.
- **Reload**: an installed copy picks up a release after `pi update`.
