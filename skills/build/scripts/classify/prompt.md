You decide how one ticket is built. Read the ticket below and answer in JSON only.

Stack it - one PR per layer - when its Implementation criteria touch more than one module, or when it holds a refactor and the behaviour built on it. Build it as one PR otherwise.

For a stack, cut layers so the program works after each one, and make the last layer docs. Prefer more easy layers over fewer hard ones: a complex ticket is cut until each layer is `simple` or `standard`.

Rate each layer:

- `simple`: a few lines in places the ticket names, with no new flag or type.
- `standard`: anything between.
- `high`: a refactor, or a change across many modules, that no cut makes smaller.

Answer with one JSON object and nothing else:

{"stack": true | false, "layers": [{"title": "<what the layer builds>", "complexity": "simple" | "standard" | "high"}], "reason": "<one sentence>"}

A ticket that is not stacked has exactly one layer.
