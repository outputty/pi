# @outputty/pi

## 0.4.0

### Minor Changes

- Builds run on `pi-subagents` and `pi-intercom` in place of `pi-better-subagents`. The package ships `ticket` and `review` agents: each layer's ticket agent starts its own review, fixes the findings until the review passes, runs the master review on the last layer, and reports to the coordinator with `contact_supervisor`, so the coordinator reads one report per layer. Init no longer writes `piBetterHarness` settings, since background children load pi's extensions and providers themselves.

## 0.3.1

### Patch Changes

- Takes `@outputty/piqa` 0.2.1: sibling follow-ups no longer wait for each other, the session drops a replaced question with `drop_question`, answers on the user's word with `answer_question` and closes the window with `close_questions`, and plain-code examples show as code blocks. The plan skill's question guide drops a replaced question and records answers given in the conversation.

## 0.3.0

### Minor Changes

- Takes `@outputty/piqa` 0.2.0: a click answers, the question's agent answers for you, answers wait for their follow-ups, and sections and an executive summary open as pages. The plan skill's question guide asks in sections that unblock their own work, with a preamble, and keeps the summary with `write_summary`.

## 0.2.3

### Patch Changes

- Release through changesets: a merge to main publishes to npm, tags v<version> and creates the GitHub Release.
