---
name: herdr
description: 'Opens pi sessions in Herdr tabs and panes for plan, prototype, research, build and orchestrator flows, and messages running sessions with herdr agent prompt. Use for /skill:herdr, "start a planning session", "open a planning session", "open a build session", or whenever a session needs a dedicated tab to separate contexts.'
---

# Open a pi session in Herdr

Each plan, prototype, research and build runs in its own interactive pi session, so the user can watch and answer it. This skill starts those sessions inside [Herdr](https://herdr.dev) with `scripts/session.mjs`, and messages sessions with `herdr agent prompt`.

## Steps

1. **Outside Herdr, print the command and stop.** When `test "${HERDR_ENV:-}" = 1` fails, print the `pi` command `scripts/session.mjs` outputs and stop.
2. **Run `node scripts/session.mjs <case> <flags>` from this skill's folder immediately — do not investigate first.** Pass the user's request and any ticket, PR, or branch refs already in context straight into `--idea`/`--topic` and pass `--base <branch>` when targeting a feature branch instead of `main`. The script creates or reuses `<repo-root>/.worktrees/<name>` from `origin/<base>`, opens the Herdr tab or split pane with `--cwd <worktree>`, starts `herdr agent start <name> --kind pi --pane <id> -- <pi args>`, then sends the first message (`/skill:<name> …`) with `herdr agent prompt`. Let the new session do the code/diff/issue investigation in its own context.
3. **Verify the session appears in `herdr agent list`.** On an empty pane, retry once and report.
4. **Message sibling sessions with `herdr agent prompt <target> "<message>"`.** Pass `--wait` when waiting for an idle/done state.

## Cases

- **Build** (agents tab): `build --ticket <n> --feature <branch>` (`--go-ahead` optional), which sends `/skill:build <n> Feature branch: <branch>`
- **Build loop** (agents tab): `build-loop --feature <branch>` (`--go-ahead` optional), which sends `/skill:build Feature branch: <branch>`: every buildable ticket
- **Orchestrator** (agents tab, primary checkout): `orchestrator [--prompt "<line>"]`
- **Research** (own tab): `research --slug <slug> --topic "<topic>" [--base <branch>]`
- **Plan** (own tab): `plan --ticket <n> --why "<why>" --what "<what>" [--base <branch>]` or `plan --idea "<idea>" --slug <slug> [--base <branch>]`; `plan --ticket <n> --fork <session file> [--base <branch>]` continues a headless `oracle` auto-plan run and asks the user what it left open
- **Prototype** (own tab): `proto --ticket <n> [--base <branch>]` or `proto --slug <slug> --idea "<idea>" [--base <branch>]`

## Screen layout

The `(agents)` tab keeps `<repo>-orchestrator` in the left column and stacks `<repo>-builder-<k>` panes on the right (`--direction right` for the first build session, `--direction down` for later ones). Plan, prototype and research sessions each open in their own tab.

## Guardrails

- Prefix every agent name with `<repo>-` for build sessions and the orchestrator: Herdr agent names are workspace-global.
- Never start a `build` or `build-loop` from a `plan`, `proto` or `research` session (`session.mjs` enforces this).
- Use `herdr agent prompt <target> "<msg>"` for `READY #<n>`, `GO-AHEAD <branch>` and `STOP <branch>` handoffs. A build session asks the user its questions with `ask`, in its own questions window.
