# The question format

Ask each question with its own `ask` call; the tool returns its code (`Q1`, and `Q1a` for a follow-up with `parent: "Q1"`) and the user answers it in the questions window, which the status line above the editor opens, or with `@Q1 B notes` or `@Q1 = …`, and talks to its own agent with `@Q1 …`. Fill the call in this shape:

```text
question  <the question, one idea>
example   <its own end-to-end example, as the user would write it, and its output>
options   [{ label: "<pick>", detail: "<what it changes and costs, its before/after>" }, …]
section   <the piece of work its answer unblocks, such as Export>
preamble  <with a section's first question: what is being built, what is settled, why these questions>
parent    <the code it follows, for a follow-up>
blocking  true only when the next step cannot start without the answer
```

- Give each question its own example; a shared example above several questions answers none of them.
- Show a term from existing code, such as an option or a method, in the example before the question names it.
- Put your recommendation first among the options, and say why in its detail.
- Leave out an Other option: the user answers in their own words in the window's Ask box.
- Group questions into sections that each unblock one piece of work, so a finished section can start while the user answers the rest.
- When a final answer arrives, it comes with its follow-ups' answers: check them against the facts and `principles.md`, and go on with them or send one back with `reopen_question` and why.
- When a new question replaces an earlier one, drop the earlier one with `drop_question` and why, so it holds back no answers in its tree; when the user gives an answer in the conversation, record it with `answer_question`.
- When a section's last answer arrives, start that section's work, with a spike where one settles a fact; when it is done, rewrite the summary with `write_summary`: one card per ticket you will file, each with its problem, solution and end state, then either an architecture overview or the code before and after, and its `url` once filed.
- When the user steers from the summary page, act on it across the plan: reopen, rewrite with `revise_question` or `revise_section`, or ask anew, then rewrite the summary.
