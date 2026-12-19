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
      "./extensions/respond.ts",
      "./extensions/outputty/index.ts",
    ]);
    assert.equal(pkg.pi.extensions[0], "./extensions/links.ts");
    assert.ok(!("@juicesharp/rpiv-ask-user-question" in pkg.dependencies), "in-repo extensions/piqado replaces it");
    assert.ok(!("@juicesharp/rpiv-todo" in pkg.dependencies), "in-repo extensions/piqado + piqado daemon replace it");
    assert.ok(!("xstate" in pkg.dependencies), "xstate was only used by legacy extensions/todo");
    assert.ok(!("@outputty/piqa" in pkg.dependencies), "in-repo extensions/piqado replaces it");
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
    assert.equal(skillNames.length, 10);
    assert.ok(
      !existsSync(join(SKILLS, "questions", "SKILL.md")),
      "skills/questions/SKILL.md is served over MCP 2.0 SEP-2640 from piqado, not duplicated in @outputty/pi",
    );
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
    assert.deepEqual(readdirSync(AGENTS).sort(), ["oracle.md", "reviewer-neon.md", "reviewer.md", "scout.md"]);
    for (const name of ["oracle", "reviewer", "reviewer-neon", "scout"]) {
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
      assert.equal(field(name, "model"), "antigravity/gemini-4-hydrogen", name);
      assert.equal(field(name, "thinking"), "medium", name);
      assert.equal(field(name, "tools"), "read, grep, find, ls, bash", name);
      const denied = field(name, "disallowed_tools").split(", ");
      assert.ok(denied.includes("edit") && denied.includes("write"), name);
      assert.ok(denied.includes("todo"), `${name}: must disallow todo`);
    }
    const reviewerBody = readFileSync(join(AGENTS, "reviewer.md"), "utf8");
    assert.match(reviewerBody, /Do not create `todo` items/);
    assert.match(reviewerBody, /Edit nothing in the worktree/);

    assert.equal(field("reviewer-neon", "model"), "antigravity/gemini-4-neon");
    assert.equal(field("reviewer-neon", "thinking"), "high");
    assert.equal(field("reviewer-neon", "tools"), "read, grep, find, ls, bash");
    const neonDenied = field("reviewer-neon", "disallowed_tools").split(", ");
    assert.ok(neonDenied.includes("edit") && neonDenied.includes("write") && neonDenied.includes("todo"));

    assert.equal(field("oracle", "model"), "antigravity/gemini-4-neon");
    assert.equal(field("oracle", "thinking"), "high");
    assert.equal(field("oracle", "persist_session"), "true");
    assert.equal(field("oracle", "tools"), "read, grep, find, ls, bash, edit, write");
    const oracleBody = readFileSync(join(AGENTS, "oracle.md"), "utf8");
    assert.match(oracleBody, /Mode 1: Last-resort blocker or conflict ruling/);
    assert.match(oracleBody, /Mode 2: Auto re-planning/);
    assert.match(oracleBody, /Read the `plan` skill \(from `<available_skills>`\) first/);
    const buildSkill = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
    assert.match(buildSkill, /antigravity\/gemini-4-neon:high/);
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
        maxSubagentDepth: 2,
        maxConcurrentNested: 0,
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
    assert.ok(commands.includes("piqado"), "in-repo extensions/piqado registers /piqado");
    assert.ok(!commands.includes("questions"), "@outputty/piqa is replaced by piqado");
    assert.ok(commands.includes("todos"), "extensions/piqado registers /todos");
    assert.ok(!commands.includes("intercom"), "pi-intercom is not loaded");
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

    test("the plan skill references the questions skill served over MCP 2.0 by piqado (not duplicated in @outputty/pi)", () => {
      const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
      assert.ok(!pkg.pi.skills.includes("./skills/questions"));
      assert.ok(!existsSync(join(SKILLS, "questions/SKILL.md")));
      assert.ok(!existsSync(join(SKILLS, "plan/references/question.md")));
      assert.match(readFileSync(join(SKILLS, "plan/SKILL.md"), "utf8"), /the `questions` skill/);
    });

    test("every agent, skill, and script runs on Gemini with no Claude model calls", () => {
      const build = readFileSync(join(SKILLS, "build/SKILL.md"), "utf8");
      assert.match(build, /\*\*Build session \(this session\)\*\*: `antigravity\/gemini-4-neon`/);
      assert.match(
        build,
        /\*\*Specialist reviewers\*\*: `Agent\(\{ subagent_type: "reviewer", \.\.\. \}\)` on `antigravity\/gemini-4-hydrogen:medium`/,
      );
      assert.match(
        build,
        /\*\*Oracle \(rare last-resort rulings & auto re-planning\)\*\*: `Agent\(\{ subagent_type: "oracle", \.\.\. \}\)` on `antigravity\/gemini-4-neon:high`/,
      );
      assert.match(readFileSync(join(ROOT, "agents/reviewer.md"), "utf8"), /^model: antigravity\/gemini-4-hydrogen$/m);
      assert.match(readFileSync(join(ROOT, "agents/reviewer-neon.md"), "utf8"), /^model: antigravity\/gemini-4-neon$/m);
      assert.match(readFileSync(join(ROOT, "agents/scout.md"), "utf8"), /^model: antigravity\/gemini-4-hydrogen$/m);
      assert.match(readFileSync(join(ROOT, "agents/oracle.md"), "utf8"), /^model: antigravity\/gemini-4-neon$/m);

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
