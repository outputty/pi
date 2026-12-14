# outputty for pi

The npm package `@outputty/pi`: `skills/` holds the skills pi loads, declared under `package.json`'s `pi` key with the extensions of the pi packages it depends on, and `system/rules.md` is the rules file every pi process reads once `~/.pi/agent/AGENTS.md` links to it; `extensions/links.ts` creates that link and the rule links when pi loads the package.

## Where things live

- Everything a user reads - the flow, the install, the sessions: `README.md`.
- What is open: the open tickets, each labelled `feature:<slug>`, per the `tracker` skill.
- Behaviour: `__tests__/`.
- Scratch: `tmp/` at the repo root, gitignored.

## Language

- **Build session** - a session on its own worktree, on Hydrogen, that lists its tickets as todos, unwraps each when reached, and starts a builder per layer; it writes no code.
- **Coordinator** - the build session in its role of starting builders, answering their questions, merging, keeping the ledger and asking the user.
- **Builder** - the `builder` agent in `agents/`: builds one layer with the `ticket` skill, on Hydrogen at medium effort for every layer; starts its one review and fixes what it finds, and asks the coordinator with `contact_supervisor`. Not the Herdr pane `<repo>-builder-<k>`, which is a build session.
- **Planner** - the `planner` agent in `agents/`: plans a ticket sent back to planning without the user, in the `plan` skill's auto mode, on Neon; the coordinator starts it, and forks a plan tab from its run only when it ends `NEEDS USER`.
- **Layer review** - the `review` agent a builder starts on its layer's PR: Neon at medium in coordinator mode, fanning out in parallel to read-only `review` workers on Hydrogen at medium (each loading one `.pi/skills/review-*/SKILL.md` specialist skill), validating their findings and editing nothing.
- **Blocker review** - the `oracle` subagent a builder or coordinator starts to rule on a blocker, on Neon at high effort; what it cannot settle goes to the user in the build pane.
- **Complexity** - `simple`, `standard` or `high`, rated for each layer by `classify.mjs`; the labels `stack`, `no-stack` and `high` override it.
- **Done when** - a ticket's runnable checks, each failing on Base before the build and passing after; the builder's whole bar.
- **Ticket**, **Layer**, **Stack**, **Halt**, **Principles** - as the `build`, `ticket` and `plan` skills use them.

## This repo

- **Before a commit**: `pnpm format:check` and `pnpm test`.
- **Version**: for each change to `skills/`, `system/`, `templates/` or `dependencies`, run `pnpm changeset` (patch for a fix, minor for new behaviour), then `pnpm changeset version` in the same PR; merging to `main` publishes to npm, tags `v<version>` and creates the GitHub Release through `.github/workflows/release.yml`.
- **Agents**: `agents/*.md` are pi-subagents agent files, which `package.json`'s `pi.subagents.agents` declares.
- **Dependencies**: a pi package in `dependencies` has each of its `pi` entries listed twice in `package.json`, as `../../<package>/…` and `node_modules/<package>/…`.
- **Reload**: an installed copy picks up a release after `pi update`.
