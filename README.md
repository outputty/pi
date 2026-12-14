# outputty for pi

outputty is a [pi](https://pi.dev) package that turns tickets into reviewed pull requests: you plan a ticket with pi, and a build session in [Herdr](https://herdr.dev) builds it with builders that review and fix every layer and the whole ticket, and leaves the PR for you to merge.

## Installation

Install pi and Herdr first, then run:

```bash
herdr integration install pi
pi install npm:@outputty/pi
claude auth login
```

Then, in pi, run `/login` and pick **Google Antigravity (ACP)**, and add the entry under [Configuration](#configuration).

- Each time pi starts, outputty links `~/.pi/agent/AGENTS.md` and `~/.pi/agent/rules.json` into the installed package when they are missing; a file you already have at one of those paths stays.
- Before each turn of a top-level session, outputty turns on `subagent` and `subagent_supervisor` when they are off, as in a session resumed from before `pi-subagents` was installed.
- `pi update` updates `@outputty/pi` and, within their version ranges, the packages it depends on. The links point into the installed package, so they follow the update.

### What it installs

`@outputty/pi` depends on these pi packages; npm installs them beside it and pi loads them through its manifest:

| Package | Gives |
| --- | --- |
| `pi-claude-bridge` | Claude models through your Claude Code login |
| `pi-antigravity-acp-provider` | Gemini Neon and Hydrogen through Google Antigravity |
| `pi-subagents` | `subagent`, `subagent_supervisor` and `bg_wait`, and the `builder` and `review` agents in `agents/` |
| `pi-intercom` | `contact_supervisor`, which a builder asks the build session a question with |
| `@juicesharp/rpiv-todo` | the `todo` tool |
| `pi-background-tasks` | background shell tasks |
| `pi-web-access` | `web_search`, `fetch_content` |
| `@outputty/piqa` | `ask`, `reopen_question`, per-question agents, the native Glimpse questions window, and the `questions` skill on how to ask |
| `@tigorhutasuhut/pi-rules` | path rules from `~/.pi/agent/rules/` |

## Quick Start

In a repo, inside Herdr:

<!-- illustrative -->

```text
pi
/skill:init                                        # once per repo: templates, labels, AGENTS.md, principles.md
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
  tracker --> build[build session<br/>Hydrogen low]
  build -->|one per ticket| builder[builder, fixes too<br/>Hydrogen medium]
  builder -->|PR| review[review coordinator<br/>Neon medium]
  review -->|parallel skills| specialists[review workers, review-* skills<br/>Hydrogen medium]
  specialists -->|findings| review
  review -->|verified report| builder
  builder -.->|questions, verdict line| build
  build -->|READY| orch[orchestrator<br/>Hydrogen]
  orch -->|GO-AHEAD| build
  build -.->|question| you
```

### The pieces

- **pi** is the agent in every Herdr pane and every subagent; `pi-subagents` starts the subagents, and loads the `builder`, `planner` and `review` agents from `agents/`. Interactive sessions read outputty's rules from `~/.pi/agent/AGENTS.md`, a link to `system/rules.md`, which carry four working habits (goal first, settle by running, prove it works, encode repeated corrections) and concise reply/code rules; subagents set `inheritGlobalContext: false` so interactive formatting never leaks into reviews or verdicts, carrying only the code and security rules they need. `extensions/file-changes.ts` gives `edit` `replaceAll` for the same change in many places and `from`/`to` to replace a block without quoting it, and strips built-in `read`/`write`/`edit` prompt guidelines. `extensions/builder-runs.ts` refuses a `subagent` workflow that starts builders, so each builder runs from its own call with its own id and `#<n>` label, and refuses a builder past the build's cap, one by default (`builders <k>` in the build's first message raises it). `extensions/subagents.ts` keeps subagent tools active in resumed sessions and defaults `PI_SUBAGENT_MAX_DEPTH` to `3` when unconfigured so coordinator → builder → review coordinator → parallel `review` skill workers can run out of the box. `extensions/bash-output.ts` keeps `bash`, `read`, and `bg_wait` outputs inline below Antigravity's truncation cutoff (200 lines / 7.5 KB) with continuation hints and inlined child verdicts, so models avoid paging saved output files. `extensions/tool-activity.ts` adds opt-in hidden tool activity mode (`hideToolActivity` in `~/.pi/agent/settings.json`, toggled with `Ctrl+Shift+O` or `/tool-activity`), hiding model-initiated tool calls, results, errors, and tool images while keeping assistant text visible and revealing collapsed activity on demand. After each TypeScript `edit` or `write`, `extensions/lsp.ts` asks the repo's TypeScript 7 server about the file and the files that import it, and the result ends with the errors the change added, else the ones left, else that there are none. Each agent loads its skills from `skills/`. `pi update` updates both.
- **Path rules** come from `@tigorhutasuhut/pi-rules`, which reads `~/.pi/agent/rules/` and `.pi/rules/`. `templates/rules.json` keeps Claude Code's user and repo `.claude/rules/` out of pi; TypeScript rules load through the `typescript` skill declared on each agent.
- **The `lsp` tool** navigates TypeScript by symbol name: `lsp({ action: "refs", file: "src/engine.ts", name: "stateFor" })` lists every call site as `file:line:column`, tests included; `find`, `symbols`, `def`, `impls`, `hover`, `callers` and `callees` work the same way. It asks the repo's own TypeScript 7 server, `node_modules/.bin/tsc --lsp`, else the global one from `npm install -g typescript@7` in a worktree with no node_modules yet, started on the first call and kept for the session. A `bash` search for one symbol, such as `rg -n 'stateFor\(' src`, ends with `lsp: stateFor is declared at src/engine.ts:1:17  function stateFor(name: string): string`, and a search for text is left as it came back. Every session's rules send symbol lookups to the language server for the code's language, `lsp` for TypeScript and JavaScript, and keep `rg` for text and for languages with no server.
- **Herdr** holds the sessions: one tab per plan, research or prototype session, and an agents tab with the orchestrator and the build sessions. `skills/herdr/scripts/session.mjs` starts each one in its own worktree under `.worktrees/`.
- **Models** run on Gemini Neon and Hydrogen through Google Antigravity (`pi-antigravity-acp-provider`); `pi-claude-bridge` stays installed if you also use Claude manually in pi.
- **The tracker** is each repo's own `tracker` skill, which `/skill:init` copies from `templates/skills/tracker/` into the repo's `.agents/skills/tracker/`; pi loads it once you trust the repo. The template files tickets as GitHub issues, each labelled `feature:<slug>` for the feature branch it targets, so a build takes only its feature's tickets and you filter them with `gh issue list --label feature:<slug>`; there is no project board. It can be edited per repo.
- **GitHub** holds the work as PRs.

### A build

A build session runs `/skill:build` with the tickets it names, or every buildable ticket when it names none; you add tickets by naming them. It starts one builder per ticket, one PR each, ends its turn while builders run, and starts the next ticket when a builder returns; a ticket that shares a file with one already started waits for its merge. GitHub shows the progress: a claimed ticket is assigned, a merged one is closed with its PR. The session writes to you only to ask a question that needs you.

1. The session takes the tickets and picks the ones that can start.
2. When a ticket's turn comes, `unwrap.mjs` runs `drift.mjs` (verifying its plan was read on the branch the build starts from and every path it read at its draft commit still exists; a stale ticket goes back to planning before any builder starts), classifies it with `classify.mjs` (Hydrogen), claims it, and creates its worktree. A ticket is one PR, its tests included, unless it is labelled `stack` or the estimate passes 1000 lines; a larger change stacks in the fewest layers of about 600 lines. Each layer is rated `simple`, `standard` or `high`.
3. Each ticket starts a builder in its own worktree, with the `ticket` skill.
4. Before its review the builder checks its own diff: no old names left, docstrings, comments and the PR body rewritten, a test for every edge case. It opens its PR and starts one review agent on Neon with the repo's own `review` skill, `.pi/skills/review/SKILL.md`, which pre-fetches shared PR/ticket/diff context into `/tmp/`, fans out in parallel via `.pi/skills/review/scripts/fanout.js` to read-only `review` workers on Hydrogen (each loading one `.pi/skills/review-*/SKILL.md` specialist skill), independently validates and deduplicates their findings, edits nothing, and ends `VERDICT: PASS` or `HALT`. The builder fixes every finding, one commit per axis, and no re-review follows; a finding that needs a ruling goes to an oracle the builder starts. A layer the classifier rates `simple`, below the top of a stack, skips its review, and the next layer's review reads its diff too; each review reads the earlier layers' review findings and rulings first; `classify.mjs` keeps every rating in `outputty-feed/classify.jsonl` in the git directory. While editing, the builder runs only the tests each edit reaches, and the TypeScript line after each edit is its typecheck; before its review it runs the repo's typecheck once and the tests related to every file its branch changes, and the repo's pre-push hook checks format and lint on the files each push sends. Knip is a task of its own: no builder and no review runs it, nor the full `pnpm check`. A review that ends `HALT` sends the builder to an oracle for a ruling before it changes code. Only the builder reports to the build session, with its verdict line; its review agent reports to it alone.
5. Each builder merges its own PR into the feature branch once its review passes: `layer.mjs merge` only merges and closes the ticket, since the branch is already typechecked, tested and reviewed, and the builder returns `VERDICT: MERGED`. A stack's top layer merges the whole stack. The build session never merges: it reads that one line and keeps the ledger; on `STOP` it has running builders leave their PRs open for the user.

### Models

- **Build session & orchestrator**: `antigravity-acp/gemini-4-hydrogen` (`low` thinking for build sessions).
- **Builder**, which also fixes the review's findings: `antigravity-acp/gemini-4-hydrogen:medium`, for every layer.
- **Review**: `antigravity-acp/gemini-4-neon:medium` coordinator fanning out in parallel to read-only `review` workers on `antigravity-acp/gemini-4-hydrogen:medium` (each loading a `.pi/skills/review-*/SKILL.md` specialist skill); it validates findings and edits nothing.
- **Blocker review**: `antigravity-acp/gemini-4-neon:high`.
- **Planner, plan & research sessions**: `antigravity-acp/gemini-4-neon` (`high` thinking for research).
- **Classifiers, scouts, research subagents & prototype sessions**: `antigravity-acp/gemini-4-hydrogen`.

### Questions

A builder that cannot go on starts an `oracle` subagent on Neon high, which rules from `principles.md` and the ticket. The builder applies a ruling itself and sends the ticket back to planning when the fix reaches merged code or another open ticket. Only a question that changes what you see or ship goes to the build session, which asks you with `ask` from [`@outputty/piqa`](https://github.com/outputty/piqa#readme) while every other ticket keeps going.

## Configuration

Subagents run in the background and load pi's own extensions and providers, so they need no settings of their own. Claude Code would otherwise bring its own plugins, skills and output style into every Claude turn; safe mode keeps them out, in `~/.pi/agent/auth.json`:

```json
{ "claude-bridge": { "type": "api_key", "key": "not-used", "env": { "CLAUDE_CODE_SAFE_MODE": "1" } } }
```

`/skill:init` checks it with `skills/init/scripts/check.mjs` and, on your yes, adds the missing entries with `check.mjs --write`, which keeps a `.bak` of each file it changes and leaves an entry you set differently.

- `OUTPUTTY_CONTEXT_CAP` - optional, default `200000`. A session that settles with more context tokens than this compacts, so a long-lived session such as a build coordinator re-reads at most about the cap on each turn. A model whose window is at or under the cap keeps pi's own threshold.

## How Claude and Antigravity load these skills

Claude and Gemini Neon see these skills, and the rules, only inside pi. pi loads the skills from this package and the rules from `~/.pi/agent/AGENTS.md`, and puts both in its system prompt; both providers pass pi's prompt to the model, and the model opens a skill's `SKILL.md` with pi's own `read` tool.

```bash
pi -p --model antigravity-acp/gemini-4-hydrogen "List the skills available to you"
# wallaby-cli, pi-advisor-flow, audit, build, charts, create-review-skill, documentation, herdr, plan, prototype, research, ticket, tracker, typescript

pi -p --model antigravity-acp/gemini-4-neon:medium "List the skills available to you"
# wallaby-cli, pi-advisor-flow, audit, build, charts, create-review-skill, documentation, herdr, plan, prototype, research, ticket, tracker, typescript

pi -p --model antigravity-acp/gemini-4-hydrogen "Use the charts skill: read its SKILL.md and give its title and the tool you used"
# # charts
# Tool used: read
```

1. **pi** finds the skills through `package.json`'s `pi.skills`, and also picks up `~/.agents/skills/` and the skills other pi packages ship. `init` sets `disable-model-invocation: true`, so the model is not offered it; you run it as `/skill:init`.
2. **Claude** runs as Claude Code through `pi-claude-bridge`: pi's whole prompt, skill list included, is appended to Claude Code's, and pi's tools reach it as `mcp__custom-tools__*`. Claude Code's own skills and plugins stay out because of `CLAUDE_CODE_SAFE_MODE` (see [Configuration](#configuration)); without it, the output style of a Claude Code plugin reached the model in testing.
3. **Gemini Neon** runs through `pi-antigravity-acp-provider` and Antigravity's ACP server, and gets the same list as Claude; Antigravity's own skills and plugins do not appear.
4. **Outside pi**, neither loads them. `claude` reads `~/.claude/skills/` and its plugins, and `agy` reads `.agents/skills/`, `~/.agents/skills/` and `~/.gemini/config/plugins/`; this repo ships to neither. The skills also call tools only pi has: `subagent`, `contact_supervisor`, `todo`, `ask`, `lsp`.

## Skills

- **plan**: interviews you and files one ticket: its goal, your program once it ships, its **Done when** checks, the first of which runs your program, the **Decisions** the code does not settle, and the files it lands in. It settles by a spike what a run can settle and asks you only product calls, runs every check on the ticket's Base before filing, and skips the interview for a one- or two-file change with nothing to decide.
- **Re-planning**: a principles finding is ruled by the blocker review and fixed in the build, with the ruling recorded under the ticket's **Decisions**; a ticket goes back only when the ruling needs you or reaches past it, or when it drifted from its Base. The `planner` agent's auto mode then re-aligns it in four steps (load context, rewrite the lines that broke, prove on Base, update the ticket) with no subagents; only when it needs you does a plan tab open, forked from that run, asking just its open questions.
- **build**: coordinates a build, as above.
- **ticket**: what a builder follows for one layer: build it to its **Done when** checks and nothing above them, run after each edit only the tests it reaches, and the typecheck and the tests related to its changes once before the review, leave the user docs as they are, review it, fix the findings.
- **create-review-skill**: writes the repo's own `review` skill in `.pi/skills/review/`. It asks you first what a review must prove, what blocks a merge and what it leaves alone, then reads the repo against your answers and proves the skill on a merged PR. A build starts no builder until the repo has one.

The planning and review habits follow Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) in a lighter form: plan through runs, keep a ticket to its goal and checks, and keep only findings a run proves.

- **herdr**: starts plan, build, research, prototype and orchestrator sessions.
- **tracker** (per repo, from `templates/skills/tracker/`): lists, files, reads and moves tickets. `tickets.mjs file` files a settled ticket `ready` and one with open questions under **Assumptions** `needs-planning`, so a ticket a plan or build session settles needs no second plan session.
- **typescript**: the TypeScript rules; the ticket and review agents get it with their own skill.
- **init**, **research**, **prototype**, **audit**, **documentation**, **charts**.
