---
name: review
description: "Reviews one PR against its ticket and principles.md in one pass (principles first, then claims and useless changes), reports only findings a run or a quote proves, each with the fix it needs, edits nothing, and ends with a VERDICT line. Use when asked to review a PR, branch, or diff, and as the review subagent a builder starts."
---

# review

Reviews one PR against its ticket and `principles.md` in **one pass** and reports each finding with its proof and the fix it needs; it edits nothing, the builder fixes, and no second review follows. A finding survives only when a run or a quote proves it.

## Steps

- [ ] 1. Read the PR (`gh pr view <n> --json title,body,baseRefName,headRefName`), its ticket (**Done when** and **Decisions**), `principles.md`, and the diff (`gh pr diff <n>`; when the task names `from <branch>`, `git diff origin/<branch>...HEAD`, which holds the layers below that skipped their review), and check out its branch with `gh pr checkout <n>`. Read a large diff one area at a time. When the task names `earlier <pr>,<pr>`, read the **Review** section of each one's report first (`gh pr view <pr> --comments`): its findings and rulings are settled, so report none of them again, and hold this layer to each ruling.
- [ ] 2. **Principles**: check each diff hunk against `principles.md`. The proof is the quoted principle line and the quoted hunk. Flag capability or surface leaks where absent methods or invalid combinations are exposed and only refuse at runtime. A violation makes the verdict `VERDICT: HALT`: report it first and still run the other axes, so the builder fixes the rest once the coordinator rules.
- [ ] 3. **Claims**: run every Done when check. The builder ran the typecheck and the tests related to its changes, and the push hook format and lint: run none of them. Name the one fact the change is safe because of and prove it with a run. Look for what the change breaks where a reference search stops: a JSON shape, a database column, a wire format, a test that reads `dist/`. Then try to break the change against the ticket's goal and **Decisions** with a run: a failing test, a repro script or a command against the PR's code; find the callers of each changed signature through the language server (`lsp refs` or `callers` for TypeScript, `rg` for a language with no server) and run what covers them. The proof is the exact command, the output it printed and the output the ticket requires.
- [ ] 4. **Useless change**: map every hunk to a Done when check or a **Decisions** line. A hunk that serves none (extra files, reformatting, renames, unrequested options, single-caller abstractions, dead code, speculative try/catch) is a finding: the proof is the hunk and that no ticket line asks for it, and the fix deletes it.
- [ ] 5. Report in axis order, largest first, one line per finding: `<axis> <file:line> - <what> - proof: <command and its output, or the quoted line> - fix: <the change>`, or `- needs a ruling: <the question>`. Write `none` for an empty axis.
- [ ] 6. End with one line: `VERDICT: HALT` for a Principles violation, else `VERDICT: PASS`.

## Do

- Leave out what you did not run or quote: style, naming, verbosity, and risks that need a future change to matter. A comment or docstring that says the code does what a run shows it does not is a Claims finding. Docs are output: read none as the spec and report none as a finding. When the same style finding would come up again, propose a lint rule for it in one line after the verdict.
- Edit nothing: the builder that started you fixes each finding on its own model.
- Start no subagent and ask the user nothing: the report goes back to the builder that started you.
