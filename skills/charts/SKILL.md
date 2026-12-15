---
name: charts
description: 'Draws file trees, flowcharts and Gantt charts in a text fence for a reply. Use for /skill:charts, "draw a flowchart", or whenever the user asks to draw a tree, a flowchart or a Gantt chart, or to show a flow, a sequence, timing or a file structure as a picture.'
---

# Draw a chart in a text fence

Shows a flow, sequence, timing, or file structure in the terminal faster than prose.

## 1. Pick the right chart

**Draw only when asked, and match the shape to what it shows.**

- **Flowchart** (branching logic): ASCII left-to-right, label every branch ([references/flowchart.txt](references/flowchart.txt)).
- **Gantt chart** (call sequence): one row per step, entry point first, child under its caller's bar, repeats as a second bar; width means duration only when measured ([references/gantt.txt](references/gantt.txt)).
- **Tree** (file structure): real names and paths.

## 2. Keep it readable

**Short, fenced, and clearly marked.**

- Put the chart inside a `text` fence, under ~25 lines.
- Mark modified items with `← changed`.
