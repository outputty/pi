# The plan scratch file

Lightweight record of one planning session, `plans/<slug>.md`, archived to `plans/filed/<slug>.md` once filed.

```markdown
# plan <slug> - <title>

Start: <the request and Base commit>

## Problem Depth

Problem statement: <the raw ask, verbatim> Depth agent: <agentId> (reviewer-neon | reviewer)

- Round 1 (statement only): <deepest redefinition + why the ask is a symptom>
- Round 2 (challenged, verified): <deeper layer + spec/code evidence `path:line`>
- Round 3 (challenged, verified): <deeper layer, or "converged with round 2">
- Stop: <hard spec/external boundary | two rounds converged | 3 rounds>

Depth Ladder (deletion -> simplification -> addition):

1. Delete: <mechanism removed so the problem ceases to exist> - restated problem - boundary - check
2. Simplify: <abstraction/data model merged or narrowed> - restated problem - boundary - check
3. Add: <smallest addition, only if no rung above holds> - restated problem - check
4. Surface patch: <the literal ask> - what it leaves broken

Picked: <rung> - "<user's words>"

## Tree

<current ASCII decision tree, updated each round>

## Settled

- Q1 <title>: <pick> - "<user's words or spec line>"

## Deletions

- <legacy behavior, compat shim, fallback path, or underlying mechanism to eliminate conceptually (Build Pre-flight derives exact `test ! -e` / `rg = 0` checks on live Base); "None" only for pure greenfield additions>

## Spikes

- spike/<slug>-<name>: <what it proved + command/output summary>

## Attempted

- <dropped option> - <why it was ruled out>

## Open

- <unsettled user-facing question, if any (used by Auto mode / resume)>
```
