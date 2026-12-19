# outputty for pi

The npm package `@outputty/pi`: `skills/` holds the skills pi loads, declared under `package.json`'s `pi` key with the extensions of the pi packages it depends on, `system/rules.md` is the rules file every pi process reads once `~/.pi/agent/AGENTS.md` links to it (`extensions/links.ts` creates that link and the rule links when pi loads the package), and `system/code.md` is the shared coding bar read by `build`, `reviewer`, and repo `review-*` skills (extended by optional `<repo>/code.md`).

## Where things live

- Everything a user reads - the flow, the install, the sessions: `README.md`.
- What is open: the open tickets, each labelled `feature:<slug>`, per the `tracker` skill.
- Behaviour: `__tests__/`.
- Scratch: `tmp/` at the repo root, gitignored.

## Language

- **Build session** - a Herdr pane (`<repo>-builder-<k>`) on Neon at medium effort that compacts before each new ticket (never between stack layers), tracks tickets, layers, reviews, rulings, fixes, and re-planning in the hierarchical `todo_manage` tree (`extensions/outputty/`), builds its tickets sequentially inline in each ticket's worktree via the `build` skill, spawns parallel specialist reviewers directly, validates and fixes findings, merges each PR, keeps the ledger, and asks the user directly via `ask`.
- **Reviewer** - the `reviewer` (Hydrogen medium) and `reviewer-neon` (Neon high escalation) agents in `agents/`: read-only subagents spawned directly in parallel by the build session (one per `.pi/skills/review-<axis>/SKILL.md`) via `@tintinweb/pi-subagents`; they edit nothing, create no `todo` items, and spawn no subagents.
- **Oracle** - the `oracle` agent in `agents/`: a rare last-resort Neon high subagent (target `0` ruling calls on most tickets, capped at `1` per ticket by `extensions/builder-runs.ts`) with two modes: (1) read-only rulings for unresolved cross-cutting HALT/`prd.md`/`trd.md`/`glossary.md` conflicts or twice-failed blockers, and (2) headless auto re-planning (`auto`) via the `plan` skill's Auto mode (opening a Herdr plan tab only when it ends `NEEDS USER`).
- **Scout** - the `scout` agent in `agents/`: a read-only Hydrogen medium subagent for parallel research questions and read-only code audits.
- **Complexity** - `simple`, `standard` or `high`, rated for each layer by `classify.mjs`; the labels `stack`, `no-stack` and `high` override it.
- **Done when** - a ticket's runnable checks, each failing on Base before the build and passing after; the build's whole bar.
- **Ticket**, **Layer**, **Stack**, **Halt** - as the `build` and `plan` skills use them.

## This repo

- **Before a commit**: `pnpm format:check` and `pnpm test`.
- **Version**: for each change to `skills/`, `system/`, `templates/` or `dependencies`, run `pnpm changeset` (patch for a fix, minor for new behaviour), then `pnpm changeset version` in the same PR; merging to `main` publishes to npm, tags `v<version>` and creates the GitHub Release through `.github/workflows/release.yml`.
- **Agents**: `agents/*.md` are `@tintinweb/pi-subagents` agent files, which `package.json`'s `pi.subagents.agents` declares.
- **Dependencies**: a pi package in `dependencies` has each of its `pi` entries listed twice in `package.json`, as `../../<package>/…` and `node_modules/<package>/…`.
- **Reload**: an installed copy picks up a release after `pi update`.
