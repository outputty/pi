import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import orchestrateSessionSteering, {
  STEER_SESSION_TOOL,
  estimateSteeringTokens,
  formatSteeringPromptBlock,
  parseSteeringMarkdown,
  renderSteeringWidgetLines,
} from "../extensions/session-steering.ts";

test("session-steering persists outside repo, reports token status, and auto-injects after compaction", async () => {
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
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  };

  orchestrateSessionSteering(pi, { OUTPUTTY_STEERING_DIR: steeringDir });

  const ctx = {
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
      theme: { fg: (_color, text) => text, bold: (text) => text },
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
  assert.match(statuses.at(-1)?.val ?? "", /steer: 1 \(\d+ tok\)/);

  // Add via /steer command
  await commands.get("steer").handler("Commit after each todo step", ctx);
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

  // Widget renders collapsed by default and toggles expanded on header click
  const widget = widgets.get("outputty-steering");
  assert.ok(widget, "mounts steering widget");
  const collapsedLines = widget.render();
  assert.equal(collapsedLines.length, 1);
  assert.match(collapsedLines[0], /Steering \(2 rules · \d+ tok\) \[▸ show\]/);

  const clickRes = widget.handleMouse({
    type: "click",
    button: "left",
    x: 5,
    y: 0,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.deepEqual(clickRes, { handled: true });
  assert.ok(renderRequests > 0);
  const expandedLines = widget.render();
  assert.equal(expandedLines.length, 3);
  assert.match(expandedLines[0], /\[▾ hide\]/);
  assert.match(expandedLines[1], /Always use MECE scouts/);
  assert.match(expandedLines[2], /Commit after each todo step/);

  assert.equal(renderSteeringWidgetLines([], { fg: (_c, t) => t, bold: (t) => t }).length, 0);

  // Remove and clear
  await commands.get("steer").handler("remove 1", ctx);
  assert.deepEqual(parseSteeringMarkdown(readFileSync(expectedFile, "utf8")), ["Commit after each todo step"]);
  await commands.get("steer").handler("clear", ctx);
  assert.equal(statuses.at(-1)?.val, undefined);
  assert.equal(widgets.has("outputty-steering"), false);
});
