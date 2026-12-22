---
name: Ticket
about: One planned item a build session can take, in these headings - Problem, Assumptions, Solution, Attempted, Next
labels: ready
---

## Problem

<The user goal and why it matters, in one or two sentences. Only what prd.md / trd.md / glossary.md do not already say. Assume the builder reads fresh specs and designs a clean-slate rewrite.>

## Assumptions

<Open user-facing questions only; a ticket with any carries `needs-planning` instead of `ready`. Otherwise "None".>

## Solution

<Concrete desired-state example(s) of the user's program or interface once shipped, with expected output or behavior.>

```lang
<the call or usage the user writes once this ships>
// => <expected output or behavior>
```

### Outcomes

<Behavioral contract only - zero internal file paths, zero draft-time shell greps, zero patch instructions. Build Pre-flight reads fresh prd.md / trd.md / glossary.md / code.md and live Base, then derives all runnable positive + negative (`test ! -e` / `rg = 0`) checks from these outcomes.>

- **Positive:** <user-observable behavior or desired-state example that holds once shipped>
- **Negative:** <legacy behavior, compat shim, or underlying mechanism that must be completely eliminated - required for any update, refactor, or deletion; write "None" only for pure greenfield additions>

### Decisions

<Only product/UX rulings the current prd.md / trd.md / glossary.md do not settle: edge cases, conventions, explicit non-goals. "None" when there are none.>

## Attempted

<"None", or one line per approach ruled out and why.>

## Next

- Area: `<coarse subsystem/domain tag, e.g. engine/sql, auth, cli>` (non-binding hint for parallel scheduling only; builders may rewrite any files needed).
- Base: `main`, or `feature/<slug>`, or `prototype/<name>` - the branch on GitHub the build starts from.
