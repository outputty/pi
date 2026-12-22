---
name: steer
description: "Persists repo-wide steering corrections outside the codebase (~/.pi/agent/steering/<repo-hash>.json) so they survive compaction and auto-inject into every session, builder, and subagent. Use when the user gives a workflow, style, or process correction."
---

# Session steering

## 1. Confirm before persisting

**Ask before saving a rule; skip one-off instructions.**

When the user gives a workflow, style, or process correction (for example: "always ...", "never ...", "from now on ...", "stop doing X"):

1. **Ask for confirmation first**: ask the user whether to persist this rule (via `ask` when available, or a short direct confirmation) and show the concise rule wording you plan to save.
2. **Persist outside the codebase**: once confirmed, call `steer_session({ action: "add", rule: "<concise rule>" })`. Rules are saved atomically to `~/.pi/agent/steering/<repo-hash>.json` (never inside the repo), watched reactively via `fs.watch`, shown in the Outputty `Steering` tab above the editor, and automatically injected into every turn, compaction, builder, and subagent.
3. **Skip one-off commands**: do not persist single-step user instructions (such as "fix #2", "skip this test", or "yes") unless the user asks for them to apply broadly.
4. **Autonomous build corrections**: inside build sessions, do not stop to ask confirmation when recording a recurring bug, lint/typecheck trap, build-order dependency, review finding, or tooling workaround you spotted and fixed — call `steer_session({ action: "add", rule: "<concise rule>" })` immediately so the orchestrator, future builds, and subagents inherit it automatically.
5. **Manage rules**: use `steer_session({ action: "list" | "toggle" | "remove" | "clear" })` or tell the user they can run `/steer <rule> | list | toggle <n> | remove <n> | clear`.
