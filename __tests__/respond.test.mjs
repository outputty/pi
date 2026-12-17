import assert from "node:assert/strict";
import { describe, test } from "node:test";
import respondExtension, { AGENT_UPDATE_ENTRY_TYPE, clearRespondBridgeForTest } from "../extensions/respond.ts";

describe("respond extension", () => {
  test("appends live updates for main agent and routes subagent updates to parent", async () => {
    clearRespondBridgeForTest();
    const entries = [];
    const handlers = new Map();
    let respondTool;

    const parentPi = {
      on: (ev, fn) => handlers.set(ev, fn),
      registerTool: (def) => {
        if (def.name === "respond") respondTool = def;
      },
      registerEntryRenderer: () => {},
      appendEntry: (type, data) => entries.push({ type, data }),
    };

    respondExtension(parentPi);
    assert.ok(respondTool);

    const parentCtx = {
      hasUI: true,
      sessionManager: {
        getSessionId: () => "parent-1",
        getSessionFile: () => "/tmp/parent.jsonl",
        getSessionName: () => "builder",
      },
    };
    await handlers.get("session_start")({}, parentCtx);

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

    // Subagent in same process routes to parent's appendEntry
    let childTool;
    const childPi = {
      on: () => {},
      registerTool: (def) => {
        if (def.name === "respond") childTool = def;
      },
      registerEntryRenderer: () => {},
      appendEntry: () => {
        throw new Error("child appendEntry should not be called when parent bridge exists");
      },
    };
    respondExtension(childPi);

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
    assert.equal(entries.length, 2);
    assert.equal(entries[1].data.sender, "reviewer#abc");
    assert.equal(entries[1].data.message, "Found 1 issue");

    await handlers.get("session_shutdown")({}, parentCtx);
    clearRespondBridgeForTest();
  });
});
