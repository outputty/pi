# outputty for pi

outputty runs planned tickets to pull requests in [pi](https://pi.dev), inside [Herdr](https://herdr.dev): a plan session files a ticket, a build session unwraps tickets into todos and hands each layer to a builder subagent, review subagents check every layer and the whole ticket, and you merge.

```text
/skill:plan "<idea>"          → a ticket on the board, with Implementation criteria
/goal tickets #12, #14 built  → build session
  todo: #12, #14                       the first list holds the tickets only
  #12 → classify.mjs                   stack? each layer's complexity (Haiku)
      → L1 build   sonnet:low          builder subagent in .worktrees/, with its own todo list
      → L1 review  neon:medium         review subagent; opus:medium when Neon fails
      → L2 build   opus:low            a high layer
      → L2 review  neon:medium
      → master     opus:high           fable:high when any layer is high
      → merge on GO-AHEAD, READY to the orchestrator
  blocked → review todo → opus:high (fable:high) rules, or asks you in the build pane
```

## Install

1. Install pi and Herdr, then `herdr integration install pi`.
2. Install the packages outputty builds on:

   ```bash
   for p in pi-claude-bridge pi-antigravity-acp-provider pi-better-subagents @juicesharp/rpiv-ask-user-question \
            @juicesharp/rpiv-todo @narumitw/pi-goal pi-background-tasks pi-lens pi-web-access; do pi install "npm:$p"; done
   pi install git:github.com/outputty/pi
   ```

   `pi-better-subagents` fails to install on Node 26; prefix its install with `PI_SERVER_NODE_VERSION=24.23.0`.

3. Log in: `claude auth login` for the Claude bridge, then `/login` in pi for Google Antigravity (ACP).
4. Wire the subagents, in `~/.pi/agent/settings.json`:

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

   and keep Claude Code's own plugins, hooks and output style out of bridge turns, in `~/.pi/agent/auth.json`:

   ```json
   { "claude-bridge": { "type": "api_key", "key": "not-used", "env": { "CLAUDE_CODE_SAFE_MODE": "1" } } }
   ```

5. In each repo, run `/skill:init`: it checks the above, copies the ticket and PR templates and the pre-commit hook, and drafts the repo's `AGENTS.md` and `principles.md` with you.

## Sessions

`skills/herdr/scripts/session.mjs` starts every session in its own Herdr tab or pane, in a worktree under `.worktrees/`, and sends its first message:

- **Plan** (`plan`): Opus; ends with one ticket filed.
- **Build** (`build`, `build-loop`): Sonnet at medium; coordinates, never writes code; asks you its questions in its own pane.
- **Orchestrator**: one per workspace; hears `READY` and relays `GO-AHEAD` / `STOP`.
- **Research** and **Prototype**: their own tabs.

## What is in this repo

- `extensions/outputty.ts` puts `system/rules.md` and `system/typescript.md` into every session's system prompt.
- `skills/` holds the skills pi loads: audit, build, charts, documentation, herdr, init, plan, prototype, research, review, ticket, tracker.
- `templates/` holds what init copies into a repo.
- `__tests__/` runs with `pnpm test`.
