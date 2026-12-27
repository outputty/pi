# Mega fan-out (depth-N branching research)

Iterative, breadth-first + depth-first codebase/topic investigation where each level's distinct findings branch into separate codebase-wide scouts at the next level.

## Controls & defaults

The user controls depth, model, effort (`thinking`), and traversal scope:

- **Depth (`levels`)**: defaults to `2` levels (user can increase or decrease at any time, including mid-run between levels).
- **Model & effort**: reads `.pi/setup.json` (`models.researcher` / `models.thinking.researcher`, or role-specific `agents.<role>`) when configured, otherwise inherits the active session model (user can override anytime with `--model` / `--thinking`).
- **Traversal (`import-graph` vs `--horizontal`)**: defaults to **`import-graph`** — never sweep the entire codebase. Level 1 is scoped to `--base <branch>` `git diff` / `--scope` paths, and each next level (`k+1`) expands strictly by **bidirectional code dependencies** (`imports` + `importedBy` of the surfaced files/functions). Every subagent receives `repoStructure` and strict `allowedPaths` and must not inspect files outside them. Horizontal sweeps (`--horizontal`) are **opt-in only** when the user explicitly requests them.

## When to call `outputty research fan-out`

Use `outputty research fan-out` (or `node cli/index.ts research fan-out` inside `@outputty/pi` worktrees) whenever an investigation or full-codebase review (`--mode review`) has multiple axes that may branch across dependencies (instead of tracking levels, import hops, deduplication, and scout/reviewer prompts by hand):

1. **Start Level 1**: `outputty research fan-out init --state tmp/fan-out-<slug>.json --topic "<topic>" [--base <branch>] [--mode research|review] [--agent scout|reviewer|reviewer-neon] [--scope <path>...] [--horizontal] --axis "<axis1>" --axis "<axis2>"` (returns `agents` with strict `allowedPaths`; `--mode review` defaults `subagent_type` to `reviewer`).
2. **Adjust mid-run** (when the user raises/lowers depth, model, effort, or opts into `--horizontal`): `outputty research fan-out config --state tmp/fan-out-<slug>.json --depth 4`.
3. **Advance to Level `k+1` or finish**: write the completed level's `FAN_OUT_JSON` array (`[{ nodeId, findings, surfaced }]`) to `tmp/l<k>.json` and run `outputty research fan-out advance --state tmp/fan-out-<slug>.json --input tmp/l<k>.json` (in `import-graph` mode, automatically expands 1 hop of `imports` + `importedBy` for each surfaced target).
4. **Inspect dependencies or progress**: `outputty research fan-out deps --file <path>...` or `status --state tmp/fan-out-<slug>.json`.

5. **Level 1 (Base sweeps)**: Start from the base fact, problem statement, or architectural axes. Split into independent bounded sweeps and spawn one read-only `scout` per sweep in parallel (`Agent({ subagent_type: "scout", model, thinking, ... })`). Require every scout to:
   - Cite `file:line` or a runnable check for every finding (never unverified claims).
   - Flag distinct surfaced findings, leaks, or anomalies that warrant codebase-wide evaluation.
6. **Level `k+1` (Branch per distinct finding)**: Before launching Level `k+1`, deduplicate and merge overlapping findings from Level `k` so two scouts do not audit the exact same target. Then spawn **one separate `scout` per distinct finding** in parallel to evaluate that finding **across the entire codebase** (all callers, sibling modules, parallel paths, invariants, and deeper root causes) and surface any new distinct findings for Level `k+2`.
7. **Level boundary check**: Stop when `level === depth` or when a level surfaces zero new distinct findings. If the user adjusts `depth`, `model`, or `thinking` mid-run, apply the new settings from the next level onward.
8. **Verify & synthesize**: Independently verify cited `file:line` / checks before synthesis; exclude unverified claims.

## Worked example (4-level mega fan-out)

From a real architecture planning session (`depth: 4`, `medium` thinking):

```text
Level 1 (5 base sweeps)
├─ Layering DAG & hardcoded kinds     -> surfaced 4 findings
├─ Proxy, monkey-patch & casts        -> surfaced 6 findings
├─ Flat builders & invalid states     -> surfaced 4 findings
├─ Duplicate stacks & O(N^2) loops    -> surfaced 5 findings
└─ Side-channels & capability leaks   -> surfaced 6 findings
   │
   ▼ deduplicated -> 12 distinct findings -> 12 parallel Level 2 scouts
Level 2 (12 codebase-wide sweeps, 1 per distinct finding)
├─ L2-1 Engine DAG leaks              -> surfaced kernel string leaks & variant mismatches
├─ L2-4 Normalization Proxy & replay  -> surfaced dead loop & test-builder coupling
├─ L2-5 Query-driver patching         -> surfaced stream/abort/table-ref issues
├─ L2-6/7 Dup stacks & O(M^2) scans   -> surfaced stack validation & default-runner drift
├─ L2-8 4x derived-step placement     -> surfaced dead no-op & plan() order bugs
└─ L2-11 PropertySlot & handoff       -> surfaced cloneResources reference leak
   │
   ▼ synthesized into 6 deeper cross-cutting sweeps -> 6 parallel Level 3 scouts
Level 3 (6 deep sweeps) -> surfaced 4 leaf root-cause sweeps
   │
   ▼
Level 4 (4 leaf sweeps) -> relationKind scatter, uncached query getters, seal/ownKeys, temp split-brain
```
