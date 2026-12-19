---
name: research
description: 'Researches a topic with many agents, grills the user until every base is covered, validates the findings, and ends with a reference document under docs/research/. Use for /skill:research, "research this", or when a topic needs research before it is planned.'
---

# Research a topic into a reference document

Turns a topic into a source-verified reference document `docs/research/<slug>.md` (opened as a PR) so `/plan` decides from evidence instead of guesses. `<slug>` is the topic in kebab case.

**Edit scope:** End at the research document PR (tickets stay with planning). Model and thinking come from `.pi/setup.json` (`models.researcher` / `models.thinking.researcher`) or the session default.

## 1. Think before researching

**Nail down what `/plan` must decide before spawning a single scout.**

- Read `../../system/code.md` (and `<repo>/code.md` when present) so options are evaluated through its `deletions -> simplification -> additions` bar, and open a `mcp__piqado__todo_manage` tree (`kind: "research"`) with subtasks for interview, scout research, sorting, validation, document write, and PR.
- Grill the user with `ask` (one call per question, `parent` for follow-ups): what must `/plan` be able to decide, what is already known, and what is out of scope? Keep asking until every branch has an answer.

## 2. Fan out read-only scouts in parallel

**One bounded question per scout. Every finding carries a source.**

- Split the topic into independent questions and add one `kind: "research"` subtask per question (`in_progress`).
- Spawn one read-only `Agent({ subagent_type: "scout", name: "<slug>", description: "Research <question>", prompt })` per question in parallel in one turn, briefing each with its question, allowed sources, and the check that proves a finding. Wait for the grouped completion wakeup and complete each subtask as findings land.
- Sort findings into categories with one `Agent({ subagent_type: "scout", name: "sort-findings", description: "Group research findings", prompt })`.

## 3. Validate every finding yourself

**Unverified claims never enter the document.**

- Independently verify every finding against its cited source.
- Re-run with a fresh scout any question whose finding fails or lacks a verifiable source (always pass the source).
- Ask the user with `ask` any new questions raised by validated findings, and research the answers.

## 4. Write, ship & hand back

**Current, validated facts only; history belongs in the PR.**

- Write `docs/research/<slug>.md`: topic, each category with validated findings (each with its source and how to verify it), and what remains unknown. Exclude unvalidated findings.
- Commit, push, and open a PR (`gh pr create --base main --title "<title>" --body-file tmp/pr.md`).
- Complete the `todo_manage` tree (`complete_children: true`) and report the PR URL and document path.
