# outputty for pi

outputty is a [pi](https://pi.dev) package that turns GitHub issues into reviewed pull requests: you plan a ticket with pi, and a build session in [Herdr](https://herdr.dev) builds it with subagents, reviews every layer and the whole ticket, and leaves the PR for you to merge.

## Installation

Install pi and Herdr first, then run:

```bash
herdr integration install pi
pi install npm:pi-claude-bridge
pi install npm:pi-antigravity-acp-provider
PI_SERVER_NODE_VERSION=24.23.0 pi install npm:pi-better-subagents
pi install npm:@juicesharp/rpiv-ask-user-question
pi install npm:@juicesharp/rpiv-todo
pi install npm:@narumitw/pi-goal
pi install npm:pi-background-tasks
pi install npm:pi-lens
pi install npm:pi-web-access
pi install git:github.com/outputty/pi
claude auth login
```

Then, in pi, run `/login` and pick **Google Antigravity (ACP)**, and add the two entries under [Configuration](#configuration).

## Quick Start

In a repo, inside Herdr:

<!-- illustrative -->

```text
pi
/skill:init                                  # once per repo: templates, labels, AGENTS.md, principles.md
/skill:plan CSV export on the reports page   # interview → ticket #12 filed on the board
/skill:tracker                               # #12 buildable, with its /goal line
/skill:herdr build #12                       # a builder tab opens and runs the /goal line
```

The builder tab ends with a PR into a feature branch, and the orchestrator tab tells you it is `READY`.

## Core Concepts

```mermaid
flowchart LR
  you([you]) --> plan[plan session<br/>Opus]
  plan -->|ticket| gh[(GitHub issues<br/>+ board)]
  gh --> build[build session<br/>Sonnet · todos]
  build -->|one per layer| builder[builder subagent<br/>Sonnet low / Opus low]
  builder -->|PR| review[layer review<br/>Neon medium / Opus medium]
  review -->|findings| builder
  build --> master[master review<br/>Opus high / Fable high]
  build -->|READY| orch[orchestrator]
  orch -->|GO-AHEAD| build
  build -.->|question| you
```

### The pieces

- **pi** is the agent in every Herdr pane. outputty adds its rules to every session's system prompt (`extensions/outputty.ts` injects `system/rules.md` and `system/typescript.md`) and its skills (`skills/`).
- **Herdr** holds the sessions: one tab per plan, research or prototype session, and an agents tab with the orchestrator and the builders. `skills/herdr/scripts/session.mjs` starts each one in its own worktree under `.worktrees/`.
- **Models** come from your subscriptions: Claude through Claude Code (`pi-claude-bridge`), Gemini Neon through Google Antigravity (`pi-antigravity-acp-provider`).
- **GitHub** holds the tickets as issues on a project board, and the work as PRs.

### A build

A build session takes one or more tickets under a `/goal` and keeps its state in a todo list.

1. The first todos are the tickets, nothing more.
2. When a ticket's turn comes, `classify.mjs` (Haiku) decides whether it is a stack and rates each layer `simple`, `standard` or `high`; the session writes the ticket's plan as todos: build and review per layer, then the master review, then merge.
3. Each build todo starts a builder subagent in its own worktree, with the `ticket` skill and its own todo list of criteria.
4. Each review todo starts a review subagent with the `review` skill; it ends `VERDICT: PASS`, `FINDINGS` or `HALT`. Findings go back to the same builder.
5. The master review checks the whole ticket's branch against the base its first layer targets: how the layers tie together, and `principles.md`.
6. The PR merges into the feature branch only under the orchestrator's `GO-AHEAD`.

### Models

- **Builder**: `claude-sonnet-5-5:low`; a `high` layer `claude-opus-5-5:low`.
- **Layer review**: `gemini-4-neon:medium`; `claude-opus-5-5:medium` when Neon fails.
- **Master review**, **blocker review**, **plan review**: `claude-opus-5-5:high`; `claude-fable-5-2:high` when any layer is `high`.
- **Classifier**: `claude-haiku-5-5`.

### Questions

A builder that cannot go on returns `BLOCKED: <question>`. The build session adds a review todo, and a review subagent rules on it; a question that changes what you see or ship is asked in the build session's own pane, while every other todo keeps going.

## Configuration

1. Subagents start with `--no-extensions`, so they load their model's provider and the todo list only from this map, in `~/.pi/agent/settings.json`:

   ```json
   {
     "piBetterHarness": {
       "subagents": {
         "defaultTools": "read, bash, edit, write, web_search, fetch_content, todo, codemode",
         "toolExtensions": {
           "web_search": "npm:pi-web-access",
           "fetch_content": "npm:pi-web-access",
           "todo": "npm:@juicesharp/rpiv-todo"
         },
         "providerExtensions": {
           "claude-bridge": "npm:pi-claude-bridge",
           "antigravity-acp": "npm:pi-antigravity-acp-provider"
         }
       }
     }
   }
   ```

2. Claude Code would otherwise bring its own plugins, hooks and output style into every Claude turn; safe mode keeps them out, in `~/.pi/agent/auth.json`:

   ```json
   { "claude-bridge": { "type": "api_key", "key": "not-used", "env": { "CLAUDE_CODE_SAFE_MODE": "1" } } }
   ```

`/skill:init` checks both and offers each missing entry.

## Skills

- **plan**: interviews you and files one ticket with Implementation criteria.
- **build**: coordinates a build, as above.
- **ticket**: what a builder subagent follows for one layer.
- **review**: one PR, or a master review of a whole ticket.
- **herdr**: starts plan, build, research, prototype and orchestrator sessions.
- **tracker**: lists, files, reads and moves tickets.
- **init**, **research**, **prototype**, **audit**, **documentation**, **charts**.

## Development

```bash
pnpm test
pnpm format:check
```
