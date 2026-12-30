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
- **Bundled `outputty` extension (`extensions/index.ts`)** - 1 pure TypeScript DI composition root assembling event-driven modules over `pi.events` (no build step on Node 24+ / `.nvmrc` `26`)

## Quick Start

In a repository inside Herdr:

<!-- illustrative -->

```text
pi
/skill:init                                        # once per repo: templates, .pi/setup.json, hook, labels, docs, review skills
/skill:herdr plan CSV export on the reports page   # opens a plan tab; files ticket #12
github_ticket({ action: "list" })                  # lists buildable tickets (e.g. #12)
/skill:herdr build --ticket 12 --feature feature/csv-export  # opens a build session and runs /skill:build 12
```

Verify skill discovery from the CLI:

```bash
pi -p "List the skills available to you"
# build, charts, documentation, herdr, init, plan, prototype, research, steer, typescript
```

## Architecture

Every shipped module in `@outputty/pi` uses erasable TypeScript (`"type": "module"`, `tsconfig.json` `erasableSyntaxOnly: true`) executed directly by Node without a transpile step. Repo- and language-specific behaviour lives in `<repo>/.pi/setup.json` rather than inside `@outputty/pi`.

```mermaid
flowchart LR
  pi([pi runtime]) --> manifest[package.json pi manifest]
  manifest --> ext[extensions/index.ts DI root]
  manifest --> skills[10 skills/*/SKILL.md]
  manifest --> agents[4 agents/*.md]
  manifest --> rules[system/rules.md & system/code.md]
  repo[Target repo .pi/setup.json] --> ext
  repo --> skills
  repo --> github[github_ticket / github_pr_stack]
  ext --> piqado[(piqado daemon + MCP 2.0)]
  ext --> lsp[(Repo LSP via vscode-jsonrpc)]
```

### Event-Driven Architecture & Dependency Injection

`@outputty/pi` ships as **one** Pi extension entrypoint (`extensions/index.ts`) that constructs a single explicit `OutputtyDeps` DI container (`bus`, `respondBus`, `subagents`, `config`, `piqado`, `steering`, `lsp`, `env`, `getAgentDir`, `now`) and attaches decoupled event-driven feature modules over Pi's native `pi.events` bus and lifecycle hooks — with zero `globalThis` singletons and zero class declarations:

```
extensions/
  index.ts                 # Single DI composition root (createDefaultOutputtyDeps + registerOutputty)
  lib/
    deps.ts                # Explicit DI port contracts, typed event channels, pi.events subagent tracker
    shared.ts              # Minimal path/subagent/unwrap helpers (delegating agentDir/truncation to Pi)
  outputty/
    piqado.ts              # PiqadoPort: eventsource SSE streams + async HTTP RPCs returning values directly
    steering.ts            # SteeringPort: single repo-scoped JSON store + fs.watch + write-file-atomic
    panel.ts               # Clickable 3-tab above-editor TUI widget (Questions, Todos, Steering)
    status.ts              # Piqado v2 state reducer, widget, /piqado, /todos, MCP registration, @Q<n>
  builder-runs.ts          # Build guards (shell-quote), atomic-step gate, pi.events auto-continue, .pi/setup.json
  context-cap.ts           # compact_session + auto-compact using serializeConversation + truncateHead/Tail
  lsp.ts                   # LspPort over vscode-jsonrpc/node + lsp tool + edit/write post-change diagnostics
  file-changes.ts          # Pure tool_result listener for read line numbers + single-file lintOne
  bash-output.ts           # Pure tool_result byte cap (truncateHead/Tail) + cumulative read-budget warning
  respond.ts               # Live progress bridge over injected respondBus + pi-tui Text/TruncatedText
  links.ts                 # Missing/dangling symlink bootstrapper for AGENTS.md and rules.json
```

### Repo- and Model-Agnostic Setup (`.pi/setup.json`)

`/skill:init` runs `cli/init/detect.ts` once to generate `<repo>/.pi/setup.json` (optionally overridden by gitignored `.pi/setup.local.json`). At runtime, `cli/lib/setup.ts` (`createRepoConfigPort()`) loads and caches `.pi/setup.json` without speculative runtime ecosystem guessing:

- **`ecosystem`, `worktree.link`, `env`**: runtime binaries, `PATH` prepends, and symlinked worktree caches (such as `node_modules`).
- **`sourceRoots`, `docsRoots`, `codingBar`, `skills`**: source/doc roots, coding standards (`code.md`, `prd.md`, `trd.md`, `glossary.md`), and review playbook pointers.
- **`test`, `checks`, `lintExtensions`, `typecheckExtensions`**: `format`, `formatCheck`, `lint`, `lintOne`, `typecheck`, `testTargeted`, `testRelated`, and `bootstrapHint` command templates.
- **`lsp`**: language server command (defaulting to TypeScript 7 `tsc --lsp --stdio`), served `extensions`, and `languageIds`.
- **`models` and `agents`**: optional overrides per session role (`builder`, `builderFast`, `planner`, `researcher`, `proto`, `orchestrator`, plus aliases) and subagent role (`reviewer`, `reviewer-neon`, `oracle`, `scout`), plus shared `agents.rules` and `agents.oracleMaxRulings`. When omitted, sessions and subagents inherit your active `pi` model.

## Runtime Modules (Attached by `extensions/index.ts`)

1. **`extensions/outputty/{piqado,steering,panel,status}.ts`** - Event-driven Piqado + Steering integration:
   - Registers `piqado` as a direct MCP 2.0 server (`timeout: 86400s`) exposing `mcp__piqado__todo_manage` and non-blocking `mcp__piqado__ask`.
   - Subscribes to Piqado v2 SSE streams via `eventsource`, renders a clickable 3-tab above-editor widget (`Questions`, `Todos`, `Steering`) with `ctrl+shift+t`/`e`/`h` shortcuts, answers `context.requested` events, pushes `agent_end` summaries, supports inline `@Q<n>` replies/focus/notes, and registers `/piqado` (`status`, `open`, `task`, `todo`, `archive`, `context`) and `/todos`.
   - Registers `steer_session` and `/steer` backed by a single atomic repo-scoped JSON file (`<agentDir>/steering/<repo-hash>.json`) watched via `fs.watch`, automatically injecting rules into every session, compaction, builder, and subagent.

2. **`extensions/builder-runs.ts`** - Build guardrails, atomic-step enforcement, automated loop continuation, and repo setup injection:
   - Blocks inline `read` of `skills/plan/SKILL.md` once a build session starts, suppresses `ask_advisor`, caps `oracle` ruling calls (`agents.oracleMaxRulings`, default `1`), and enforces shell hygiene via `shell-quote` (blocking root `find`, `bg_run` tests/checks, masked exit codes, and reviewer whole-suite/diff commands).
   - Mechanically enforces atomic `kind: "step"` decomposition under `kind: "layer"` todos (blocking `edit`/`write` on undecomposed layers, missing step Definitions of Done, and bundled comma-list step subjects).
   - Subscribes to `pi-subagents` events on `pi.events` and `outputty:compact:*` to auto-continue incomplete builds via `agent_before_settle` (bounded at 6 continuations between user inputs, `unwrap.ts`, or compactions).
   - Injects repo `.pi/setup.json` `models`, `thinking`, `agents.<role>.rules`, `<build_automation>`, and repo `PATH` prepends.

3. **`extensions/context-cap.ts`** - Session compaction controller (`compact_session` + token ceiling):
   - Subscribes to `pi.events` active subagents and emits `outputty:compact:scheduled|done`.
   - Auto-compacts parent sessions past `limits.compactAtTokens` (`OUTPUTTY_CONTEXT_CAP`, default `350000`) both between tool turns (`turn_end`) and at settle (`agent_settled`) with 120s cooldown, clamps `compact_session` against `contextWindow`, and bounds compaction payloads with structured message shrinking + Pi's `serializeConversation` + `truncateHead`/`truncateTail`.

4. **`extensions/lsp.ts`** - Repo-configured LSP navigation and post-edit diagnostics over `vscode-jsonrpc/node`:
   - Registers the `lsp` tool (`find`, `symbols`, `def`, `refs`, `impls`, `hover`, `callers`, `callees`) by symbol name using `.pi/setup.json` `lsp` (defaulting to TypeScript 7 `tsc --lsp --stdio`).
   - Appends newly introduced or remaining LSP diagnostics to `edit` and `write` results within a 4s wall-clock budget.

5. **`extensions/file-changes.ts`** - Pure `tool_result` read numbering and single-file lint listener:
   - Adds 1-based line numbers to text `read` results (skipping images and preserving Pi footers + `structuredContent`) and runs `.pi/setup.json` `checks.lintOne` after `edit`/`write` without overriding Pi's built-in file tools.

6. **`extensions/bash-output.ts`** - Pure `tool_result` output cap and read-budget tracker:
   - Caps overflowing `bash`, `codemode`, and `read` outputs within `limits.toolOutputMaxBytes` (default `8500` bytes) using Pi's `truncateHead`/`truncateTail`, saves full logs to `<tmpdir>/pi-bash-output/`, preserves `structuredContent` on unchanged outputs, and emits cumulative read-budget warnings past `350000` bytes.

7. **`extensions/respond.ts`** - Live mid-work progress bridge (`respond` tool):
   - Emits `outputty:respond` over an injected `respondBus` so main agents and in-process background subagents post live progress updates rendered safely via `@earendil-works/pi-tui` `Text`/`TruncatedText`.

8. **`extensions/links.ts`** - Global rule link bootstrapper:
   - Symlinks `<agentDir>/AGENTS.md` -> `system/rules.md` and `<agentDir>/rules.json` -> `templates/rules.json` on load if missing or dangling.

## Core Workflow

```mermaid
flowchart LR
  you([you]) --> plan[plan session]
  plan -->|ticket| github[(GitHub Issues)]
  github --> build[build session, builds & fixes inline]
  build -->|parallel Agent calls| specialists[reviewer / reviewer-neon subagents]
  specialists -->|grouped wakeup| build
  build -.->|HALT / auto re-plan| oracle[oracle subagent]
  oracle -.->|ruling / PLANNED| build
  build -->|READY| orch[orchestrator]
  orch -->|GO-AHEAD| build
  build -.->|ask| you
```

1. **Plan (`/skill:plan` / `/skill:herdr plan`)**: runs Step 0 depth analysis, interviews on undecided product choices, updates `prd.md`/`trd.md`/`glossary.md` when needed, reviews adversarially, and files a rewrite-first behavioral ticket (desired-state `Solution`, positive/negative `Outcomes`, coarse `Area`, `Base` — zero patch anchoring) via `github_ticket`.
2. **Unwrap & Build Pre-flight (`cli/build/unwrap.ts`)**: picks buildable tickets in area-disjoint order (`pick.ts`), classifies complexity/layers (`classify.ts`), claims the ticket, creates its worktree under `.worktrees/`, reads fresh `prd.md`/`trd.md`/`glossary.md`/`code.md` anew on live Base, closes already-fixed tickets or raises spec conflicts to the user (`VERDICT: NEEDS-USER`), and writes `tmp/preflight-plan.md` + `tmp/review-verify.mjs` (proved failing on Base) before any repo edit.
3. **Build & Check (`/skill:build`)**: compacts before each new ticket (never between stack layers), implements the clean-slate rewrite incrementally against `system/code.md` + fresh repo specs, runs configured typecheck/tests + `tmp/review-verify.mjs` once before review, and opens a PR.
4. **Parallel Review & Merge**: uses `@outputty/pi`'s shared `review` skill (`skills/review/SKILL.md`), bundles context with `review-prep.ts` (embedding `tmp/preflight-plan.md` and `tmp/review-verify.mjs` verbatim), spawns parallel read-only `reviewer` (or `reviewer-neon`) subagents (`allowed_subagents: none`) to audit both the code and complete old-mechanism deletion, validates and fixes surviving findings with one commit per `fix` todo, verifies `HEAD` receipts (`verify.ts`), executes any non-user-input scope/size additions in-ticket (adding a visible `kind: "layer"` todo and appending checks to `tmp/review-verify.mjs`), automatically files a plain-English `needs-planning` follow-up `#<m>` **only** when user input is genuinely required (finishing `#<n>` cleanly as-is), merges via `layer.ts merge`, and updates `ledger.ts`.

## Configuration

Subagents run through `@tintinweb/pi-subagents` configured in `~/.pi/agent/subagents.json` (`backgroundByDefault: true`, `defaultJoinMode: "smart"`, `workflowsEnabled: false`, `schedulingEnabled: false`, `maxSubagentDepth: 2`, `maxConcurrentNested: 0`, `toolDescriptionMode: "compact"`, `fallbackSubagent: "none"`, `widgetMode: "off"`). Safe mode for `claude-bridge` lives in `~/.pi/agent/auth.json`:

```json
{ "claude-bridge": { "type": "api_key", "key": "not-used", "env": { "CLAUDE_CODE_SAFE_MODE": "1" } } }
```

`/skill:init` inspects machine config with `cli/init/check.ts` and writes missing defaults with `check.ts --write` (creating `.bak` backups and preserving custom settings).

- `OUTPUTTY_CONTEXT_CAP` - optional, default `750000` (overridden per repo by `.pi/setup.json` `limits.compactAtTokens`). Token threshold where settled sessions auto-compact.
- `OUTPUTTY_MAX_ORACLE_RULINGS` - optional, default `1` (overridden per repo by `.pi/setup.json` `agents.oracleMaxRulings`). Maximum non-`auto` `oracle` ruling calls per ticket in a build session.

## Skills

- **`init`** (`/skill:init`) - detects repo tooling (`detect.ts`), validates machine config (`check.ts`), generates `.pi/setup.json` and an individual `.githooks/pre-commit` (`pre-commit.ts`), copies templates, and drafts `AGENTS.md` / `prd.md` / `trd.md` / `glossary.md`.
- **`review`** (`/skill:review`) - shared package-owned review contract covering all five lenses (done-when/breakage, principles/DI, DX/API with docstrings audit, semantic hygiene/style, and complexity) against live repo specs, plus standalone path and branch-level read-only audits.
- **`github_ticket` & `github_pr_stack`** (in `extensions/github/`) - native `@octokit/rest` tools for GitHub issues (`feature:<slug>` labels) and PR chains, emitting `pi.events` for reactive `piqado` todo sync.
- **`plan`** - runs Step 0 depth analysis, interviews on product decisions, updates specs, reviews adversarially, files rewrite-first behavioral tickets (`Solution` + positive/negative `Outcomes`), and runs in headless `Auto mode` under `oracle` when mechanical re-alignment is needed.
- **`build`** - orchestrates sequential ticket execution inside a build session across unwrap, incremental implementation, pre-review verification, parallel reviewer fanout, fixes, and merge.
- **`herdr`** - opens and messages separate Herdr tabs/panes (`plan`, `build`, `research`, `prototype`, `orchestrator`) via `cli/herdr/session.ts`.
- **`steer`** - persists confirmed workflow/process corrections outside the repo via `steer_session` and `/steer`.
- **`typescript`** - TypeScript rules for validation, narrowing, TSDoc, and targeted tests.
- **`research`**, **`prototype`**, **`documentation`**, **`charts`** - multi-agent repo research, isolated prototyping, Diátaxis doc authoring, and text-fence diagrams.

## License

Unlicense
