import assert from "node:assert/strict";
import { test } from "node:test";
import orchestrateOneEditPerFile from "../extensions/one-edit-per-file.ts";

// pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handlers.
function session() {
  const handlers = {};
  orchestrateOneEditPerFile({ on: (event, handler) => (handlers[event] = handler) });
  return {
    call: (toolName, input) => handlers.tool_call({ toolName, input }),
    result: (toolName, isError) => handlers.tool_result({ toolName, isError }),
  };
}

test("a second edit in a row of the same file is refused once, and the edit that follows it runs", async () => {
  const pi = session();
  assert.equal(await pi.call("edit", { path: "src/queries.ts" }), undefined);
  await pi.result("edit", false);
  const refused = await pi.call("edit", { path: "src/queries.ts" });
  assert.equal(refused.block, true);
  assert.match(
    refused.reason,
    /You edited src\/queries\.ts in your last call\. Put every remaining change to it into this one edit call/,
  );
  assert.equal(await pi.call("edit", { path: "src/queries.ts" }), undefined);
});

test("an edit after another file, another tool or a failed edit of the same file runs", async () => {
  const pi = session();
  await pi.call("edit", { path: "a.ts" });
  await pi.result("edit", false);
  assert.equal(await pi.call("edit", { path: "b.ts" }), undefined);
  await pi.result("edit", false);
  await pi.call("read", { path: "b.ts" });
  await pi.result("read", false);
  assert.equal(await pi.call("edit", { path: "b.ts" }), undefined);
  // The oldText did not match, so the next edit of b.ts is a retry.
  await pi.result("edit", true);
  assert.equal(await pi.call("edit", { path: "b.ts" }), undefined);
});
