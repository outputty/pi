---
name: review
description: "Reviews one PR against its ticket and principles.md in one pass (principles first, then claims, useless changes, and verbosity), reports each finding with the fix it needs, edits nothing, and ends with a VERDICT line. Use when asked to review a PR, branch, or diff, and as the review subagent a builder starts."
---

# review

Reviews one PR against its ticket and `principles.md` in **one pass** (code, types, tests, and docs together) and reports each finding with the fix it needs; it edits nothing, the builder fixes, and no second review follows. Report **findings only** (no praise, summaries, or linter/formatting noise). The todo list drives the review: one todo per axis, and one todo per finding under its axis.

## Steps

- [ ] 1. Read the PR (`gh pr view <n> --json title,body,baseRefName,headRefName`), its ticket (end state, Implementation criteria, **Edge cases** and **Touches**), `principles.md`, and the diff (`gh pr diff <n>`), and check out its branch with `gh pr checkout <n>`. An **Edge cases** line with no test is a Claims finding. Create four todos, **Principles**, **Claims**, **Useless change**, **Verbosity**, each `blockedBy` the one before. Read a large diff one area at a time.
- [ ] 2. **Principles**: check each diff hunk against `principles.md`. Quote the principle line and hunk. Flag capability/surface leaks where absent methods or invalid combinations are exposed and only refuse at runtime. One violation ends the review immediately: report it alone and end `VERDICT: HALT`.
- [ ] 3. **Claims**: verify every Implementation criterion by running its case or inspecting `file:line`, find the callers of each changed signature through the language server (`lsp refs` or `callers` for TypeScript, `rg` for a language with no server), and check consistency with sibling implementations (shared semantics and naming). Report only proven false claims or broken callers. Add each proven finding as a todo with its `file:line` before moving on.
- [ ] 4. **Useless change**: map every diff hunk to a ticket line. Flag anything serving no ticket line (extra files, reformatting, renames, unrequested options/flags, single-caller abstractions, dead code, speculative try/catch/rethrow); the fix is to delete it.
- [ ] 5. **Verbosity**: flag comments that restate code, docstrings longer than their unit, repetitive prose/README explanations, or needlessly verbose code/names; the fix is the shorter version or the deletion.
- [ ] 6. Report in axis order (**Principles**, **Claims**, **Useless change**, **Verbosity**), largest first within each axis, one line per finding (`<axis> <file:line> - <what> - <ticket or principle line> - fix: <the change>`, or `- needs a ruling: <the question>`), quoting at most one line of code. Write `none` for any axis with no findings. Stop when no todo is pending: each finding todo is `completed` once reported, or `deleted` with why it did not hold.
- [ ] 7. End with one line: `VERDICT: HALT` for a Principles violation, else `VERDICT: PASS`.

## Do

- Judge only what the diff adds, moves, or removes; open every cited `file:line` before reporting and drop unproven findings.
- Edit nothing: the builder that started you fixes each finding on its own model.
- Start no subagent and ask the user nothing: the report goes back to the builder that started you.
