# The fact table

One fenced block in the scratch file, opened with ` ```json facts `. `facts.mjs` proves every fact again and `objection.mjs` settles every objection.

````markdown
## Facts

```json facts
{
  "constraints": [
    {
      "id": "C1",
      "text": "an export of 10k rows takes under 2 s",
      "origin": "#812 benchmark",
      "fits": ["F2"],
      "answer": "keep it, exports are the hot path",
      "usable": true
    },
    {
      "id": "C2",
      "text": "ground truth: bun run e2e:export passes",
      "origin": "user, round 1",
      "answer": "that e2e is the ground truth",
      "usable": true
    }
  ],
  "facts": [
    {
      "id": "F1",
      "scope": "today",
      "claim": "principles.md requires a runnable case",
      "quote": { "file": "principles.md", "line": 3, "text": "test case a user can run" }
    },
    {
      "id": "F2",
      "scope": "today",
      "claim": "the report query is the one #812 measured",
      "run": { "cmd": "git log -1 --format=%h -- src/report.ts", "expect": "a1b2c3d" }
    },
    {
      "id": "F3",
      "scope": "end",
      "claim": "buffering the CSV is slower",
      "perf": {
        "constraint": "C1",
        "before": "cd ../csv-base && bun bench/export.ts",
        "after": "cd ../csv-buffer && bun bench/export.ts",
        "runs": 10,
        "better": "lower"
      }
    }
  ],
  "objections": [
    { "kind": "performance", "claim": "buffering the whole CSV slows the 10k-row export", "facts": ["F3"] }
  ]
}
```
````

- **scope**: on every fact, `today` for what the code does now, `end` for what a spike shows the design can do; a fact without it is unproved.
- **quote**: `file` from the repo root, `line` 1-based, `text` a part of that line.
- **run**: `cmd` runs with `sh -c` from the repo root; proved when it exits 0 and prints `expect`.
- **perf**: `before` and `after` each print the metric on their last line; they run in turn `runs` times (10 by default). Proved when the after median is worse than every before run, on a constraint with `usable: true`. `better` is `lower` (the default) or `higher`. Run `before` in a worktree of the base and `after` in a worktree of the spike branch, such as `git worktree add ../csv-buffer spike/csv-buffer`.
- **objection**: `kind` is `principle` (needs a quote of `principles.md`), `implementation` (a quote of another file) or `performance` (a perf fact).
