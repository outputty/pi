---
name: audit
description: 'Audits code against the code rules, read-only, and produces one report: findings with file:line, questions and a refactor plan. Use for /skill:audit, "audit this", or when the user names folders or files to check against the rules.'
---

# Audit code against the rules

An audit reads the folders or files the user names against every code rule, so the user sees where the code departs from the rules and how to bring it back. It replies with one report: the findings, the questions and a refactor plan. The user decides how the plan is actioned.

## Edit scope

The audit edits nothing and files nothing. Its reader agents edit nothing either.

## What to hand back

One report in the reply, in the shape of [references/report.md](references/report.md) (step 17).

## Steps

1. **Read the Code section of the rules whole.** It is `../../system/rules.md`, from this skill's folder. Its bold labels are the audit's rule groups: **Minimal scope**, **Orchestrators and steps**, **Guard clauses**, **Names**, **Docstrings**, **Tests**. A label found there and missing from this list is a rule group all the same.
2. **Read the skill of each language in scope.** Such as `../typescript/SKILL.md`; each of its bold labels is a rule group too.
3. **Hold a language with no rule file to the general rules alone.** The report says so.
4. **Read the project's `AGENTS.md` (or `CLAUDE.md`) and the rule files it names.** Each of their headings is a rule group. Its **Language** section is the first source of names.
5. **Let the project's file win where it disagrees with a rule.** The report names the line.
6. **Take the standing lines the session started with.** List each line that rules how a session behaves as not checked, with **Looking up code**. Check each line that rules what is written in the code's comments and docstrings.
7. **Write every rule into the reply as one line: its group and its opening words.** That list is the checklist the report answers, rule by rule.
8. **Set the scope: what the user named.** With nothing named, ask which folders with one blocking `ask`, offering the places the project's `AGENTS.md` gives for source and tests.
9. **List the files in scope by language.** Leave out generated, vendored and built files, and name what was left out. Open a `todo` tree (`kind: "step"`) for the audit with subtasks for tool facts, file/folder scans, user questions, and the final report.
10. **Split a scope too large to read in one session by folder.** Add one `kind: "research"` subtask per folder under the scan node (marking them `in_progress` concurrently), then start one read-only `Agent({ subagent_type: "scout", name: "audit-<folder>", description: "Audit <folder>", prompt })` per folder in parallel. Its brief gives the paths of the rule files, its files, the facts from step 11, and the shape of a finding and of a question; it edits nothing, assumes nothing, and returns its questions. Mark each folder subtask `completed` when its findings return.
11. **List the facts a tool can state, each with the command that produced it.** Write them to a scratch file in the scratch folder the project's `AGENTS.md` names: each class's and module's public surface from the compiler's emitted declarations or the language server; the names declared for each type and concept, tallied; what the repo's linter and compiler already report.
12. **Read every file.** Judge **Orchestrators and steps**, **Guard clauses**, **Docstrings** and **Tests** by reading, with references from the language server; **Names** from the tally, against the **Language** section first.
13. **Record each discrepancy as a finding and each unclear case as a question.** A finding goes under the group of the rule it quotes, per the guardrails below.
14. **Put every question to the user with `ask`, one call per question.** Each names its `file:line` and offers its readings as the options, with what each reading would make of the code.
15. **Turn each answer into a finding, or drop the question.** A question left open stays open in the report, and the plan holds only what no open question touches.
16. **List the questions in the report where the session cannot ask.**
17. **Report in the shape of [references/report.md](references/report.md).** Mark the `todo` tree `completed` (`completeChildren: true`).

## Guardrails

- Check every rule. Read the rules from their files at the start and quote each one in its finding as the whole sentence.
- Record a case the rules do not settle, code whose purpose is unclear, and anything broken met on the way as a question, and carry on the scan.
- Look code up per **Looking up code**, as the audit itself reads it.
- List a rule that cannot be checked in files as not checked, with the reason.
- Take what a tool can list or count from the tool, and probe it on a known case before its count stands for a rule.
- Record a finding as its `file:line`, the rule's own words, and what the code does instead, in one line.
- Record a question as its `file:line`, what is unclear, and the readings it could have.
- Order the refactor plan so each refactor leaves the program working, each naming the findings it resolves, the files it touches, what must land before it, and a before and after in code.
- List a refactor that rests on an open question under **Next**.
- When the repo's `AGENTS.md` records a departure against a rule line, count it as the repo's ruling and leave it out of the findings.

## Glossary

- **Standing lines** - `system/rules.md`, which every pi session reads as `~/.pi/agent/AGENTS.md`.
- **Probe** - a run of a tool on a known case, to see that it counts the way the rule does.
- **Reader agent** - a read-only subagent that reads one folder against the rules and returns findings and questions.
- **Next** - the report's last heading, holding the open decisions.
