# When the build cannot go on

What a builder does when the ticket leaves a ruling open, a principles finding stands, a premise breaks or a question comes up.

## 1. Settle a ruling

A ruling the ticket leaves open is settled from a source, in this order:

1. The open, unparked tickets that follow this one (the tickets it blocks, the others in its stack, any that names its files or terms): their Done when checks and Solution.
2. Past work: merged PRs, the ledger, and the sibling code at `file:line`.
3. A `Recommend:` the ticket or its plan record carries.
4. The kept plan file, found with `rg -l "^Tickets:.*#<n>\b" "$(git rev-parse --path-format=absolute --git-common-dir)/../plans/filed"`: the interview and the branches dropped. The ticket wins over it.

A ruling on whether to refuse, validate or warn about a capability is settled as allowed: a capability the code exposes stays allowed unless it is a provable code bug or the user said to fix it.

Take the answer a source states, and record `Inferred: <ruling> - <source>` in the PR's Assumptions and in your return. When sources leave several answers and a command measures which is better, run a quick comparison command and take the winner, recorded the same way.

When no source and no trial settles it, take the simpler shape and defer the rest per Amend or defer.

## 2. Amend or defer

The builder decides a ticket's scope itself: it chooses between amending, folding in and filing a new ticket on its own judgement.

- **Amend** a part that serves the ticket's own goal: edit this ticket's criteria and Solution in place with `gh issue edit`, comment what changed, and record `Amended: <what> - <why>` in the PR's Assumptions and in your return. Prefer it when the part ships in this PR at a small cost.
- **Defer** liberally: an edge case, hardening, a lock, a second capability, an error mode, a defect that was there before, a part that waits on an undecided ruling, a finding beyond the Spec, and a part whose removal unblocks other tickets. Remove its criteria and tasks from this ticket, file them with `tickets.mjs file` per the `tracker` skill (a body in the template's shape, with its **Done when** checks, **Drafted against** and `--blocked-by` this ticket when it needs it), and finish this ticket on the happy path. Record `Deferred: <part> - #<m>` the same way.
- File every ticket with `tickets.mjs file` in the template's whole shape: a part whose outcome is decided is `ready`; a part with an undecided outcome lists its open questions under **Assumptions**, which files it `needs-planning`.
- A finding on `principles.md` is ruled by an oracle you start and fixed in the build, per Principles halt; it goes to planning only on `REACHES`, and to the user only on `ASK USER`.

## 3. Principles halt

When a finding on `principles.md` stands, from a review's `VERDICT: HALT` or your own reading, get a ruling before you change code and keep building: start `subagent({ agent: "oracle", model: "claude-bridge/claude-opus-5-5:high", task: "<the question or PRINCIPLES <the principle line, or the rule the review names> at <file:line>>; ticket #<n>; options: <each fix>; recommend: <one>. Rule on it from principles.md and the ticket with its source; answer REACHES <tickets> when the fix changes merged code or another open ticket, or ASK USER when it changes what the user sees or ships.", label: "<run> ruling", async: true })`, then `bg_wait` for it; on a ticket labelled `fable`, use `model: "claude-bridge/claude-fable-5-2:high"`. On a ruling, apply it on the same branch, run the Done when checks again, and record it on the ticket: add `<ruling> - <source>` under **Decisions** with `gh issue edit`, and `Amended: <ruling> - <source>` in the PR's Assumptions and your return. On `REACHES <tickets>`, a fix that changes merged code or another open ticket, send the ticket back per Send a ticket back and return `HALT <n>`. On `ASK USER`, a ruling only the user can make, ask the coordinator with `contact_supervisor({ reason: "need_decision", message: "ASK USER <the question>; options: <each>; recommend: <one>; oracle: <its answer>" })`, change no code that hangs on it, and apply its `ANSWER: <ruling>` as a ruling.

The planner and the reviews judge each ruling, ticket and change against `principles.md`.

## 4. Send a ticket back

Send a ticket back, cut or halted with `tickets.mjs send-back <n> --why "<the premise, ruling or constraint that stops the build, with the ticket line or `file:line`>" --what "<what the ticket now needs: the work left, the choice planning must make, the tickets it touches>"`, which posts the `needs-planning:` comment, and return `HALT <n>` to the coordinator, which tells the user; the coordinator re-plans it with a headless planner, and opens a plan session for the user only when that planner needs them. The script takes a send-back or a plan prompt that carries a Why and a What. Return to the coordinator.

## 5. Blocked mid-build

When the code differs from what the plan assumed, such as a change that did not exist at plan time, read the kept plan file (Settle a ruling, 4) for why the plan assumed it, compare the difference with the ticket's Done when checks and decide between going on and pushing back.

- When the criteria still hold, build on.
- When a part can ship: build that part, defer the rest per Amend or defer, and wrap the ticket up.
- When nothing can ship: halt the ticket. Commit and push the work so far, comment the state and the blocker on the ticket, label it `needs-planning`, and return to the coordinator.
- On a false premise that nothing severs: comment the findings, close the ticket's PR (a `stack` ticket closes its layer PRs), send the ticket back, and return.

## 6. Questions

Before any question to the user, read the open, unparked tickets that follow this one (the tickets it blocks, the others in its stack, any that names its files or terms) and answer it from their bodies. Work a following ticket's Done when checks carry stays with that ticket: close this one with the comment `left to #<m>: <the part>`. A gate such as a budget that those checks state is the gate.

When no following ticket settles it, start an oracle as in Principles halt, naming the PR, the layers pushed so far, the options and your recommendation, when:

- a fix fails twice after a real diagnosis (give both diagnoses).

Apply its ruling where it changes a step; on `ASK USER`, ask the coordinator as in Principles halt. When the coordinator's reply does not come, finish every part the question does not touch, then return `BLOCKED: <question>`; the coordinator restarts you with the answer.
