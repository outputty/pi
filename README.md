# outputty for pi

outputty is a [pi](https://pi.dev) package that turns GitHub issues into reviewed pull requests: you plan a ticket with pi, and a build session in [Herdr](https://herdr.dev) builds it with subagents, reviews every layer and the whole ticket, and leaves the PR for you to merge.

## Installation

Install pi and Herdr first, then run:

```bash
herdr integration install pi
PI_SERVER_NODE_VERSION=24.23.0 pi install npm:@outputty/pi
ln -s ~/.pi/agent/npm/node_modules/@outputty/pi/system/rules.md ~/.pi/agent/AGENTS.md
mkdir -p ~/.pi/agent/rules
ln -s ~/.pi/agent/npm/node_modules/@outputty/pi/templates/rules/typescript.md ~/.pi/agent/rules/typescript.md
ln -s ~/.pi/agent/npm/node_modules/@outputty/pi/templates/rules.json ~/.pi/agent/rules.json
claude auth login
```

Then, in pi, run `/login` and pick **Google Antigravity (ACP)**, and add the two entries under [Configuration](#configuration).

- `PI_SERVER_NODE_VERSION=24.23.0` pins the Node runtime that `pi-better-subagents` installs for itself; without it the install fails on Node 26 with `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`. Required on Node 26.
- `pi update` updates `@outputty/pi` and, within their version ranges, the packages it depends on. The links point into the installed package, so they follow the update.

### What it installs

`@outputty/pi` depends on these pi packages; npm installs them beside it and pi loads them through its manifest:

| Package                              | Gives                                         |
| ------------------------------------ | --------------------------------------------- |
| `pi-claude-bridge`                   | Claude models through your Claude Code login  |
| `pi-antigravity-acp-provider`        | Gemini Neon through Google Antigravity        |
| `pi-better-subagents`                | `subagent_spawn` and the other subagent tools |
| `@juicesharp/rpiv-todo`              | the `todo` tool                               |
| `@juicesharp/rpiv-ask-user-question` | `ask_user_question`                           |
| `@narumitw/pi-goal`                  | `/goal`, `goal_complete`, `goal_wait`         |
| `pi-background-tasks`                | background shell tasks                        |
| `pi-lens`                            | diagnostics, symbol search and its skills     |
| `pi-web-access`                      | `web_search`, `fetch_content`                 |
| `@tigorhutasuhut/pi-rules`           | path rules from `~/.pi/agent/rules/`          |

### Moving from per-package installs

When these packages were installed one by one, install `@outputty/pi` first, then remove the separate entries so it owns them:

```bash
pi remove npm:@tigorhutasuhut/pi-rules
pi remove npm:pi-claude-bridge
pi remove npm:pi-antigravity-acp-provider
pi remove npm:pi-better-subagents
pi remove npm:@juicesharp/rpiv-ask-user-question
pi remove npm:@juicesharp/rpiv-todo
pi remove npm:@narumitw/pi-goal
pi remove npm:pi-background-tasks
pi remove npm:pi-lens
pi remove npm:pi-web-access
pi remove ~/.pi/outputty
```

Re-create the three links above, since the old ones point into `~/.pi/outputty`.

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

- **pi** is the agent in every Herdr pane and every subagent. Each one reads outputty's rules from `~/.pi/agent/AGENTS.md`, a link to `system/rules.md`, and loads its skills from `skills/`. `pi update` updates both.
- **Path rules** come from `@tigorhutasuhut/pi-rules`, which reads `~/.pi/agent/rules/`. `templates/rules/typescript.md` is linked there: the first time pi reads or edits a `.ts` file or a `tsconfig`, it loads the whole `typescript` skill, and it pauses an edit until the skill is in context. `templates/rules.json` keeps Claude Code's `~/.claude/rules/` out of pi.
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

1. Subagents start with `--no-extensions`, so they load their model's provider, the path rules and the todo list only from this map, in `~/.pi/agent/settings.json`. Each `npm:` name resolves to `~/.pi/agent/npm/node_modules/<name>`, where npm puts the packages `@outputty/pi` depends on:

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
           "claude-bridge": ["npm:pi-claude-bridge", "npm:@tigorhutasuhut/pi-rules"],
           "antigravity-acp": ["npm:pi-antigravity-acp-provider", "npm:@tigorhutasuhut/pi-rules"]
         }
       }
     }
   }
   ```

2. Claude Code would otherwise bring its own plugins, skills and output style into every Claude turn; safe mode keeps them out, in `~/.pi/agent/auth.json`:

   ```json
   { "claude-bridge": { "type": "api_key", "key": "not-used", "env": { "CLAUDE_CODE_SAFE_MODE": "1" } } }
   ```

`/skill:init` checks both and offers each missing entry.

## How Claude and Antigravity load these skills

Claude and Gemini Neon see these skills, and the rules, only inside pi. pi loads the skills from this package and the rules from `~/.pi/agent/AGENTS.md`, and puts both in its system prompt; both providers pass pi's prompt to the model, and the model opens a skill's `SKILL.md` with pi's own `read` tool.

```bash
pi -p --model claude-bridge/claude-haiku-5-5 "List the skills available to you"
# wallaby-cli, pi-advisor-flow, pi-lens-…, audit, build, charts, documentation, herdr, plan, prototype, research, review, ticket, tracker, typescript

pi -p --model antigravity-acp/gemini-4-neon:medium "List the skills available to you"
# wallaby-cli, pi-advisor-flow, pi-lens-…, audit, build, charts, documentation, herdr, plan, prototype, research, review, ticket, tracker, typescript

pi -p --model claude-bridge/claude-haiku-5-5 "Use the charts skill: read its SKILL.md and give its title and the tool you used"
# # charts
# Tool used: mcp__custom-tools__read
```

1. **pi** finds the skills through `package.json`'s `pi.skills`, and also picks up `~/.agents/skills/` and the skills other pi packages ship. `init` sets `disable-model-invocation: true`, so the model is not offered it; you run it as `/skill:init`.
2. **Claude** runs as Claude Code through `pi-claude-bridge`: pi's whole prompt, skill list included, is appended to Claude Code's, and pi's tools reach it as `mcp__custom-tools__*`. Claude Code's own skills and plugins stay out because of `CLAUDE_CODE_SAFE_MODE` (see [Configuration](#configuration)); without it, the output style of a Claude Code plugin reached the model in testing.
3. **Gemini Neon** runs through `pi-antigravity-acp-provider` and Antigravity's ACP server, and gets the same list as Claude; Antigravity's own skills and plugins do not appear.
4. **Outside pi**, neither loads them. `claude` reads `~/.claude/skills/` and its plugins, and `agy` reads `.agents/skills/`, `~/.agents/skills/` and `~/.gemini/config/plugins/`; this repo ships to neither. The skills also call tools only pi has: `subagent_spawn`, `todo`, `goal_wait`, `ask_user_question`.

## Skills

- **plan**: interviews you and files one ticket with Implementation criteria.
- **build**: coordinates a build, as above.
- **ticket**: what a builder subagent follows for one layer.
- **review**: one PR, or a master review of a whole ticket.
- **herdr**: starts plan, build, research, prototype and orchestrator sessions.
- **tracker**: lists, files, reads and moves tickets.
- **typescript**: the TypeScript rules; builders and reviewers get it with their own skill.
- **init**, **research**, **prototype**, **audit**, **documentation**, **charts**.

## Development

```bash
pnpm test
pnpm format:check
```

`package.json` lists each dependency's `pi` entries twice: `../../<package>/…`, where npm hoists the package beside `@outputty/pi`, and `node_modules/<package>/…`, where npm nests it on a version clash. pi loads the path that exists. pi's docs say to bundle pi packages instead; bundling would ship one platform's binaries and skip the packages' install scripts, so this relies on pi's loader, which resolves manifest paths without confining them to the package.

Release, after bumping `version`:

```bash
npm login
npm publish
```
