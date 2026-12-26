---
name: herdr
description: 'Opens pi sessions in Herdr tabs and panes for plan, prototype, research, build and orchestrator flows, and messages running sessions with herdr agent prompt. Use for /skill:herdr, "start a planning session", "open a planning session", "open a build session", or whenever a session needs a dedicated tab to separate contexts.'
---

# Open a pi session in Herdr

Starts isolated interactive pi sessions (`plan`, `proto`, `research`, `build`, `orchestrator`) in [Herdr](https://herdr.dev) via `outputty herdr session` (`cli/herdr/session.ts`) and messages running sessions via `herdr agent prompt`.

## 1. Launch immediately - do not investigate first

**Separate contexts fast. Let the new session read the code, diffs, and tickets.**

- Outside Herdr (`test "${HERDR_ENV:-}" = 1` fails), print the `pi` command `outputty herdr session` outputs and stop.
- When asked to `"start a planning session"` (or open any dedicated session), run `outputty herdr session <case> <flags>` from this skill's folder immediately - do not investigate first.
- Pass the user's request plus any ticket, PR, or branch refs already in context straight into `--idea` / `--topic`, and pass `--base <branch>` when targeting a feature branch instead of `main`.
- `outputty herdr session` creates/reuses `<repo-root>/.worktrees/<name>` from `origin/<base>`, opens the Herdr tab or pane, runs `herdr agent start <name> --kind pi --pane <id> -- <pi args>`, and sends the opening `/skill:<name> …` prompt.
- Verify the agent appears in `herdr agent list` (or `outputty herdr fleet status` to cross-reference running panes with open PRs; `outputty herdr fleet reap` closes panes whose PRs merged; `outputty herdr fleet notify --message ...` prompts `<repo>-orchestrator` safely). On an empty pane, retry once and report.

## 2. Cases

- **Build (one Herdr session per ticket)** (agents tab): `build --ticket <n> --feature <branch>` (`--go-ahead` optional) -> `/skill:build <n> Feature branch: <branch>`
- **Orchestrator / tracker** (agents tab, primary checkout): `orchestrator [--prompt "<line>"]` (tracks the ticket queue and launches one `build --ticket <n>` pane per unblocked ticket so each ticket builds in a fresh context)
- **Research** (own tab): `research --slug <slug> --topic "<topic>" [--base <branch>]`
- **Plan** (own tab): `plan --ticket <n> --why "<why>" --what "<what>" [--base <branch>]`, `plan --idea "<idea>" --slug <slug> [--base <branch>]`, or `plan --ticket <n> --fork <session file> [--base <branch>]` (resumes a headless `oracle` auto-plan run)
- **Prototype** (own tab): `proto --ticket <n> [--base <branch>]` or `proto --slug <slug> --idea "<idea>" [--base <branch>]`

## 3. Handoffs & layout

**Keep workspace-global names prefixed and contexts strictly separated.**

- Message sibling sessions with `herdr agent prompt <target> "<message>"` (`--wait` to wait for idle) for `READY #<n>`, `FINISHED #<n>`, `GO-AHEAD <branch>`, and `STOP <branch>`. `outputty herdr session` auto-renames an `<unnamed>` main-checkout caller pane to `<repo>-orchestrator` and saves `<commonDir>/outputty-feed/orchestrator.json`, and `outputty build layer merge` (plus `outputty build layer notify`) wakes `<repo>-orchestrator` automatically on merge/close so the orchestrator keeps launching the next unblocked ticket in the right-hand pane without pausing. When a build defers a blocker into a filed `needs-planning` ticket `#<m>`, the builder's notice to `<repo>-orchestrator` includes `| Filed #<m> (needs-planning): <plain-English summary>`, and orchestrators always relay `#<m>` and that plain-English explanation rather than reporting an opaque blocker.
- Prefix build and orchestrator agent names with `<repo>-` (Herdr names are workspace-global).
- Never start `build` from a `plan`, `proto`, or `research` session (`outputty herdr session` enforces this).
- Layout: `(agents)` tab puts `<repo>-orchestrator` on the left and splits `<repo>-builder-<k>` panes directly next to it (`--direction right` from the orchestrator/caller pane first, `--direction down` from the last live builder after); `plan`, `proto`, and `research` open in their own tabs.
