# outputty for pi

The npm package `@outputty/pi`: `extensions/index.ts` is the DI composition root attaching modules onto Pi's `pi.events` bus; `skills/` holds Pi skills declared in `package.json`; `system/rules.md` is linked from `<agentDir>/AGENTS.md` (`extensions/links.ts`); `system/code.md` is the shared coding bar read by `build`, `review`, and `reviewer` (extended by optional `<repo>/code.md`).

## Where things live

- User flow, install, sessions: `README.md`.
- Open tickets (`feature:<slug>`): managed via `github_ticket`.
- Behaviour: `__tests__/`.
- Scratch (gitignored): `tmp/`.

## Language

- **Build session** - a Herdr pane (`<repo>-builder-<k>`) via `.pi/setup.json` (or active Pi model) that compacts before each ticket, tracks work in `mcp__piqado__todo_manage`, builds via `build`, spawns parallel `reviewer`s, fixes findings, merges PRs, updates the ledger, and asks via `ask`.
- **Reviewer** - `reviewer` and `reviewer-neon` in `agents/`: read-only subagents spawned in parallel by the build session (using `@outputty/pi`'s shared `review` skill `skills/review/SKILL.md` and its five lenses against live repo specs); they edit nothing, create no todos, and spawn no subagents.
- **Oracle** - `oracle` in `agents/`: rare last-resort subagent (target `0`, max `1` ruling per ticket) for unresolved cross-cutting HALT/spec conflicts or headless `plan` Auto mode.
- **Scout** - `scout` in `agents/`: read-only subagent for parallel research and code audits.
- **Complexity** - `simple`, `standard`, or `high` per layer (`classify.ts`); labels `stack`, `no-stack`, and `high` override.
- **Outcomes & Pre-flight** - behavioral contract (positive desired states + negative legacy mechanisms to eliminate); Pre-flight reads fresh `prd.md`/`trd.md`/`glossary.md`/`code.md` on Base and proves `tmp/preflight-plan.md` + `tmp/review-verify.mjs` fail on Base before coding.
- **Ticket**, **Layer**, **Stack**, **Halt** - as used by `build` and `plan`.

## This repo

- **Before a commit**: `pnpm format:check` and `pnpm test`.
- **Version**: for changes to `skills/`, `system/`, `templates/`, or `dependencies`, run `pnpm changeset` (patch for fix, minor for new behaviour) and `pnpm changeset version` in the same PR; merging to `main` publishes via `.github/workflows/release.yml`.
- **Agents**: `agents/*.md` are `@tintinweb/pi-subagents` files declared in `package.json` `pi.subagents.agents`.
- **Dependencies**: list each pi dependency's `pi` entries twice in `package.json` (`../../<package>/…` and `node_modules/<package>/…`).
- **Reload**: installed copies pick up releases after `pi update`.
