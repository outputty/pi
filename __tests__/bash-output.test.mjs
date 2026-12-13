import assert from "node:assert/strict";
import { test } from "node:test";
import orchestrateBashOutput from "../extensions/bash-output.ts";

// pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handler.
function loaded() {
  const handlers = {};
  orchestrateBashOutput({ on: (event, handler) => (handlers[event] = handler) });
  return (toolName, text) => handlers.tool_result({ toolName, content: [{ type: "text", text }] });
}

const numbered = (count) => Array.from({ length: count }, (_, index) => "line " + (index + 1)).join("\n");

test("a bash output over 200 lines keeps its first 20 and last 40 lines and says how many went", async () => {
  const result = await loaded()("bash", numbered(500));
  const lines = result.content[0].text.split("\n");
  assert.equal(lines.length, 61);
  assert.equal(lines[19], "line 20");
  assert.match(lines[20], /^\[440 lines cut: rerun with a filter, such as \| rg <pattern> or \| tail -n <k>/);
  assert.equal(lines.at(-1), "line 500");
});

test("a short bash output and other tools' results pass unchanged", async () => {
  const call = loaded();
  assert.equal((await call("bash", numbered(200))).content[0].text, numbered(200));
  assert.equal(await call("read", numbered(500)), undefined);
});
