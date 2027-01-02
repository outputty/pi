import { createEventBus, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDefaultOutputtyDeps, registerOutputty } from "../extensions/index.ts";
import { resolveAgentConfig } from "../cli/lib/setup.ts";
import { planSession } from "../cli/herdr/lib/plan-session.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("single DI composition root and subagent isolation", () => {
  test("package.json exposes a single ./extensions/index.ts entrypoint with the exact expected surface", async () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
    const ownExtensions = (pkg.pi.extensions as string[]).filter((p) => p.startsWith("./extensions/"));
    assert.deepEqual(ownExtensions, ["./extensions/index.ts"]);

    // Legacy removed modules must not exist.
    for (const removed of [
      "extensions/tool-activity.ts",
      "extensions/typescript-server.ts",
      "extensions/symbol-searches.ts",
      "extensions/outputty/index.ts",
      "extensions/outputty/domain/todos.ts",
    ]) {
      assert.equal(existsSync(join(REPO_ROOT, removed)), false, `${removed} must stay deleted`);
    }

    const agentDir = mkdtempSync(join(tmpdir(), "outputty-contracts-"));
    try {
      const mod = await import(pathToFileURL(join(REPO_ROOT, "extensions/index.ts")).href);
      assert.equal(typeof mod.default, "function", "extensions/index.ts must export default function");

      const tools = new Set<string>();
      const commands = new Set<string>();
      const shortcuts = new Set<string>();
      const events = new Set<string>();
      const bus = createEventBus();

      const pi = {
        events: bus,
        on: (event: string) => events.add(event),
        registerTool: (tool: { name: string }) => tools.add(tool.name),
        registerCommand: (name: string) => commands.add(name),
        registerShortcut: (key: string) => shortcuts.add(key),
        registerMcpServer: () => {},
        registerEntryRenderer: () => {},
        sendMessage: () => {},
        appendEntry: () => {},
        getActiveTools: () => [],
      } as unknown as ExtensionAPI;

      registerOutputty(
        pi,
        createDefaultOutputtyDeps(pi, {
          bus,
          respondBus: createEventBus(),
          getAgentDir: () => agentDir,
          env: {},
        }),
      );

      assert.deepEqual([...tools].sort(), [
        "compact_session",
        "github_pr_stack",
        "github_ticket",
        "lsp",
        "respond",
        "steer_session",
      ]);
      assert.equal(
        tools.has("todo"),
        false,
        "duplicate todo tool must not be registered; use mcp__piqado__todo_manage",
      );
      assert.deepEqual([...commands].sort(), ["piqado", "steer", "todos"]);
      assert.equal(commands.has("tool-activity"), false, "removed /tool-activity command must not be registered");
      assert.deepEqual([...shortcuts].sort(), ["ctrl+shift+e", "ctrl+shift+h", "ctrl+shift+t"]);
      for (const expectedEvent of [
        "session_start",
        "session_tree",
        "session_compact",
        "session_shutdown",
        "before_agent_start",
        "tool_call",
        "tool_result",
        "tool_execution_end",
        "input",
        "session_before_compact",
        "agent_settled",
        "agent_before_settle",
      ]) {
        assert.ok(events.has(expectedEvent), `missing event handler: ${expectedEvent}`);
      }
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  for (const envVar of ["PI_SUBAGENT_CHILD", "PIQADO_CHILD_AGENT"] as const) {
    test(`isolates subagents when ${envVar}=1: skips steer/piqado/compact tools and MCP while keeping lsp and respond`, async () => {
      const agentDir = mkdtempSync(join(tmpdir(), "outputty-subagent-contract-"));
      try {
        const tools = new Set<string>();
        const commands = new Set<string>();
        const mcpServers: string[] = [];
        const handlers = new Map<string, Array<(...args: any[]) => any>>();
        const bus = createEventBus();

        const pi = {
          events: bus,
          on: (event: string, fn: (...args: any[]) => any) => {
            const list = handlers.get(event) ?? [];
            list.push(fn);
            handlers.set(event, list);
          },
          registerTool: (tool: { name: string }) => tools.add(tool.name),
          registerCommand: (name: string) => commands.add(name),
          registerMcpServer: (name: string) => mcpServers.push(name),
          registerEntryRenderer: () => {},
          sendMessage: () => {},
          appendEntry: () => {},
        } as unknown as ExtensionAPI;

        let connectCalls = 0;
        registerOutputty(
          pi,
          createDefaultOutputtyDeps(pi, {
            bus,
            respondBus: createEventBus(),
            getAgentDir: () => agentDir,
            env: { [envVar]: "1" },
            piqado: {
              connect: async () => {
                connectCalls++;
                return { ok: false, error: "must not connect in subagent" };
              },
            },
          }),
        );

        const ctx = { cwd: "/tmp/demo", hasUI: false } as unknown as ExtensionContext;
        for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx);

        assert.deepEqual([...tools].sort(), ["github_pr_stack", "github_ticket", "lsp", "respond"]);
        assert.deepEqual([...commands], []);
        assert.deepEqual(mcpServers, []);
        assert.equal(connectCalls, 0);
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    });
  }
});

describe("adversarial cross-package contracts", () => {
  test("subagent definitions block todo/mcp__piqado__todo_manage/ask, disallow nesting, and enforce reviewer VERDICT", () => {
    for (const name of ["scout", "reviewer", "reviewer-neon", "oracle"]) {
      const content = readFileSync(join(REPO_ROOT, "agents", `${name}.md`), "utf8");
      assert.match(content, /disallowed_tools:.*\btodo\b/, `${name}.md must disallow todo`);
      assert.match(
        content,
        /disallowed_tools:.*\bmcp__piqado__todo_manage\b/,
        `${name}.md must disallow mcp__piqado__todo_manage`,
      );
      assert.match(content, /disallowed_tools:.*\bmcp__piqado__ask\b/, `${name}.md must disallow mcp__piqado__ask`);
      assert.match(content, /disallowed_tools:.*\bcompact_session\b/, `${name}.md must disallow compact_session`);
      assert.match(content, /allowed_subagents:\s*none\b/, `${name}.md must set allowed_subagents: none`);
    }
    for (const name of ["reviewer", "reviewer-neon"]) {
      const content = readFileSync(join(REPO_ROOT, "agents", `${name}.md`), "utf8");
      assert.match(content, /VERDICT: PASS/);
      assert.match(content, /VERDICT: HALT/);
    }
  });

  test("skills contain zero dead references, tracker template is deleted, and setup resolves canonical and alias keys", () => {
    assert.ok(!existsSync(join(REPO_ROOT, "templates/skills/tracker")), "templates/skills/tracker must be deleted");
    const docsToCheck = [
      "skills/build/SKILL.md",
      "skills/plan/SKILL.md",
      "skills/prototype/SKILL.md",
      "skills/herdr/SKILL.md",
      "skills/init/SKILL.md",
      "README.md",
    ];
    for (const rel of docsToCheck) {
      const path = join(REPO_ROOT, rel);
      assert.ok(existsSync(path), `${rel} must exist`);
      const text = readFileSync(path, "utf8");
      assert.doesNotMatch(text, /\bbuild-loop\b|build loop case/, `${rel} must not reference removed build-loop`);
      assert.doesNotMatch(text, /the `questions` skill/, `${rel} must not reference nonexistent questions skill`);
      assert.doesNotMatch(text, /isolation:\s*"worktree"/, `${rel} must not reference invalid isolation: "worktree"`);
    }

    const aliasSetup: any = {
      models: {
        build: "alias/build",
        plan: "alias/plan",
        research: "alias/research",
        prototype: "alias/proto",
        classify: "alias/classify",
        autoReplan: "alias/oracle",
        thinking: { build: "high", plan: "medium", research: "high", prototype: "low" },
      },
      agents: { rules: ["shared rule"] },
    };
    assert.equal(resolveAgentConfig(aliasSetup, "classifier").model, "alias/classify");
    assert.equal(resolveAgentConfig(aliasSetup, "oracle").model, "alias/oracle");
    assert.equal(
      planSession({ case: "build", ticket: "1", feature: "f", complexity: "simple" }, "repo", [], aliasSetup).model,
      "alias/build",
    );
    assert.equal(planSession({ case: "plan", slug: "x", idea: "y" }, "repo", [], aliasSetup).model, "alias/plan");
    assert.equal(
      planSession({ case: "research", slug: "x", topic: "y" }, "repo", [], aliasSetup).model,
      "alias/research",
    );
    assert.equal(planSession({ case: "proto", ticket: "1" }, "repo", [], aliasSetup).model, "alias/proto");
  });
});

test("the plan skill runs a challenged Step 0 depth subagent biased deletion -> simplification -> addition before scope", () => {
  const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");
  const skill = read("skills/plan/SKILL.md");
  const step0 = skill.indexOf("0. **Problem depth first");
  assert.ok(step0 > 0 && step0 < skill.indexOf("1. **Read specs & coding bar first**"), "Step 0 must precede research");
  for (const re of [
    /before implementation code research/,
    /only\*\* the problem statement/,
    /subagent_type: "reviewer-neon"/,
    /Agent\(\{ resume: "<agentId>"/,
    /`deletion -> simplification -> addition`/,
    /Never exceed 2 rounds total/,
    /## Problem Depth/,
    /\*\*before\*\* proposing any scope/,
    /Never skip Step 0/,
    /\(d\) \*\*depth fidelity\*\*/,
  ])
    assert.match(skill, re);
  assert.match(
    read("skills/plan/references/plan-file.md"),
    /## Problem Depth[\s\S]*Depth Ladder \(deletion -> simplification -> addition\)/,
  );
  assert.match(read("skills/plan/references/xy-check.md"), /picked from the Step 0 \*\*Depth Ladder\*\*/);
  for (const name of ["reviewer", "reviewer-neon"]) {
    const agent = read(`agents/${name}.md`);
    assert.match(agent, /## 4\. Plan Depth Mode/);
    assert.match(agent, /\*\*Depth fidelity\*\*/);
  }
});
