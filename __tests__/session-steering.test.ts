import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import outputtyExtension from "../extensions/outputty/index.ts";
import { layoutSteeringPanel, outputtyTabBadges } from "../extensions/outputty/domain/panel.ts";
import {
  STEERING_TOOL_NAME,
  formatSteeringPromptBlock,
  parseSteeringRules,
} from "../extensions/outputty/domain/steering.ts";
import { repoSteeringPointerPath, resolveParentSteeringFiles } from "../extensions/outputty/adapters/steering-store.ts";

function makeHarness(env) {
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  const widgets = new Map();
  const notifications = [];
  const statuses = [];
  const entries = [];
  let renderRequests = 0;

  const pi = {
    on: (event, fn) => handlers.set(event, fn),
    registerTool: (def) => tools.set(def.name, def),
    registerCommand: (name, def) => commands.set(name, def),
    registerMcpServer: () => {},
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  };
  outputtyExtension(pi, {
    env,
    ensureDaemon: async () => ({ ok: false, missing: "piqado offline in steering test" }),
  });

  const makeUi = () => ({
    setStatus: (key, val) => statuses.push({ key, val }),
    setWidget: (key, factory) => {
      if (!factory) {
        widgets.delete(key);
        return;
      }
      widgets.set(
        key,
        factory(
          {
            requestRender: () => {
              renderRequests++;
            },
          },
          { fg: (_c, t) => t, bold: (t) => t },
        ),
      );
    },
    notify: (msg, level) => notifications.push({ msg, level }),
    theme: {
      fg: (color, text) => (color === "dim" || color === "warning" ? `<${color}>${text}</${color}>` : text),
      bold: (text) => text,
    },
  });

  const makeCtx = ({ cwd, sessionId, sessionName, parentSession }) => ({
    cwd,
    sessionManager: {
      getCwd: () => cwd,
      getSessionId: () => sessionId,
      getSessionName: () => sessionName,
      getHeader: () => (parentSession ? { id: sessionId, cwd, parentSession } : { id: sessionId, cwd }),
      getBranch: () => entries,
    },
    ui: makeUi(),
  });

  return {
    handlers,
    tools,
    commands,
    widgets,
    notifications,
    statuses,
    entries,
    renderRequests: () => renderRequests,
    makeCtx,
  };
}

test("session-steering persists outside repo, shares unified outputty widget tabs, handles external delete, and auto-injects after compaction", async () => {
  const steeringDir = mkdtempSync(join(tmpdir(), "outputty-steer-"));
  try {
    const h = makeHarness({ OUTPUTTY_STEERING_DIR: steeringDir });
    const ctx = h.makeCtx({ cwd: steeringDir, sessionId: "sess-abc-123" });

    await h.handlers.get("session_start")({}, ctx);
    assert.equal(h.statuses.at(-1)?.val, undefined);

    const steerTool = h.tools.get(STEERING_TOOL_NAME);
    assert.ok(steerTool, "registers steer_session");
    const addRes = await steerTool.execute(
      "c1",
      { action: "add", rule: "Always use MECE scouts" },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(addRes.details.added, true);
    assert.equal(addRes.details.rules.length, 1);

    const expectedFile = join(steeringDir, "sess-abc-123.md");
    assert.ok(existsSync(expectedFile));
    assert.deepEqual(
      parseSteeringRules(readFileSync(expectedFile, "utf8")).map((r) => r.text),
      ["Always use MECE scouts"],
    );

    await h.commands
      .get("steer")
      .handler("Commit after each todo step with a very clear explanation that wraps across lines", ctx);
    assert.match(h.notifications.at(-1)?.msg ?? "", /Saved steering rule/);

    // Compaction includes steering rules in customInstructions, and next turn injects into systemPrompt.
    const compactEvent = { customInstructions: "Keep branch state." };
    await h.handlers.get("session_before_compact")(compactEvent, ctx);
    assert.match(compactEvent.customInstructions, /Always use MECE scouts/);

    const beforeStart = await h.handlers.get("before_agent_start")({ systemPrompt: "Base prompt." }, ctx);
    assert.match(beforeStart.systemPrompt, /## Persistent User Steering Rules \(Session-Wide\)/);
    assert.match(beforeStart.systemPrompt, /Always use MECE scouts/);
    assert.match(formatSteeringPromptBlock(["Rule A"]), /1\. Rule A/);

    // Unified widget renders collapsed with orange ● attention indicator, expands on click, and toggles rule checkboxes.
    const widget = h.widgets.get("outputty");
    assert.ok(widget);
    assert.match(widget.render(180)[0], /<warning>● Steering \(2 · \d+ tok\)<\/warning>/);

    const tabInfo = outputtyTabBadges({
      activePanel: null,
      counts: { open: 0, blocking: 0 },
      todos: [],
      rules: [
        { text: "Always use MECE scouts", enabled: true },
        { text: "Commit after each todo step with a very clear explanation that wraps across lines", enabled: true },
      ],
      steeringAttention: true,
    });
    assert.deepEqual(widget.handleMouse({ type: "click", button: "left", x: tabInfo.steeringRange[0] + 1, y: 0 }), {
      handled: true,
    });
    assert.match(widget.render(160)[0], /▾ Steering \(2 · \d+ tok\)/);
    assert.ok(
      layoutSteeringPanel(
        [
          { text: "Always use MECE scouts", enabled: true },
          { text: "Commit after each todo step with a very clear explanation that wraps across lines", enabled: true },
        ],
        { fg: (_c, t) => t, bold: (t) => t },
        { width: 50 },
      ).lines.length >= 3,
    );

    // Clicking rule 2 disables it on disk and drops it from prompt injection.
    assert.deepEqual(widget.handleMouse({ type: "click", button: "left", x: 10, y: 2 }), { handled: true });
    assert.match(widget.render(160)[0], /1\/2 ·/);
    assert.deepEqual(
      parseSteeringRules(readFileSync(expectedFile, "utf8")).map((r) => r.enabled),
      [true, false],
    );

    const afterTogglePrompt = await h.handlers.get("before_agent_start")({ systemPrompt: "Base." }, ctx);
    assert.match(afterTogglePrompt.systemPrompt, /Always use MECE scouts/);
    assert.doesNotMatch(afterTogglePrompt.systemPrompt, /Commit after each todo step/);

    // Re-enable via /steer toggle 2, then test remove & external file deletion clearing stale rules.
    await h.commands.get("steer").handler("toggle 2", ctx);
    assert.match(
      (await h.handlers.get("before_agent_start")({ systemPrompt: "Base." }, ctx)).systemPrompt,
      /Commit after each todo step/,
    );
    await h.commands.get("steer").handler("remove 2", ctx);
    assert.equal(parseSteeringRules(readFileSync(expectedFile, "utf8")).length, 1);

    // Deleting the steering file externally resets in-memory rules on next sync.
    rmSync(expectedFile);
    const afterExternalDelete = await h.handlers.get("before_agent_start")({ systemPrompt: "Base." }, ctx);
    assert.equal(afterExternalDelete, undefined);

    await h.commands.get("steer").handler("clear", ctx);
    await h.handlers.get("session_shutdown")({}, ctx);
  } finally {
    rmSync(steeringDir, { recursive: true, force: true });
  }
});

test("build worktree child sessions and PI_SUBAGENT_CHILD subagents inherit live orchestrator & parent steering without publishing empty pointers", async () => {
  const root = mkdtempSync(join(tmpdir(), "outputty-steer-repo-"));
  try {
    const repoDir = join(root, "repo");
    const worktreeDir = join(repoDir, ".worktrees", "ticket-101");
    const agentDir = join(root, "agent");
    const steeringDir = join(agentDir, "steering");
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
    writeFileSync(join(repoDir, "README.md"), "init\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
    execFileSync("git", ["worktree", "add", "-q", worktreeDir, "-b", "ticket-101"], { cwd: repoDir });

    const commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: repoDir,
      encoding: "utf8",
    }).trim();

    // Orchestrator with zero rules must NOT write an empty repo steering pointer.
    const emptyOrch = makeHarness({ OUTPUTTY_STEERING_DIR: steeringDir });
    const emptyOrchCtx = emptyOrch.makeCtx({ cwd: repoDir, sessionId: "orch-empty", sessionName: "repo-orchestrator" });
    await emptyOrch.handlers.get("session_start")({}, emptyOrchCtx);
    assert.equal(existsSync(repoSteeringPointerPath(steeringDir, commonDir)), false);
    await emptyOrch.handlers.get("session_shutdown")({}, emptyOrchCtx);

    // Seed pre-existing orchestrator steering file + session JSONL.
    const safeMainDir = `--${repoDir.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    const mainSessionsDir = join(agentDir, "sessions", safeMainDir);
    mkdirSync(mainSessionsDir, { recursive: true });
    mkdirSync(steeringDir, { recursive: true });
    const orchSessId = "orch-1111-2222";
    writeFileSync(
      join(mainSessionsDir, `2026-12-19T10-00-00-000Z_${orchSessId}.jsonl`),
      `${JSON.stringify({ type: "session", id: orchSessId, cwd: repoDir })}\n`,
    );
    writeFileSync(join(steeringDir, `${orchSessId}.md`), "# Session Steering\n\n- [x] Always run strict typechecks\n");

    const builder = makeHarness({ OUTPUTTY_STEERING_DIR: steeringDir });
    const builderCtx = builder.makeCtx({ cwd: worktreeDir, sessionId: "builder-9999", sessionName: "repo-builder-1" });
    await builder.handlers.get("session_start")({}, builderCtx);
    assert.match(
      (await builder.handlers.get("before_agent_start")({ systemPrompt: "Base." }, builderCtx)).systemPrompt,
      /Always run strict typechecks/,
    );

    // Orchestrator adds rule + toggles first off -> builder sees live updates.
    const orch = makeHarness({ OUTPUTTY_STEERING_DIR: steeringDir });
    const orchCtx = orch.makeCtx({ cwd: repoDir, sessionId: orchSessId, sessionName: "repo-orchestrator" });
    await orch.handlers.get("session_start")({}, orchCtx);
    await orch.tools
      .get(STEERING_TOOL_NAME)
      .execute("c1", { action: "add", rule: "Push every commit" }, undefined, undefined, orchCtx);
    await orch.tools
      .get(STEERING_TOOL_NAME)
      .execute("c2", { action: "toggle", index: 1, enabled: false }, undefined, undefined, orchCtx);

    const bTurn2 = await builder.handlers.get("before_agent_start")({ systemPrompt: "Base." }, builderCtx);
    assert.doesNotMatch(bTurn2.systemPrompt, /Always run strict typechecks/);
    assert.match(bTurn2.systemPrompt, /Push every commit/);

    // Subagent child (PI_SUBAGENT_CHILD=1) skips tools/commands, yet inherits parent + orch rules.
    await builder.tools
      .get(STEERING_TOOL_NAME)
      .execute("c3", { action: "add", rule: "Only touch parser.ts" }, undefined, undefined, builderCtx);
    const builderJsonl = join(root, "builder-9999.jsonl");
    writeFileSync(builderJsonl, `${JSON.stringify({ type: "session", id: "builder-9999", cwd: worktreeDir })}\n`);
    const sub = makeHarness({ OUTPUTTY_STEERING_DIR: steeringDir, PI_SUBAGENT_CHILD: "1" });
    assert.equal(sub.tools.has(STEERING_TOOL_NAME), false);
    const subCtx = sub.makeCtx({ cwd: worktreeDir, sessionId: "scout-7777", parentSession: builderJsonl });
    await sub.handlers.get("session_start")({}, subCtx);
    const subPrompt = await sub.handlers.get("before_agent_start")({ systemPrompt: "Subagent." }, subCtx);
    assert.match(subPrompt.systemPrompt, /Push every commit/);
    assert.match(subPrompt.systemPrompt, /Only touch parser\.ts/);

    // Cyclic parentSession files terminate safely.
    const cycA = join(root, "cyc-a.jsonl");
    const cycB = join(root, "cyc-b.jsonl");
    writeFileSync(cycA, `${JSON.stringify({ type: "session", id: "cyc-a", parentSession: cycB })}\n`);
    writeFileSync(cycB, `${JSON.stringify({ type: "session", id: "cyc-b", parentSession: cycA })}\n`);
    writeFileSync(join(steeringDir, "cyc-a.md"), "- [x] Rule A\n");
    writeFileSync(join(steeringDir, "cyc-b.md"), "- [x] Rule B\n");
    assert.deepEqual(resolveParentSteeringFiles(cycA, steeringDir), [
      join(steeringDir, "cyc-b.md"),
      join(steeringDir, "cyc-a.md"),
    ]);

    await builder.handlers.get("session_shutdown")({}, builderCtx);
    await orch.handlers.get("session_shutdown")({}, orchCtx);
    await sub.handlers.get("session_shutdown")({}, subCtx);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
