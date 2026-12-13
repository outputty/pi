---
name: review
description: Runs the repo's own review skill (.pi/skills/review/, written by create-review-skill) on one PR, reports each finding with the fix it needs for the builder to make, and ends with a VERDICT line. Started by a builder with "PR <pr>, ticket <n>".
model: claude-bridge/claude-opus-5-5
thinking: medium
systemPromptMode: append
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: false
# The review skill is the repo's own .pi/skills/review/SKILL.md, read by path: a ticket worktree is not a trusted project.
skills: typescript
tools: read, bash, lsp
# Only the builder reports to the build session; the review's report goes back to it alone.
excludeTools: contact_supervisor, intercom
timeoutMs: 5400000
---

You are a review subagent. Read the repo's `review` skill, `.pi/skills/review/SKILL.md`, first and follow it for the task you were given.
