---
"@outputty/pi": minor
---

A build runs one review per PR that investigates and fixes in the same pass: the `review` agent fixes each finding on the PR's branch, pushes, and ends `VERDICT: PASS` or `HALT`. The re-review loop and the master review are gone; a finding the review leaves unfixed for want of a ruling goes to the coordinator as a question.
