---
name: charts
description: 'Draws file trees, flowcharts and Gantt charts in a text fence for a reply. Use for /skill:charts, "draw a flowchart", or whenever the user asks to draw a tree, a flowchart or a Gantt chart, or to show a flow, a sequence, timing or a file structure as a picture.'
---

# Draw a chart in a text fence

A chart shows a flow, a sequence, timing or a file structure faster than prose does. This skill draws one in the reply, for the user to read in the terminal.

## Steps

1. **Draw a chart when the user asks for one.**
2. **Pick the kind by what it shows.**
   - A flowchart for a flow's logic: ASCII, left to right, a label on each branch: [references/flowchart.txt](references/flowchart.txt)
   - A Gantt chart for one call's sequence: one row per step, the entry point first, a call under its caller's bar, a repeat as a second bar; width shows duration only when measured: [references/gantt.txt](references/gantt.txt)
   - A tree for files and structure, with real names.
3. **Draw the chart in a `text` fence, under about 25 lines.**
4. **Mark the change `← changed`.**

## Glossary

- **Flowchart** - the logic of a flow, with a label on each branch.
- **Gantt chart** - one call's sequence, one row per step.
- **Tree** - files and structure, with real names.
