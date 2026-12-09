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
    assert.deepEqual(ownExtensions, ["./extensions/links.ts"]);
    assert.equal(pkg.pi.extensions[0], "./extensions/links.ts");
    assert.ok(!("@juicesharp/rpiv-ask-user-question" in pkg.dependencies), "@outputty/piqa replaces it");
    assert.ok("@outputty/piqa" in pkg.dependencies);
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

  test("every skill's frontmatter names its folder and describes it", () => {
    assert.equal(skillNames.length, 12);
    for (const name of skillNames) {
      const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
      const frontmatter = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
      assert.match(frontmatter, new RegExp("^name: " + name + "$", "m"), name);
      assert.match(frontmatter, /^description: .{20,1024}$/m, name);
    }
  });

  test("system/rules.md holds the rules, the TypeScript rules are a skill, and init links the rules as ~/.pi/agent/AGENTS.md", () => {
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.match(rules, /^# Outputty rules/);
    assert.doesNotMatch(rules, /TypeScript$/m);
    assert.match(readFileSync(join(SKILLS, "typescript/SKILL.md"), "utf8"), /\*\*Type traps\*\*/);
    assert.doesNotMatch(rules, /^---$/m);
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /ln -s <root>\/system\/rules\.md ~\/\.pi\/agent\/AGENTS\.md/);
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

  test("the typescript rule loads the typescript skill for TypeScript files, and init links it with a rules.json that drops Claude's user rules", () => {
    const rule = readFileSync(join(ROOT, "templates/rules/typescript.md"), "utf8");
    assert.match(rule, /^paths: \[.*"\*\*\/\*\.ts".*"\*\*\/tsconfig\*\.json".*\]$/m);
    assert.match(rule, /^skills: typescript$/m);
    const config = JSON.parse(readFileSync(join(ROOT, "templates/rules.json"), "utf8"));
    assert.ok(!config.sources.some((source) => source.scope === "user" && source.kind === "claude"));
    const init = readFileSync(join(SKILLS, "init/SKILL.md"), "utf8");
    assert.match(init, /ln -s <root>\/templates\/rules\/typescript\.md ~\/\.pi\/agent\/rules\/typescript\.md/);
    assert.match(init, /ln -s <root>\/templates\/rules\.json ~\/\.pi\/agent\/rules\.json/);
    assert.match(readFileSync(join(SKILLS, "init/scripts/check.mjs"), "utf8"), /@tigorhutasuhut\/pi-rules/);
  });
});

test("subagent_spawn model strings give thinking as model@effort, the shorthand pi-better-subagents parses", () => {
  for (const name of ["build", "plan"]) {
    const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    assert.doesNotMatch(text, /(claude-bridge|antigravity-acp)\/[a-z0-9.-]+:(low|medium|high)/, name);
    assert.match(text, /claude-bridge\/claude-[a-z0-9.-]+@(low|medium|high)/, name);
  }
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

  test("build, ticket and review run on the todo list", () => {
    const read = (name) => readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    assert.match(read("build"), /Unwrap a ticket when its todo starts/);
    assert.match(read("build"), /antigravity-acp\/gemini-4-neon@medium/);
    assert.match(read("build"), /claude-bridge\/claude-sonnet-5-5@low/);
    // Builders and reviewers get only the skills they are given, so TypeScript is passed to both.
    assert.equal(read("build").match(/<skills>\/typescript\/SKILL\.md/g).length, 2);
    assert.match(read("review"), /## Master review/);
    assert.match(read("review"), /VERDICT: HALT/);
    assert.match(read("ticket"), /one todo per Implementation criterion/);
    assert.match(read("ticket"), /BLOCKED: <question>/);
    assert.match(read("review"), /one todo per axis, and one todo per finding/);
  });
});
