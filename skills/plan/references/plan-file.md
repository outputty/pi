# The plan file

The scratch file of one planning session, `plans/<slug>.md`. Each round rewrites **Tree** and **Settled** and adds to the others. `facts.mjs` fails while one of these sections is missing.

````markdown
# plan <slug> - <title>

Start: <the request, word for word, and the commit it read>

## Tree

<the current decision tree, as in decision-tree.md, rewritten each round>

## Settled

- Q1 <title>: <the pick> - "<the user's words>"

## Facts

```json facts
{ "constraints": [], "facts": [], "objections": [] }
```

## Rounds

### Round 1

- Q1 <title>: <the question>; recommended <pick>
- Answer: "<the user's words>"

## Corrections

- <the claim that was wrong> - "<the user's words that caught it>" - <the cause, with its fact id>

## Reversals

- Q4: <first recommendation> → <later one> - <the fact or answer that changed it>

## Spikes

- spike/<slug>-<name>: <what it proved> - F3, F4

## Attempted

- <the option dropped> - <what ruled it out>
````
