import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const SKILLS = join(ROOT, "skills");
const skillNames = readdirSync(SKILLS).filter((name) => existsSync(join(SKILLS, name, "SKILL.md")));

describe("outputty loads as a pi package", () => {
  test("package.json declares the extension and the skills folder to pi", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.ok(pkg.keywords.includes("pi-package"));
    assert.deepEqual(pkg.pi.extensions, ["./extensions/outputty.ts"]);
    assert.deepEqual(
      pkg.pi.skills.map((path) => path.replace("./skills/", "")),
      skillNames,
    );
    for (const path of [...pkg.pi.extensions, ...pkg.pi.skills]) assert.ok(existsSync(join(ROOT, path)), path);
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

  test("the extension adds the rules and the TypeScript rules to every run's system prompt", async () => {
    const { default: outputty } = await import(join(ROOT, "extensions/outputty.ts"));
    const handlers = {};
    outputty({ on: (event, handler) => (handlers[event] = handler) });
    const event = { systemPromptOptions: { sections: {} } };
    await handlers.before_agent_start(event);
    assert.match(event.systemPromptOptions.sections["outputty-rules"], /^# Outputty rules/);
    assert.match(event.systemPromptOptions.sections["outputty-typescript"], /^# TypeScript/);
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

  test("build, ticket and review run on the todo list", () => {
    const read = (name) => readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    assert.match(read("build"), /Unwrap a ticket when its todo starts/);
    assert.match(read("build"), /antigravity-acp\/gemini-4-neon:medium/);
    assert.match(read("build"), /claude-bridge\/claude-sonnet-5-5:low/);
    assert.match(read("review"), /## Master review/);
    assert.match(read("review"), /VERDICT: HALT/);
    assert.match(read("ticket"), /one todo per Implementation criterion/);
    assert.match(read("ticket"), /BLOCKED: <question>/);
    assert.match(read("review"), /one todo per axis, and one todo per finding/);
  });
});
