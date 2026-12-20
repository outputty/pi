---
name: Ticket
about: One planned item a build session can take, in these headings - Problem, Assumptions, Solution, Attempted, Next
labels: ready
---

## Problem

<The goal in one or two sentences: what changes for the user, and why. Only what the repo and prd.md / trd.md / glossary.md do not already say.>

## Assumptions

<Open questions only; a ticket with any carries `needs-planning` instead of `ready`. Otherwise "None".>

## Solution

<The user's program once this ships, run as is, with its real output.>

```lang
<the call the user writes once this ships>
```

### Done when

<First, the Solution's program run as the user would, printing the output shown. Then every requirement as one runnable check (never prose-only) that fails on Base today and passes after. For any update, replacement, refactor, or deletion, proving the new thing works is only half the bar - existence of the old thing is an automatic failure: include runnable checks proving deleted files are gone (`test ! -e <old-path>`), old symbols, flags/configs, AND underlying mechanisms return 0 matches repo-wide (`rg -n '<old-symbols-and-mechanisms>' <src-root>`), and real callers use the replacement. This list is the builder's whole bar.>

- `<command>` prints `<expected output>`.
- `<test ! -e old/path && ! rg -n 'oldSymbol|oldMechanism' src/>` exits 0 (required for any update, refactor, or deletion).

### Decisions

<Only the rulings the code and prd.md / trd.md / glossary.md do not settle: an edge case's outcome, a convention, what stays out of scope. "None" when there are none.>

## Attempted

<"None", or one line per approach ruled out and why.>

## Next

- Files: `<path>`, where the change lands; a hint, not a script.
- Base: `main`, or `prototype/<name>` - the branch on GitHub the build starts from.
- Drafted against: the Base commit the plan ran its checks on, from `git rev-parse origin/<base>`.
