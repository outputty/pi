import assert from "node:assert/strict";
import { describe, test } from "node:test";
import respondExtension, { AGENT_UPDATE_ENTRY_TYPE, clearRespondBridgeForTest } from "../extensions/respond.ts";

describe("respond extension", () => {
  test("appends live updates, validates input, renders entries/calls/results, and clears active bridge on session_shutdown", async () => {
    clearRespondBridgeForTest();
    const entries = [];
    const handlers = new Map();
    const entryRenderers = new Map();
    let respondTool;

    const parentPi = {
      on: (ev, fn) => handlers.set(ev, fn),
      registerTool: (def) => {
        if (def.name === "respond") respondTool = def;
      },
      registerEntryRenderer: (type, fn) => entryRenderers.set(type, fn),
      appendEntry: (type, data) => entries.push({ type, data }),
    };

    respondExtension(parentPi);
    assert.ok(respondTool);
    assert.ok(entryRenderers.has(AGENT_UPDATE_ENTRY_TYPE));

    const parentCtx = {
      hasUI: true,
      sessionManager: {
        getSessionId: () => "parent-1",
        getSessionFile: () => "/tmp/parent.jsonl",
        getSessionName: () => "builder",
      },
    };
    await handlers.get("session_start")({}, parentCtx);

    const emptyRes = await respondTool.execute("call-0", { message: "   " }, undefined, undefined, parentCtx);
    assert.equal(emptyRes.content[0].text, "Error: message required for respond");
    assert.equal(entries.length, 0);

    const mainRes = await respondTool.execute(
      "call-1",
      { message: "Starting layer 1", taskId: "1" },
      undefined,
      undefined,
      parentCtx,
    );
    assert.match(mainRes.content[0].text, /Sent update as builder \(#1\)/);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].type, AGENT_UPDATE_ENTRY_TYPE);
    assert.equal(entries[0].data.message, "Starting layer 1");

    const theme = {
      fg: (color, text) => `<${color}:${text}>`,
      bold: (text) => `*${text}*`,
    };
    const renderedEntry = entryRenderers.get(AGENT_UPDATE_ENTRY_TYPE)({ data: entries[0].data }, {}, theme).render(80);
    assert.equal(renderedEntry.length, 1);
    assert.match(renderedEntry[0], /\*builder\*.*#1.*Starting layer 1/);
    const renderedCall = respondTool.renderCall({ label: "reviewer", message: "Checking diff" }, theme).render(80);
    assert.match(renderedCall[0], /\*respond\*.*reviewer.*Checking diff/);
    const renderedErr = respondTool
      .renderResult({ content: [{ type: "text", text: "failed" }] }, {}, theme, { isError: true })
      .render(80);
    assert.equal(renderedErr[0], "<error:failed>");

    // Subagent without explicit parentSession falls back to activeForeground while parent is active.
    const childEntries = [];
    let childTool;
    const childPi = {
      on: () => {},
      registerTool: (def) => {
        if (def.name === "respond") childTool = def;
      },
      registerEntryRenderer: () => {},
      appendEntry: (type, data) => childEntries.push({ type, data }),
    };
    respondExtension(childPi);

    const childFallbackCtx = {
      hasUI: false,
      sessionManager: {
        getSessionId: () => "child-fallback",
        getSessionName: () => "scout#1",
      },
    };
    await childTool.execute("call-fb", { message: "Active fallback" }, undefined, undefined, childFallbackCtx);
    assert.equal(entries.length, 2);
    assert.equal(childEntries.length, 0);

    // Subagent with explicit parentSession routes by sessionFile.
    const childCtx = {
      hasUI: false,
      sessionManager: {
        getSessionId: () => "child-1",
        getSessionName: () => "reviewer#abc",
        getHeader: () => ({ parentSession: "/tmp/parent.jsonl" }),
      },
    };
    const childRes = await childTool.execute("call-2", { message: "Found 1 issue" }, undefined, undefined, childCtx);
    assert.match(childRes.content[0].text, /Sent update as reviewer#abc/);
    assert.equal(entries.length, 3);
    assert.equal(entries[2].data.sender, "reviewer#abc");
    assert.equal(entries[2].data.message, "Found 1 issue");

    // Shutting down the parent clears both bySessionFile and activeForeground without needing clearRespondBridgeForTest.
    await handlers.get("session_shutdown")({}, parentCtx);
    await childTool.execute("call-after", { message: "After shutdown" }, undefined, undefined, childCtx);
    await childTool.execute(
      "call-after-fb",
      { message: "Fallback after shutdown" },
      undefined,
      undefined,
      childFallbackCtx,
    );
    assert.equal(entries.length, 3);
    assert.equal(childEntries.length, 2);
    clearRespondBridgeForTest();
  });
});
