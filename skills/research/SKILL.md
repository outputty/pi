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
- Grill the user with `ask` (one call per question, `parent` for follow-ups): what must `/plan` be able to decide, what is already known, and what is out of scope? Keep asking until every branch has an answer. When the user answers or supersedes open questions in chat, immediately sync them with `mcp__piqado__answer_question` or `mcp__piqado__drop_question`.

## 2. Mega fan-out (depth-N branching scouts)

**Drive every branching sweep through `outputty research fan-out` ([references/fan-out.md](references/fan-out.md)).**

- **Defaults & user controls**: `outputty research fan-out` defaults to `depth: 2`, `traversal: "import-graph"` (never sweep unrelated code outside `git diff` + bidirectional imports unless the user explicitly opts into `--horizontal`), and reads `model` / `thinking` from `.pi/setup.json` (`models.researcher` / `models.thinking.researcher`, or the active session model when unset). Whenever the user changes depth, model, effort, or `--horizontal` mid-run, call `outputty research fan-out config --state tmp/fan-out-<slug>.json ...` before advancing.
- **Level 1 (`init`)**: Split the topic or `git diff` (`--base <branch>`) into scoped axes (`--scope <path>`), add one `kind: "research"` subtask per sweep (`in_progress`), and run `outputty research fan-out init --state tmp/fan-out-<slug>.json --topic "<topic>" [--base <branch>] --axis "<a1>" ...`. Spawn one parallel `Agent(...)` per entry in `agents` (each strictly bounded to its `allowedPaths`) in one turn.
- **Level `2..N` (`advance`)**: Collect each scout's `FAN_OUT_JSON` (`{ findings, surfaced }`) and run `outputty research fan-out advance --state tmp/fan-out-<slug>.json --input tmp/l<k>-results.json`. The script discards findings without `source`, deduplicates `surfaced` targets across all prior levels, expands `allowedPaths` 1 hop via bidirectional imports (`imports` + `importedBy`) unless `--horizontal` is set, and either returns `done: false` with the next level's `agents`, or `done: true` (`converged` or `depth_reached`) with `validatedFindings`.
- **Sort**: Once `done: true`, group `validatedFindings` into categories with one `Agent({ subagent_type: "scout", name: "sort-findings", description: "Group research findings", prompt })`.

## 3. Validate every finding yourself

**Unverified claims never enter the document.**

- Independently verify every finding against its cited source.
- Re-run with a fresh scout any question whose finding fails or lacks a verifiable source (always pass the source).
- Ask the user with `ask` any new questions raised by validated findings, and research the answers.

## 4. Write, ship & hand back

**Current, validated facts only; history belongs in the PR.**

- Write `docs/research/<slug>.md`: topic, each category with validated findings (each with its source and how to verify it), and what remains unknown. Exclude unvalidated findings.
- Commit, push, and open a PR with `outputty research publish --slug <slug> --title "<title>"` (or `github_pr_stack({ action: "publish", base: "main", branch: "...", title: "<title>", body: "..." })`).
- Complete the `todo_manage` tree (`complete_children: true`) and report the PR URL and document path.
