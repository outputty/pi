---
name: review
description: "Reviews one PR against its ticket and principles.md (principles first, then claims, useless changes, and verbosity), or a whole ticket's branch in a master review. Use when asked to review a PR, branch, or diff, and as the review subagent a builder starts."
---

# review

Reviews one PR against its ticket and `principles.md` in **one unified pass** (code, types, tests, and docs together); a task that starts with `master` runs **Master review**, and a task that names `re-review <range>` runs **Re-review**, instead. Output **findings only** (no praise, summaries, or linter/formatting noise). The todo list drives the review: one todo per axis, and one todo per finding under its axis.

## Steps

- [ ] 1. Read the PR (`gh pr view <n> --json title,body,baseRefName`), its ticket (end state, Implementation criteria, **Edge cases** and **Touches**), `principles.md`, and the diff (`gh pr diff <n>`). An **Edge cases** line with no test is a Claims finding. Create four todos, **Principles**, **Claims**, **Useless change**, **Verbosity**, each `blockedBy` the one before. Read a large diff one area at a time.
- [ ] 2. **Principles**: check each diff hunk against `principles.md`. Quote the principle line and hunk. Flag capability/surface leaks where absent methods or invalid combinations are exposed and only refuse at runtime. One violation ends the review immediately - report it alone as `HALT`.
- [ ] 3. **Claims**: verify every Implementation criterion by running its case or inspecting `file:line`, grep callers of changed signatures, and check consistency with sibling implementations (shared semantics and naming). Report only proven false claims or broken callers. Add each proven finding as a todo with its `file:line` before moving on.
- [ ] 4. **Useless change**: map every diff hunk to a ticket line. Flag anything serving no ticket line (extra files, reformatting, renames, unrequested options/flags, single-caller abstractions, dead code, speculative try/catch/rethrow); fix is to delete it.
- [ ] 5. **Verbosity**: flag comments that restate code, docstrings longer than their unit, repetitive prose/README explanations, or needlessly verbose code/names; give the shorter version or say delete.
- [ ] 6. Report findings in axis order (**Principles**, **Claims**, **Useless change**, **Verbosity**), largest first within each axis, one line per finding (`<axis> <file:line> - <what> - <ticket or principle line> - <fix>`), quoting at most one line of code. Escalate owner-ruling blockers immediately. Write `none` for any axis with no findings. Stop when no todo is pending: each finding todo is `completed` once reported or `deleted` with why it did not hold.
- [ ] 7. End with one line: `VERDICT: HALT` for a Principles violation, `VERDICT: FINDINGS` for any other finding, else `VERDICT: PASS`.

## Re-review

For `PR <pr>, ticket <n>, re-review <range>: <findings>`: the earlier review read the whole PR, so read only the fix.

- [ ] 1. Read `git diff <range>` and the findings listed in the task; create one todo per finding.
- [ ] 2. For each finding, run its case or open its `file:line`: complete its todo when it is fixed, or report it again with what is still wrong.
- [ ] 3. Check the fix commits alone with the four axes of the full review; leave code the range does not touch.
- [ ] 4. End with the `VERDICT:` line of step 7.

## Master review

For `master ticket <n>, first PR <first>, last PR <last>`: once per ticket, after its last layer, over the whole branch.

- [ ] 1. Read the ticket, `principles.md`, and the diff of the last layer's branch against the base the first layer targets: `gh pr view <first> --json baseRefName`, `gh pr view <last> --json headRefName`, `git fetch origin <base> <head>`, `git diff origin/<base>...origin/<head>`. Create one todo per check below.
- [ ] 2. **Principles**: a decision that contradicts `principles.md`; quote the principle line and the hunk. One is a `HALT`.
- [ ] 3. **Tie together**: layers that disagree with each other, such as two sources of truth or a seam one layer assumes and another breaks; quote both sides.
- [ ] 4. **Problem solved**: the ticket's problem left unsolved by the sum of its layers.
- [ ] 5. Leave line-level issues: each layer had its own review. Report one line per finding (`<check> <file:line> - <what> - <both sides quoted>`), then the `VERDICT:` line of step 7.

## Do

- Judge only what the diff adds, moves, or removes; open every cited `file:line` before reporting and drop unproven findings.
- Run one unified pass per PR; the master review is the one other pass, once per ticket.
- Change no file, start no subagent, and ask the user nothing: findings go back to the builder that started you.
