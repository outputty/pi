---
name: documentation
description: 'Writes, rewrites or simplifies a README or doc, de-slops one, and classifies docs by Diátaxis. Use for /skill:documentation, "write the docs", "fix this README", or when a README or doc needs writing, rewriting or simplifying.'
---

# Write docs the reader needs

A doc serves one reader's need, and every claim in it has code behind it. This skill writes, rewrites and de-slops READMEs and docs to that standard, classifying each by Diátaxis, for the developers who read them.

## 1. Classify by the compass before the first sentence

- Classify with the compass: [references/cheatsheet.md](references/cheatsheet.md). Classify a doc by the reader's need alone.
- Place content by action or cognition, and by acquisition or application: action + acquisition is a tutorial, action + application a how-to guide, cognition + application reference, cognition + acquisition explanation.
- Write a tutorial in the form of [references/tutorial.md](references/tutorial.md), a how-to guide in the form of [references/how-to-guide.md](references/how-to-guide.md), reference in the form of [references/reference.md](references/reference.md), and an explanation in the form of [references/explanation.md](references/explanation.md).
- Keep a tutorial and a how-to guide as two docs.
- Re-run the compass the moment writing feels hard.
- Treat a README as a docs set in one file: the quickstart is its tutorial, each capability heading a how-to guide, the API reference is reference, Core Concepts is explanation.
- Draft a README against `../../templates/README.md` (from this skill's folder), dropping a section the project has nothing for.

## 2. Show examples that run

- Keep a runnable example's full imports, with `<!-- compiles -->` above its fence; a shape that names something undefined carries `<!-- illustrative -->`.
- Paste a compiling example's real output as a trailing comment on the call that produces it.
- Put a before/after in one fence holding both sides, each opened by a comment.
- Give each env var or flag its own bullet, naming its default and whether it is required.
- Keep in-repo links relative, and move depth that outgrows a section to its own doc, linked once.
- Draw a picture for three or more interacting parts, a flow across a boundary, a state machine or a decision tree, as inline Mermaid in Markdown, or a committed SVG only in `README.md` or a PR body, validated with an XML parser before commit.
- Show a command bare, without a `$ ` prefix, and keep its output outside its fence.
- Use a numbered list for linear steps.

## 3. De-slop against the code

- Read the code before the prose: every exported type, its public methods, one working example per capability.
- Read the doc whole against the code it describes, flagging an example that no longer compiles, a claim the code no longer backs, and a section restating what the code states plainly.
- Flag mannered filler inline: value claims, manufactured significance, hollow superlatives, consultant register.
- Cut every claim true of a dozen other projects, mannered filler, and every sentence a code example already shows. Write only claims that have code behind them.
- Reorder into the spine only where the reorder drops nothing. When a section has no home in the spine, ask the user before deleting it.
- Move a sentence in the wrong kind to its home, leaving a link in its place.
- Run every `<!-- compiles -->` example in the project's own runner before it ships, and fix the example or the claim it backs when one fails.

## 4. Grow a docs set bottom-up

- Work bottom-up: take the page in front of you, judge one small piece against the need it serves, make the one improvement, publish, repeat.
- Check accuracy, completeness and consistency first, then judge flow and fit by reading the page as its reader.
- Add a section when its content exists, and revise the docs that exist to change direction.

## 5. Look Diátaxis up at its source

- Look a term up in [references/glossary.md](references/glossary.md) and a technique in [references/patterns.md](references/patterns.md).
- Read [ch01-start-here](references/chapters/ch01-start-here.md), [ch02-tutorials](references/chapters/ch02-tutorials.md), [ch03-how-to-guides](references/chapters/ch03-how-to-guides.md), [ch04-reference](references/chapters/ch04-reference.md), [ch05-explanation](references/chapters/ch05-explanation.md), [ch06-the-compass](references/chapters/ch06-the-compass.md), [ch07-workflow](references/chapters/ch07-workflow.md), [ch08-foundations](references/chapters/ch08-foundations.md), [ch09-the-map](references/chapters/ch09-the-map.md), [ch10-quality](references/chapters/ch10-quality.md), [ch11-tutorials-vs-how-to-guides](references/chapters/ch11-tutorials-vs-how-to-guides.md), [ch12-reference-vs-explanation](references/chapters/ch12-reference-vs-explanation.md) for the kind or question each names.

## 6. Validate each file or section before it ships

Copy this list and answer each item against the file or section:

1. It is one kind, by the compass.
2. It follows its kind's template.
3. Every `<!-- compiles -->` example ran in the project's runner.
4. Every claim has code behind it.
5. Every line of sections 1 to 5 that applies to it is met.

## Glossary

- **Spine** - the section order `templates/README.md` gives a README.
- **Code-forward standard** - a doc that shows a runnable example before it explains.
- **De-slop** - rewrite a doc that reads AI-generated until each sentence is one the code or the reader needs.
- **Mannered filler** - a sentence that sounds like documentation and says nothing the code does not.
