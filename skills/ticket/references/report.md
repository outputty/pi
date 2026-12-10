# The build report

Return this standalone summary to the coordinator (omit empty sections):

- **PR**: `<PR URL>` (for a `stack` ticket, the bottom PR's URL)
- **Criteria**: command + real output for each Implementation criterion and **How to validate**
- **Classifier** _(final/top PR only)_: `Public API change`, `Possibly breaking functionality`, `Major refactor`
- **Reviews**: each review's verdict, and the findings fixed after it
- **Delivered**: three lines of what shipped
- **Inferences / follow-ups**: `Inferred:`, `Amended:`, `Deferred:` entries
- **Skipped / unchecked**: one line of what was not run or checked
- **Todos**: the final list, every todo `completed` or `deleted` with its reason
- The last line: `VERDICT: PASS` when the last review passed, or `HALT <n>`
