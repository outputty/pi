import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import outputtyExtension from "../extensions/outputty/index.ts";
import { layoutSteeringPanel, outputtyTabBadges } from "../extensions/outputty/panel.ts";
import {
  STEER_SESSION_TOOL,
  estimateSteeringTokens,
  formatSteeringPromptBlock,
  parseSteeringMarkdown,
  parseSteeringRules,
} from "../extensions/outputty/steering.ts";

test("session-steering persists outside repo, shares unified outputty widget tabs, and auto-injects after compaction", async () => {
  const steeringDir = mkdtempSync(join(tmpdir(), "outputty-steer-"));
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  const statuses = [];
  const widgets = new Map();
  let renderRequests = 0;
  const notifications = [];
  const entries = [];

  const pi = {
    on: (event, fn) => handlers.set(event, fn),
    registerTool: (def) => tools.set(def.name, def),
    registerCommand: (name, def) => commands.set(name, def),
    registerMcpServer: () => {},
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  };

  outputtyExtension(pi, {
    env: { OUTPUTTY_STEERING_DIR: steeringDir },
    ensureDaemon: async () => ({ ok: false, missing: "piqado offline in steering test" }),
  });

  const ctx = {
    cwd: steeringDir,
    sessionManager: {
      getSessionId: () => "sess-abc-123",
      getBranch: () => entries,
    },
    ui: {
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
    },
  };

  await handlers.get("session_start")({}, ctx);
  assert.equal(statuses.at(-1)?.val, undefined);

  // Add via steer_session tool (after user confirmation)
  const steerTool = tools.get(STEER_SESSION_TOOL);
  assert.ok(steerTool, "registers steer_session");
  const addRes = await steerTool.execute(
    "call-1",
    { action: "add", rule: "Always use MECE scouts" },
    undefined,
    undefined,
    ctx,
  );
  assert.equal(addRes.details.added, true);
  assert.equal(addRes.details.rules.length, 1);

  const expectedFile = join(steeringDir, "sess-abc-123.md");
  assert.ok(existsSync(expectedFile), "writes steering file outside repo");
  assert.deepEqual(parseSteeringMarkdown(readFileSync(expectedFile, "utf8")), ["Always use MECE scouts"]);
  assert.equal(statuses.at(-1)?.val, undefined, "does not duplicate counts into footer status");

  // Add via /steer command
  await commands
    .get("steer")
    .handler("Commit after each todo step with a very clear explanation that wraps across lines", ctx);
  assert.match(notifications.at(-1)?.msg ?? "", /Saved steering rule/);

  // Compaction includes steering rules in customInstructions, and next turn injects into systemPrompt
  const compactEvent = { customInstructions: "Keep branch state." };
  await handlers.get("session_before_compact")(compactEvent, ctx);
  assert.match(compactEvent.customInstructions, /Always use MECE scouts/);
  assert.match(compactEvent.customInstructions, /Commit after each todo step/);

  const beforeStart = await handlers.get("before_agent_start")({ systemPrompt: "Base prompt." }, ctx);
  assert.match(beforeStart.systemPrompt, /^Base prompt\./);
  assert.match(beforeStart.systemPrompt, /## Session Steering \(Persisted User Overrides\)/);
  assert.match(beforeStart.systemPrompt, /Always use MECE scouts/);
  assert.match(beforeStart.systemPrompt, /Commit after each todo step/);
  assert.ok(estimateSteeringTokens(["Always use MECE scouts"]) > 0);
  assert.match(formatSteeringPromptBlock(["Rule A"]), /- Rule A/);

  // Unified widget renders collapsed with orange ● attention indicator on Steering tab, then expands on tab click
  const widget = widgets.get("outputty");
  assert.ok(widget, "mounts unified outputty widget");
  const collapsedLines = widget.render(180);
  assert.equal(collapsedLines.length, 1);
  assert.match(collapsedLines[0], /<warning>● Steering \(2 · \d+ tok\)<\/warning>/);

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
  const clickSteeringTab = widget.handleMouse({
    type: "click",
    button: "left",
    x: tabInfo.steeringRange[0] + 1,
    y: 0,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.deepEqual(clickSteeringTab, { handled: true });
  assert.ok(renderRequests > 0);
  const expandedLines = widget.render(160);
  assert.match(expandedLines[0], /▾ Steering \(2 · \d+ tok\)/);
  assert.match(expandedLines[1], /1\. \[x\] Always use MECE scouts/);
  assert.match(expandedLines[2], /2\. \[x\] Commit after each todo step/);
  assert.equal(
    layoutSteeringPanel(
      [
        { text: "Always use MECE scouts", enabled: true },
        { text: "Commit after each todo step with a very clear explanation that wraps across lines", enabled: true },
      ],
      { fg: (_c, t) => t, bold: (t) => t },
      { width: 50 },
    ).lines.length >= 3,
    true,
    "wraps long steering rule across multiple lines",
  );

  // Clicking a rule row disables it immediately in disk + prompt
  const toggleClick = widget.handleMouse({
    type: "click",
    button: "left",
    x: 10,
    y: 2,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.deepEqual(toggleClick, { handled: true });
  const toggledLines = widget.render(160);
  assert.match(toggledLines[0], /1\/2 ·/);
  assert.match(toggledLines[2], /<dim>  2\. \[ \] Commit after/);
  assert.deepEqual(
    parseSteeringRules(readFileSync(expectedFile, "utf8")).map((r) => r.enabled),
    [true, false],
  );

  // Clicking the selected Steering tab again collapses the panel back to 1 line
  const openTabInfo = outputtyTabBadges({
    activePanel: "steering",
    counts: { open: 0, blocking: 0 },
    todos: [],
    rules: parseSteeringRules(readFileSync(expectedFile, "utf8")),
  });
  const collapseClick = widget.handleMouse({
    type: "click",
    button: "left",
    x: openTabInfo.steeringRange[0] + 1,
    y: 0,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.deepEqual(collapseClick, { handled: true });
  assert.equal(widget.render(160).length, 1);

  // Disabled rule is immediately omitted from prompt injection
  const afterTogglePrompt = await handlers.get("before_agent_start")({ systemPrompt: "Base." }, ctx);
  assert.match(afterTogglePrompt.systemPrompt, /Always use MECE scouts/);
  assert.doesNotMatch(afterTogglePrompt.systemPrompt, /Commit after each todo step/);

  // Re-enable via /steer toggle 2
  await commands.get("steer").handler("toggle 2", ctx);
  const reEnabledPrompt = await handlers.get("before_agent_start")({ systemPrompt: "Base." }, ctx);
  assert.match(reEnabledPrompt.systemPrompt, /Commit after each todo step/);

  // Scrolling works when many wrapped lines exceed maxRows
  const manyRules = Array.from({ length: 12 }, (_, i) => `Rule ${i + 1} with enough words to render`);
  const scrolled = layoutSteeringPanel(
    manyRules,
    { fg: (_c, t) => t, bold: (t) => t },
    {
      maxRows: 4,
      scrollOffset: 2,
      width: 60,
    },
  );
  assert.match(scrolled.lines[0], /▲ 2 above/);
  assert.match(scrolled.lines[scrolled.lines.length - 1], /▼ \d+ more/);

  // Clear rules cleanly
  await commands.get("steer").handler("clear", ctx);
  assert.equal(statuses.at(-1)?.val, undefined);
  await handlers.get("session_shutdown")({}, ctx);
});
