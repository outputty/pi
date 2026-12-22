---
name: prototype
description: 'Prototypes an idea or a ticket on a prototype branch: tests first, existing patterns, anything new stubbed. Use for /skill:prototype, "prototype this", or when the user wants to see an idea working before it is planned.'
---

# Prototype an idea on a branch

Proves an idea or ticket on `prototype/<name>` with passing tests and stubbed unknowns, so planning starts from working code instead of guesses. `<name>` is the ticket number or the idea in kebab case.

**Edit scope:** Commit only on `prototype/<name>` (tests included as real tests); change only what tests need; run tests alone (lint, typecheck, and review belong to the build). The ticket's **Base** line is the only ticket edit.

## 1. Think before coding

**Pin the real example first. Find the nearest sibling pattern.**

- Read `../../system/code.md` (and `<repo>/code.md` when present) and requirements: for a ticket, read its body, labels, and comments (`tracker` skill) - `## Solution` and **Done when** are the requirements; for an idea, the user's words are the requirements.
- If an idea carries no end-to-end example, ask for one via `ask` (`blocking: false`, your best guess as option 1).
- Find the **Sibling** (nearest existing pattern to copy) and start `prototype/<name>` from `main`: `git fetch origin main && git switch -c prototype/<name> origin/main`.

## 2. Goal-driven tests first

**Write failing tests before wiring. A test that already passes proves nothing.**

- Write real tests first - one per requirement, per the code rules' **Tests**. When changing existing behaviour, update the test that pins it instead of adding a duplicate.
- Run them: every new or changed test must fail for the reason its requirement names.
- Stop at any test that already passes: rewrite it or report the requirement as already met.
- Commit: `test(prototype): <requirement>`.

## 3. Simplicity first & surgical wiring

**Shortest diff that turns tests green. Copy existing seams; stub everything new.**

- Wire each failing test by copying the Sibling's pattern in the fewest lines; run tests after each change and commit each green test (`feat(prototype): <what works now>`).
- Use seams, types, abstractions, and dependencies the repo already has. Never invent a new abstraction in a prototype: hard-code or fake the smallest thing that passes and mark the line `TODO: stub - <what the build must design>`.
- Stub any test still failing after two attempts.
- **Ties between two existing patterns**: if nearest code or diff size already settles it, take it without asking. Only when two patterns have similar diff size and an unclear winner, name the deciding **observable** (e.g. run time) and offer a trial:
  - On yes: commit first, spawn one parallel subagent or local worktree per pattern judged on that observable, cherry-pick the winner, and clean up every temporary fork.
  - On no: copy the simpler pattern.

## 4. Prove, publish & hand back

**Run the real end-to-end example before pushing.**

- Run the end-to-end example (user's or ticket's) on the branch and capture its real output. For UI changes, start the dev/preview server with `--host 0.0.0.0` and print its LAN URL.
- Push (`git push -u origin prototype/<name>`) and list added stubs (`git diff origin/main...HEAD | grep '^+.*TODO: stub'`).
- For a ticket, point its `- Base:` line at `prototype/<name>` (`gh issue view <n> --json body --jq .body > tmp/issue.md`, edit, `gh issue edit <n> --body-file tmp/issue.md`).
- Report in the shape of [references/report.md](references/report.md). If the user says it is not what they meant, ask what they expected and loop from section 2.
