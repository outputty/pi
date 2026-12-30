# Outputty coding standards

Shared coding bar read by all coding, planning, prototyping, research, and review skills/agents (including the shared `review` skill). A repo's root `code.md` extends or overrides this file where they disagree, alongside `prd.md`, `trd.md`, and `glossary.md`.

## 1. Think before coding

**Don't assume. Don't hide confusion. Check callers and tradeoffs first.**

- State assumptions explicitly; if multiple interpretations exist or something is unclear, stop and ask via `ask` instead of picking silently.
- Before changing what a function takes, returns, or does, list its callers via `lsp` (`refs` / `callers`) and update every caller in the same commit.
- If a simpler approach exists, take it or push back when warranted.

## 2. Simplicity first & repurpose primitives

**Don't invent new code - repurpose primitives. Reuse existing patterns. Justify every abstraction.**

- **Deletions -> simplification -> additions**: solve every decision in strict order - (1) **delete** unnecessary code/checks/paths, (2) **simplify** or fold into an existing primitive or pattern, (3) **add** only as a last resort. Boil every decision down to an existing primitive or pattern; **all new primitives and patterns must be highly intentional** and hard to introduce.
- **Repurpose primitives**: compose and reuse existing primitives, utilities, and seams before writing new code.
- **Reuse existing patterns**: if a solution or pattern already exists in the repo, follow it instead of inventing a new one - it is better to be consistently wrong than inconsistently correct (one is easy to fix everywhere; inconsistency creates drift).
- **Justify every abstraction**: no abstractions for single-use code, no unrequested configurability, no features beyond the request or **Done when**, and no error handling for impossible scenarios. If 200 lines can be 50, rewrite it.
- **Competing patterns**: when two patterns can achieve the same outcome, surface both to the user via `ask` as a blocker to pick one, finish the task as-is, and immediately follow up with a cleanup so only one pattern remains.
- **Deferred principle-breaking patterns (`TODO`)**: when you knowingly introduce or leave behind a pattern that breaks `code.md` (or `prd.md` / `trd.md` / `glossary.md`) because it cannot be fixed immediately, add a `// TODO: <what will be done and why>` comment directly above that code specifying the concrete follow-up.

Ask yourself: "Would a senior engineer say this invents a pattern, adds an unjustified abstraction, or overcomplicates the solution?" If yes, simplify.

## 3. Surgical changes & aggressive deletion on updates

**Touch only what you must. For any update, refactor, or deletion, prove the old thing is gone - never leave it alive.**

- Don't "improve" unrelated code, comments, or formatting; match existing style; remove imports, variables, and functions your changes made unused.
- **Aggressive deletion on any update or deletion**: updating, changing, replacing, refactoring, migrating, or deleting implies **aggressive deletion**. Proving the new thing works is never enough - delete every replaced file, symbol, behavior, compat shim, adapter bridge, and legacy mechanism, never rename or move old code aside to dodge a grep, and never leave old and new implementations coexisting. **If the old thing still exists, it is an automatic failure** even if the new code is sound.

The test: Every changed line traces directly to the request or the ticket's **Done when** checks, the new behavior works, and zero replaced/deleted old code survives.

## 4. Goal-driven craft

**Prove every change against real checks. Keep units small, clear, and honest.**

- **Orchestrators and steps (CQS)**: split multi-step functions into an orchestrator (`orchestrate<Action>`, calling steps in order with no loops or mutations) and single-job steps, each strictly a query (returns data, mutates nothing) or a command (mutates state and returns `void`).
- **Guard clauses**: return or continue early with one guard per condition; avoid `else` after returns/guards and avoid speculative `try/catch`.
- **Names**: use whole domain words for every identifier - including sort comparator parameters (never `a`/`b` or `first`/`second`) - and verb phrases for functions.
- **Docstrings & comments (ASD-STE100)**: write all code comments and docstrings in **ASD-STE100** (Simplified Technical English). Give every exported unit and every changed function (exported or internal) a concise docstring (`/** ... */` in TypeScript) that opens with **why** it exists, includes a realistic `@example` where warranted (never toy input permutations - put input permutations in tests), omits `@param`/`@returns` tags that only restate the signature, and stays accurate after the change.
- **Tests**: test end to end through public entry points using real production modules; mock only external boundaries that cannot run locally and state why.
