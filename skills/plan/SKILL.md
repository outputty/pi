---
name: plan
description: 'Plans one ticket with the user and files it. Use on "plan this", "let''s plan", or planning an idea, ticket number or prototype branch.'
---

# plan

Plans an idea, `needs-planning`/`parked` ticket, or `prototype/<name>` branch into a `ready` ticket.

## Steps

- [ ] 1. **Principles first**: read `principles.md` and the docs named in `CLAUDE.md`/`AGENTS.md`. If the idea contradicts a principle, say so in your first reply - **quote the conflicting principle line** and the conflicting part first - and make resolving it the **first decision**: keep the principle and adapt the idea, or agree a **new principle** (landed first in its own PR, with new terms added to **Language**, before filing).
- [ ] 2. **Load context**: for a ticket `#<n>`, open with the **Why** and **What** of its last `needs-planning:` comment; for `prototype/<name>`, treat its diff tests as requirements and each `TODO: stub` as a decision.
- [ ] 3. **XY check** ([references/xy-check.md](references/xy-check.md)): write the goal (X) and ask (Y) as end-to-end examples. List three explicit branches as the first decision (least work first): **Refuse the case**, **Drop Y**, and **Build Y**.
- [ ] 4. **Decision tree & interview** ([references/decision-tree.md](references/decision-tree.md), [references/question.md](references/question.md)): open every round with a short ASCII decision tree (`✓` settled, `→` asked now, `○` waiting) and ask **all independent ready decisions** in one round using `ask_user_question` (up to four questions per call). Reuse existing repo patterns without asking how, and decide ticket organization (size, order, stacking, gating, priority, closing) yourself.
- [ ] 5. **Spike examples & settled state**: whenever spiking or proposing a design, show one concrete runnable **end-state example** covering existing cases with its command/output (or `not run`). Keep a **Settled** list in the scratch file; after compaction, re-read it and the user's first message before the next round.
- [ ] 6. **End-state-only ticket**: `## Solution` and `## Implementation criteria` state **end state and concrete usage examples only** - never include file paths, symbols, seams, test commands, or implementation steps ("how"), even if mentioned during the interview. Every criterion has a failing-before / passing-after case.
- [ ] 7. **Conflict check & review**: after the user approves the draft, run `node scripts/others.mjs <plans-dir> <slug>`, start one read-only `subagent_spawn` per 10 items (`model: "claude-bridge/claude-sonnet-5-5:low"`, `skills: []`, `tools: ["read", "bash"]`) to check for conflicts, settle non-behavioral conflicts yourself (if none exist, proceed straight to review and filing without asking for confirmation), then review the draft before filing with one `subagent_spawn` (`model: "claude-bridge/claude-opus-5-5:high"`, or `claude-bridge/claude-fable-5-2:high` when the draft's Complexity is `high`; `skills: []`, `tools: ["read", "bash"]`) briefed with the draft, the conflict results and `principles.md`, and wait for its completion message. Put its findings into the draft and tell the user in one line.
- [ ] 8. **File**: file the ticket (`tracker` skill) with **Base**, **Drafted against**, **How to validate**, blockers, and priority. File split tickets directly as `ready` (never `needs-planning`), each with its own Implementation criteria and **How to validate**, post the plan record as one comment, delete the scratch file, and stop.

## Do

- Edit repo files only for an agreed `principles.md` PR; never build code during planning.
- Keep **Attempted** as one line per dropped branch/option and why it was ruled out.
