---
name: steer
description: "Persists user session-steering corrections outside the codebase (~/.pi/agent/steering/<session-id>.md) so they survive compaction and auto-inject into every turn. Use when the user gives a session-wide workflow, style, or process correction."
---

# Session steering

## 1. Confirm before persisting

**Ask before saving a rule; skip one-off instructions.**

When the user gives a session-wide correction or steering instruction (for example: "always ...", "never ...", "from now on ...", "stop doing X", or a recurring process preference):

1. **Ask for confirmation first**: ask the user whether to persist this rule for the rest of the session (via `ask` when available, or a short direct confirmation) and show the concise rule wording you plan to save.
2. **Persist outside the codebase**: once confirmed, call `steer_session({ action: "add", rule: "<concise rule>" })`. Rules are saved to `~/.pi/agent/steering/<session-id>.md` (never inside the repo) and automatically re-injected into the prompt on every turn and after every compaction, with a widget tab counter (`Steering (N · X tok)`).
3. **Skip one-off commands**: do not persist single-step instructions (such as "fix #2", "skip this test", or "yes") unless the user asks for them to apply to the whole session.
4. **Manage rules**: use `steer_session({ action: "list" | "remove" | "clear" })` or tell the user they can run `/steer <rule> | list | remove <n> | clear`.
