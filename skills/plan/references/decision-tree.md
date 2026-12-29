# The decision tree

Open every round with the tree, redrawn short: `✓` settled, `→` asked this round, `○` waiting on the node above it. Show every top-level decision, with its answer once settled. Expand only the branches that last round and this round touched. Hide an answered question below the top level.

When a user's chat reply settles `→` questions or makes open ones irrelevant, call `mcp__piqado__answer_question` (for settled answers) and `mcp__piqado__drop_question` (for superseded questions) in the same turn before redrawing the tree and opening the next round.

```text
#42 CSV export                         round 2
├─ ✓ Q1 output format       CSV, RFC 4180
├─ → Q2 who can export      any signed-in user, or admins only
│   └─ ○ Q3 export limits        waits on Q2
└─ ○ Q4 what an export holds waits on Q2
```
