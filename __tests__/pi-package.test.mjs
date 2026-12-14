import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const SKILLS = join(ROOT, "skills");
const skillNames = readdirSync(SKILLS).filter((name) => existsSync(join(SKILLS, name, "SKILL.md")));

describe("outputty loads as a pi package", () => {
  test("package.json publishes @outputty/pi with its skills, and loads each pi dependency from where npm hoists or nests it", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.equal(pkg.name, "@outputty/pi");
    assert.equal(pkg.private, undefined);
    assert.equal(pkg.publishConfig.access, "public");
    assert.equal(pkg.license, "Unlicense");
    assert.match(readFileSync(join(ROOT, "LICENSE"), "utf8"), /released into the public domain/);
    assert.ok(pkg.keywords.includes("pi-package"));
    const ownSkills = pkg.pi.skills.filter((path) => path.startsWith("./skills/"));
    assert.deepEqual(
      ownSkills.map((path) => path.replace("./skills/", "")),
      skillNames,
    );
    for (const path of ownSkills) assert.ok(existsSync(join(ROOT, path)), path);
    const ownExtensions = pkg.pi.extensions.filter((path) => path.startsWith("./extensions/"));
    assert.deepEqual(ownExtensions, [
      "./extensions/links.ts",
      "./extensions/subagents.ts",
      "./extensions/builder-runs.ts",
      "./extensions/context-cap.ts",
      "./extensions/lsp.ts",
      "./extensions/file-changes.ts",
      "./extensions/bash-output.ts",
      "./extensions/tool-activity.ts",
    ]);
    assert.equal(pkg.pi.extensions[0], "./extensions/links.ts");
    assert.ok(!("@juicesharp/rpiv-ask-user-question" in pkg.dependencies), "@outputty/piqa replaces it");
    assert.ok("@outputty/piqa" in pkg.dependencies);
    assert.ok(!("context-mode" in pkg.dependencies), "codemode keeps large output out of the context");
    const entries = [
      ...pkg.pi.extensions.filter((path) => !path.startsWith("./extensions/")),
      ...pkg.pi.skills.filter((path) => !path.startsWith("./skills/")),
    ];
    const dependencies = Object.keys(pkg.dependencies);
    for (const entry of entries) {
      const hoisted = /^\.\.\/\.\.\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(entry);
      const nested = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(entry);
      const [, name, rest] = hoisted ?? nested ?? [];
      assert.ok(dependencies.includes(name), entry);
      assert.ok(entries.includes(hoisted ? `node_modules/${name}/${rest}` : `../../${name}/${rest}`), entry);
    }
    for (const name of dependencies)
      assert.ok(
        pkg.pi.extensions.some((entry) => entry.startsWith(`../../${name}/`)),
        name,
      );
  });

  test("every skill's frontmatter names its folder, describes it, and uses only Agent Skills spec fields", () => {
    const ALLOWED = new Set([
      "name",
      "description",
      "license",
      "compatibility",
      "metadata",
      "allowed-tools",
      "disable-model-invocation",
    ]);
    assert.equal(skillNames.length, 12);
    for (const name of skillNames) {
      const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
      const frontmatter = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
      assert.match(frontmatter, new RegExp("^name: " + name + "$", "m"), name);
      assert.match(frontmatter, /^description: .{20,1024}$/m, name);
      for (const line of frontmatter.split("\n")) {
        const key = /^([a-z0-9-]+):/.exec(line)?.[1];
        if (key) assert.ok(ALLOWED.has(key), `${name}: non-standard frontmatter key "${key}"`);
      }
    }
  });

  test("system/rules.md holds the rules, the TypeScript rules are a skill, and init links the rules as ~/.pi/agent/AGENTS.md", () => {
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.match(rules, /^# Outputty rules/);
    assert.doesNotMatch(rules, /TypeScript$/m);
    assert.match(readFileSync(join(SKILLS, "typescript/SKILL.md"), "utf8"), /\*\*Type traps\.\*\*/);
    assert.doesNotMatch(rules, /^---$/m);
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /ln -s <root>\/system\/rules\.md ~\/\.pi\/agent\/AGENTS\.md/);
  });

  test("the rules carry the working habits: goal first, settle by running, prove it works, encode repeated corrections", () => {
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    for (const habit of ["Goal first", "Settle by running", "Prove it works", "Encode repeated corrections"])
      assert.match(rules, new RegExp("\\*\\*" + habit + "\\*\\*"), habit);
  });

  test("the rules keep tool usage concise without enforcing read/write/edit or contradicting piqa", () => {
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.doesNotMatch(rules, /never read files through `bash`/);
    assert.doesNotMatch(rules, /one `edit` call/);
    assert.match(rules, /`codemode`/);
    assert.doesNotMatch(rules, /End every question's options with `Other:/);
    assert.match(rules, /leave out an `Other` option/);
  });

  test("the tracker is a template init copies into each repo's .agents/skills, and build and ticket read the repo's copy", () => {
    assert.ok(!skillNames.includes("tracker"));
    assert.ok(existsSync(join(ROOT, "templates/skills/tracker/SKILL.md")));
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /`<root>\/templates\/skills\/tracker\/` → `\.agents\/skills\/tracker\/`/);
    for (const name of ["build", "ticket"])
      assert.match(
        readFileSync(join(SKILLS, name, "SKILL.md"), "utf8"),
        /\.agents\/skills\/tracker\/references\//,
        name,
      );
  });

  test("rules.json drops both user and repo Claude rules, and init links AGENTS.md and rules.json without duplicate typescript rule", () => {
    const config = JSON.parse(readFileSync(join(ROOT, "templates/rules.json"), "utf8"));
    assert.ok(!config.sources.some((source) => source.kind === "claude"));
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /ln -s <root>\/templates\/rules\.json ~\/\.pi\/agent\/rules\.json/);
    assert.doesNotMatch(init, /rules\/typescript\.md/);
  });
});

test("subagent model strings give thinking as provider/id:effort, the suffix pi-subagents parses", () => {
  // The plan names no subagent model since its draft review went: a check that ran is the review.
  for (const name of ["build"]) {
    const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    assert.doesNotMatch(text, /(claude-bridge|antigravity-acp)\/[a-z0-9.-]+@(low|medium|high)/, name);
    assert.match(text, /antigravity-acp\/gemini-[a-z0-9.-]+:(low|medium|high)/, name);
  }
});

describe("the ticket and review agents ship as pi-subagents agent files", () => {
  const AGENTS = join(ROOT, "agents");
  const frontmatterOf = (name) =>
    /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(AGENTS, name + ".md"), "utf8"))?.[1] ?? "";
  const field = (name, key) => new RegExp("^" + key + ": (.*)$", "m").exec(frontmatterOf(name))?.[1];

  test("package.json publishes agents/ and declares it as pi.subagents.agents", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.ok(pkg.files.includes("agents"));
    assert.deepEqual(pkg.pi.subagents.agents, ["./agents"]);
    assert.ok(!("pi-better-subagents" in pkg.dependencies));
    assert.ok("pi-subagents" in pkg.dependencies && "pi-intercom" in pkg.dependencies);
  });

  test("each agent names its file, skips global interactive rules, and gets its own skills and TypeScript", () => {
    assert.deepEqual(readdirSync(AGENTS).sort(), ["builder.md", "planner.md", "review.md"]);
    for (const [name, skill] of [
      ["builder", "ticket"],
      ["planner", "plan"],
    ]) {
      assert.equal(field(name, "name"), name);
      assert.equal(field(name, "inheritGlobalContext"), "false", name);
      const skills = field(name, "skills").split(", ");
      assert.ok(skills.includes(skill) && skills.includes("typescript"), name);
      // The review agent's review skill is the repo's own, in .pi/skills/review/, written by create-review-skill.
      for (const skill of skills.filter((each) => each !== "review")) assert.ok(skillNames.includes(skill), skill);
    }
    assert.equal(field("review", "inheritGlobalContext"), "false", "review");
  });

  test("the builder starts only review and oracle, and the review coordinator fans out only to read-only review skill workers", () => {
    assert.equal(field("builder", "allowNestedSubagents"), "true");
    assert.equal(field("builder", "allowedAgents"), "review, oracle");
    assert.equal(field("review", "allowNestedSubagents"), "true");
    assert.equal(field("review", "allowedAgents"), "review");
    // A builder reports through its verdict line alone: 65 milestone lines in 131 runs showed nothing the todo list lacked.
    // A builder gets advice only through a ruling on a review it cannot address: neon builders asked Fable on every plan.
    // A builder that started its gate with bg_run ended its turn to wait, which ends a subagent run: 20 runs ended with no PR.
    assert.equal(
      field("builder", "excludeTools"),
      "ask, intercom, ask_advisor, bg_run, bg_run_pi_attested, bg_status, bg_logs, bg_kill",
    );
    // pi-subagents stops a run at 30 minutes unless its agent says otherwise; four neon builders died there mid-review.
    assert.equal(field("builder", "timeoutMs"), "5400000");
    assert.equal(field("builder", "model"), "antigravity-acp/gemini-4-hydrogen");
    assert.equal(field("review", "model"), "antigravity-acp/gemini-4-neon");
    // Blocker rulings run on Neon high with no Claude fallback.
    const buildSkill = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    assert.match(buildSkill, /antigravity-acp\/gemini-4-neon:high/);
    assert.doesNotMatch(buildSkill, /claude-bridge|gemini-4-carbon/);
    // A builder ran format and lint in checks.mjs, again in the push hook and again in its own gate: the push hook
    // and the merge gate now run them once each.
    const ticket = readFileSync(join(SKILLS, "ticket/SKILL.md"), "utf8");
    assert.match(ticket, /the repo's pre-push hook checks format and lint on the files the push sends/);
    assert.match(ticket, /Run no knip and no full `pnpm check`: knip is a task of its own/);
    assert.doesNotMatch(ticket, /checks\.mjs|gate\.mjs/);
    assert.equal(field("review", "thinking"), "medium");
    assert.equal(field("builder", "thinking"), "medium");
    // Hydrogen gets only the tools a builder calls, including codemode to batch reads/checks cleanly.
    assert.equal(
      field("builder", "tools"),
      "read, bash, edit, write, lsp, codemode, subagent, bg_wait, contact_supervisor",
    );
    assert.equal(field("review", "tools"), "read, bash, lsp, codemode, subagent, bg_wait");
    // Only the builder reports to the build session; review stays strictly read-only in the worktree.
    assert.equal(
      field("review", "excludeTools"),
      "contact_supervisor, intercom, ask, ask_advisor, edit, write, bg_run, bg_run_pi_attested, bg_status, bg_logs, bg_kill",
    );
  });

  test("a ticket sent back is planned headless first, and only a run that needs the user becomes a plan tab forked from it", () => {
    // The planner asks the user nothing and starts only the plan skill's own scouts and oracle.
    assert.equal(field("planner", "model"), "antigravity-acp/gemini-4-neon");
    assert.equal(field("planner", "excludeTools"), "ask, contact_supervisor, intercom");
    assert.equal(field("planner", "allowedAgents"), "scout, oracle");
    const plan = readFileSync(join(ROOT, "skills/plan/SKILL.md"), "utf8");
    assert.match(plan, /## Auto mode/);
    assert.match(plan, /end with one line, `NEEDS USER #<n>: <each question in one clause>`/);
    assert.match(plan, /end with one line, `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`/);
    assert.match(plan, /When the first message says `resume`, the session is a fork of an auto run/);
    const build = readFileSync(join(ROOT, "skills/build/SKILL.md"), "utf8");
    assert.match(build, /subagent\(\{ agent: "planner", task: "ticket <n>, auto, Why: <why>, What: <what>"/);
    assert.match(build, /session\.mjs plan --ticket <n> --base <feature branch> --fork <the run's Session file>/);
    assert.match(build, /Open no plan session yourself for automatic re-planning unless it ends `NEEDS USER`/);
    assert.match(
      build,
      /\*\*Dedicated planning session \(separate context\)\*\*.*immediately\*\* launch a Herdr planning session with `node \.\.\/herdr\/scripts\/session\.mjs plan --slug <slug> --base <feature branch>/,
    );
    assert.match(build, /Never read `skills\/plan\/SKILL\.md` inline/);
    assert.match(
      build,
      /\*\*Ambiguous manual re-planning\*\*.*call `ask` first to choose between \*\*Auto planning\*\*.*and \*\*New plan session\*\*/,
    );
    assert.match(
      build,
      /When a follow-up or sweep has undecided design questions, do not file a `needs-planning` stub/,
    );
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.match(rules, /\*\*Separate session contexts\*\*.*herdr.*session\.mjs/);
    const herdr = readFileSync(join(ROOT, "skills/herdr/SKILL.md"), "utf8");
    assert.match(herdr, /"start a planning session"/);
    assert.match(herdr, /do not investigate first/);
    // A resumed run lost its #<n> label and kept its first model, so the user could not tell builders apart.
    assert.match(build, /Never `resume` a builder: a resumed run loses its label and keeps the model it first ran on/);
    assert.doesNotMatch(build, /action: "resume"/);
    assert.doesNotMatch(build, /delete its todo with the reason and start no builder/);
    // Re-planned tickets waited 60-109 min where a ruling fixed in the build took 3-40: auto re-aligns in four steps,
    // and exits immediately on unplanned stubs with unresolved Assumptions or missing Done when checks.
    assert.match(
      plan,
      /if it already has unresolved \*\*Assumptions\*\* or lacks real runnable \*\*Done when\*\* checks.*stop immediately/,
    );
    assert.match(plan, /Never file a `needs-planning` ticket from `Auto mode`/);
    assert.match(
      plan,
      /re-align the ticket without the user: run steps 2, 6, 7 and 8 only, `ask` nothing, and start no subagent/,
    );
    assert.match(plan, /update the ticket in place with `gh issue edit` in place of filing a new one/);
    // A principles HALT is ruled by an oracle the builder starts and fixed in the build; REACHES goes back to planning,
    // and only ASK USER reaches the coordinator, which surfaces only questions the user must answer.
    const blocked = readFileSync(join(SKILLS, "ticket/references/blocked.md"), "utf8");
    assert.match(blocked, /get a ruling before you change code and keep building: start `subagent\(\{ agent: "oracle"/);
    assert.match(blocked, /answer REACHES <tickets> when the fix changes merged code or another open ticket/);
    assert.match(
      blocked,
      /On `ASK USER`, a ruling only the user can make, ask the coordinator with `contact_supervisor/,
    );
    assert.match(build, /asks you only an oracle's `ASK USER`/);
  });
});

describe("the skills name pi's tools, not another harness's", () => {
  const OTHER_HARNESS =
    /AskUserQuestion|ask_question|send_message|manage_subagents|flash_lite|~\/\.claude|~\/\.gemini|CLAUDE_PLUGIN_ROOT|Question session|ANSWER <k>|ask_advisor|review\.mjs/;

  for (const name of skillNames)
    test(name + " names no Claude Code or Antigravity tool", () => {
      const files = [join(SKILLS, name, "SKILL.md")];
      const references = join(SKILLS, name, "references");
      if (existsSync(references))
        files.push(
          ...readdirSync(references)
            .filter((file) => file.endsWith(".md"))
            .map((file) => join(references, file)),
        );
      for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), OTHER_HARNESS, file);
    });

  test("a build runs without goal mode: no skill or session script names it, and the package does not load pi-goal", () => {
    const GOAL_MODE = /goal_wait|goal_complete|\/goal\b|--goal|pi-goal/;
    const texts = [
      ...skillNames.map((name) => join(SKILLS, name, "SKILL.md")),
      join(ROOT, "templates/skills/tracker/SKILL.md"),
      join(ROOT, "templates/skills/tracker/references/lib/order.mjs"),
      join(SKILLS, "herdr/scripts/session.mjs"),
      join(SKILLS, "herdr/scripts/lib/plan-session.mjs"),
      join(ROOT, "package.json"),
    ];
    for (const file of texts) assert.doesNotMatch(readFileSync(file, "utf8"), GOAL_MODE, file);
    // A builder's completion message wakes the coordinator, so the build ends its turn while builders run.
    assert.match(
      readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"),
      /end the turn with one line naming the running children/,
    );
  });

  test("the plan skill asks in the shape of piqa's questions skill, which the package loads from piqa", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.ok(pkg.pi.skills.includes("node_modules/@outputty/piqa/skills"));
    assert.ok(!existsSync(join(SKILLS, "plan/references/question.md")));
    assert.match(readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8"), /the `questions` skill from `@outputty\/piqa`/);
  });

  test("every question to the user goes through piqa's ask, never a reply's text", () => {
    assert.match(readFileSync(join(ROOT, "system/rules.md"), "utf8"), /Put every question to the user with `ask`/);
    assert.match(readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"), /On `ASK USER`, ask the user with `ask`/);
    for (const name of skillNames)
      assert.doesNotMatch(
        readFileSync(join(SKILLS, name, "SKILL.md"), "utf8"),
        /in your reply as plain text|in its own pane/,
        name,
      );
  });

  test("the lsp extension guides TypeScript lookups and the skills' navigation steps name it", () => {
    const lsp = readFileSync(join(ROOT, "extensions/lsp.ts"), "utf8");
    assert.match(lsp, /Use lsp, not rg or grep/);
    const read = (path) => readFileSync(join(SKILLS, path), "utf8");
    assert.match(
      read("ticket/SKILL.md"),
      /Before you change what a function takes, returns or does, list its callers through the language server/,
    );
    assert.match(
      read("plan/SKILL.md"),
      /found through the language server \(`lsp refs`, `callers` and `callees` for TypeScript\)/,
    );
  });

  test("planning asks nothing a principle settles, and shows each question on the user's own program", () => {
    const plan = readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8");
    assert.match(
      plan,
      /When `principles\.md` settles a choice, decide it yourself, record it under \*\*Settled by principle\*\*/,
    );
    assert.match(plan, /A type test, a test file or an internal call is never a question's example/);
  });

  test("the plan proves its draft on Base by running every Done when check, and no reviewer reads the draft", () => {
    const plan = readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8");
    assert.match(plan, /point `tmp\/base-check` at `origin\/<base>`/);
    assert.match(
      plan,
      /run every \*\*Done when\*\* check there\. Each must fail, or print today's output, as the ticket says/,
    );
    assert.match(plan, /No reviewer reads the draft: a check that ran is its review/);
    assert.doesNotMatch(plan, /agent: "oracle"|agent: "scout"/);
    // A fork a run can settle is a spike, and the user gets only what no run settles.
    assert.match(plan, /Ask only what no run can settle, a product or preference call/);
    assert.match(
      plan,
      /When the change touches one or two files, the approach is obvious and nothing is left to decide, skip steps 3 to 5/,
    );
  });

  test("planning keeps going: it files without a draft approval and ends a turn only while it awaits something", () => {
    const plan = readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8");
    assert.match(plan, /without asking the user to approve the draft \(their answers are the approval\)/);
    assert.doesNotMatch(plan, /after the user approves the draft/);
    assert.match(plan, /Never end a turn with only a status while a step can run/);
  });

  test("a ticket carries only the meat: a goal, the user's program, Done when checks, Decisions and the files", () => {
    const template = readFileSync(join(ROOT, "templates/ISSUE_TEMPLATE/task.md"), "utf8");
    for (const heading of [
      "## Problem",
      "## Assumptions",
      "## Solution",
      "### Done when",
      "### Decisions",
      "## Attempted",
      "## Next",
    ])
      assert.ok(template.includes(heading), heading);
    for (const heading of [
      "### Touches",
      "### Conflicts",
      "### Edge cases",
      "### How to validate",
      "### Implementation criteria",
    ])
      assert.ok(!template.includes(heading), heading);
    assert.match(template, /This list is the builder's whole bar/);
    assert.match(template, /Drafted against: the Base commit the plan ran its checks on/);
    const plan = readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8");
    assert.match(
      plan,
      /Leave out a narrative of today, a repo overview, `path:line` maps, quoted code and implementation steps/,
    );
    // A stale plan goes back before any builder starts.
    assert.match(readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"), /On `stale: true`, send the ticket back/);
  });

  test("each repo writes its own parallel review skills: create-review-skill asks the user first, ships hunks.mjs and fanout.js, and keeps the build's contract", () => {
    const create = readFileSync(join(SKILLS, "create-review-skill/SKILL.md"), "utf8");
    assert.ok(!skillNames.includes("review"));
    assert.ok(existsSync(join(SKILLS, "create-review-skill/references/hunks.mjs")));
    assert.ok(existsSync(join(SKILLS, "create-review-skill/references/fanout.js")));
    assert.match(create, /## 1\. Ask the user first, before reading the code/);
    assert.match(create, /write `\.pi\/skills\/review\/SKILL\.md` with frontmatter `name: review`/);
    assert.match(create, /\.pi\/skills\/review-<axis>\/SKILL\.md/);
    assert.match(create, /workflow: "\.\/\.pi\/skills\/review\/scripts\/fanout\.js", async: false/);
    assert.match(create, /create \*\*no `\.pi\/agents\/` files\*\*/);
    assert.match(create, /\*\*Never\*\* set `disable-model-invocation: true` on specialist skills/);
    assert.match(create, /The task is `PR <pr>, ticket <n>\[, from <branch>\]\[, earlier <pr>,<pr>\]`/);
    assert.match(
      create,
      /the last line is `VERDICT: HALT` when a finding blocks the merge as the brief defines blocking, else `VERDICT: PASS`/,
    );
    assert.match(create, /You edit nothing in the repository worktree and ask the user nothing/);
    assert.match(
      readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"),
      /when `\.pi\/skills\/review\/SKILL\.md` is missing, start no builder/,
    );
    assert.match(
      readFileSync(join(ROOT, "agents/review.md"), "utf8"),
      /read the repo's `review` skill, `\.pi\/skills\/review\/SKILL\.md`, first/,
    );
  });

  test("a builder checks its own diff, then one review finds and the builder fixes, with no re-review", () => {
    const ticket = readFileSync(join(SKILLS, "ticket/SKILL.md"), "utf8");
    assert.match(ticket, /Self-check before the review/);
    assert.match(ticket, /are your whole bar: add no check, gate or scope above them/);
    // Builders ran the whole suite about 300 times in one build: each edit runs only the tests it reaches.
    assert.match(ticket, /After each edit, run only the tests it reaches: the test file you changed/);
    assert.match(ticket, /Run no typecheck, format, lint, whole suite or gate while editing/);
    // Code is typechecked, tested and reviewed before its merge, so the merge only merges.
    assert.match(ticket, /It merges and closes your ticket; it runs no checks/);
    assert.match(
      ticket,
      /the repo's typecheck once \(`pnpm typecheck`\) and the tests related to every file your branch changes/,
    );
    assert.match(ticket, /Hold for a failing test only when it is new at your head/);
    assert.match(ticket, /Leave the user docs \(`README.md`, `docs\/`\) as they are: no ticket covers them/);
    assert.doesNotMatch(ticket, /docs layer/);
    assert.doesNotMatch(readFileSync(join(ROOT, "agents/builder.md"), "utf8"), /documentation/);
    assert.match(readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8"), /no ticket covers the user docs/);
    // A ticket's first check runs its own program, not a count of code.
    assert.match(
      readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8"),
      /the first check runs the Solution's program as the user would/,
    );
    // A review per layer stays: 6 of the 9 HALTs in one build came from reviews of intermediate stack layers.
    assert.match(ticket, /\*\*Review once, with the repo's own `review` skill in `\.pi\/skills\/review\/`\.\*\*/);
    // A simple layer below the top skips its review: none of the 9 HALTs of one build fell on a simple layer.
    assert.match(ticket, /When your task rates the layer `complexity simple` and it is not the top layer/);
    assert.match(ticket, /\[, earlier <pr>,<pr>\]/);
    assert.match(
      readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"),
      /feature <branch>, complexity <rating>\[, layer <k> of <m>: <title>\]/,
    );
    // No step-by-step todo plan and no line per step.
    assert.doesNotMatch(ticket, /Your todo list is your plan|one per remaining step/);
    assert.doesNotMatch(ticket, /intercom|milestone/);
    assert.match(ticket, /no `VERDICT:` line \(such as a usage-limit reply\)/);
    assert.match(ticket, /fix every finding it reports, one commit per axis/);
    // The review coordinator only reads and fans out to read-only review-* specialists, so it carries no edit tools.
    assert.match(
      readFileSync(join(ROOT, "agents/review.md"), "utf8"),
      /^tools: read, bash, lsp, codemode, subagent, bg_wait$/m,
    );
    assert.match(readFileSync(join(ROOT, "agents/builder.md"), "utf8"), /use `codemode`/);
    assert.match(readFileSync(join(ROOT, "agents/review.md"), "utf8"), /use `codemode`/);
    assert.match(ticket, /Never run `vitest related` over all changed files mid-edit/);
    assert.match(ticket, /--reporter=dot/);
    assert.match(ticket, /never re-run `origin\/<base>\.\.\.HEAD` across the whole branch/);
    for (const [name, text] of [
      ["ticket", ticket],
      ["build", readFileSync(join(SKILLS, "build/SKILL.md"), "utf8")],
    ]) {
      assert.doesNotMatch(text, /re-review <|## Re-review|master review|VERDICT: FINDINGS/i, name);
    }
  });

  test("every session files a ticket with tickets.mjs file, so a settled one is ready without another plan session", () => {
    for (const path of [
      "skills/plan/SKILL.md",
      "skills/build/SKILL.md",
      "skills/ticket/references/blocked.md",
      "templates/skills/tracker/SKILL.md",
    ])
      assert.match(readFileSync(join(ROOT, path), "utf8"), /tickets\.mjs file/, path);
    assert.doesNotMatch(
      readFileSync(join(ROOT, "templates/skills/tracker/SKILL.md"), "utf8"),
      /- Create: `gh issue create/,
    );
  });

  test("build, ticket and review run without a todo list: GitHub shows each ticket's state", () => {
    const read = (name) => readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    assert.match(read("build"), /Unwrap a ticket when it starts/);
    // One ticket is one builder and one PR: three tickets built as one stack took one session and three reviews in a row.
    assert.doesNotMatch(read("build") + read("ticket"), /batch/i);
    // Neon reaches pi's tools through the Antigravity bridge, which carries no `todo`: the coordinator made 0 todo calls.
    assert.doesNotMatch(read("build"), /todo|activeForm/);
    assert.match(read("build"), /A ticket still to start is open and unassigned/);
    assert.match(read("ticket"), /You alone report to the coordinator/);
    // A run's status row names its ticket.
    assert.match(read("build"), /label: "<run>"/);
    assert.match(read("build"), /never one workflow for several/);
    assert.match(read("ticket"), /label: "<run> review", async: true \}\)/);
    // A foreground review child loads no extension tools, so 47 of 74 first launches failed on todo or lsp.
    assert.doesNotMatch(readFileSync(join(ROOT, "agents/review.md"), "utf8"), /\btodo\b/);
    assert.match(
      readFileSync(join(SKILLS, "ticket/SKILL.md"), "utf8"),
      /layer\.mjs merge <top PR> --stack --into <feature>/,
    );
    // The builder typechecks and tests before the review, the push hook formats and lints; the review runs none of them.
    assert.match(read("ticket"), /Run no typecheck, format, lint, whole suite or gate while editing/);
    assert.doesNotMatch(readFileSync(join(SKILLS, "ticket/references/build-layer.md"), "utf8"), /typecheck/);
    // A review HALT gets the ruling before any code changes; L1 of #2260 fixed it alone and returned PASS.
    assert.match(read("ticket"), /`VERDICT: HALT`: change no code before a ruling\. Your next call starts an oracle/);
    assert.match(read("build"), /antigravity-acp\/gemini-4-hydrogen/);
    assert.match(read("build"), /antigravity-acp\/gemini-4-hydrogen:medium/);
    assert.match(read("build"), /antigravity-acp\/gemini-4-neon:medium/);
    assert.match(read("build"), /antigravity-acp\/gemini-4-neon:high/);
    // 9 todo calls in 131 builder runs: the line was never followed.
    assert.doesNotMatch(read("ticket"), /todo/);
    // The ticket is claimed once, by the coordinator (via unwrap.mjs); 29 of 131 builders claimed it.
    assert.match(read("build"), /unwrap\.mjs <n> --base/);
    assert.match(read("build"), /tickets\.mjs claim <n>/);
    assert.match(read("ticket"), /contact_supervisor\(\{ reason: "need_decision"/);
    assert.match(read("ticket"), /subagent\(\{ agent: "review"/);
  });

  test("a ticket of one layer names no layer: its runs, lines, verdict, worktree and commits say #<n> alone", () => {
    const read = (path) => readFileSync(join(SKILLS, path), "utf8");
    const named = /`<run>` is `#<n>` without it and `#<n> L<k> of <m>` with it/;
    assert.match(read("ticket/SKILL.md"), named);
    assert.match(
      read("build/SKILL.md"),
      /`#<n>` for a ticket of one layer, and `#<n> L<k> of <m>` only for layer `k` of a stack/,
    );
    assert.match(read("build/SKILL.md"), /\.worktrees\/ticket-<n>` from `origin\/<start>`/);
    assert.match(read("ticket/references/build-layer.md"), /`<type>\(<scope>\): <title> \(#<n>\)`/);
    // Every line a run shows or returns goes through <run>, so none writes a layer for a ticket of one layer.
    for (const path of ["build/SKILL.md", "ticket/SKILL.md", "ticket/references/report.md"])
      assert.doesNotMatch(read(path), /#<n> L<k> (PR|review)|label: "#<n> L<k>/, path);
  });

  test("every agent, skill, and script runs on Gemini with no Claude model calls", () => {
    const build = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    const ticket = readFileSync(join(SKILLS, "ticket/SKILL.md"), "utf8");
    const blocked = readFileSync(join(SKILLS, "ticket/references/blocked.md"), "utf8");
    assert.match(build, /\*\*Build session & orchestrator\*\*: `antigravity-acp\/gemini-4-hydrogen`/);
    assert.match(
      build,
      /`antigravity-acp\/gemini-4-hydrogen:medium`, for every layer, a `high` one included; pass no `model` to a builder/,
    );
    assert.match(
      build,
      /`antigravity-acp\/gemini-4-neon:medium`, which the builder starts; it coordinates parallel read-only `review` workers \(`antigravity-acp\/gemini-4-hydrogen:medium`\) loading the repo's `\.pi\/skills\/review-\*` specialist skills, validates their findings, and the builder fixes\./,
    );
    assert.match(readFileSync(join(ROOT, "agents/builder.md"), "utf8"), /^model: antigravity-acp\/gemini-4-hydrogen$/m);
    assert.match(readFileSync(join(ROOT, "agents/review.md"), "utf8"), /^model: antigravity-acp\/gemini-4-neon$/m);
    assert.match(readFileSync(join(ROOT, "agents/planner.md"), "utf8"), /^model: antigravity-acp\/gemini-4-neon$/m);
    assert.doesNotMatch(ticket, /claude-(opus|fable|sonnet|haiku)|gemini-4-carbon/);
    assert.match(blocked, /model: "antigravity-acp\/gemini-4-neon:high"/);
    assert.match(ticket, /runs again once with `model: "antigravity-acp\/gemini-4-neon:high"`\./);

    const walk = (dir) => {
      const files = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (full === join(SKILLS, "init")) continue;
          files.push(...walk(full));
        } else if (/\.(md|mjs|ts|js)$/.test(entry.name)) {
          files.push(full);
        }
      }
      return files;
    };
    const CLAUDE_CALL = /claude-bridge\/|claude-(opus|sonnet|haiku|fable)|execFileSync\(\s*["']claude["']/;
    for (const file of [...walk(join(ROOT, "agents")), ...walk(SKILLS)]) {
      assert.doesNotMatch(readFileSync(file, "utf8"), CLAUDE_CALL, file);
    }
  });

  test("the coordinator receives one verdict line per builder and never reads a builder's full output", () => {
    const build = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    const report = readFileSync(join(SKILLS, "ticket/references/report.md"), "utf8");
    // The report lives on the PR; the coordinator re-reads only what it is given, on every later turn.
    assert.match(report, /gh pr comment <pr> --body-file tmp\/report\.md/);
    assert.match(report, /Return exactly one line and nothing else: `VERDICT: MERGED <run> PR <pr> - /);
    // PASS PRs waited on the coordinator to merge them: a builder started with `merge` merges its own PR through the gate.
    const ticketSkill = readFileSync(join(SKILLS, "ticket/SKILL.md"), "utf8");
    assert.match(ticketSkill, /\*\*Merge once the review passed.*`node \.\.\/build\/scripts\/layer\.mjs merge <pr>`/);
    const coordinator = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    // The coordinator never merges: each builder merges its own PR.
    assert.match(coordinator, /you never merge a PR: each builder merges its own, into the feature branch only/);
    assert.doesNotMatch(coordinator, /layer\.mjs merge/);
    assert.match(coordinator, /On `MERGED` the builder merged its PR and closed its ticket/);
    assert.match(build, /never read a builder's output with `subagent_result`;/);
    // The coordinator unblocks builders first; GitHub shows progress, and the user hears only questions that need them.
    assert.match(build, /GitHub shows the progress: a claimed ticket is assigned, a merged one is closed with its PR/);
    assert.match(build, /write text to the user only to answer a question they asked or to ask one that needs them/);
    assert.match(build, /Answer a builder's `contact_supervisor` question before any other step/);
    assert.match(
      readFileSync(join(ROOT, "system/rules.md"), "utf8"),
      /a build coordinator, which writes only to answer or ask a question, or a subagent whose skill fixes its last line - with `## Recap`/,
    );
  });
});
