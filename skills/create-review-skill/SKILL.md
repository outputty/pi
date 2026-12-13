---
name: create-review-skill
description: 'Generate this repo''s own review skill in .pi/skills/review/, which the build''s review agent runs on every PR: it asks you how a review should go, reads the repo against your answers, writes the skill and proves it on a merged PR. Use for /skill:create-review-skill, "make a review skill for this repo", or when a build stops because the repo has no review skill.'
disable-model-invocation: true
---

# Create a review skill

Every repo reviews differently: what a PR must prove, what can break, how to show it. This skill writes that down as the repo's own `review` skill in `.pi/skills/review/`, where pi finds it and where the build's review agent runs it on every PR. Write it for the next agent, which reads it cold, mid-build, with one PR in hand and no memory of this session.

## 1. Ask the user first, before reading the code

A default drawn from the code becomes an assumption the user never chose. Ask with `ask`, one question per call, and offer no answer taken from the repo yet:

- **Proof:** what must a review prove before a PR merges, and with which of the repo's checks?
- **Blocking:** what stops a merge, and what is only a note for later?
- **Out of bounds:** what should a review leave alone because something else owns it? Style, formatting, a lint rule, a test suite.
- **Budget:** how long may one review take?

Read the answers back to the user as one short list and write them to `tmp/review-brief.md`. Build only on what they confirmed.

## 2. Read the repo against the answers

Answer from the codebase only what the brief asks for, and ask the user only what you cannot observe:

- **Rules:** `principles.md`, `AGENTS.md` or `CLAUDE.md`, and the lint, type and test checks that already run. A review does not repeat a check that already owns its question.
- **Checks:** the commands that prove what the brief asks for: the test files a change reaches, an e2e suite, a script. Note what each prints when it passes.

When the checkout does not build or its checks do not run, fix that or report it before writing anything. A skill written against a broken base teaches wrong steps.

## 3. Write the skill

Write `.pi/skills/review/SKILL.md` with frontmatter `name: review` and a description that names the repo and when the review runs. Fill every section from the brief and the repo; leave no placeholder:

- **Read:** what the review reads first. Always the PR (`gh pr view <pr>`), its ticket, `principles.md` and the diff (`gh pr diff <pr>`; with `from <branch>`, `git diff origin/<branch>...HEAD`). With `earlier <pr>,<pr>`, the review sections of those PRs' reports first: their findings and rulings are settled.
- **Checks:** each check the brief asks for, as the command it runs and the output that passes. A check the brief left out stays out.
- **Findings:** one line each: `<check> <file:line> - <what> - proof: <command and output, or quoted line> - fix: <the change>`. Name what proves each one.
- **Verdict:** the last line is `VERDICT: HALT` when a finding blocks the merge as the brief defines blocking, else `VERDICT: PASS`.

These lines are the build's contract, so copy them as written:

- The task is `PR <pr>, ticket <n>[, from <branch>][, earlier <pr>,<pr>]`.
- The review edits nothing, asks the user nothing and starts no subagent: the builder that started it fixes every finding.
- It runs once per PR; no second review follows the fixes.

Keep `SKILL.md` short. A helper goes in `scripts/`, executable, with its invocation shown in the skill.

## 4. Prove it on a merged PR

Run the new skill once on a recent merged PR: read, run each check, and end with the verdict line. Show the user the report and ask whether its findings are the ones a review of theirs would make. Fix what they correct and run it again. A skill never run is a draft.

## 5. Hand it over

Commit `.pi/skills/review/` on its own branch and open a PR in the shape of `.github/PULL_REQUEST_TEMPLATE.md`, with the proof run under How to verify. Tell the user that every build reviews with this skill from now on, and that they change the review by editing it.
