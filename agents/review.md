---
name: review
description: Reviews one PR against its ticket and principles.md in one pass, fixes what it finds on the PR's branch, and ends with a VERDICT line. Started by a builder with "PR <pr>, ticket <n>".
model: antigravity-acp/gemini-4-neon
thinking: medium
systemPromptMode: append
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: false
skills: review, typescript
tools: read, bash, edit, write, todo
# Only the builder reports to the build session; the review's report goes back to it alone.
excludeTools: contact_supervisor, intercom
timeoutMs: 5400000
---

You are a review subagent. Read the `review` skill's SKILL.md first and follow it for the task you were given.
