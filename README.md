# outputty for pi

`outputty` (`@outputty/pi`) is a [pi](https://pi.dev) package that plans, builds, reviews, and merges tickets inside [Herdr](https://herdr.dev) using repo-configured models, language servers, and checks.

## Installation

Install `pi` and Herdr first, then install `@outputty/pi`:

```bash
herdr integration install pi
pi install npm:@outputty/pi
claude auth login
```

Authenticate with your preferred provider via `/login` in `pi`, and configure repo-specific models, checks, and LSP settings in `.pi/setup.json` (plus optional gitignored `.pi/setup.local.json`).

- `extensions/links.ts` links `~/.pi/agent/AGENTS.md` to `system/rules.md` and `~/.pi/agent/rules.json` to `templates/rules.json` whenever those targets are free (never overwriting existing files).
- `pi update` updates `@outputty/pi` and its dependency packages within their semver ranges.
- **Local development checkout**: if `~/.pi/agent/settings.json` points a package entry at a local checkout (for example `"source": "../../outputty/pi"`), `pi` loads extensions, skills, agents, and rules directly from the working tree on startup or `/reload`.

### What it installs

`@outputty/pi` declares its runtime extensions, skills, subagent prompts, and dependency packages in `package.json`:

- **`pi-claude-bridge`** - Claude models through your Claude Code login
- **`@estebanforge/pi-antigravity-bridge`** - Google Antigravity provider bridge (optional if using another provider)
- **`@tintinweb/pi-subagents`** - `Agent`, `get_subagent_result`, and `steer_subagent`, loading `reviewer`, `reviewer-neon`, `oracle`, and `scout` from `agents/`
- **`pi-background-tasks`** - background shell task runner (`bg_run`, `bg_status`, `bg_logs`, `bg_kill`)
- **`pi-web-access`** - web search and fetch (`web_search`, `fetch_content`)
- **`@tigorhutasuhut/pi-rules`** - scoped path rules from `~/.pi/agent/rules/` and `.pi/rules/`
- **Bundled `outputty` extensions (`extensions/`)** - 9 pure TypeScript runtime extensions (no build step on Node 24+ / `.nvmrc` `26`)

## Quick Start

In a repository inside Herdr:

<!-- illustrative -->

```text
pi
/skill:init                                        # once per repo: templates, .pi/setup.json, hook, labels, docs, review skills
/skill:herdr plan CSV export on the reports page   # opens a plan tab; files ticket #12
/skill:tracker                                     # lists buildable tickets (e.g. #12)
/skill:herdr build #12                             # opens a build session and runs /skill:build 12
```

Verify skill discovery from the CLI:

```bash
pi -p "List the skills available to you"
# build, charts, documentation, herdr, plan, prototype, research, steer, typescript
```

## Architecture

Every shipped module in `@outputty/pi` uses erasable TypeScript (`"type": "module"`, `tsconfig.json` `erasableSyntaxOnly: true`) executed directly by Node without a transpile step. Repo- and language-specific behaviour lives in `<repo>/.pi/setup.json` rather than inside `@outputty/pi`.

```mermaid
flowchart LR
  pi([pi runtime]) --> manifest[package.json pi manifest]
  manifest --> ext[9 extensions/*.ts]
  manifest --> skills[10 skills/*/SKILL.md]
  manifest --> agents[4 agents/*.md]
  manifest --> rules[system/rules.md & system/code.md]
  repo[Target repo .pi/setup.json] --> ext
  repo --> skills
  repo --> tracker[.agents/skills/tracker/]
  ext --> piqado[(piqado daemon + MCP 2.0)]
  ext --> lsp[(Repo LSP stdio server)]
```

### Onion Architecture and Strict CQRS

Extensions follow a class-free Onion + CQRS design split cleanly into **queries** (side-effect-free reads) and **commands** (`void` / `Promise<void>` mutations with no domain return values):

```
extensions/
  lib/shared.ts                       # Shared helpers outside pi.extensions (agent dir, subagent detection, UTF-8 slicing, atomic JSON)
  outputty/                           # Unified workspace UI, piqado sync, guard, and persistent steering
    domain/                           # Pure functions, state invariants, layout geometry, addressing helpers
      types.ts questions.ts todos.ts steering.ts panel.ts
    adapters/                         # External I/O boundaries (HTTP/SSE/MCP daemon client, disk/git steering store)
      piqado-client.ts steering-store.ts
    services/                         # Class-free { queries, commands } factories + slash-command router
      questions-service.ts todos-service.ts steering-service.ts panel-service.ts commands.ts
    index.ts                          # Composition root wiring pi hooks, tools, shortcuts, and TUI widgets
  *.ts                                # Single-concern root extensions built on { queries, commands } factories
```

- **Domain (`domain/`)**: pure TypeScript with zero filesystem, network, process, or `ExtensionAPI` dependencies.
- **Adapters (`adapters/`)**: isolate HTTP/SSE/MCP calls (`piqado-client.ts`), git common-dir resolution and steering persistence (`steering-store.ts`), and JSON-RPC LSP stdio (`typescript-server.ts`). Mutations under `commands` return `Promise<void>` and record receipts exposed under `queries`.
- **Services (`services/`) & root extension factories**: return `{ queries, commands }` plain objects (zero `class` declarations). Callers dispatch a command, then read updated state from `queries`.
- **Composition roots (`index.ts` and root `export default` factories)**: register `pi.on(...)` event handlers, tools, commands, and shortcuts and hold no domain logic.

### Repo- and Model-Agnostic Setup (`.pi/setup.json`)

`skills/build/scripts/lib/setup.ts` loads `<repo>/.pi/setup.json` (deep-merged with optional gitignored `.pi/setup.local.json`) and falls back to marker detection when unconfigured. Everything repo-specific is configured there:

- **`ecosystem`, `worktree.link`, `env`**: runtime binaries, `PATH` prepends, and symlinked worktree caches (such as `node_modules`).
- **`sourceRoots`, `docsRoots`, `codingBar`, `skills`**: source/doc roots, coding standards (`code.md`, `prd.md`, `trd.md`, `glossary.md`), and review playbook pointers.
- **`test`, `checks`, `lintExtensions`, `typecheckExtensions`**: `format`, `formatCheck`, `lintOne`, `typecheck`, `testTargeted`, `testRelated`, and `bootstrapHint` command templates.
- **`lsp`**: language server command (defaulting to TypeScript 7 `tsc --lsp --stdio`) and served extensions.
- **`models` and `agents`**: optional overrides per session role (`build`, `plan`, `research`, `prototype`, `orchestrator`, `classify`, `autoReplan`) and subagent role (`reviewer`, `reviewer-neon`, `oracle`, `scout`), plus shared `agents.rules` and `agents.oracleMaxRulings`. When omitted, sessions and subagents inherit your active `pi` model.
- **`limits`**: `compactAtTokens`, `compactPromptMaxBytes`, and `toolOutputMaxBytes`.

## Extensions

All 9 extensions listed under `package.json` `pi.extensions` (plus helper modules kept out of `pi.extensions` so `pi` never tries to load them as entrypoints):

1. **`extensions/outputty/index.ts`** - Unified Questions / Todos / Steering workspace extension backed by `piqado` over HTTP, SSE, and MCP 2.0 (`86400s` tool timeout):
   - Renders one tabbed above-editor widget (`Questions`, `Todos`, `Steering`) with orange attention indicators, clickable question answer checkboxes, inline `#Q<n>` replies, `Ctrl+Shift+E` (toggle runtime steps), and `Ctrl+Shift+H` (toggle finished todos).
   - Registers the `steer_session` tool and `/steer` command, persisting steering rules outside the repo (`~/.pi/agent/steering/`) and propagating orchestrator/worktree rules across compactions, child worktrees, and `PI_SUBAGENT_CHILD` subagents.
   - Registers `/piqado` (`status`, `open`, `task`, `todo`, `sync`, `skills`, `archive`, `context`) and `/todos`.
   - Surfaces open `piqado` questions in the UI and as advisory context in `before_agent_start` without blocking tool execution, letting the agent decide how to resolve or answer them with the user.

2. **`extensions/builder-runs.ts`** - Build guardrails and repo setup injection:
   - Blocks inline `read` of `skills/plan/SKILL.md` once a build session starts, pointing straight at `skills/herdr/scripts/session.ts plan`.
   - Suppresses `pi-advisor-flow` review prompts and blocks `ask_advisor` inside build sessions.
   - Caps `oracle` ruling calls per ticket (`agents.oracleMaxRulings` or `OUTPUTTY_MAX_ORACLE_RULINGS`, default `1`; never counts headless `auto` re-planning).
   - Refuses running tests, typechecks, linters, or formatters through `bg_run` and blocks exit-code masking (`|| true`, `; true`, `| grep -v`).
   - Injects repo `.pi/setup.json` `models`, `thinking`, and `agents.<role>.rules` on `Agent` calls and `agents.rules` into `before_agent_start`.

3. **`extensions/context-cap.ts`** - Context-cap compaction manager:
   - Registers `compact_session` to compact context before starting a distinct ticket (skipping compaction between stack layers of the same ticket) with automatic wake-up resume messages.
   - Auto-compacts settled turns past `.pi/setup.json` `limits.compactAtTokens` / `OUTPUTTY_CONTEXT_CAP` (default `750000`) with a `120000` ms cooldown, deferring while background subagents are running.
   - Bounds oversized compaction payloads via pure `buildCompactionPreparation` + void `applyCompactionPreparation` when `provider === "antigravity"` (default `155000` bytes) or `limits.compactPromptMaxBytes` is set.

4. **`extensions/lsp.ts`** - Repo-configured LSP navigation and post-edit diagnostics (backed by `extensions/typescript-server.ts` and `extensions/symbol-searches.ts`):
   - Registers the `lsp` tool (`find`, `symbols`, `def`, `refs`, `impls`, `hover`, `callers`, `callees`) by symbol name using `.pi/setup.json` `lsp` (defaulting to TypeScript 7 `tsc --lsp`).
   - Syncs edited/written files and appends newly introduced or remaining LSP diagnostics directly to `edit` and `write` results.
   - Enriches `bash` symbol searches (`rg` / `grep`) with `lsp` declaration hints.

5. **`extensions/file-changes.ts`** - Extended file read/write/edit tools:
   - Adds 1-based line numbers to `read` output and strips built-in `read` / `write` / `edit` prompt guidelines.
   - Extends `edit` with `startLine`/`endLine`, `from`/`to` range blocks, and `replaceAll` on top of exact `oldText`.
   - Runs the repo's `.pi/setup.json` `checks.lintOne` command after `edit` / `write` when the file extension matches `lintExtensions`.

6. **`extensions/bash-output.ts`** - Tool output cap and read-budget tracker:
   - Keeps `bash`, `codemode`, and `read` outputs inline within `.pi/setup.json` `limits.toolOutputMaxBytes` (default `8500` bytes).
   - Preserves failure lines inline and writes full overflowing `bash`/`codemode` logs to `<tmpdir>/pi-bash-output/`.
   - Emits non-blocking cumulative read-budget warnings starting at `350000` bytes (`READ_BUDGET_WARN_BYTES`).

7. **`extensions/tool-activity.ts`** - Opt-in hidden tool activity display:
   - Toggled via `Ctrl+Shift+O` or `/tool-activity` (`toggle`, `hide`, `show`, `status`) and persisted in `~/.pi/agent/settings.json` (`hideToolActivity`).
   - Hides model-initiated tool calls, streaming arguments, tool results, errors, and tool images while keeping assistant text visible, revealing collapsed entries when toggled back on.

8. **`extensions/respond.ts`** - Live mid-work progress bridge (`respond` tool):
   - Registers `respond` and the `outputty-agent-update` renderer so main agents and in-process background subagents (`reviewer`, `reviewer-neon`, `oracle`, `scout`) can emit live status updates without ending their turn.

9. **`extensions/links.ts`** - Global rule link bootstrapper:
   - Symlinks `~/.pi/agent/AGENTS.md` -> `system/rules.md` and `~/.pi/agent/rules.json` -> `templates/rules.json` before context loading if those paths are unoccupied.

## Core Workflow

```mermaid
flowchart LR
  you([you]) --> plan[plan session]
  plan -->|ticket| tracker[(repo tracker)]
  tracker --> build[build session, builds & fixes inline]
  build -->|parallel Agent calls| specialists[reviewer / reviewer-neon subagents]
  specialists -->|grouped wakeup| build
  build -.->|HALT / auto re-plan| oracle[oracle subagent]
  oracle -.->|ruling / PLANNED| build
  build -->|READY| orch[orchestrator]
  orch -->|GO-AHEAD| build
  build -.->|ask| you
```

1. **Plan (`/skill:plan` / `/skill:herdr plan`)**: interviews on undecided product choices, proves every **Done when** check on Base, and files a ticket into the repo's tracker (`.agents/skills/tracker/`).
2. **Unwrap (`skills/build/scripts/unwrap.ts`)**: picks buildable tickets in path-disjoint order (`pick.ts`), checks `drift.ts` against the draft commit, classifies complexity/layers (`classify.ts`), claims the ticket, and creates its worktree under `.worktrees/`.
3. **Build & Check (`/skill:build`)**: compacts before each new ticket (never between stack layers), implements incrementally against `system/code.md` + repo specs, runs configured typecheck/tests once before review, and opens a PR.
4. **Parallel Review & Merge**: reads `.pi/skills/review/SKILL.md`, bundles context with `review-prep.ts`, spawns parallel read-only `reviewer` (or `reviewer-neon`) subagents (`allowed_subagents: none`), validates and fixes surviving findings with one commit per `fix` todo, verifies `HEAD` receipts (`verify.ts`), executes any non-user-input scope/size additions in-ticket (adding a visible `kind: "layer"` todo with concrete end-state conditions and updating the ticket's `Done when` via `gh issue edit`), automatically files a plain-English `needs-planning` follow-up `#<m>` **only** when user input is genuinely required (finishing `#<n>` cleanly as-is), merges via `layer.ts merge`, and updates `ledger.ts`.

## Configuration

Subagents run through `@tintinweb/pi-subagents` configured in `~/.pi/agent/subagents.json` (`backgroundByDefault: true`, `defaultJoinMode: "smart"`, `workflowsEnabled: false`, `schedulingEnabled: false`, `maxSubagentDepth: 2`, `maxConcurrentNested: 0`, `toolDescriptionMode: "compact"`, `fallbackSubagent: "none"`, `widgetMode: "off"`). Safe mode for `claude-bridge` lives in `~/.pi/agent/auth.json`:

```json
{ "claude-bridge": { "type": "api_key", "key": "not-used", "env": { "CLAUDE_CODE_SAFE_MODE": "1" } } }
```

`/skill:init` inspects machine config with `skills/init/scripts/check.ts` and writes missing defaults with `check.ts --write` (creating `.bak` backups and preserving custom settings).

- `OUTPUTTY_CONTEXT_CAP` - optional, default `750000` (overridden per repo by `.pi/setup.json` `limits.compactAtTokens`). Token threshold where settled sessions auto-compact.
- `OUTPUTTY_MAX_ORACLE_RULINGS` - optional, default `1` (overridden per repo by `.pi/setup.json` `agents.oracleMaxRulings`). Maximum non-`auto` `oracle` ruling calls per ticket in a build session.

## Skills

- **`init`** (`/skill:init`, `/skill:init review`) - detects repo tooling (`detect.ts`), validates machine config (`check.ts`), generates `.pi/setup.json` and an individual `.githooks/pre-commit` (`pre-commit.ts`), copies templates and `.agents/skills/tracker/`, drafts `AGENTS.md` / `prd.md` / `trd.md` / `glossary.md`, and generates `.pi/skills/review/` + specialist `.pi/skills/review-*/`.
- **`plan`** - interviews on product decisions, runs spikes, verifies **Done when** checks on Base, and runs in headless `Auto mode` under `oracle` when a drifted or halted ticket only needs mechanical realignment.
- **`build`** - orchestrates sequential ticket execution inside a build session across unwrap, incremental implementation, pre-review verification, parallel reviewer fanout, fixes, and merge.
- **`herdr`** - opens and messages separate Herdr tabs/panes (`plan`, `build`, `research`, `prototype`, `orchestrator`) via `skills/herdr/scripts/session.ts`.
- **`steer`** - persists confirmed workflow/process corrections outside the repo via `steer_session` and `/steer`.
- **`typescript`** - TypeScript rules for validation, narrowing, TSDoc, and targeted tests.
- **`research`**, **`prototype`**, **`documentation`**, **`charts`** - multi-agent repo research, isolated prototyping, Diátaxis doc authoring, and text-fence diagrams.
- **`tracker`** (copied per repo from `templates/skills/tracker/`) - GitHub issue tracker scripts (`tickets.ts`) using `feature:<slug>` labels.

## License

Unlicense
