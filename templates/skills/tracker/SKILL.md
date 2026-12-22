---
name: tracker
description: 'Files, reads, parks and closes tickets as GitHub issues and holds the exact commands; lists the open tickets with blockers and priority, lists the parked ones, and hands a pick to its own session. Use for /skill:tracker, "what''s next", "list tickets", or before filing, reading or closing a ticket, and before any gh issue command.'
---

# Track tickets as GitHub issues

Tickets are GitHub issues; there is no project board. Every session files, reads and closes tickets through this skill's commands, so each ticket carries the labels the build reads. Requires `gh` 2.94 or later.

## 1. File, read and change tickets with these commands

- Follow `.github/ISSUE_TEMPLATE/task.md` for a ticket body, one paragraph per line.
- List the open, unparked tickets in build order: `node references/tickets.ts list` (from this skill's folder), and one feature's alone with `--feature feature/<slug>`. Read one with its comments, open blockers, and base: `tickets.ts read <n>`.
- File: `node references/tickets.ts file --title "<title>" --body-file tmp/issue.md --feature feature/<slug> [--blocked-by <n>,<m>] [--stack]`, with the body in the template's whole shape and `--feature` the feature branch the ticket targets: it labels the ticket `feature:<slug>`, so `gh issue list --label feature:<slug>` filters by it. It labels the ticket `ready` when nothing is left under **Assumptions**, `needs-planning` when its open questions are listed there, refuses draft-time patch anchors (`Files:`, `Drafted against:`), and refuses a stub: a settled ticket needs its **Outcomes** (including **Negative** outcomes for any update/refactor/deletion). Never file with `gh issue create` directly. `--stack` only for a ticket the user opted into a stack.
- Edit / batch update: `tickets.ts edit <n> --body-file tmp/issue.md` or `tickets.ts batch --file tmp/ops.json` (`{ "action": "edit", "ticket": <n>, "bodyFile": "..." }`) validates the updated body with the same rules and automatically syncs `ready` / `needs-planning` (and removes `parked` when ready) from `## Assumptions` unless `keepLabels: true` or explicit readiness labels are passed.
- Label an existing ticket with its feature: `tickets.ts tag <n> --feature feature/<slug>`.
- Set dependencies with `--blocked-by <n>,<m>` at filing time, or on an existing ticket `gh issue edit <n> --add-blocked-by <m>` and `--remove-blocked-by <m>`.
- List open blockers: `gh api repos/<owner>/<repo>/issues/<n>/dependencies/blocked_by --jq '.[] | select(.state == "open") | .number'`
- Claim: `tickets.ts claim <n>`. Release: `gh issue edit <n> --remove-assignee @me`.
- Send a ticket back to planning: `tickets.ts send-back <n> --why "…" --what "…"`, which posts the `needs-planning:` comment with the Why and What, labels the ticket and releases it, and prints the plan prompt. It takes a Why and a What.
- Reverse it with `gh issue edit <n> --remove-label needs-planning --remove-label parked --add-label ready`, which `/plan <n>` does.
- Park a ticket with `tickets.ts park <n>`, which keeps its other labels, and release it with `unpark <n>`.
- Set `stack` on an existing ticket only on the user's say: `gh issue edit <n> --add-label stack`, or `--remove-label stack`.
- Call a ticket buildable only when every blocker is closed, whatever its label.

## 2. Pick the next ticket by feature

On "what's next", "show me tickets" or "list tickets":

1. **Print the features with a buildable ticket now.** Run `tickets.ts features` and print its features in the shape of [references/list.md](references/list.md): the features with a buildable ticket now, the most buildable first, and the count of features with none.
2. **Hand a picked feature to the `orchestrator` case (`node ../herdr/scripts/session.ts orchestrator`) or open one `build --ticket <n> --feature feature/<slug>` session per unblocked ticket via `herdr`.**

On "show the tickets of <feature>":

1. **List that feature's open, unparked tickets.** List them with `tickets.ts list --feature feature/<slug>`, their open blockers and each ticket's PRs (`gh pr list --state all --search "#<n>" --json number,title,state,isDraft,mergeable`), and print them in the shape of [references/list.md](references/list.md).
2. **Order buildable tickets first, then `priority:high`, unlabelled and `priority:low`.** Newest first within a tier.
3. **Follow a ticket's line with the before/after its body shows, copied from the body.**
4. **Hand a pick to its own session per the `herdr` skill.** The build case with `--ticket <n> --feature <branch>`, or the plan case with `plan --ticket <n>` for a `needs-planning` pick, which carries the Why and What from the ticket.

On "show parked tickets", run `tickets.ts list --parked`, and hand a pick to the plan case with `plan --ticket <n>`.

On the user's "prototype", a buildable pick opens the prototype case with `/skill:prototype <n>` instead.

## Glossary

- **Base** - the ticket's line naming the branch the build starts from: `main`, or a prototype branch.
- **Feature label** - `feature:<slug>`, the label every ticket carries for the branch `feature/<slug>` it targets.
- **Buildable** - labelled `ready` and not `parked`, with no assignee and every blocker closed.
- **Parked** - a ticket the user keeps for later, labelled `parked`, which no list, pick, build or review shows.
- **Tier** - a priority group: `priority:high`, unlabelled, `priority:low`.
- **Pick** - the ticket the user chose.
