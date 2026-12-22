import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { OutputtyDeps } from "../extensions/lib/deps.ts";
import { AGENT_UPDATE_ENTRY_TYPE, attachRespond, RESPOND_TOOL_NAME } from "../extensions/respond.ts";

function createRespondInstance(respondBus = createEventBus(), now = () => 1_700_000_000_000) {
  const entries: Array<{ type: string; data: any }> = [];
  const handlers = new Map<string, (ev: any, ctx: any) => any>();
  const entryRenderers = new Map<string, (entry: any, opts: any, theme: any) => any>();
  let tool: any;

  attachRespond(
    {
      on: (ev: string, fn: any) => handlers.set(ev, fn),
      registerTool: (def: any) => {
        if (def.name === RESPOND_TOOL_NAME) tool = def;
      },
      registerEntryRenderer: (type: string, fn: any) => entryRenderers.set(type, fn),
      appendEntry: (type: string, data: any) => entries.push({ type, data }),
    } as any,
    { respondBus, now } as unknown as OutputtyDeps,
  );

  return { entries, handlers, entryRenderers, tool };
}

describe("respond extension", () => {
  test("routes parent updates, subagent parentSession and foreground fallback over isolated respondBus, validates empty input, and cleans up on session_shutdown", async () => {
    const respondBus = createEventBus();
    const otherBus = createEventBus();
    const parent = createRespondInstance(respondBus);
    const otherParent = createRespondInstance(otherBus);
    const child = createRespondInstance(respondBus);

    assert.ok(parent.tool);
    assert.ok(parent.entryRenderers.has(AGENT_UPDATE_ENTRY_TYPE));

    const parentCtx = {
      hasUI: true,
      sessionManager: {
        getSessionId: () => "parent-1",
        getSessionFile: () => "/tmp/parent.jsonl",
        getSessionName: () => "builder",
      },
    };
    await parent.handlers.get("session_start")?.({}, parentCtx);
    await otherParent.handlers.get("session_start")?.(
      {},
      {
        hasUI: true,
        sessionManager: {
          getSessionId: () => "other-1",
          getSessionFile: () => "/tmp/other.jsonl",
          getSessionName: () => "other",
        },
      },
    );

    // Empty/whitespace message returns isError: true and emits nothing.
    const emptyRes = await parent.tool.execute("call-0", { message: "   " }, undefined, undefined, parentCtx);
    assert.equal(emptyRes.isError, true);
    assert.equal(emptyRes.content[0].text, "Error: message required for respond");
    assert.equal(parent.entries.length, 0);

    // Main agent update appends directly to parent entries.
    const mainRes = await parent.tool.execute(
      "call-1",
      { message: "Starting layer 1", taskId: "1" },
      undefined,
      undefined,
      parentCtx,
    );
    assert.match(mainRes.content[0].text, /Sent update as builder \(#1\)/);
    assert.equal(parent.entries.length, 1);
    assert.equal(parent.entries[0].type, AGENT_UPDATE_ENTRY_TYPE);
    assert.equal(parent.entries[0].data.message, "Starting layer 1");
    assert.equal(parent.entries[0].data.timestamp, 1_700_000_000_000);

    // Subagent without explicit parentSession falls back to active foreground parent on the same bus.
    const childFallbackCtx = {
      hasUI: false,
      sessionManager: {
        getSessionId: () => "child-fallback",
        getSessionName: () => "scout#1",
      },
    };
    const fbRes = await child.tool.execute(
      "call-fb",
      { message: "Active fallback" },
      undefined,
      undefined,
      childFallbackCtx,
    );
    assert.doesNotMatch(fbRes.content[0].text, /no parent UI bridge/);
    assert.equal(parent.entries.length, 2);
    assert.equal(child.entries.length, 0);
    assert.equal(otherParent.entries.length, 0);

    // Subagent with explicit parentSession routes by sessionFile.
    const childCtx = {
      hasUI: false,
      sessionManager: {
        getSessionId: () => "child-1",
        getSessionName: () => "reviewer#abc",
        getHeader: () => ({ parentSession: "/tmp/parent.jsonl" }),
      },
    };
    const childRes = await child.tool.execute("call-2", { message: "Found 1 issue" }, undefined, undefined, childCtx);
    assert.match(childRes.content[0].text, /Sent update as reviewer#abc/);
    assert.equal(parent.entries.length, 3);
    assert.equal(parent.entries[2].data.sender, "reviewer#abc");
    assert.equal(parent.entries[2].data.message, "Found 1 issue");

    // Depth-2 subagent whose parentSession is a headless child (even with empty getSessionId) falls back to foreground UI.
    const grandCtx = {
      hasUI: false,
      sessionManager: {
        getSessionName: () => "nested-scout",
        getHeader: () => ({ parentSession: "/tmp/headless-child.jsonl" }),
      },
    };
    const grandRes = await child.tool.execute("call-d2", { message: "Depth-2 update" }, undefined, undefined, grandCtx);
    assert.doesNotMatch(grandRes.content[0].text, /no parent UI bridge/);
    assert.equal(parent.entries.length, 4);
    assert.equal(parent.entries[3].data.message, "Depth-2 update");

    // Shutting down parent tears down both exact parentSession listener and foreground stack.
    await parent.handlers.get("session_shutdown")?.({}, parentCtx);
    const afterExact = await child.tool.execute(
      "call-after",
      { message: "After shutdown" },
      undefined,
      undefined,
      childCtx,
    );
    const afterFallback = await child.tool.execute(
      "call-after-fb",
      { message: "Fallback after shutdown" },
      undefined,
      undefined,
      childFallbackCtx,
    );
    assert.match(afterExact.content[0].text, /no parent UI bridge/);
    assert.match(afterFallback.content[0].text, /no parent UI bridge/);
    assert.equal(parent.entries.length, 4);
    assert.equal(child.entries.length, 2);
    assert.equal(otherParent.entries.length, 0);
  });

  test("pi-tui Text and TruncatedText renderers enforce visibleWidth <= width across narrow and wide viewports", () => {
    const inst = createRespondInstance();
    const theme = {
      fg: (color: string, text: string) => `<${color}:${text}>`,
      bold: (text: string) => `*${text}*`,
    };
    const plainTheme = {
      fg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    };

    const entryRenderer = inst.entryRenderers.get(AGENT_UPDATE_ENTRY_TYPE)!;
    const wideEntry = entryRenderer(
      { data: { sender: "builder", taskId: "1", message: "Starting layer 1" } },
      {},
      theme,
    ).render(80);
    assert.equal(wideEntry.length, 1);
    assert.match(wideEntry[0], /\*builder\*.*#1.*Starting layer 1/);

    const wideCall = inst.tool.renderCall({ label: "reviewer", message: "Checking diff" }, theme).render(80);
    assert.match(wideCall[0], /\*respond\*.*reviewer.*Checking diff/);

    const errResult = inst.tool
      .renderResult({ content: [{ type: "text", text: "failed" }] }, {}, theme, { isError: true })
      .render(80);
    assert.equal(errResult[0].trimEnd(), "<error:failed>");
    assert.ok(visibleWidth(errResult[0]) <= 80);

    for (const width of [24, 40, 80]) {
      const entryLines = entryRenderer(
        { data: { sender: "reviewer-long-name", taskId: "99", message: `Line 1\nLine 2 ${"x".repeat(140)}` } },
        {},
        plainTheme,
      ).render(width);
      assert.ok(entryLines.length >= 1);
      for (const line of entryLines) {
        assert.ok(visibleWidth(line) <= width, `entry line overflowed width ${width}: ${visibleWidth(line)}`);
      }

      const callLines = inst.tool
        .renderCall({ label: "reviewer", message: `Multi\nline ${"a".repeat(120)}` }, plainTheme)
        .render(width);
      assert.equal(callLines.length, 1);
      assert.ok(
        visibleWidth(callLines[0]) <= width,
        `renderCall overflowed width ${width}: ${visibleWidth(callLines[0])}`,
      );

      const resLines = inst.tool
        .renderResult({ content: [{ type: "text", text: `Sent update ${"b".repeat(120)}` }] }, {}, plainTheme, {
          isError: false,
        })
        .render(width);
      assert.equal(resLines.length, 1);
      assert.ok(
        visibleWidth(resLines[0]) <= width,
        `renderResult overflowed width ${width}: ${visibleWidth(resLines[0])}`,
      );
    }
  });
});
