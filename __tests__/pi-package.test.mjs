import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
      "./extensions/builder-runs.ts",
      "./extensions/context-cap.ts",
      "./extensions/lsp.ts",
      "./extensions/file-changes.ts",
      "./extensions/bash-output.ts",
      "./extensions/tool-activity.ts",
      "./extensions/todo.ts",
    ]);
    assert.equal(pkg.pi.extensions[0], "./extensions/links.ts");
    assert.ok(!("@juicesharp/rpiv-ask-user-question" in pkg.dependencies), "@outputty/piqa replaces it");
    assert.ok(!("@juicesharp/rpiv-todo" in pkg.dependencies), "in-repo extensions/todo.ts replaces it");
    assert.ok("@outputty/piqa" in pkg.dependencies);
    assert.ok("@tintinweb/pi-subagents" in pkg.dependencies);
    assert.ok(!("pi-subagents" in pkg.dependencies), "@tintinweb/pi-subagents replaces it");
    assert.ok(!("pi-intercom" in pkg.dependencies), "intercom is removed");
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
    for (const name of dependencies) {
      const depPkgPath = join(ROOT, "node_modules", name, "package.json");
      const depPkg = existsSync(depPkgPath) ? JSON.parse(readFileSync(depPkgPath, "utf8")) : {};
      if (!depPkg.pi) continue;
      assert.ok(
        pkg.pi.extensions.some((entry) => entry.startsWith(`../../${name}/`)),
        name,
      );
    }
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
    assert.equal(skillNames.length, 9);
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

  test("the rules keep prompt noise low without duplicating extension-enforced tool guidelines, reply ceremony, or system/code.md", () => {
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.doesNotMatch(rules, /never read files through `bash`/);
    assert.doesNotMatch(rules, /one `edit` call/);
    assert.doesNotMatch(rules, /^## Tools$/m);
    assert.doesNotMatch(rules, /^## Code$/m);
    assert.doesNotMatch(rules, /^## Recap$/m);
    assert.doesNotMatch(rules, /End every question's options with `Other:/);
    assert.match(rules, /leave out an `Other` option/);
    assert.match(rules, /system\/code\.md/);
  });

  test("the tracker is a template init copies into each repo's .agents/skills, and build reads the repo's copy", () => {
    assert.ok(!skillNames.includes("tracker"));
    assert.ok(!skillNames.includes("ticket"));
    assert.ok(!skillNames.includes("audit"));
    assert.ok(!skillNames.includes("create-review-skill"));
    assert.ok(existsSync(join(ROOT, "templates/skills/tracker/SKILL.md")));
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /`<root>\/templates\/skills\/tracker\/` → `\.agents\/skills\/tracker\/`/);
    assert.match(readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"), /\.agents\/skills\/tracker\/references\//);
  });

  test("rules.json drops both user and repo Claude rules, and init links AGENTS.md and rules.json without duplicate typescript rule", () => {
    const config = JSON.parse(readFileSync(join(ROOT, "templates/rules.json"), "utf8"));
    assert.ok(!config.sources.some((source) => source.kind === "claude"));
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /ln -s <root>\/templates\/rules\.json ~\/\.pi\/agent\/rules\.json/);
    assert.doesNotMatch(init, /rules\/typescript\.md/);
  });
});

test("subagent model strings use Gemini antigravity-acp models without @effort syntax", () => {
  for (const name of ["build"]) {
    const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    assert.doesNotMatch(text, /(claude-bridge|antigravity-acp)\/[a-z0-9.-]+@(low|medium|high)/, name);
    assert.match(text, /antigravity-acp\/gemini-[a-z0-9.-]+:(low|medium|high)/, name);
  }
});

describe("the reviewer, oracle, and scout agents ship as @tintinweb/pi-subagents agent files", () => {
  const AGENTS = join(ROOT, "agents");
  const frontmatterOf = (name) =>
    /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(AGENTS, name + ".md"), "utf8"))?.[1] ?? "";
  const field = (name, key) => new RegExp("^" + key + ": (.*)$", "m").exec(frontmatterOf(name))?.[1];

  test("package.json publishes agents/ and declares it as pi.subagents.agents for @tintinweb/pi-subagents", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.ok(pkg.files.includes("agents"));
    assert.deepEqual(pkg.pi.subagents.agents, ["./agents"]);
    assert.ok("@tintinweb/pi-subagents" in pkg.dependencies);
    assert.ok(!("pi-subagents" in pkg.dependencies));
    assert.ok(!("pi-intercom" in pkg.dependencies));
    assert.ok(!("pi-better-subagents" in pkg.dependencies));
  });

  test("each agent names its file, runs in the background with flat depth, and declares only built-in tools", () => {
    const BUILTIN_TOOLS = new Set(["read", "grep", "find", "ls", "bash", "edit", "write"]);
    assert.deepEqual(readdirSync(AGENTS).sort(), ["oracle.md", "reviewer.md", "scout.md"]);
    for (const name of ["oracle", "reviewer", "scout"]) {
      assert.equal(field(name, "name"), name);
      assert.equal(field(name, "run_in_background"), "true", name);
      assert.equal(field(name, "prompt_mode"), "append", name);
      assert.equal(field(name, "allowed_subagents"), "none", name);
      const tools = field(name, "tools").split(", ");
      for (const tool of tools) assert.ok(BUILTIN_TOOLS.has(tool), `${name}: non-builtin tool "${tool}"`);
      const denied = field(name, "disallowed_tools").split(", ");
      assert.ok(denied.includes("ask") && denied.includes("compact_session"), name);
      assert.ok(!denied.includes("respond"), `${name}: must allow live respond`);
      assert.ok(denied.includes("todo"), `${name}: should disallow todo`);
      // Old pi-subagents frontmatter keys must not reappear.
      assert.equal(field(name, "inheritGlobalContext"), undefined, name);
      assert.equal(field(name, "allowNestedSubagents"), undefined, name);
      assert.equal(field(name, "excludeTools"), undefined, name);
    }
  });

  test("reviewer and scout are read-only on Hydrogen medium (with todo disallowed), and oracle is unified Neon high for rulings and auto re-planning", () => {
    for (const name of ["reviewer", "scout"]) {
      assert.equal(field(name, "model"), "antigravity-acp/gemini-4-hydrogen", name);
      assert.equal(field(name, "thinking"), "medium", name);
      assert.equal(field(name, "tools"), "read, grep, find, ls, bash", name);
      const denied = field(name, "disallowed_tools").split(", ");
      assert.ok(denied.includes("edit") && denied.includes("write"), name);
      assert.ok(denied.includes("todo"), `${name}: must disallow todo`);
    }
    const reviewerBody = readFileSync(join(AGENTS, "reviewer.md"), "utf8");
    assert.match(reviewerBody, /Do not create `todo` items/);
    assert.match(reviewerBody, /Edit nothing in the worktree/);

    assert.equal(field("oracle", "model"), "antigravity-acp/gemini-4-neon");
    assert.equal(field("oracle", "thinking"), "high");
    assert.equal(field("oracle", "persist_session"), "true");
    assert.equal(field("oracle", "tools"), "read, grep, find, ls, bash, edit, write");
    const oracleBody = readFileSync(join(AGENTS, "oracle.md"), "utf8");
    assert.match(oracleBody, /Mode 1: Last-resort blocker or conflict ruling/);
    assert.match(oracleBody, /Mode 2: Auto re-planning/);
    assert.match(oracleBody, /Read the `plan` skill \(from `<available_skills>`\) first/);
    const buildSkill = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    assert.match(buildSkill, /antigravity-acp\/gemini-4-neon:high/);
    assert.doesNotMatch(buildSkill, /claude-bridge|gemini-4-carbon/);
    assert.match(buildSkill, /the repo's pre-push hook checks format and lint on the files the push sends/);
    assert.match(buildSkill, /Run no knip and no full `pnpm check`: knip is a task of its own/);
    assert.doesNotMatch(buildSkill, /checks\.mjs|gate\.mjs/);
  });

  test("real pi loads @outputty/pi and @tintinweb/pi-subagents with zero agent-parse warnings and no intercom", () => {
    const dir = mkdtempSync(join(tmpdir(), "outputty-pi-smoke-"));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ packages: [ROOT] }));
    writeFileSync(
      join(dir, "subagents.json"),
      JSON.stringify({
        backgroundByDefault: true,
        defaultJoinMode: "smart",
        workflowsEnabled: false,
        schedulingEnabled: false,
        maxSubagentDepth: 1,
        toolDescriptionMode: "compact",
        fallbackSubagent: "none",
      }),
    );
    const result = spawnSync("pi", ["--mode", "rpc", "--no-session"], {
      input: JSON.stringify({ type: "get_commands" }) + "\n",
      encoding: "utf8",
      env: { ...process.env, PI_CODING_AGENT_DIR: dir },
      timeout: 20_000,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stderr, /\[pi-subagents\]|Skipping agent file|error/i, result.stderr);
    const response = result.stdout
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line))
      .find((entry) => entry.type === "response" && entry.command === "get_commands");
    assert.ok(response?.success, "get_commands succeeded in real pi");
    const commands = response.data.commands.map((command) => command.name);
    assert.ok(commands.includes("agents"), "@tintinweb/pi-subagents registers /agents");
    assert.ok(commands.includes("questions"), "@outputty/piqa registers /questions");
    assert.ok(commands.includes("todos"), "in-repo extensions/todo.ts registers /todos");
    assert.ok(!commands.includes("intercom"), "pi-intercom is not loaded");
  });

  test("a ticket sent back is planned headless first via unified oracle, and only NEEDS USER becomes a plan tab", () => {
    const plan = readFileSync(join(ROOT, "skills/plan/SKILL.md"), "utf8");
    assert.match(plan, /## Auto mode/);
    assert.match(plan, /end with one line, `NEEDS USER #<n>: <each question in one clause>`/);
    assert.match(plan, /end with one line, `PLANNED #<n> - <ticket url>, blocked by <tickets or none>`/);
    assert.match(plan, /When the first message says `resume`, the session is a fork of an auto run/);
    const build = readFileSync(join(ROOT, "skills/build/SKILL.md"), "utf8");
    assert.match(
      build,
      /Agent\(\{ subagent_type: "oracle", name: "plan-<n>", description: "Auto re-plan #<n>", prompt: "ticket <n>, auto, Why: <why>, What: <what>" \}\)/,
    );
    assert.match(build, /session\.mjs plan --ticket <n> --base <feature branch>/);
    assert.match(build, /Open no plan tab unless it ends `NEEDS USER`/);
    assert.match(
      build,
      /\*\*Dedicated planning session \(separate context\)\*\*.*immediately\*\* launch `node \.\.\/herdr\/scripts\/session\.mjs plan --slug <slug> --base <feature branch>/,
    );
    assert.match(build, /Never read `skills\/plan\/SKILL\.md` inline/);
    assert.match(
      build,
      /\*\*Ambiguous manual re-planning\*\*.*call `ask` first to choose between \*\*Auto planning\*\*.*and \*\*New plan session\*\*/,
    );
    assert.match(build, /When a follow-up has undecided design questions, do not file a `needs-planning` stub/);
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.match(rules, /\*\*Separate session contexts\*\*.*herdr.*session\.mjs/);
    const herdr = readFileSync(join(ROOT, "skills/herdr/SKILL.md"), "utf8");
    assert.match(herdr, /"start a planning session"/);
    assert.match(herdr, /do not investigate first/);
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
    // Clear local principles/HALT findings are fixed directly; oracle is reserved as a rare last resort (at most 1 call per ticket).
    const blocked = readFileSync(join(SKILLS, "build/references/blocked.md"), "utf8");
    assert.match(
      blocked,
      /Fix clear bugs and unambiguous local `principles\.md` violations directly without calling `oracle`/,
    );
    assert.match(
      blocked,
      /Escalate to `oracle` \*\*only as a rare last resort\*\*.*start `Agent\(\{ subagent_type: "oracle"/,
    );
    assert.match(blocked, /answer REACHES <tickets> when the fix changes merged code or another open ticket/);
    assert.match(blocked, /\*\*`ASK USER`\*\*: call `ask` directly/);
    assert.match(build, /On `ASK USER`, call `ask` directly/);
  });
});

describe("the skills name pi's tools, not another harness's or removed extensions'", () => {
  const OTHER_HARNESS =
    /AskUserQuestion|ask_question|send_message|manage_subagents|flash_lite|~\/\.claude|~\/\.gemini|CLAUDE_PLUGIN_ROOT|Question session|ANSWER <k>|ask_advisor|review\.mjs|contact_supervisor|subagent_supervisor|pi-intercom|bg_wait|fanout\.js|subagent\(\{/;

  for (const name of skillNames)
    test(name + " names no Claude Code, Antigravity, or removed pi-subagents/pi-intercom tool", () => {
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
    assert.match(
      readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"),
      /end the turn with one line naming what is awaited/,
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
    assert.match(readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"), /On `ASK USER`, call `ask` directly/);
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
      read("build/SKILL.md"),
      /Before changing what a function takes, returns, or does, list its callers via `lsp`/,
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

  test("each repo writes its own direct-fanout review playbook and specialist skills via init: asks first, ships hunks.mjs only, and keeps the build's contract", () => {
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.ok(!skillNames.includes("review"));
    assert.ok(!skillNames.includes("create-review-skill"));
    assert.ok(existsSync(join(SKILLS, "init/references/hunks.mjs")));
    assert.ok(!existsSync(join(SKILLS, "init/references/fanout.js")));
    assert.match(init, /### 4a\. Ask the user first, before reading the code/);
    assert.match(init, /\/skill:init review/);
    assert.match(init, /write `\.pi\/skills\/review\/SKILL\.md` with frontmatter `name: review`/);
    assert.match(init, /\.pi\/skills\/review-<axis>\/SKILL\.md/);
    assert.match(init, /Agent\(\{ subagent_type: "reviewer", name: "review-<axis>"/);
    assert.match(init, /create \*\*no `\.pi\/agents\/` files\*\*/);
    assert.match(init, /Never set `disable-model-invocation: true` on specialist skills/);
    assert.match(init, /The review input is `PR <pr>, ticket <n>\[, from <branch>\]\[, earlier <pr>,<pr>\]`/);
    assert.match(
      init,
      /`VERDICT: HALT` when a surviving finding blocks the merge as the brief defines blocking, else `VERDICT: PASS`/,
    );
    assert.match(
      init,
      /Specialist `reviewer` subagents edit nothing in the repository worktree, create no `todo` items/,
    );
    assert.match(init, /one single `kind: "fix"` todo listing everything out/);
    assert.match(init, /Folder audit mode/);
    assert.match(
      readFileSync(join(SKILLS, "build/SKILL.md"), "utf8"),
      /When `\.pi\/skills\/review\/SKILL\.md` is missing, start no build and ask the user to run `\/skill:init review`/,
    );
    assert.match(
      readFileSync(join(ROOT, "agents/reviewer.md"), "utf8"),
      /Read the specialist skill named in your prompt \(`\.pi\/skills\/review-<axis>\/SKILL\.md`\) first/,
    );
  });

  test("the unified build skill checks its own diff, fans out specialist reviewers directly, validates and fixes findings, with no re-review", () => {
    const build = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    assert.match(build, /Self-check before the review/);
    assert.match(build, /Done when is your whole bar/);
    assert.match(build, /after each edit, run only the tests it reaches/);
    assert.match(build, /Run no typecheck, format, lint, whole suite, or gate while editing/);
    assert.match(build, /it merges and closes the ticket without re-running checks/);
    assert.match(
      build,
      /the repo's typecheck once \(`pnpm typecheck`\) and the tests related to every file your branch changes/,
    );
    assert.match(build, /Hold for a failing test only when it is new at your head/);
    assert.match(build, /Leave user docs \(`README\.md`, `docs\/`\) as they are: no ticket covers them/);
    assert.doesNotMatch(build, /docs layer/);
    assert.match(readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8"), /no ticket covers the user docs/);
    assert.match(
      readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8"),
      /the first check runs the Solution's program as the user would/,
    );
    assert.match(
      build,
      /\*\*Review once, directly from this session using `\.pi\/skills\/review\/SKILL\.md` and `\.pi\/skills\/review-\*\/SKILL\.md`\.\*\*/,
    );
    assert.match(build, /When the layer is rated `complexity simple` and is not the top layer/);
    assert.match(build, /Agent\(\{ subagent_type: "reviewer", name: "review-<axis>"/);
    assert.match(build, /No `builder` or `review` coordinator subagents/);
    assert.match(build, /one single\*\* follow-up `kind: "fix"` todo/);
    assert.match(build, /never one todo per finding/);
    assert.doesNotMatch(build, /parentTodoId/);
    assert.match(build, /one commit per axis naming fixed findings/);
    assert.doesNotMatch(build, /Your todo list is your plan|one per remaining step/);
    assert.doesNotMatch(build, /intercom|milestone/);
    assert.match(build, /tmp\/ticket-<n>\.md/);
    assert.match(build, /Never run `vitest related` over all changed files mid-edit/);
    assert.match(build, /--reporter=dot/);
    assert.match(build, /never re-run `origin\/<base>\.\.\.HEAD` across the whole branch/);
    assert.match(readFileSync(join(ROOT, "agents/reviewer.md"), "utf8"), /codemode/);
    assert.match(readFileSync(join(ROOT, "agents/reviewer.md"), "utf8"), /never poll background tasks/);
    assert.doesNotMatch(build, /re-review <|## Re-review|master review|VERDICT: FINDINGS/i);
  });

  test("every session files a ticket with tickets.mjs file, so a settled one is ready without another plan session", () => {
    for (const path of [
      "skills/plan/SKILL.md",
      "skills/build/SKILL.md",
      "skills/build/references/blocked.md",
      "templates/skills/tracker/SKILL.md",
    ])
      assert.match(readFileSync(join(ROOT, path), "utf8"), /tickets\.mjs file/, path);
    assert.doesNotMatch(
      readFileSync(join(ROOT, "templates/skills/tracker/SKILL.md"), "utf8"),
      /- Create: `gh issue create/,
    );
  });

  test("build, plan, and research leverage hierarchical todo tracking and ticket-boundary compaction", () => {
    const read = (name) => readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    const build = read("build");

    assert.match(build, /compact_session/);
    assert.match(build, /never before a subsequent layer `--layer <k>` of the current ticket/);
    assert.match(build, /kind: "ticket"/);
    assert.match(build, /kind: "layer"/);
    assert.match(build, /kind: "plan"/);
    assert.match(build, /kind: "review"/);
    assert.match(build, /kind: "fix"/);
    assert.match(build, /kind: "ruling"/);
    assert.match(build, /A ticket still to start is open and unassigned/);
    assert.match(build, /unwrap\.mjs <n> --base/);
    assert.match(build, /tickets\.mjs claim <n>/);
    assert.match(build, /layer\.mjs merge <top PR> --stack --into <feature>/);
    assert.doesNotMatch(readFileSync(join(SKILLS, "build/references/build-layer.md"), "utf8"), /typecheck/);
    assert.match(read("plan"), /kind: "plan"/);
    assert.match(read("research"), /Agent\(\{ subagent_type: "scout"/);
    assert.match(read("research"), /kind: "research"/);
  });

  test("a ticket of one layer names no layer: its runs, lines, verdict, worktree and commits say #<n> alone", () => {
    const read = (path) => readFileSync(join(SKILLS, path), "utf8");
    assert.match(
      read("build/SKILL.md"),
      /`<run>` is `#<n>` for a single-layer ticket and `#<n> L<k> of <m>` only for layer `k` of a stack/,
    );
    assert.match(read("build/SKILL.md"), /\.worktrees\/ticket-<n>` from `origin\/<start>`/);
    assert.match(read("build/references/build-layer.md"), /`<type>\(<scope>\): <title> \(#<n>\)`/);
    for (const path of ["build/SKILL.md", "build/references/report.md"])
      assert.doesNotMatch(read(path), /#<n> L<k> (PR|review)|label: "#<n> L<k>/, path);
  });

  test("every agent, skill, and script runs on Gemini with no Claude model calls", () => {
    const build = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    assert.match(build, /\*\*Build session \(this session\)\*\*: `antigravity-acp\/gemini-4-neon`/);
    assert.match(
      build,
      /\*\*Specialist reviewers\*\*: `Agent\(\{ subagent_type: "reviewer", \.\.\. \}\)` on `antigravity-acp\/gemini-4-hydrogen:medium`/,
    );
    assert.match(
      build,
      /\*\*Oracle \(rare last-resort rulings & auto re-planning\)\*\*: `Agent\(\{ subagent_type: "oracle", \.\.\. \}\)` on `antigravity-acp\/gemini-4-neon:high`/,
    );
    assert.match(
      readFileSync(join(ROOT, "agents/reviewer.md"), "utf8"),
      /^model: antigravity-acp\/gemini-4-hydrogen$/m,
    );
    assert.match(readFileSync(join(ROOT, "agents/scout.md"), "utf8"), /^model: antigravity-acp\/gemini-4-hydrogen$/m);
    assert.match(readFileSync(join(ROOT, "agents/oracle.md"), "utf8"), /^model: antigravity-acp\/gemini-4-neon$/m);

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

  test("the build session posts the full report on the PR, merges directly, and keeps user output quiet", () => {
    const build = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    const report = readFileSync(join(SKILLS, "build/references/report.md"), "utf8");
    assert.match(report, /gh pr comment <pr> --body-file <worktree>\/tmp\/report\.md/);
    assert.match(report, /VERDICT: MERGED <run> PR <pr> - /);
    assert.match(build, /\*\*Merge once the review passed.*`node scripts\/layer\.mjs merge <pr>`/);
    assert.match(build, /GitHub shows progress: a claimed ticket is assigned, a merged one is closed with its PR/);
    assert.match(build, /Write to the user only to answer a question they asked or to ask one that needs them/);
  });

  test("system/code.md is the single shared coding bar referenced by build, reviewer, and init", () => {
    for (const name of skillNames) {
      const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
      assert.match(text, /^## 1\. .+\n\n\*\*.+\*\*/m, `${name} opens with numbered Karpathy section + bold anchor`);
    }
    const code = readFileSync(join(ROOT, "system/code.md"), "utf8");
    for (const phrase of [
      /^## 1\. Think before coding$/m,
      /^## 2\. Simplicity first & repurpose primitives$/m,
      /^## 3\. Surgical changes$/m,
      /^## 4\. Goal-driven craft$/m,
      /Don't invent new code - repurpose primitives/,
      /better to be consistently wrong than inconsistently correct/,
      /Justify every abstraction/,
      /when two patterns can achieve the same outcome, surface both to the user via `ask` as a blocker/,
      /Remove imports, variables, and functions that _your_ changes made unused/,
    ])
      assert.match(code, phrase, `system/code.md: ${phrase}`);

    const build = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    for (const phrase of [
      /^## 1\. Think before coding$/m,
      /^## 2\. Build scope & simplicity$/m,
      /^## 3\. Worktree & surgical bounds$/m,
      /^## 4\. Goal-driven build loop$/m,
      /\.\.\/\.\.\/system\/code\.md/,
      /<worktree>\/code\.md/,
      /Repurpose primitives & patterns/,
    ])
      assert.match(build, phrase, `build: ${phrase}`);

    const plan = readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8");
    for (const phrase of [
      /## 1\. Think before designing/,
      /## 3\. Simplicity first/,
      /## 4\. Goal-driven ticket/,
      /better to be consistently wrong than inconsistently correct/,
    ])
      assert.match(plan, phrase, `plan: ${phrase}`);
    assert.doesNotMatch(plan, /facts\.mjs|objection\.mjs/);

    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /system\/code\.md/);
    assert.match(init, /<repo>\/code\.md/);
    assert.match(init, /code\.md:<line>/);

    const reviewer = readFileSync(join(ROOT, "agents/reviewer.md"), "utf8");
    assert.match(reviewer, /system\/code\.md/);
    assert.match(reviewer, /<worktree>\/code\.md/);
    assert.match(reviewer, /code\.md:<line>/);

    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.match(rules, /\*\*Think before coding\*\*/);
  });
});
