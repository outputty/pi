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
  parseSteeringRules,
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
      theme: { fg: (color, text) => (color === "dim" ? `<dim>${text}</dim>` : text), bold: (text) => text },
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

  // Widget renders collapsed with ● attention indicator after change, then ○ once toggled/viewed
  const widget = widgets.get("outputty-steering");
  assert.ok(widget, "mounts steering widget");
  const collapsedLines = widget.render(50);
  assert.equal(collapsedLines.length, 1);
  assert.match(collapsedLines[0], /^● Steering \(2 rules · \d+ tok\).*\[▸ show\]/);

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
  const expandedLines = widget.render(50);
  assert.match(expandedLines[0], /<dim>○ <\/dim>Steering.*\[▾ hide\]/);
  assert.match(expandedLines[1], /1\. \[x\] Always use MECE scouts/);
  assert.match(expandedLines[2], /2\. \[x\] Commit after each todo step/);
  assert.ok(expandedLines.length >= 4, "wraps long steering rule across multiple lines");

  // Clicking a rule row (or wrapped continuation row) disables it immediately in disk + prompt
  const toggleClick = widget.handleMouse({
    type: "click",
    button: "left",
    x: 10,
    y: 3,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.deepEqual(toggleClick, { handled: true });
  const toggledLines = widget.render(50);
  assert.match(toggledLines[0], /1\/2 rules/);
  assert.match(toggledLines[2], /<dim>  2\. \[ \] Commit after/);

  const parsedStates = parseSteeringRules(readFileSync(expectedFile, "utf8"));
  assert.deepEqual(
    parsedStates.map((r) => r.enabled),
    [true, false],
  );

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
  const scrolled = renderSteeringWidgetLines(
    manyRules,
    { fg: (_c, t) => t, bold: (t) => t },
    {
      expanded: true,
      maxRows: 4,
      scrollOffset: 2,
      width: 60,
    },
  );
  assert.match(scrolled[1], /▲ 2 above/);
  assert.match(scrolled[scrolled.length - 1], /▼ \d+ more/);

  assert.equal(renderSteeringWidgetLines([], { fg: (_c, t) => t, bold: (t) => t }).length, 0);

  // Remove and clear
  await commands.get("steer").handler("remove 1", ctx);
  assert.equal(parseSteeringMarkdown(readFileSync(expectedFile, "utf8")).length, 1);
  await commands.get("steer").handler("clear", ctx);
  assert.equal(statuses.at(-1)?.val, undefined);
  assert.equal(widgets.has("outputty-steering"), false);
});
