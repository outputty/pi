import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const SKILLS = join(ROOT, "skills");
const skillNames = readdirSync(SKILLS).filter((name) => existsSync(join(SKILLS, name, "SKILL.md")));

describe("outputty loads as a pi package", () => {
  test("package.json publishes @outputty/pi with valid extension/skill paths and hoisted/nested dependency pairs", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.equal(pkg.name, "@outputty/pi");
    assert.equal(pkg.publishConfig.access, "public");
    assert.ok(pkg.keywords.includes("pi-package"));

    const ownSkills = pkg.pi.skills.filter((p) => p.startsWith("./skills/"));
    assert.deepEqual(
      ownSkills.map((p) => p.replace("./skills/", "")),
      skillNames,
    );
    for (const path of ownSkills) assert.ok(existsSync(join(ROOT, path)), path);

    const ownExtensions = pkg.pi.extensions.filter((p) => p.startsWith("./extensions/"));
    assert.deepEqual(ownExtensions, ["./extensions/index.ts"]);
    assert.ok(existsSync(join(ROOT, "./extensions/index.ts")), "./extensions/index.ts");
    for (const removed of [
      "extensions/tool-activity.ts",
      "extensions/typescript-server.ts",
      "extensions/symbol-searches.ts",
    ]) {
      assert.equal(existsSync(join(ROOT, removed)), false, `${removed} must not exist`);
    }
    assert.ok(pkg.scripts["test:live"]?.includes("OUTPUTTY_LIVE_TESTS=1"));

    const entries = [
      ...pkg.pi.extensions.filter((p) => !p.startsWith("./extensions/")),
      ...pkg.pi.skills.filter((p) => !p.startsWith("./skills/")),
    ];
    const dependencies = Object.keys(pkg.dependencies);
    for (const entry of entries) {
      const hoisted = /^\.\.\/\.\.\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(entry);
      const nested = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(entry);
      const [, name, rest] = hoisted ?? nested ?? [];
      assert.ok(dependencies.includes(name), entry);
      assert.ok(entries.includes(hoisted ? `node_modules/${name}/${rest}` : `../../${name}/${rest}`), entry);
      if (nested) assert.ok(existsSync(join(ROOT, entry)), `missing extension target: ${entry}`);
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

  test("every skill frontmatter matches its directory and valid Agent Skills fields", () => {
    const ALLOWED = new Set([
      "name",
      "description",
      "license",
      "compatibility",
      "metadata",
      "allowed-tools",
      "disable-model-invocation",
    ]);
    assert.ok(skillNames.length >= 10);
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

  test("system/rules.md, system/code.md, and templates/rules.json align cleanly (tracker template deleted)", () => {
    const rules = readFileSync(join(ROOT, "system/rules.md"), "utf8");
    assert.match(rules, /^# Outputty rules/);
    assert.match(rules, /system\/code\.md/);
    const config = JSON.parse(readFileSync(join(ROOT, "templates/rules.json"), "utf8"));
    assert.ok(!config.sources.some((source) => source.kind === "claude"));
    assert.ok(!existsSync(join(ROOT, "templates/skills/tracker")));
    assert.ok(existsSync(join(ROOT, ".pi/setup.json")));
  });
});

describe("the reviewer, oracle, and scout agents ship model-agnostic under @tintinweb/pi-subagents", () => {
  const AGENTS = join(ROOT, "agents");
  const frontmatterOf = (name) =>
    /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(AGENTS, name + ".md"), "utf8"))?.[1] ?? "";
  const field = (name, key) => new RegExp("^" + key + ": (.*)$", "m").exec(frontmatterOf(name))?.[1];

  test("each agent omits hardcoded models, allows codemode/lsp/respond, and disallows mcp__piqado__todo_manage", () => {
    const ALLOWED_TOOLS = new Set([
      "read",
      "grep",
      "find",
      "ls",
      "bash",
      "edit",
      "write",
      "codemode",
      "lsp",
      "respond",
    ]);
    assert.deepEqual(readdirSync(AGENTS).sort(), [
      "friction-reviewer.md",
      "oracle.md",
      "reviewer-neon.md",
      "reviewer.md",
      "scout.md",
    ]);
    for (const name of ["friction-reviewer", "oracle", "reviewer", "reviewer-neon", "scout"]) {
      assert.equal(field(name, "name"), name);
      assert.equal(field(name, "model"), undefined, `${name}: model must live in .pi/setup.json, not hardcoded`);
      assert.equal(field(name, "thinking"), undefined, `${name}: thinking must live in .pi/setup.json, not hardcoded`);
      assert.equal(field(name, "run_in_background"), "true", name);
      assert.equal(field(name, "prompt_mode"), "append", name);
      assert.equal(field(name, "allowed_subagents"), "none", name);
      const tools = field(name, "tools").split(", ");
      for (const tool of tools) assert.ok(ALLOWED_TOOLS.has(tool), `${name}: unexpected tool "${tool}"`);
      assert.ok(tools.includes("codemode") && tools.includes("lsp") && tools.includes("respond"), name);
      const denied = field(name, "disallowed_tools").split(", ");
      assert.ok(
        denied.includes("ask") && denied.includes("compact_session") && denied.includes("mcp__piqado__todo_manage"),
        name,
      );
      assert.ok(!denied.includes("respond"), name);
      if (name !== "oracle") assert.ok(denied.includes("edit") && denied.includes("write"), name);
      assert.doesNotMatch(readFileSync(join(AGENTS, name + ".md"), "utf8"), /\blaygo\b|gemini-4/i, name);
    }
  });

  test("real pi loads @outputty/pi and @tintinweb/pi-subagents with zero agent-parse warnings", () => {
    const dir = mkdtempSync(join(tmpdir(), "outputty-pi-smoke-"));
    try {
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
      for (const expected of ["agents", "piqado", "steer", "todos"]) {
        assert.ok(commands.includes(expected), `missing command /${expected}`);
      }
      assert.ok(!commands.includes("tool-activity"));
      assert.ok(!commands.includes("questions"));
      assert.ok(!commands.includes("intercom"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("skills, agents, and scripts contain no Claude/Antigravity/Gemini/laygo/legacy-tool hardcodes", () => {
    const FORBIDDEN =
      /AskUserQuestion|ask_question|send_message|manage_subagents|flash_lite|~\/\.claude|~\/\.gemini|CLAUDE_PLUGIN_ROOT|claude-bridge\/|claude-(opus|sonnet|haiku)|antigravity\/gemini-|\blaygo\b|build-loop|outputty\.json/i;
    const walk = (dir) => {
      const files = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else if (/\.(md|mjs|ts|js)$/.test(entry.name)) files.push(full);
      }
      return files;
    };
    for (const file of [...walk(join(ROOT, "agents")), ...walk(SKILLS)]) {
      assert.doesNotMatch(readFileSync(file, "utf8"), FORBIDDEN, file);
    }
  });
});
