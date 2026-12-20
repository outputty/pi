# The plan scratch file

Lightweight record of one planning session, `plans/<slug>.md`, archived to `plans/filed/<slug>.md` once filed.

```markdown
# plan <slug> - <title>

Start: <the request and Base commit>

## Tree

<current ASCII decision tree, updated each round>

## Settled

- Q1 <title>: <pick> - "<user's words or spec line>"

## Deletions

- <old file, symbol, compat shim, or underlying mechanism being deleted + runnable non-existence check; "None" only for pure greenfield additions>

## Spikes

- spike/<slug>-<name>: <what it proved + command/output summary>

## Attempted

- <dropped option> - <why it was ruled out>

## Open

- <unsettled user-facing question, if any (used by Auto mode / resume)>
```
