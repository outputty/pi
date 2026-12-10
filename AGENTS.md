# outputty for pi

The npm package `@outputty/pi`: `skills/` holds the skills pi loads, declared under `package.json`'s `pi` key with the extensions of the pi packages it depends on, and `system/rules.md` is the rules file every pi process reads once `~/.pi/agent/AGENTS.md` links to it; `extensions/links.ts` creates that link and the rule links when pi loads the package.

## Where things live

- Everything a user reads - the flow, the install, the sessions: `README.md`.
- What is open: the tickets on the board, per the `tracker` skill.
- Behaviour: `__tests__/`.
- Scratch: `tmp/` at the repo root, gitignored.

## Language

- **Build session** - a session on its own worktree, under a `/goal`, that lists its tickets as todos, unwraps each when reached, and starts a builder per layer; it writes no code.
- **Coordinator** - the build session in its role of starting builders, answering their questions, merging, keeping the ledger and asking the user.
- **Builder** - the `builder` agent in `agents/`: builds one layer with the `ticket` skill, on Sonnet at low effort, or Opus at low effort for a `high` layer; starts its reviews, fixes their findings, reports its progress to the coordinator with `intercom` and asks it with `contact_supervisor`. Not the Herdr pane `<repo>-builder-<k>`, which is a build session.
- **Layer review** - the `review` agent a builder starts on its layer's PR: Neon at medium, Opus at medium when Neon fails.
- **Master review** - the `review` agent the last layer's builder starts over the whole ticket's branch against the base its first layer targets: Opus at high effort, Fable at high effort when any layer is `high`.
- **Blocker review** - the `oracle` subagent the coordinator starts to rule on a builder's question, on the master-review model; what it cannot settle goes to the user in the build pane.
- **Complexity** - `simple`, `standard` or `high`, rated for each layer by `classify.mjs`; the labels `stack`, `no-stack` and `high` override it.
- **Ticket**, **Layer**, **Stack**, **Implementation criteria**, **Halt**, **Principles** - as the `build`, `ticket` and `plan` skills use them.

## This repo

- **Before a commit**: `pnpm format:check` and `pnpm test`.
- **Version**: for each change to `skills/`, `system/`, `templates/` or `dependencies`, run `pnpm changeset` (patch for a fix, minor for new behaviour), then `pnpm changeset version` in the same PR; merging to `main` publishes to npm, tags `v<version>` and creates the GitHub Release through `.github/workflows/release.yml`.
- **Agents**: `agents/*.md` are pi-subagents agent files, which `package.json`'s `pi.subagents.agents` declares.
- **Dependencies**: a pi package in `dependencies` has each of its `pi` entries listed twice in `package.json`, as `../../<package>/…` and `node_modules/<package>/…`.
- **Reload**: an installed copy picks up a release after `pi update`.
