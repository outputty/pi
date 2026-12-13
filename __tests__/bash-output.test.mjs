import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import orchestrateBashOutput, { MAX_BYTES } from "../extensions/bash-output.ts";

// pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handler.
function loaded() {
  const handlers = {};
  orchestrateBashOutput({ on: (event, handler) => (handlers[event] = handler) });
  return (toolName, text, input = {}) => handlers.tool_result({ toolName, input, content: [{ type: "text", text }] });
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

test("a bash output over MAX_BYTES is trimmed in the middle to stay inline with the tail visible", async () => {
  const wideLines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}: ${"x".repeat(120)}`).join("\n");
  const result = await loaded()("bash", wideLines);
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.match(text, /bytes\) cut: rerun with a filter/);
  assert.ok(text.includes("line 120:"));
});

test("a read output over MAX_BYTES is capped with an offset continuation hint, while short reads pass unchanged", async () => {
  const call = loaded();
  assert.equal(await call("read", numbered(50)), undefined);
  const big = Array.from({ length: 120 }, (_, index) => `row ${index + 1}: ${"y".repeat(100)}`).join("\n");
  const result = await call("read", big, { offset: 10 });
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.match(text, /Use offset=\d+ to continue\./);
  assert.ok(text.startsWith("row 1:"));
});

test("bg_wait inlines completed child output from its result JSON and keeps the verdict tail under MAX_BYTES", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bash-output-wait-"));
  const archivePath = join(dir, "run.json");
  const bigFindings = Array.from({ length: 120 }, (_, index) => `finding ${index + 1}: ${"z".repeat(90)}`).join("\n");
  writeFileSync(archivePath, JSON.stringify({ results: [{ finalOutput: `${bigFindings}\nVERDICT: PASS` }] }));
  const result = await loaded()("bg_wait", `Waited 10s\nResult [abc]: ${archivePath}`);
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.ok(text.includes("--- Output [abc] ---"));
  assert.ok(text.endsWith("VERDICT: PASS"));
});

test("a short bash output and unrelated tools pass unchanged", async () => {
  const call = loaded();
  assert.equal((await call("bash", numbered(200))).content[0].text, numbered(200));
  assert.equal(await call("edit", numbered(500)), undefined);
});
