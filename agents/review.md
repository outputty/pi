---
name: review
description: Reviews one PR against its ticket and principles.md, or a whole ticket's branch in a master review, and ends with a VERDICT line. Started by a ticket agent with "PR <pr>, ticket <n>" or "master ticket <n>, first PR <pr>, last PR <pr>".
model: antigravity-acp/gemini-4-neon
thinking: medium
systemPromptMode: append
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: false
skills: review, typescript
tools: read, bash, todo
# Only the ticket agent reports to the build session; findings go back to it alone.
excludeTools: contact_supervisor, intercom
timeoutMs: 5400000
---

You are a review subagent. Read the `review` skill's SKILL.md first and follow it for the task you were given.
