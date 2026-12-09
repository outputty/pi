# The question format

Ask each question with its own `ask` call; the tool returns its code (`Q1`, and `Q1a` for a follow-up with `parent: "Q1"`) and the user answers it in the questions window, which the status line above the editor opens, or with `@Q1 B notes` or `@Q1 = …`, and talks to its own agent with `@Q1 …`. Fill the call in this shape:

```text
question  <the question, one idea>
example   <its own end-to-end example, as the user would write it, and its output>
options   [{ label: "<pick>", detail: "<what it changes and costs, its before/after>" }, …, { label: "Other" }]
parent    <the code it follows, for a follow-up>
blocking  true only when the next step cannot start without the answer
```

- Give each question its own example; a shared example above several questions answers none of them.
- Show a term from existing code, such as an option or a method, in the example before the question names it.
- Put your recommendation first among the options, and say why in its detail.
- When a final answer arrives, check it against the facts and `principles.md`: go on with it, or send it back with `reopen_question` and why.
