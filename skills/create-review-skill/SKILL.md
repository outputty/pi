---
name: create-review-skill
description: 'Generate this repo''s own direct-fanout review playbook in .pi/skills/review/ and specialist review skills in .pi/skills/review-<axis>/SKILL.md (called directly in parallel by the build session via read-only reviewer subagents): asks how a review should go, reads the repo against your answers, writes the skills and helper script, and proves them on a merged PR. Use for /skill:create-review-skill, "make a review skill for this repo", or when a build stops because the repo has no review skill.'
disable-model-invocation: true
---

# Create a review skill

Every repo reviews differently: what a PR must prove, what can break, how to show it. This skill writes that down as the repo's own `review` playbook in `.pi/skills/review/SKILL.md` plus its parallel specialist review skills in `.pi/skills/review-<axis>/SKILL.md`, which the build session runs directly on every PR by spawning parallel read-only `reviewer` subagents (`@outputty/pi`'s `agents/reviewer.md`). Write them for the next build session and reviewers, which read them cold, mid-build, with one PR in hand and no memory of this session.

## 1. Ask the user first, before reading the code

A default drawn from the code becomes an assumption the user never chose. Ask with `ask`, one question per call, and offer no answer taken from the repo yet:

- **Proof:** what must a review prove before a PR merges, and with which of the repo's checks?
- **Axes:** which independent specialist lenses should run in parallel (for example: done-when + breakage, principles + architecture, DX + public API, diff hygiene + style beyond lint)?
- **Blocking:** which finding tags stop a merge (`VERDICT: HALT`), and which stay `VERDICT: PASS` as fixes for the build session?
- **Out of bounds:** what should a review leave alone because something else owns it? User docs, formatting, linter `"error"` rules, builder-owned gates.
- **Budget:** how long may one review take (or no time limit)?

Read the answers back to the user as one short list and write them to `tmp/review-brief.md`. Build only on what they confirmed.

## 2. Read the repo against the answers

Answer from the codebase only what the brief asks for, and ask the user only what you cannot observe:

- **Rules & linter boundaries:** `principles.md`, `AGENTS.md` or `CLAUDE.md`, and the lint, type, and test checks that already run (e.g. `.oxlintrc.json`, `eslint.config.*`, `tsconfig.json`, pre-push hooks). List rules the linter already enforces as `"error"` so specialists never re-report them, and note any `"warn"` rules newly added lines should not grow.
- **Public API & surfaces:** `package.json` (`exports`), entry barrels, wire formats, stored state/schemas, and sibling implementations where parity matters.
- **Checks:** the commands that prove what the brief asks for (targeted tests, build prerequisite when tests read `dist/`, DB/container setup, scripts). Note what each prints when it passes.

When the checkout does not build or its checks do not run, fix that or report it before writing anything. A skill written against a broken base teaches wrong steps.

## 3. Write the skills and helper script

Write three artefacts under `.pi/skills/` from the brief and the repo; leave no placeholder and create **no `.pi/agents/` files** (`@outputty/pi`'s `agents/reviewer.md` works in untrusted ticket worktrees without project trust, stays read-only, creates no `todo` items, and runs on Hydrogen medium in the background):

1. **Hunk helper script** `.pi/skills/review/scripts/hunks.mjs`: copy [references/hunks.mjs](references/hunks.mjs) (make executable) and adapt its `userDocs` filter if the repo has other out-of-bounds paths.
2. **Specialist review skills** `.pi/skills/review-<axis>/SKILL.md` (one per confirmed axis - typically 3 or 4, such as `review-done-when-breakage`, `review-principles` or `review-principles-<domain>`, `review-dx-api` when the repo has a public API, and `review-hygiene-style`):
   - Frontmatter must contain `name: review-<axis>` and a concise `description` naming the scope, tags, and HALT/PASS role. Never set `disable-model-invocation: true` on specialist skills.
   - Give each specialist skill its own **Strict Out of Bounds** (zero overlap with linter `"error"` rules, build-session gates, user docs, or the other specialist skills), concrete repo-specific checks to run inside the `Worktree` path named in the prompt, and exact structured output (`Done when` + `Fact` + `Findings` for the done-when/breakage skill; `Findings` for the others). State clearly that the reviewer edits nothing in the worktree, creates no `todo` items, and spawns no subagents.
3. **Review playbook** `.pi/skills/review/SKILL.md`: write `.pi/skills/review/SKILL.md` with frontmatter `name: review` and a description that names the repo, its parallel specialist review skills, its HALT gate, and when the build session runs it. Structure it in three phases executed directly by the build session:
   - **Out of bounds:** user docs, build-session gates (any Done when line that only runs one is reported `skipped - owned by the builder`), and linter `"error"` rules.
   - **Phase 1: Pre-fetch shared context (once):** inside `<worktree>`, create a unique `/tmp/<repo>-review-pr-<pr>.XXXXXX` directory outside the worktree (keep `XXXXXX` at the end so BSD/macOS `mktemp -d` expands it; never mutate the worktree), write `$TMP_DIR/diff.patch` (`gh pr diff <pr>`; with `from <branch>`, `git fetch origin <branch> && git diff origin/<branch>...HEAD`), `$TMP_DIR/hunks.txt` (`node .pi/skills/review/scripts/hunks.mjs < "$DIFF_FILE"`), and `$TMP_DIR/brief.md` (PR metadata from `gh pr view`, ticket **Done when**, **Decisions**, and comment amendments from `gh issue view`, plus settled findings/rulings from each `earlier <pr>` comment when present).
   - **Phase 2: Direct parallel specialist fanout:** list every `.pi/skills/review-<axis>/SKILL.md` axis explicitly so the build session spawns all of them concurrently in **one turn** with parallel `Agent({ subagent_type: "reviewer", name: "review-<axis>", description: "PR <pr> <axis> review", prompt: "Worktree: <abs-worktree>\nSkill: <abs-worktree>/.pi/skills/review-<axis>/SKILL.md\nPR: <pr>, Ticket: #<n>, tmpDir: <$TMP_DIR>\nRead the specialist skill file and the shared context files in tmpDir first. Edit nothing and create no todo items; return only your structured sections and evidence-backed findings." })` calls, then ends its turn to wait for `@tintinweb/pi-subagents`'s grouped completion wakeup. If a specialist fails or returns no structured section, retry **only** that specialist once (optionally with `model: "antigravity-acp/gemini-4-neon"`).
   - **Phase 3: Validate, consolidate into one follow-up todo, deduplicate, apply the gate, and action fixes:** the build session independently spot-checks every candidate finding's `file:line`, diff hunk, `principles.md:<n>`, or command output, drops false positives / unproven findings / Out of Bounds leaks / re-litigated Decisions, deduplicates overlapping findings (keeping the higher-severity tag and combined proof), orders findings by tag priority, applies the brief's HALT gate, removes `$TMP_DIR` (`rm -rf "$TMP_DIR"`), creates **one single** follow-up `kind: "fix"` todo listing every surviving finding out (never one todo per finding), fixes all clear local bugs and `principles.md` violations directly (one commit per axis), settles routine `needs a ruling` items itself via `blocked.md` section 1, and escalates to `Agent({ subagent_type: "oracle", ... })` **only as a rare last resort** when a HALT conflict contradicts ticket Decisions or may reach merged code / another open ticket.
   - **Findings:** one line each: `<tag> <file:line> - <what> - proof: <command and output, or quoted line> - fix: <the change>` (ending with `- needs a ruling` when the fix needs a design choice the ticket does not settle).
   - **Verdict:** `VERDICT: HALT` when a surviving finding blocks the merge as the brief defines blocking, else `VERDICT: PASS`.

These lines are the build's contract, so copy them as written into `.pi/skills/review/SKILL.md`:

- The review input is `PR <pr>, ticket <n>[, from <branch>][, earlier <pr>,<pr>]`.
- Specialist `reviewer` subagents edit nothing in the repository worktree, create no `todo` items, spawn no subagents, and ask the user nothing.
- The build session runs this playbook directly: it pre-fetches shared context, fans out parallel `reviewer` subagents (one per `.pi/skills/review-*/SKILL.md`), validates their findings, consolidates all post-review follow-ups into one single `kind: "fix"` todo listing everything out, fixes clear local findings and settles routine rulings itself, escalates to `oracle` only as a rare last resort on unresolved cross-cutting HALT conflicts, and commits every confirmed fix directly.
- The review runs once per PR; no second review follows the fixes.

Keep `SKILL.md` concise and concrete; ensure `.pi/skills/` is **not** gitignored so ticket worktrees check out the review playbook and specialist skills.

## 4. Prove it on a merged PR

Run the new review playbook and its parallel specialist skills once end-to-end on a recent merged PR: pre-fetch into `/tmp/`, fan out parallel `Agent({ subagent_type: "reviewer", ... })` calls in one turn, validate and deduplicate on completion, clean up `/tmp/`, and produce the verdict. Show the user the report and ask whether its findings are the ones a review of theirs would make. Fix what they correct and run it again. A skill never run is a draft.

## 5. Hand it over

Commit `.pi/skills/review/` and `.pi/skills/review-*/` on their own branch and open a PR in the shape of `.github/PULL_REQUEST_TEMPLATE.md`, with the proof run under How to verify. Tell the user that every build reviews directly with this playbook and its parallel specialist skills from now on, and that they change the review by editing them.
