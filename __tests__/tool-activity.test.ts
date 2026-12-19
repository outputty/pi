import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ToolExecutionComponent, initTheme } from "@earendil-works/pi-coding-agent";

initTheme();
import orchestrateToolActivity, {
  TOOL_ACTIVITY_COMMAND,
  TOOL_ACTIVITY_SHORTCUT,
  parseToolActivityAction,
  readHideToolActivity,
  readPersistedHideToolActivity,
  writePersistedHideToolActivity,
} from "../extensions/tool-activity.ts";

const ROOT = resolve(import.meta.dirname, "..");

// 1x1 valid PNG pixel for testing tool-result image hiding.
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2S0AAAAASUVORK5CYII=";

function createMockContext(overrides = {}) {
  const notifications = [];
  const statuses = [];
  const expandedCalls = [];
  const ctx = {
    hasUI: true,
    ui: {
      theme: { fg: (_color, text) => text },
      notify: (message, type) => notifications.push({ message, type }),
      setStatus: (key, text) => statuses.push({ key, text }),
      setToolsExpanded: (expanded) => {
        expandedCalls.push(expanded);
        notifications.push({ message: `Tool output: ${expanded ? "expanded" : "collapsed"}`, type: "info" });
      },
    },
    ...overrides,
  };
  return { ctx, notifications, statuses, expandedCalls };
}

function loadExtension(agentDir, settingsOverride) {
  const events = {};
  const shortcuts = {};
  const commands = {};
  const pi = {
    on: (event, handler) => {
      events[event] = handler;
    },
    registerShortcut: (shortcut, options) => {
      shortcuts[shortcut] = options;
    },
    registerCommand: (name, options) => {
      commands[name] = options;
    },
    getSettings: () => settingsOverride ?? JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")),
  };
  orchestrateToolActivity(pi, { agentDir });
  return { events, shortcuts, commands };
}

test("readHideToolActivity and settings persistence handle defaults, top-level, nested display key, and unrelated keys", () => {
  assert.equal(readHideToolActivity(undefined), false);
  assert.equal(readHideToolActivity({}), false);
  assert.equal(readHideToolActivity({ hideToolActivity: true }), true);
  assert.equal(readHideToolActivity({ display: { hideToolActivity: true } }), true);
  assert.equal(readHideToolActivity({ hideToolActivity: false, display: { hideToolActivity: true } }), false);

  const dir = mkdtempSync(join(tmpdir(), "tool-activity-settings-"));
  const settingsPath = join(dir, "settings.json");
  assert.equal(readPersistedHideToolActivity(settingsPath), false);

  writeFileSync(
    settingsPath,
    JSON.stringify({ hideThinkingBlock: true, display: { hideToolActivity: false }, theme: "dark" }, null, 2),
  );
  writePersistedHideToolActivity(settingsPath, true);
  assert.equal(readPersistedHideToolActivity(settingsPath), true);

  const saved = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(saved.hideThinkingBlock, true);
  assert.equal(saved.theme, "dark");
  assert.equal(saved.hideToolActivity, true);
  assert.equal(saved.display.hideToolActivity, true);

  assert.equal(parseToolActivityAction(""), "toggle");
  assert.equal(parseToolActivityAction("toggle"), "toggle");
  assert.equal(parseToolActivityAction("HIDE"), "hide");
  assert.equal(parseToolActivityAction("off"), "hide");
  assert.equal(parseToolActivityAction("show"), "show");
  assert.equal(parseToolActivityAction("on"), "show");
  assert.equal(parseToolActivityAction("status"), "status");
  assert.equal(parseToolActivityAction("wat"), "invalid");

  writeFileSync(settingsPath, "{not-valid-json");
  assert.throws(() => writePersistedHideToolActivity(settingsPath, false));
  writeFileSync(settingsPath, "[]");
  assert.throws(() => writePersistedHideToolActivity(settingsPath, false), /must contain a JSON object/);
});

test("hides pending calls, completed results, errors, images, and mouse clicks, handles all /tool-activity commands, and reveals collapsed on toggle", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tool-activity-live-"));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hideThinkingBlock: true }));
  const { events, shortcuts, commands } = loadExtension(dir);

  assert.ok(shortcuts[TOOL_ACTIVITY_SHORTCUT], "registers ctrl+shift+o shortcut");
  assert.ok(commands[TOOL_ACTIVITY_COMMAND], "registers /tool-activity command");
  assert.equal(commands[TOOL_ACTIVITY_COMMAND].getArgumentCompletions("").length, 4);
  assert.deepEqual(
    commands[TOOL_ACTIVITY_COMMAND].getArgumentCompletions("hi").map((o) => o.value),
    ["hide"],
  );
  assert.equal(commands[TOOL_ACTIVITY_COMMAND].getArgumentCompletions("unknown"), null);

  const renderRequests = [];
  const renderHost = {
    requestRender: (force) => renderRequests.push(Boolean(force)),
  };

  try {
    // Start visible by default.
    const start = createMockContext();
    await events.session_start({}, start.ctx);
    assert.deepEqual(start.statuses.at(-1), { key: "tool-activity", text: undefined });

    const component = new ToolExecutionComponent(
      "bash",
      "call-1",
      { command: "echo hello" },
      { showImages: true },
      {},
      renderHost,
      process.cwd(),
    );
    component.updateResult({
      content: [
        { type: "text", text: Array.from({ length: 15 }, (_, index) => `line ${index + 1}`).join("\n") },
        { type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
      ],
      isError: false,
    });
    component.setExpanded(true);
    const expandedLineCount = component.render(80).length;
    assert.ok(expandedLineCount > 15, "expanded tool output renders full lines");

    const errorComponent = new ToolExecutionComponent(
      "bash",
      "call-2",
      { command: "exit 1" },
      { showImages: true },
      undefined,
      renderHost,
      process.cwd(),
    );
    errorComponent.updateResult({
      content: [{ type: "text", text: "boom" }],
      isError: true,
    });
    assert.ok(errorComponent.render(80).length > 0, "error tool renders while visible");

    // Visible mouse handler executes normally (does not suppress events when visible).
    component.handleMouse({ type: "click", button: "left", x: 1, y: 1, width: 80, height: 10 });

    // Hide via Ctrl+Shift+O shortcut.
    const hideRun = createMockContext();
    await shortcuts[TOOL_ACTIVITY_SHORTCUT].handler(hideRun.ctx);
    assert.deepEqual(component.render(80), [], "hides completed tool output and images");
    assert.deepEqual(errorComponent.render(80), [], "hides failed tool output");
    assert.equal(component.handleMouse({ type: "click", button: "left", x: 1, y: 1, height: 10 }), undefined);
    assert.equal(readPersistedHideToolActivity(join(dir, "settings.json")), true);
    assert.ok(renderRequests.includes(true), "forces full redraw to purge inline images");
    assert.deepEqual(hideRun.statuses.at(-1), { key: "tool-activity", text: "tools hidden" });
    assert.match(hideRun.notifications.at(-1).message, /Tool activity: hidden/);

    // Check /tool-activity status and invalid argument warnings.
    const statusRun = createMockContext();
    await commands[TOOL_ACTIVITY_COMMAND].handler("status", statusRun.ctx);
    assert.equal(statusRun.notifications.at(-1).message, "Tool activity: hidden");

    const invalidRun = createMockContext();
    await commands[TOOL_ACTIVITY_COMMAND].handler("bogus", invalidRun.ctx);
    assert.equal(invalidRun.notifications.at(-1).type, "warning");
    assert.match(invalidRun.notifications.at(-1).message, /Usage: \/tool-activity/);

    // New tool calls created while hidden (live or session replay) also render empty.
    const replayedComponent = new ToolExecutionComponent(
      "read",
      "call-3",
      { path: "README.md" },
      { showImages: true },
      undefined,
      renderHost,
      process.cwd(),
    );
    assert.deepEqual(replayedComponent.render(80), [], "new/replayed tool call is hidden immediately");

    // Reveal via /tool-activity show: comes back collapsed and status notice wins over setToolsExpanded.
    const showRun = createMockContext();
    await commands[TOOL_ACTIVITY_COMMAND].handler("show", showRun.ctx);
    assert.deepEqual(showRun.expandedCalls, [false], "resets global expansion on reveal");
    assert.equal(showRun.notifications.at(-1).message, "Tool activity: visible");
    assert.deepEqual(showRun.statuses.at(-1), { key: "tool-activity", text: undefined });
    assert.equal(readPersistedHideToolActivity(join(dir, "settings.json")), false);

    const revealedLines = component.render(80);
    assert.ok(revealedLines.length > 0, "revealed tool renders again");
    assert.ok(revealedLines.length < expandedLineCount, "revealed tool comes back collapsed");
    assert.ok(errorComponent.render(80).length > 0, "revealed error tool renders again");
    assert.ok(replayedComponent.render(80).length > 0, "replayed tool renders after reveal");

    // Verify /tool-activity hide and empty/toggle handlers.
    const cmdHide = createMockContext();
    await commands[TOOL_ACTIVITY_COMMAND].handler("hide", cmdHide.ctx);
    assert.deepEqual(component.render(80), []);
    const cmdToggle = createMockContext();
    await commands[TOOL_ACTIVITY_COMMAND].handler("", cmdToggle.ctx);
    assert.ok(component.render(80).length > 0);
  } finally {
    const cleanup = createMockContext();
    await commands[TOOL_ACTIVITY_COMMAND].handler("show", cleanup.ctx);
  }
});

test("reloading the extension does not stack prototype wrappers and honours persisted hideToolActivity", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tool-activity-reload-"));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hideToolActivity: true }));

  loadExtension(dir);
  const renderBefore = ToolExecutionComponent.prototype.render;
  const secondLoad = loadExtension(dir);
  assert.equal(ToolExecutionComponent.prototype.render, renderBefore, "prototype render is wrapped once");

  const start = createMockContext();
  await secondLoad.events.session_start({}, start.ctx);
  assert.deepEqual(start.statuses.at(-1), { key: "tool-activity", text: "tools hidden" });

  const component = new ToolExecutionComponent(
    "bash",
    "call-reload",
    { command: "pwd" },
    {},
    undefined,
    { requestRender: () => {} },
    process.cwd(),
  );
  assert.deepEqual(component.render(80), [], "honours persisted hideToolActivity on startup/replay");

  // Reset to visible so subsequent tests in this process start clean.
  const reset = createMockContext();
  await secondLoad.commands[TOOL_ACTIVITY_COMMAND].handler("show", reset.ctx);
  assert.ok(component.render(80).length > 0);
});

test("real pi loads extensions/tool-activity.ts without shortcut conflicts or startup errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "tool-activity-pi-smoke-"));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hideToolActivity: false }));
  const result = spawnSync(
    "pi",
    ["--mode", "rpc", "--no-session", "--no-extensions", "-e", join(ROOT, "extensions/tool-activity.ts")],
    {
      input: JSON.stringify({ type: "get_commands" }) + "\n",
      encoding: "utf8",
      env: { ...process.env, PI_CODING_AGENT_DIR: dir },
      timeout: 15_000,
    },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(result.stderr, /conflicts with built-in shortcut|Extension shortcut conflict/i);
  const response = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .find((entry) => entry.type === "response" && entry.command === "get_commands");
  assert.ok(response?.success, "get_commands succeeded in real pi");
  assert.ok(
    response.data.commands.some((command) => command.name === TOOL_ACTIVITY_COMMAND),
    "/tool-activity is registered in real pi",
  );
});
