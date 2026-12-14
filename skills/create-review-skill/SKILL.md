---
name: create-review-skill
description: 'Generate this repo''s own parallel review coordinator skill in .pi/skills/review/ and specialist review skills in .pi/skills/review-<axis>/SKILL.md (loaded into parallel read-only review subagents by the build''s review coordinator): asks how a review should go, reads the repo against your answers, writes the skills and scripts, and proves them on a merged PR. Use for /skill:create-review-skill, "make a review skill for this repo", or when a build stops because the repo has no review skill.'
disable-model-invocation: true
---

# Create a review skill

Every repo reviews differently: what a PR must prove, what can break, how to show it. This skill writes that down as the repo's own `review` coordinator skill in `.pi/skills/review/` plus its parallel specialist review skills in `.pi/skills/review-<axis>/SKILL.md`, which `@outputty/pi`'s `review` agent loads into parallel read-only subagents on every PR. Write them for the next agents, which read them cold, mid-build, with one PR in hand and no memory of this session.

## 1. Ask the user first, before reading the code

A default drawn from the code becomes an assumption the user never chose. Ask with `ask`, one question per call, and offer no answer taken from the repo yet:

- **Proof:** what must a review prove before a PR merges, and with which of the repo's checks?
- **Axes:** which independent specialist lenses should run in parallel (for example: done-when + breakage, principles + architecture, DX + public API, diff hygiene + style beyond lint)?
- **Blocking:** which finding tags stop a merge (`VERDICT: HALT`), and which stay `VERDICT: PASS` as fixes for the builder?
- **Out of bounds:** what should a review leave alone because something else owns it? User docs, formatting, linter `"error"` rules, builder-owned gates.
- **Budget:** how long may one review take (or no time limit)?

Read the answers back to the user as one short list and write them to `tmp/review-brief.md`. Build only on what they confirmed.

## 2. Read the repo against the answers

Answer from the codebase only what the brief asks for, and ask the user only what you cannot observe:

- **Rules & linter boundaries:** `principles.md`, `AGENTS.md` or `CLAUDE.md`, and the lint, type and test checks that already run (e.g. `.oxlintrc.json`, `eslint.config.*`, `tsconfig.json`, pre-push hooks). List rules the linter already enforces as `"error"` so specialists never re-report them, and note any `"warn"` rules newly added lines should not grow.
- **Public API & surfaces:** `package.json` (`exports`), entry barrels, wire formats, stored state/schemas, and sibling implementations where parity matters.
- **Checks:** the commands that prove what the brief asks for (targeted tests, build prerequisite when tests read `dist/`, DB/container setup, scripts). Note what each prints when it passes.

When the checkout does not build or its checks do not run, fix that or report it before writing anything. A skill written against a broken base teaches wrong steps.

## 3. Write the skills and helper scripts

Write four artefacts under `.pi/skills/` from the brief and the repo; leave no placeholder and create **no `.pi/agents/` files** (`@outputty/pi`'s `agents/review.md` handles both Neon coordinator mode and Hydrogen specialist skill mode, works in untrusted ticket worktrees without project trust, and stays inside `builder`'s static `allowedAgents: review, oracle`):

1. **Hunk helper script** `.pi/skills/review/scripts/hunks.mjs`: copy [references/hunks.mjs](references/hunks.mjs) (make executable) and adapt its `userDocs` filter if the repo has other out-of-bounds paths.
2. **Parallel fanout workflow script** `.pi/skills/review/scripts/fanout.js`: copy [references/fanout.js](references/fanout.js) and update its `SPECIALISTS` array so each confirmed axis launches `{ key, label, agent: "review", model: "antigravity-acp/gemini-4-hydrogen", skill: "review-<axis>", task }` in `runs.all(...)` (using a workflow script because `pi-subagents`'s data-only `workflow: "parallel"` does not allow different `skill` values per child).
3. **Specialist review skills** `.pi/skills/review-<axis>/SKILL.md` (one per confirmed axis — typically 3 or 4, such as `review-done-when-breakage`, `review-principles` or `review-principles-<domain>`, `review-dx-api` when the repo has a public API, and `review-hygiene-style`):
   - Frontmatter must contain `name: review-<axis>` and a concise `description` naming the scope, tags, and HALT/PASS role. **Never** set `disable-model-invocation: true` on specialist skills (`pi-subagents`'s `buildSkillInjection` strips hidden skills, so workers would receive no `<available_skills>` entry).
   - Give each specialist skill its own **Strict Out of Bounds** (zero overlap with linter `"error"` rules, builder-owned gates, user docs, or the other specialist skills), concrete repo-specific checks to run, and exact structured output (`Done when` + `Fact` + `Findings` for the done-when/breakage skill; `Findings` for the others). State clearly that the worker edits nothing in the worktree and spawns no subagents.
4. **Coordinator skill** `.pi/skills/review/SKILL.md`: write `.pi/skills/review/SKILL.md` with frontmatter `name: review` and a description that names the repo, its parallel specialist review skills, its HALT gate, and when the review runs. Structure it in three phases:
   - **Out of bounds:** user docs, builder-owned gates (any Done when line that only runs one is reported `skipped - owned by the builder`), and linter `"error"` rules.
   - **Phase 1: Pre-fetch shared context (once):** create a unique `/tmp/<repo>-review-pr-<pr>.XXXXXX` directory outside the worktree (keep `XXXXXX` at the end so BSD/macOS `mktemp -d` expands it; never mutate the worktree), write `$TMP_DIR/diff.patch` (`gh pr diff <pr>`; with `from <branch>`, `git fetch origin <branch> && git diff origin/<branch>...HEAD`), `$TMP_DIR/hunks.txt` (`node .pi/skills/review/scripts/hunks.mjs < "$DIFF_FILE"`), and `$TMP_DIR/brief.md` (PR metadata from `gh pr view`, ticket **Done when**, **Decisions**, and comment amendments from `gh issue view`, plus settled findings/rulings from each `earlier <pr>` comment when present).
   - **Phase 2: Parallel specialist-skill fanout:** launch all parallel `review` workers concurrently in **one** `subagent({ workflow: "./.pi/skills/review/scripts/fanout.js", async: false, label: "PR <pr> review", args: { pr: "<pr>", ticket: "<n>", tmpDir: "<$TMP_DIR>" } })` call. If a worker fails or returns no structured section, retry **only** that worker once with `subagent({ agent: "review", model: "antigravity-acp/gemini-4-hydrogen", skill: "review-<axis>", async: false, label: "PR <pr> retry <key>", task: "..." })`.
   - **Phase 3: Synthesize, validate, and apply the gate:** the coordinator runs on `gemini-4-neon` while the specialist-skill workers run on `gemini-4-hydrogen`, so the coordinator independently spot-checks every candidate finding's `file:line`, diff hunk, `principles.md:<n>`, or command output, drops false positives / unproven findings / Out of Bounds leaks / re-litigated Decisions, deduplicates overlapping findings (keeping the higher-severity tag and combined proof), orders findings by tag priority, applies the brief's HALT gate, and removes `$TMP_DIR` (`rm -rf "$TMP_DIR"`).
   - **Findings:** one line each: `<tag> <file:line> - <what> - proof: <command and output, or quoted line> - fix: <the change>` (ending with `- needs a ruling` when the fix needs a design choice the ticket does not settle).
   - **Verdict:** the last line is `VERDICT: HALT` when a finding blocks the merge as the brief defines blocking, else `VERDICT: PASS`.

These lines are the build's contract, so copy them as written into `.pi/skills/review/SKILL.md`:

- The task is `PR <pr>, ticket <n>[, from <branch>][, earlier <pr>,<pr>]`.
- You edit nothing in the repository worktree and ask the user nothing: the builder fixes every finding.
- You coordinate parallel read-only `review` subagents, each loading one specialist review skill under `.pi/skills/review-*/` (each worker edits nothing and starts no subagent).
- The review runs once per PR; no second review follows the fixes.

Keep `SKILL.md` concise and concrete; ensure `.pi/skills/` is **not** gitignored so ticket worktrees check out the coordinator and specialist skills.

## 4. Prove it on a merged PR

Run the new review coordinator and its parallel specialist skills once end-to-end on a recent merged PR: pre-fetch into `/tmp/`, fan out via `.pi/skills/review/scripts/fanout.js`, validate and deduplicate, clean up `/tmp/`, and end with the verdict line. Show the user the report and ask whether its findings are the ones a review of theirs would make. Fix what they correct and run it again. A skill never run is a draft.

## 5. Hand it over

Commit `.pi/skills/review/` and `.pi/skills/review-*/` on their own branch and open a PR in the shape of `.github/PULL_REQUEST_TEMPLATE.md`, with the proof run under How to verify. Tell the user that every build reviews with this skill and its parallel specialist skills from now on, and that they change the review by editing them.
