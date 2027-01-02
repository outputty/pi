# Problem depth & the XY check, worked

Before any codebase research, run an iterative read-only subagent depth challenge (`reviewer-neon`, or `reviewer`) via `Agent({ resume })` biased strictly **`deletion -> simplification -> addition`**. Present the Step 0 **Depth Ladder** in plain English: first state the exact problem with a concrete `// today` example, then show **every rung/option with its own clear `// after` example** (never dump raw internal symbol soup) so the user can select the most informed option. The XY check runs on the rung picked from the Step 0 **Depth Ladder**, never on the raw ask alone:

```text
Round 1 (raw ask only)   Ask: retry a query when the pool's one connection is busy
                         Subagent hypothesis: query runs inside a transaction that already holds the single connection
Challenge 2 (resume)     Pushback: "Still not deep enough - what lets us DELETE or SIMPLIFY this mechanism?"
                         Subagent (verified in code/specs): query takes a second connection instead of reusing the
                         transaction's handle; deleting the second checkout removes the deadlock completely
Challenge 3 (resume)     Pushback: "Can we delete the pool layer too?" -> hits trd.md:42 (one pool per process). Converged.

Depth Ladder (strict order: deletion -> simplification -> addition):
1. Delete       drop the second connection a run takes: queries reuse the transaction's handle (problem ceases to exist)
2. Simplify     one connection owner per run instead of lending between transaction and query
3. Add          a lending path on the pool (the literal ask's deeper form)
4. Surface      retry on busy (hides the deadlock, leaves it for the next caller)
Recommend       Delete - removes the mechanism that creates the problem; boundary: trd.md:42 one pool per process
```

Then the XY notes for the picked rung:

The notes the check writes, then the decision it adds to the tree, as a round lists it:

```text
Y            lend the pool's one connection to a query inside a transaction
X            a run that queries inside a transaction finishes
Needs        one run holds two connections at once: the transaction's and the query's
Constraint   max: 1, allowed by an earlier ticket
```

```text
**Q1** - **How a run gets its second connection**: refuse a pool below two, drop queries outside the transaction handle, or lend the one connection?
new Pool({ max: 1 }); // throws: a run needs at least 2 connections; set max to 2 or more
new Pool({ max: 2 }); // a run holds the transaction and one query at once
Recommend: refuse a pool below two - no lending code, and a user who needs a pool of one asks for it then.
```
