---
name: research
description: 'Researches a topic with many agents, grills the user until every base is covered, validates the findings, and ends with a reference document under docs/research/. Use for /skill:research, "research this", or when a topic needs research before it is planned.'
---

# Research a topic into a reference document

Planning decides better from validated findings than from guesses. This skill turns a topic into a reference document `docs/research/<slug>.md` that `/plan` can read, in a PR the session opens, with every finding traced to its source. `<slug>` is the topic in kebab case.

## Edit scope

End the session at the research document: tickets stay with planning.

## What to hand back

The PR and the document's path (step 7).

## Steps

1. **Grill the user with `ask`, one call per question and a `parent` for each follow-up.** Open a `todo` tree (`kind: "research"`) for the topic with subtasks for interview, scout research, sorting, validation, document write, and PR. Ask what the document must let `/plan` decide, what is already known, what is out of scope. Go on until every branch of the topic has an answer.
2. **Split the topic into questions, one scout each.** Add one `kind: "research"` subtask per question under the scout research node (marking them `in_progress` concurrently), then start one read-only `Agent({ subagent_type: "scout", name: "<slug>", description: "Research <question>", prompt })` per question, briefed with its question, the sources it may read, and the check that proves a finding. Spawn them in parallel in one turn and wait for the grouped completion wakeup. Each scout returns its findings with the source of each; mark each question subtask `completed` as its findings land.
3. **Sort the findings into categories.** Use one `Agent({ subagent_type: "scout", name: "sort-findings", description: "Group research findings", prompt })`.
4. **Validate each finding against its source yourself.** Redo, with a fresh agent, each question whose finding fails or cannot be validated. Run an agent on a finding only with its source.
5. **Ask the user each question the findings raise, per step 1, and research the answers.**
6. **Write `docs/research/<slug>.md`.** The topic, then each category with its findings, each with its source and how to validate it, then what stays unknown. Write into the document only findings that passed validation, and keep it to current findings; history stays in the PR.
7. **Commit it, push the branch, and open a PR.** Use `gh pr create --base main --title "<title>" --body-file tmp/pr.md`. Mark the `todo` tree `completed` (`completeChildren: true`) and report the PR and the document's path.

## Guardrails

- Run on `antigravity-acp/gemini-4-neon` with `--thinking high`.
- Name the source of every finding.

## Glossary

- **Research session** - a session on its own worktree, opened per the `herdr` skill, that ends with a research document.
- **Research document** - `docs/research/<slug>.md`: findings by category, each with its source, which `/plan` can read.
- **Finding** - one fact an agent returns with its source.
