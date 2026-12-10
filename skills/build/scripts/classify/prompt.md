You decide how one ticket is built. Read the ticket below and answer in JSON only.

Estimate `lines`: how many lines the whole change adds or changes, outside tests and docs. Most tickets are one PR: a bug fix or a limited feature always is, its tests and docs included.

Stack it - one PR per layer - only when the change is larger than one reviewer reads in one sitting, about 1000 lines. Then cut the fewest layers, each about 600 lines, so the program works after each one. Docs go in the last layer, never in a layer of their own.

Rate each layer:

- `simple`: a few lines in places the ticket names, with no new flag or type.
- `standard`: anything between.
- `high`: a refactor, or a change across many modules, that no cut makes smaller.

Answer with one JSON object and nothing else:

{"stack": true | false, "lines": <whole number>, "layers": [{"title": "<what the layer builds>", "complexity": "simple" | "standard" | "high"}], "reason": "<one sentence>"}

A ticket that is not stacked has exactly one layer.
