# outputty for pi

outputty is a [pi](https://pi.dev) package that turns tickets into reviewed pull requests: you plan a ticket with pi, and a build session in [Herdr](https://herdr.dev) builds each ticket inline in its worktree, fans out parallel specialist reviewers directly, validates and fixes findings, and merges into the feature branch.

## Installation

Install pi and Herdr first, then run:

```bash
herdr integration install pi
pi install npm:@outputty/pi
claude auth login
```

Then, in pi, run `/login` and pick **Google Antigravity (ACP)**, and add the entry under [Configuration](#configuration).

- Each time pi starts, outputty links `~/.pi/agent/AGENTS.md` and `~/.pi/agent/rules.json` into the installed package when they are missing; a file you already have at one of those paths stays.
- `pi update` updates `@outputty/pi` and, within their version ranges, the packages it depends on. The links point into the installed package, so they follow the update.

### What it installs

`@outputty/pi` depends on these pi packages; npm installs them beside it and pi loads them through its manifest:

| Package | Gives |
| --- | --- |
| `pi-claude-bridge` | Claude models through your Claude Code login |
| `pi-antigravity-acp-provider` | Gemini Neon and Hydrogen through Google Antigravity |
| `@tintinweb/pi-subagents` | `Agent`, `get_subagent_result`, and `steer_subagent`, loading `reviewer`, `oracle`, and `scout` from `agents/` with background execution and grouped parallel wakeups |
| `pi-background-tasks` | background shell tasks |
| `pi-web-access` | `web_search`, `fetch_content` |
| `@outputty/piqa` | `ask`, `reopen_question`, per-question agents, the native Glimpse questions window, and the `questions` skill on how to ask |
| `@tigorhutasuhut/pi-rules` | path rules from `~/.pi/agent/rules/` |

## Quick Start

In a repo, inside Herdr:

<!-- illustrative -->

```text
pi
/skill:init                                        # once per repo: templates, labels, AGENTS.md, principles.md, review skills
/skill:herdr plan CSV export on the reports page   # a plan tab opens; its interview files ticket #12
/skill:tracker                                     # #12 buildable
/skill:herdr build #12                             # a build session opens and runs /skill:build 12
```

The build session's tab ends with a PR into a feature branch, and the orchestrator tab tells you it is `READY`.

## Core Concepts

```mermaid
flowchart LR
  you([you]) --> plan[plan session<br/>Neon]
  plan -->|ticket| tracker[(the repo's tracker)]
  tracker --> build[build session, builds & fixes inline<br/>Neon medium]
  build -->|parallel Agent calls| specialists[reviewer subagents, review-* skills<br/>Hydrogen medium]
  specialists -->|grouped completion| build
  build -.->|HALT / auto re-plan| oracle[oracle subagent<br/>Neon high]
  oracle -.->|ruling / PLANNED| build
  build -->|READY| orch[orchestrator<br/>Hydrogen]
  orch -->|GO-AHEAD| build
  build -.->|ask| you
```

### The pieces

- **pi** is the agent in every Herdr pane and every subagent; `@tintinweb/pi-subagents` runs the `reviewer`, `oracle`, and `scout` agents from `agents/` natively via `package.json`'s `pi.subagents.agents`, always in the background with `defaultJoinMode: "smart"` so parallel reviewers wake the build session once as a group and never hit Antigravity's 180 s MCP deadline. Interactive sessions read outputty's rules from `~/.pi/agent/AGENTS.md`, a link to `system/rules.md`, which carry four working habits (goal first, settle by running, prove it works, encode repeated corrections) and concise reply/code rules. `extensions/todo.ts` (backed by XState v5 state machines, reusable components, and distinct pages under `extensions/todo/`) provides a built-in hierarchical `todo` tool, live mid-work `respond` tool (allowing both main agents and running subagents to post live chat updates without ending their turn), `/todos` modal app (`TaskListPage` and `TaskDetailPage`), and clickable `aboveEditor` tree overlay (`OverlayPage`, `Ctrl+Shift+T` or click heading to collapse, `Ctrl+Shift+E` or click `[▾ steps]` to collapse runtime steps) supporting planned tasks/subtasks (`parentId`, `subtasks[]`, `ticket`/`layer`/`plan`/`ruling`/`research`) vs collapsible runtime steps (`steps[]`, `step`, nested `review`/`fix`), blockable tickets (`blockedBy` + external `blockedReason`, highlighted green when active, yellow when pending/unblocked, gray when blocked or completed), descendant rollup counts `(done/total)`, in-process parent-child session bridging (`respond` and bridged `todo`), and session-branch persistence across compaction and reload. `extensions/context-cap.ts` provides `compact_session` and enforces session compaction before starting a new ticket (never between stack layers of the same ticket), alongside the `OUTPUTTY_CONTEXT_CAP` auto-compaction guard. `extensions/file-changes.ts` gives `edit` `replaceAll` for the same change in many places and `from`/`to` to replace a block without quoting it, and strips built-in `read`/`write`/`edit` prompt guidelines. `extensions/builder-runs.ts` blocks inline `read` of `skills/plan/SKILL.md` once a build or ticket session starts, pointing straight at `session.mjs plan` so planning stays in its own Herdr tab. `extensions/bash-output.ts` keeps `bash`, `codemode`, and `read` outputs inline below Antigravity's truncation cutoff (8.5 KB) with outline-first large-file reads and read-budget warnings. `extensions/tool-activity.ts` adds opt-in hidden tool activity mode (`hideToolActivity` in `~/.pi/agent/settings.json`, toggled with `Ctrl+Shift+O` or `/tool-activity`), hiding model-initiated tool calls, results, errors, and tool images while keeping assistant text visible and revealing collapsed activity on demand. After each TypeScript `edit` or `write`, `extensions/lsp.ts` asks the repo's TypeScript 7 server about the file and the files that import it, and the result ends with the errors the change added, else the ones left, else that there are none. Each session loads its skills from `skills/`. `pi update` updates both.
- **Path rules** come from `@tigorhutasuhut/pi-rules`, which reads `~/.pi/agent/rules/` and `.pi/rules/`. `templates/rules.json` keeps Claude Code's user and repo `.claude/rules/` out of pi; TypeScript rules load through the `typescript` skill.
- **The `lsp` tool** navigates TypeScript by symbol name: `lsp({ action: "refs", file: "src/engine.ts", name: "stateFor" })` lists every call site as `file:line:column`, tests included; `find`, `symbols`, `def`, `impls`, `hover`, `callers` and `callees` work the same way. It asks the repo's own TypeScript 7 server, `node_modules/.bin/tsc --lsp`, else the global one from `npm install -g typescript@7` in a worktree with no node_modules yet, started on the first call and kept for the session. A `bash` search for one symbol, such as `rg -n 'stateFor\(' src`, ends with `lsp: stateFor is declared at src/engine.ts:1:17  function stateFor(name: string): string`, and a search for text is left as it came back. Every session's rules send symbol lookups to the language server for the code's language, `lsp` for TypeScript and JavaScript, and keep `rg` for text and for languages with no server.
- **Herdr** holds the sessions: one tab per plan, research or prototype session, and an agents tab with the orchestrator and the build sessions. `skills/herdr/scripts/session.mjs` starts each one in its own worktree under `.worktrees/`.
- **Models** run on Gemini Neon and Hydrogen through Google Antigravity (`pi-antigravity-acp-provider`); `pi-claude-bridge` stays installed if you also use Claude manually in pi.
- **The tracker** is each repo's own `tracker` skill, which `/skill:init` copies from `templates/skills/tracker/` into the repo's `.agents/skills/tracker/`; pi loads it once you trust the repo. The template files tickets as GitHub issues, each labelled `feature:<slug>` for the feature branch it targets, so a build takes only its feature's tickets and you filter them with `gh issue list --label feature:<slug>`; there is no project board. It can be edited per repo.
- **GitHub** holds the work as PRs.

### A build

A build session runs `/skill:build` with the tickets it names, or every buildable ticket when it names none; you add tickets by naming them. It processes tickets sequentially in the same session, tracking the full queue, layers, parallel reviews, rulings, fixes, and re-planning in the hierarchical `todo` tree, compacting the session before starting each new ticket (never between stack layers of the same ticket), unwrapping each into its own worktree, building and fixing inline, and moving to the next ticket once merged. GitHub shows the progress: a claimed ticket is assigned, a merged one is closed with its PR. The session writes to you only to answer a question or to ask one that needs you via `ask`.

1. The session takes the tickets, picks them in dependency-safe order (`pick.mjs`), and seeds the `todo` tree with one `kind: "ticket"` root per queued ticket.
2. Before starting a new ticket (skipping compaction between stack layers `--layer <k>` of the same ticket), the session calls `compact_session` so each new ticket begins on a clean compacted context (`extensions/context-cap.ts` also blocks unwrapping a distinct ticket until compaction runs). Then `unwrap.mjs` runs `drift.mjs` (verifying its plan was read on the branch the build starts from and every path it read at its draft commit still exists; a stale ticket goes back to planning before any code is written), classifies it with `classify.mjs` (Hydrogen), claims it, and creates its worktree. A ticket is one PR, its tests included, unless it is labelled `stack` or the estimate passes 1000 lines; a larger change stacks in the fewest layers of about 600 lines. Each layer is rated `simple`, `standard` or `high`, and added as `kind: "layer"` subtasks in `todo`.
3. The build session builds each layer inline in that worktree, saving the ticket once to `tmp/ticket-<n>.md`, working incrementally, following existing repo patterns, and running only targeted tests while editing.
4. Before its review, the build session runs the repo's typecheck once, runs `vitest related` over its branch diff once, pushes (the repo's pre-push hook checks format and lint), checks its own diff (no old names left, PR body rewritten from code), and opens its PR. It then reads the repo's `.pi/skills/review/SKILL.md`, pre-fetches shared PR/ticket/diff context into `/tmp/`, adds concurrent `kind: "review"` subtasks in `todo`, and spawns parallel read-only `reviewer` subagents (`Agent({ subagent_type: "reviewer", ... })`, one per `.pi/skills/review-<axis>/SKILL.md`; they edit nothing and create no `todo` items). When the grouped completion wakes it, the build session independently validates and deduplicates the findings, consolidates all surviving findings into one single follow-up `kind: "fix"` todo listing everything out, fixes clear bugs and local `principles.md` violations directly (one commit per axis, targeted tests on review-fix files, no re-review), and settles routine questions itself from `blocked.md` section 1; it escalates to `oracle` only as a rare last resort on unresolved cross-cutting HALT conflicts or `REACHES` risks. A `simple` layer below a stack's top skips review and the next layer's review reads its diff too.
5. Once the review passes (or its ruling is applied) and fixes are pushed, the build session merges its PR into the feature branch via `layer.mjs merge` (a stack's top layer merges the whole stack), posts the PR report, updates `ledger.mjs`, notifies `<repo>-orchestrator` with `READY`, completes the ticket's `todo` node, and continues to the next ticket. On `STOP`, it leaves the PR open for the user.

### Models

- **Build session (builds, reviews synthesis, fixes, merges)**: `antigravity-acp/gemini-4-neon` (`medium` thinking); **orchestrator**: `antigravity-acp/gemini-4-hydrogen`.
- **Specialist reviewers (`agents/reviewer.md`)**: `antigravity-acp/gemini-4-hydrogen:medium` (read-only, background, one per `.pi/skills/review-*/SKILL.md`, spawned directly in parallel; create no `todo` items).
- **Oracle (`agents/oracle.md`)**: `antigravity-acp/gemini-4-neon:high` (rare last-resort escalation only — target `0` calls on most tickets, capped at `1` ruling call per ticket by `extensions/builder-runs.ts` — for unresolved cross-cutting HALT/`principles.md` conflicts, twice-failed blockers, and headless `auto` re-planning).
- **Plan & research sessions**: `antigravity-acp/gemini-4-neon` (`high` thinking for research).
- **Classifiers, scouts (`agents/scout.md`) & prototype sessions**: `antigravity-acp/gemini-4-hydrogen` (`medium` thinking for scouts).

### Questions

The build session settles routine questions itself from the ticket, `principles.md`, sibling code, and following open tickets, and asks the user directly via `ask` from [`@outputty/piqa`](https://github.com/outputty/piqa#readme) when a choice clearly changes what you see or ship. Only when a blocking conflict contradicts ticket **Decisions**, may reach merged code or another open ticket (`REACHES`), or fails twice after two real diagnoses does it escalate to `oracle` (Neon high, capped at `1` ruling call per ticket).

## Configuration

Subagents run in the background through `@tintinweb/pi-subagents`, configured in `~/.pi/agent/subagents.json` (`backgroundByDefault: true`, `defaultJoinMode: "smart"`, `workflowsEnabled: false`, `schedulingEnabled: false`, `maxSubagentDepth: 1`, `toolDescriptionMode: "compact"`, `fallbackSubagent: "none"`, `widgetMode: "off"` so only the clickable below-editor FleetView renders). Antigravity's built-in file tools are disabled in `~/.pi/agent/antigravity-acp-provider/config.json` (`toolActivity: "full"`, `disabledTools: ["view_file", "write_to_file", "replace_file_content", "multi_replace_file_content", "read_file", "write_file"]`) so file reads/edits route through Pi's `read`/`write`/`edit` tools with live progress and diffs. Claude Code would otherwise bring its own plugins, skills and output style into every Claude turn; safe mode keeps them out, in `~/.pi/agent/auth.json`:

```json
{ "claude-bridge": { "type": "api_key", "key": "not-used", "env": { "CLAUDE_CODE_SAFE_MODE": "1" } } }
```

`/skill:init` checks these with `skills/init/scripts/check.mjs` and, on your yes, adds the missing entries with `check.mjs --write`, which keeps a `.bak` of each file it changes and leaves an entry you set differently.

- `OUTPUTTY_CONTEXT_CAP` - optional, default `200000`. A session that settles with more context tokens than this compacts, so a long-lived sequential build session re-reads at most about the cap on each turn. A model whose window is at or under the cap keeps pi's own threshold.
- `OUTPUTTY_TODO_MAX_LINES` - optional, default `18` (or `maxWidgetLines` / `collapseKey` / `collapseStepsKey` / `collapseSteps` in `~/.pi/agent/todo.json`). Maximum lines rendered by the hierarchical `todo` tree overlay above the editor (`0` disables the overlay). Active tasks highlight in green, next pending/unblocked tasks in yellow, and blocked (`blockedBy` / `blockedReason`) or completed items in gray; press `Ctrl+Shift+E` or click `[▾ steps]` (or `s` inside `/todos`) to collapse runtime steps under planned tasks/subtasks. Click any todo row (or run `/todos [<id>]`) to open the XState-driven modal app (`TaskListPage` / `TaskDetailPage`) showing the item's `plan`, concise one-paragraph `summary`, before/after production `codeExample` diff, and separate `Subtasks` vs `Steps` progress — or press `e` on a pending item to edit its plan and steer the agent live.
- `OUTPUTTY_MAX_ORACLE_RULINGS` - optional, default `1`. Maximum non-`auto` `oracle` ruling calls allowed per ticket in a build session (`extensions/builder-runs.ts`), keeping `oracle` a rare last resort.

## How Claude and Antigravity load these skills

Claude and Gemini Neon see these skills, and the rules, only inside pi. pi loads the skills from this package and the rules from `~/.pi/agent/AGENTS.md`, and puts both in its system prompt; both providers pass pi's prompt to the model, and the model opens a skill's `SKILL.md` with pi's own `read` tool.

```bash
pi -p --model antigravity-acp/gemini-4-hydrogen "List the skills available to you"
# wallaby-cli, pi-advisor-flow, build, charts, documentation, herdr, plan, prototype, research, tracker, typescript

pi -p --model antigravity-acp/gemini-4-neon:medium "List the skills available to you"
# wallaby-cli, pi-advisor-flow, build, charts, documentation, herdr, plan, prototype, research, tracker, typescript

pi -p --model antigravity-acp/gemini-4-hydrogen "Use the charts skill: read its SKILL.md and give its title and the tool you used"
# # charts
# Tool used: read
```

1. **pi** finds the skills through `package.json`'s `pi.skills`, and also picks up `~/.agents/skills/` and the skills other pi packages ship. `init` sets `disable-model-invocation: true`, so the model is not offered it; you run it as `/skill:init`.
2. **Claude** runs as Claude Code through `pi-claude-bridge`: pi's whole prompt, skill list included, is appended to Claude Code's, and pi's tools reach it as `mcp__custom-tools__*`. Claude Code's own skills and plugins stay out because of `CLAUDE_CODE_SAFE_MODE` (see [Configuration](#configuration)); without it, the output style of a Claude Code plugin reached the model in testing.
3. **Gemini Neon** runs through `pi-antigravity-acp-provider` and Antigravity's ACP server, and gets the same list as Claude; Antigravity's own skills and plugins do not appear.
4. **Outside pi**, neither loads them. `claude` reads `~/.claude/skills/` and its plugins, and `agy` reads `.agents/skills/`, `~/.agents/skills/` and `~/.gemini/config/plugins/`; this repo ships to neither. The skills also call tools only pi has: `Agent`, `todo`, `ask`, `lsp`.

## Skills

- **plan**: interviews you and files one ticket: its goal, your program once it ships, its **Done when** checks, the first of which runs your program, the **Decisions** the code does not settle, and the files it lands in. It settles by a spike what a run can settle and asks you only product calls, runs every check on the ticket's Base before filing, and skips the interview for a one- or two-file change with nothing to decide.
- **Re-planning**: a principles finding is ruled by `oracle` and fixed in the build, with the ruling recorded under the ticket's **Decisions**; a ticket goes back only when the ruling needs you or reaches past it, or when it drifted from its Base. `oracle` in `auto` mode then re-aligns it in four steps (load context, rewrite the lines that broke, prove on Base, update the ticket) with no subagents; only when it needs you does a Herdr plan tab open, asking just its open questions.
- **build**: runs a build sequentially inline in the build session - picks and unwraps tickets, compacts before each new ticket, builds each layer incrementally to its **Done when** checks against `system/code.md` (and optional `<repo>/code.md`), runs typecheck + related tests once before review, fans out parallel `reviewer` subagents directly, validates and fixes findings under one consolidated `kind: "fix"` todo, and merges.
- **init** (`/skill:init`, `/skill:init review`): one-time repo onboarding - verifies prerequisites and user config, copies templates and tracker, drafts `AGENTS.md` and `principles.md`, and generates the repo's direct-fanout `review` playbook in `.pi/skills/review/` (supporting both PR reviews and read-only folder audits) plus parallel specialist skills in `.pi/skills/review-*/`, proving them on a merged PR. A build starts no work until the repo has `.pi/skills/review/SKILL.md`.

The planning and review habits follow Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) in a lighter form: plan through runs, keep a ticket to its goal and checks, and keep only findings a run proves.

- **herdr**: starts plan, build, research, prototype and orchestrator sessions.
- **tracker** (per repo, from `templates/skills/tracker/`): lists, files, reads and moves tickets. `tickets.mjs file` files a settled ticket `ready` and one with open questions under **Assumptions** `needs-planning`, so a ticket a plan or build session settles needs no second plan session.
- **typescript**: the TypeScript rules for building and reviewing TypeScript code.
- **research**, **prototype**, **documentation**, **charts**.
