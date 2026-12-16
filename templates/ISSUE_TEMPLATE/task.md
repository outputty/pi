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

<First, the Solution's program run as the user would, printing the output shown. Then every requirement as one runnable check that fails on Base today and passes after: a named test with its output, or a command with its output. This list is the builder's whole bar.>

- `<command>` prints `<expected output>`.

### Decisions

<Only the rulings the code and prd.md / trd.md / glossary.md do not settle: an edge case's outcome, a convention, what stays out of scope. "None" when there are none.>

## Attempted

<"None", or one line per approach ruled out and why.>

## Next

- Files: `<path>`, where the change lands; a hint, not a script.
- Base: `main`, or `prototype/<name>` - the branch on GitHub the build starts from.
- Drafted against: the Base commit the plan ran its checks on, from `git rev-parse origin/<base>`.
