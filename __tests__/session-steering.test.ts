import { createEventBus, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { createDefaultOutputtyDeps } from "../extensions/index.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "../extensions/lib/deps.ts";
import {
  STEERING_TOOL_NAME,
  attachSteering,
  createSteeringPort,
  formatSteeringPromptBlock,
  normalizeRules,
  resolveGitCommonDir,
} from "../extensions/outputty/steering.ts";

function initGitRepoWithWorktree(root: string) {
  const repoDir = join(root, "repo");
  const worktreeDir = join(root, "worktrees", "ticket-42");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  writeFileSync(join(repoDir, "README.md"), "init\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
  execFileSync("git", ["worktree", "add", "-q", worktreeDir, "-b", "ticket-42"], { cwd: repoDir });
  return { repoDir, worktreeDir };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function createSteeringHarness(
  agentDir: string,
  env: Record<string, string | undefined> = {},
  depsOverrides: Partial<OutputtyDeps> = {},
) {
  const handlers = new Map<string, Array<(...args: any[]) => any>>();
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const notifications: Array<{ msg: string; level: string }> = [];
  const bus = depsOverrides.bus ?? createEventBus();
  const changedEvents: Array<Record<string, unknown>> = [];

  bus.on(OUTPUTTY_EVENTS.STEERING_CHANGED, (data) => {
    changedEvents.push(data as Record<string, unknown>);
  });

  const pi = {
    events: bus,
    on: (event: string, fn: (...args: any[]) => any) => {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: (name: string, def: any) => commands.set(name, def),
  } as unknown as ExtensionAPI;

  const deps = createDefaultOutputtyDeps(pi, {
    bus,
    env,
    getAgentDir: () => agentDir,
    ...depsOverrides,
  });
  attachSteering(pi, deps);

  const emit = async (event: string, payload: unknown, ctx: ExtensionContext) => {
    let last: any;
    for (const fn of handlers.get(event) ?? []) {
      const res = await fn(payload, ctx);
      if (res !== undefined) last = res;
    }
    return last;
  };

  const makeCtx = (cwd: string, overrides: Record<string, unknown> = {}): ExtensionContext =>
    ({
      cwd,
      hasUI: true,
      sessionManager: { getHeader: () => ({ id: "sess-1", cwd }) },
      ui: {
        notify: (msg: string, level: string) => notifications.push({ msg, level }),
      },
      ...overrides,
    }) as unknown as ExtensionContext;

  return { pi, deps, bus, tools, commands, notifications, changedEvents, emit, makeCtx };
}

describe("steering port: single repo-scoped JSON store, atomic writes, and reactive fs.watch", () => {
  test("normalizes rules, resolves shared repo/worktree JSON hash path, writes atomically, and watches changes", async () => {
    const root = mkdtempSync(join(tmpdir(), "outputty-steer-port-"));
    const agentDir = join(root, "agent");
    const nonGitDir = join(root, "plain");
    mkdirSync(nonGitDir, { recursive: true });

    let stopWatch: (() => void) | undefined;
    try {
      assert.deepEqual(
        normalizeRules([
          "  Always   verify  ",
          { text: "Always verify", enabled: false },
          { text: "Skip lint", enabled: false },
          { text: "   " },
        ]),
        [
          { text: "Always verify", enabled: true },
          { text: "Skip lint", enabled: false },
        ],
      );
      assert.equal(formatSteeringPromptBlock([{ text: "Off", enabled: false }]), "");
      assert.match(
        formatSteeringPromptBlock([
          { text: "Rule 1", enabled: true },
          { text: "Off", enabled: false },
          { text: "Rule 2", enabled: true },
        ]),
        /## Persistent User Steering Rules \(Session-Wide\)\n.*\n1\. Rule 1\n2\. Rule 2/,
      );

      const { repoDir, worktreeDir } = initGitRepoWithWorktree(root);
      const port = createSteeringPort(() => agentDir);

      assert.equal(resolveGitCommonDir(nonGitDir), null);
      assert.match(basename(port.resolveFile(nonGitDir)), /^cwd-[0-9a-f]{16}\.json$/);
      assert.equal(port.resolveFile(undefined), join(agentDir, "steering", "default.json"));

      const repoFile = port.resolveFile(repoDir);
      const worktreeFile = port.resolveFile(worktreeDir);
      assert.equal(repoFile, worktreeFile, "repo and its worktree must share one repo-scoped JSON file");
      assert.match(basename(repoFile), /^[0-9a-f]{16}\.json$/);
      assert.equal(port.read(repoFile).length, 0);

      // Atomic write creates directories and persists clean JSON.
      port.write(repoFile, [
        { text: "Run targeted tests", enabled: true },
        { text: "Avoid mocks", enabled: false },
      ]);
      assert.ok(existsSync(repoFile));
      const raw = JSON.parse(readFileSync(repoFile, "utf8"));
      assert.deepEqual(raw, [
        { text: "Run targeted tests", enabled: true },
        { text: "Avoid mocks", enabled: false },
      ]);
      assert.deepEqual(port.read(repoFile), raw);

      // Reactive fs.watch fires when the file is updated atomically.
      let watchHits = 0;
      stopWatch = port.watch(repoFile, () => {
        watchHits++;
      });
      port.write(repoFile, [{ text: "Updated via atomic write", enabled: true }]);
      await waitFor(() => watchHits > 0);
      assert.ok(watchHits >= 1);

      // Corrupt JSON falls back safely to empty list.
      writeFileSync(repoFile, "{not valid json", "utf8");
      assert.deepEqual(port.read(repoFile), []);
    } finally {
      stopWatch?.();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("attachSteering: tool, /steer command, reactive bus updates, worktree sharing, and subagent injection", () => {
  test("supports steer_session CRUD, /steer commands, reactive fs.watch STEERING_CHANGED events, and external deletion", async () => {
    const root = mkdtempSync(join(tmpdir(), "outputty-steer-crud-"));
    const agentDir = join(root, "agent");
    const { repoDir } = initGitRepoWithWorktree(root);
    const h = createSteeringHarness(agentDir);
    const ctx = h.makeCtx(repoDir);

    try {
      await h.emit("session_start", {}, ctx);
      const tool = h.tools.get(STEERING_TOOL_NAME);
      const cmd = h.commands.get("steer");
      assert.ok(tool, "registers steer_session tool");
      assert.ok(cmd, "registers /steer command");

      // Empty list.
      const listEmpty = await tool.execute("c0", { action: "list" }, undefined, undefined, ctx);
      assert.match(listEmpty.content[0].text, /No persisted steering rules/);

      // Empty add warns and does not write.
      const emptyAdd = await tool.execute("c1", { action: "add", rule: "   " }, undefined, undefined, ctx);
      assert.equal(emptyAdd.details.added, false);

      // Add + dedupe + /steer add.
      const add1 = await tool.execute(
        "c2",
        { action: "add", rule: "Always use MECE scouts" },
        undefined,
        undefined,
        ctx,
      );
      assert.equal(add1.details.added, true);
      const addDup = await tool.execute(
        "c3",
        { action: "add", rule: "Always   use MECE scouts" },
        undefined,
        undefined,
        ctx,
      );
      assert.equal(addDup.details.added, false);
      assert.match(addDup.content[0].text, /already saved/);

      await cmd.handler("Commit after every todo step", ctx);
      assert.match(h.notifications.at(-1)?.msg ?? "", /Saved steering rule/);
      assert.equal(h.changedEvents.at(-1)?.activeCount, 2);
      assert.equal(h.changedEvents.at(-1)?.totalCount, 2);

      // Toggle via tool (explicit false) and re-enable via add + /steer toggle.
      const togOff = await tool.execute(
        "c4",
        { action: "toggle", index: 1, enabled: false },
        undefined,
        undefined,
        ctx,
      );
      assert.match(togOff.content[0].text, /#1 is now disabled/);

      const beforeDisabled = await h.emit("before_agent_start", { systemPrompt: "Base." }, ctx);
      assert.doesNotMatch(beforeDisabled.systemPrompt, /Always use MECE scouts/);
      assert.match(beforeDisabled.systemPrompt, /Commit after every todo step/);

      await cmd.handler("toggle 1", ctx);
      assert.match(h.notifications.at(-1)?.msg ?? "", /#1 is now enabled/);

      // Out-of-range index returns warning.
      const badIdx = await tool.execute("c5", { action: "remove", index: 99 }, undefined, undefined, ctx);
      assert.match(badIdx.content[0].text, /No steering rule at index 99/);

      // Remove via tool, list via /steer, and clear via /steer.
      const removed = await tool.execute("c6", { action: "remove", index: 2 }, undefined, undefined, ctx);
      assert.equal(removed.details.removed, "Commit after every todo step");

      await cmd.handler("list", ctx);
      assert.match(h.notifications.at(-1)?.msg ?? "", /1\. \[x\] Always use MECE scouts/);

      // External atomic write triggers reactive fs.watch -> OUTPUTTY_EVENTS.STEERING_CHANGED.
      const file = h.deps.steering.resolveFile(repoDir);
      const countBeforeWatch = h.changedEvents.length;
      h.deps.steering.write(file, [
        { text: "Always use MECE scouts", enabled: true },
        { text: "External watch rule", enabled: true },
      ]);
      await waitFor(() => h.changedEvents.length > countBeforeWatch);
      assert.equal(h.changedEvents.at(-1)?.activeCount, 2);

      const promptAfterWatch = await h.emit("before_agent_start", { systemPrompt: "Base." }, ctx);
      assert.match(promptAfterWatch.systemPrompt, /External watch rule/);

      // External deletion resets rules cleanly on next sync.
      rmSync(file);
      const promptAfterDelete = await h.emit("before_agent_start", { systemPrompt: "Base." }, ctx);
      assert.equal(promptAfterDelete, undefined);

      // Clear writes empty array and reports cleared.
      await cmd.handler("clear", ctx);
      assert.match(h.notifications.at(-1)?.msg ?? "", /Cleared all steering rules/);
      assert.deepEqual(h.deps.steering.read(file), []);
    } finally {
      await h.emit("session_shutdown", {}, ctx);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("shares live rules across main repo, git worktrees, and PI_SUBAGENT_CHILD subagents without exposing mutators to subagents", async () => {
    const root = mkdtempSync(join(tmpdir(), "outputty-steer-share-"));
    const agentDir = join(root, "agent");
    const { repoDir, worktreeDir } = initGitRepoWithWorktree(root);

    const mainSession = createSteeringHarness(agentDir);
    const worktreeSession = createSteeringHarness(agentDir);
    const subagentSession = createSteeringHarness(agentDir, { PI_SUBAGENT_CHILD: "1" });
    const piqadoChildSession = createSteeringHarness(agentDir, { PIQADO_CHILD_AGENT: "1" });

    const mainCtx = mainSession.makeCtx(repoDir);
    const wtCtx = worktreeSession.makeCtx(worktreeDir);
    const subCtx = subagentSession.makeCtx(worktreeDir, { hasUI: false });
    const childCtx = piqadoChildSession.makeCtx(repoDir, { hasUI: false });

    try {
      // Subagents must NOT register steer_session tool or /steer command.
      assert.equal(subagentSession.tools.has(STEERING_TOOL_NAME), false);
      assert.equal(subagentSession.commands.has("steer"), false);
      assert.equal(piqadoChildSession.tools.has(STEERING_TOOL_NAME), false);
      assert.equal(piqadoChildSession.commands.has("steer"), false);

      await mainSession.emit("session_start", {}, mainCtx);
      await worktreeSession.emit("session_start", {}, wtCtx);
      await subagentSession.emit("session_start", {}, subCtx);

      // Rule added in main repo propagates to worktree AND PI_SUBAGENT_CHILD subagent.
      await mainSession.tools
        .get(STEERING_TOOL_NAME)
        .execute("m1", { action: "add", rule: "Run pnpm test before commit" }, undefined, undefined, mainCtx);

      // Rule added in worktree propagates back to main repo AND subagent.
      await worktreeSession.tools
        .get(STEERING_TOOL_NAME)
        .execute("w1", { action: "add", rule: "Prefer direct DI over globals" }, undefined, undefined, wtCtx);

      const mainPrompt = await mainSession.emit("before_agent_start", { systemPrompt: "Main." }, mainCtx);
      const wtPrompt = await worktreeSession.emit("before_agent_start", { systemPrompt: "Worktree." }, wtCtx);
      const subPrompt = await subagentSession.emit("before_agent_start", { systemPrompt: "Subagent." }, subCtx);
      const childPrompt = await piqadoChildSession.emit("before_agent_start", { systemPrompt: "Child." }, childCtx);

      for (const res of [mainPrompt, wtPrompt, subPrompt, childPrompt]) {
        assert.match(res.systemPrompt, /## Persistent User Steering Rules \(Session-Wide\)/);
        assert.match(res.systemPrompt, /Run pnpm test before commit/);
        assert.match(res.systemPrompt, /Prefer direct DI over globals/);
      }

      // Runtime headless child with parentSession is blocked if it calls steer_session.execute directly.
      const headlessChildCtx = mainSession.makeCtx(worktreeDir, {
        hasUI: false,
        sessionManager: { getHeader: () => ({ parentSession: "/tmp/parent.jsonl" }) },
      });
      const denied = await mainSession.tools
        .get(STEERING_TOOL_NAME)
        .execute("s1", { action: "add", rule: "Should fail" }, undefined, undefined, headlessChildCtx);
      assert.equal(denied.details.error, "subagent_disallowed");

      // session_before_compact injects active steering rules into compaction customInstructions.
      const compactEv: { customInstructions?: string } = { customInstructions: "Keep <6KB" };
      await mainSession.emit("session_before_compact", compactEv, mainCtx);
      assert.match(compactEv.customInstructions ?? "", /## Persistent User Steering Rules/);
      assert.match(compactEv.customInstructions ?? "", /Run pnpm test before commit/);

      // /steer add <rule> strips the optional 'add' verb instead of saving "add <rule>".
      await mainSession.commands.get("steer").handler("ADD Never use blocking ask", mainCtx);
      const afterAdd = mainSession.tools
        .get(STEERING_TOOL_NAME)
        .execute("s2", { action: "list" }, undefined, undefined, mainCtx);
      const listRes = await afterAdd;
      assert.match(listRes.content[0].text, /Never use blocking ask/);
      assert.doesNotMatch(listRes.content[0].text, /ADD Never use blocking ask/);
    } finally {
      await mainSession.emit("session_shutdown", {}, mainCtx);
      await worktreeSession.emit("session_shutdown", {}, wtCtx);
      await subagentSession.emit("session_shutdown", {}, subCtx);
      await piqadoChildSession.emit("session_shutdown", {}, childCtx);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
