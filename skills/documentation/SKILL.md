---
name: documentation
description: 'Writes, rewrites or simplifies a README or doc, de-slops one, and classifies docs by Diátaxis. Use for /skill:documentation, "write the docs", "fix this README", or when a README or doc needs writing, rewriting or simplifying.'
---

# Write docs the reader needs

Every doc serves one Diátaxis reader need, and every claim rests on code. Write all human-readable text (READMEs, guides, explanations) in **ISO 24495-1:2023** (Plain language), and write technical sections and code comments in **ASD-STE100** (Simplified Technical English).

## 1. Classify by the compass first

**Know the doc's kind before writing the first sentence.**

- Classify by the reader's need alone ([references/cheatsheet.md](references/cheatsheet.md)): action + acquisition = **tutorial**, action + application = **how-to guide**, cognition + application = **reference**, cognition + acquisition = **explanation**.
- Follow each kind's template: [tutorial](references/tutorial.md), [how-to-guide](references/how-to-guide.md), [reference](references/reference.md), [explanation](references/explanation.md). Keep tutorials and how-to guides separate; re-run the compass the moment writing feels hard.
- Treat a README as a docs set in one file (quickstart = tutorial, capabilities = how-to guides, API = reference, Core Concepts = explanation), drafted against `../../templates/README.md` (dropping unused sections).

## 2. Show runnable examples first

**Code before prose. Real outputs, never guessed ones.**

- Put `<!-- compiles -->` above runnable examples with full imports (or `<!-- illustrative -->` when naming undefined shapes); paste real output as a trailing comment on the call.
- Show before/after in one fence with comment headers; show shell commands bare (no `$ `) with output outside the fence.
- Give each env var or flag its own bullet (default + required/optional); use numbered lists for linear steps; keep in-repo links relative and move deep material to a linked doc.
- Draw inline Mermaid (or XML-validated SVG in `README.md`/PR bodies only) for 3+ interacting parts, boundary flows, state machines, or decision trees.

## 3. Code-first pass, then spec check & de-slop

**Document what the code actually does first. Compare against specs second. Cut every line the code or reader does not need.**

- **Pass 1 (code only)**: read exported types, public methods, and one working example per capability without reading `prd.md`, `trd.md`, or `code.md`, and draft the doc strictly from what the code does today.
- **Pass 2 (spec alignment)**: once Pass 1 is complete, compare the doc against `prd.md`, `trd.md`, and `code.md` to surface any code-vs-spec drift instead of silently documenting unbuilt intent.
- Flag examples that fail to compile, stale claims, sentences restating code, and mannered filler (hollow superlatives, value claims, consultant register) - cut them all.
- Reorder into the README spine only when nothing is lost; ask before deleting sections with no home; move misplaced sentences to their proper kind and leave a link.
- Run every `<!-- compiles -->` example in the project's runner and fix any failure before shipping.

## 4. Grow bottom-up & look Diátaxis up at its source

**One small verified improvement at a time.**

- Work bottom-up: inspect one page/section against the reader's need, check accuracy/completeness/consistency first then flow, improve it, publish, repeat.
- Add sections only when content exists; revise existing docs when direction changes.
- Reference [references/glossary.md](references/glossary.md), [references/patterns.md](references/patterns.md), and [ch01-start-here](references/chapters/ch01-start-here.md) through [ch12-reference-vs-explanation](references/chapters/ch12-reference-vs-explanation.md) for any Diátaxis question.

## 5. Validate before shipping

**Every doc passes all five checks before commit.**

```
1. One kind by the compass             → verify: no mixed tutorial/how-to/reference/explanation
2. Follows its kind's template         → verify: matches references/<kind>.md or README spine
3. Every <!-- compiles --> example ran → verify: ran in project's runner with real output
4. Every claim has code behind it      → verify: zero unbacked claims or mannered filler
5. Sections 1–4 satisfied              → verify: links, flags, and structure clean
```
