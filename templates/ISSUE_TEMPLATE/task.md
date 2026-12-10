---
name: Ticket
about: One planned item a build session can take, in these headings - Problem, Assumptions, Solution, Attempted, Next
labels: ready
---

## Problem

<One short paragraph: what happens today, why it is wrong, and what needs to happen instead, then the goals as a list. Define each term at first use.>

<Today, shown end to end: the call, its real input and its real output, or the test that shows it, by path and test name. For a new feature, what the user cannot do today.>

```lang
<the exact call that runs today>
```

```json
<the real input it ran against>
```

```json
<the real output or error it produced>
```

## Assumptions

<List only open questions here; a ticket with any carries `needs-planning` instead of `ready`, and stops after this heading.>

## Solution

<The end state, not how to build it: the inputs that change and the outputs once built; for a new feature, the inputs, the expected outputs and the call the user writes. Real values throughout. No file, symbol, seam or internal step.>

```lang
<the call the user writes once this ships>
```

```json
<its input>
```

```json
<its output once built>
```

### How to validate

<Freeform, led by the example a human would write: given these inputs or conditions, this happens, or does not. A Haiku or Sonnet session runs it in minutes.

- A state that breaks the app only when several parts line up: its inputs, and a flowchart of how to reach it.
- A number such as time, memory or throughput: the exact script that measures it.>

## Attempted

<"None", or each attempt: the PR, the code as written and the one-line reason it failed or was reverted.>

## Next

### Implementation criteria

<One checkable case per line, each with the case that fails before the build and passes after it, outcomes only: no file, symbol, seam, layer plan, library pick or count of call sites, files or tests; only a condition whose failure makes the ticket inadmissible.>

- `<command>` prints `<expected output>`.
- Gating: `none`, or `<FLAG_NAME>`.
- Complexity: `simple`, `standard` or `high`.
- Base: `main`, or `prototype/<name>` - the branch on GitHub the build starts from.
- Drafted against: the Base commit the plan read, from `git rev-parse origin/<base>`.

### Edge cases

<Each boundary case of the Solution's inputs with its decided outcome, one per line, each also a criterion above: empty, missing or null, the wrong type, several at once, each engine or layout the ticket reaches, and the existing behaviour it must keep. A case left undecided is an open question under Assumptions.>

- `<input at the boundary>` → `<its outcome>`.

### Touches

<A map for the builder, read on the Base branch, with `path:line`: the helpers to reuse, the sibling code paths that must behave the same, the pinned tests that must stay green, and the doc lines that state the behaviour. A map, not a plan: it names where things are, never how to change them.>

### Conflicts

<"None", or each open ticket or PR that edits the same files, with the files and which one lands first.>
