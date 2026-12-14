import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

test("a bash output under MAX_BYTES passes unchanged even when it has over 200 short lines", async () => {
  const shortLines = numbered(250);
  assert.ok(Buffer.byteLength(shortLines, "utf8") <= MAX_BYTES);
  const result = await loaded()("bash", shortLines);
  assert.equal(result.content[0].text, shortLines);
});

test("a bash output over MAX_BYTES stays inline, surfaces cut failure lines, and saves the full output to disk", async () => {
  const middle = Array.from({ length: 140 }, (_, index) =>
    index === 55
      ? " ❯ __tests__/kernel/sql/postgres/writes/history.test.ts (3 tests | 1 failed)"
      : index === 56
        ? "   × writes history rows in order"
        : `line ${index + 1}: ${"x".repeat(120)}`,
  ).join("\n");
  const result = await loaded()("bash", middle);
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.ok(text.includes("line 140:"));
  assert.ok(text.includes("history.test.ts"));
  assert.ok(text.includes("× writes history rows in order"));
  const savedMatch = text.match(/full output saved to ([^\s]+)/);
  assert.ok(savedMatch, "expected saved output path in cut note");
  assert.ok(existsSync(savedMatch[1]));
  assert.equal(readFileSync(savedMatch[1], "utf8"), middle);
});

test("a codemode output over MAX_BYTES is also capped and saved to disk", async () => {
  const big = Array.from({ length: 140 }, (_, index) => `row ${index + 1}: ${"q".repeat(100)}`).join("\n");
  const result = await loaded()("codemode", big);
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.match(text, /full output saved to /);
  assert.ok(text.includes("row 140:"));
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
