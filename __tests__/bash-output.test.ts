import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import orchestrateBashOutput, {
  MAX_BYTES,
  READ_BUDGET_WARN_BYTES,
  cutOutput,
  cutReadOutput,
} from "../extensions/bash-output.ts";

function loaded() {
  const handlers = {};
  orchestrateBashOutput({ on: (event, handler) => (handlers[event] = handler) });
  const call = (toolName, text, input = {}, ctx = undefined) =>
    handlers.tool_result({ toolName, input, content: [{ type: "text", text }] }, ctx);
  call.emit = (event, payload = {}, ctx = undefined) => handlers[event]?.(payload, ctx);
  return call;
}

const numbered = (count) => Array.from({ length: count }, (_, index) => "line " + (index + 1)).join("\n");

test("a bash output under MAX_BYTES passes unchanged even when it has over 200 short lines", async () => {
  const shortLines = numbered(250);
  assert.ok(Buffer.byteLength(shortLines, "utf8") <= MAX_BYTES);
  const result = await loaded()("bash", shortLines);
  assert.equal(result.content[0].text, shortLines);
});

test("bash and codemode outputs over MAX_BYTES stay inline, surface failure lines, and save full logs", async () => {
  const middle = Array.from({ length: 140 }, (_, index) =>
    index === 55
      ? " ❯ __tests__/writes/history.test.ts (3 tests | 1 failed)"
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
  assert.equal(readFileSync(savedMatch[1], "utf8"), middle);

  const codemodeRes = await loaded()("codemode", middle);
  assert.ok(Buffer.byteLength(codemodeRes.content[0].text, "utf8") <= MAX_BYTES);
  assert.match(codemodeRes.content[0].text, /full output saved to /);
});

test("single huge lines and read paging respect MAX_BYTES and UTF-8 boundaries", async () => {
  const singleHugeLine = JSON.stringify({ data: "😀".repeat(4000) });
  const cut = cutOutput(singleHugeLine);
  assert.ok(Buffer.byteLength(cut, "utf8") <= MAX_BYTES);
  assert.match(cut, /lines \(\d+ bytes\) cut/);

  const readSingle = cutReadOutput("a".repeat(20_000), 5);
  assert.ok(Buffer.byteLength(readSingle, "utf8") <= MAX_BYTES);
  assert.match(readSingle, /Truncated line 5 .* Use offset=6, limit=120/);

  const call = loaded();
  assert.equal(await call("read", numbered(50)), undefined);
  const big = Array.from({ length: 120 }, (_, index) => `row ${index + 1}: ${"y".repeat(100)}`).join("\n");
  const result = await call("read", big, { offset: 10 });
  assert.ok(Buffer.byteLength(result.content[0].text, "utf8") <= MAX_BYTES);
  assert.match(result.content[0].text, /Use offset=\d+, limit=120 for the next slice\./);
  assert.ok(result.content[0].text.startsWith("row 1:"));
});

test(".pi/setup.json limits.toolOutputMaxBytes overrides MAX_BYTES", async () => {
  const repo = mkdtempSync(join(tmpdir(), "bash-out-limit-"));
  try {
    mkdirSync(join(repo, ".pi"), { recursive: true });
    writeFileSync(join(repo, ".pi", "setup.json"), JSON.stringify({ limits: { toolOutputMaxBytes: 1_500 } }));
    const result = await loaded()("bash", "row ".repeat(800), {}, { cwd: repo });
    assert.ok(Buffer.byteLength(result.content[0].text, "utf8") <= 1_500);
    assert.match(result.content[0].text, /full output saved to /);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("cumulative read bytes trigger budget warning (even near MAX_BYTES), repeat after 100KB, and reset on compact/start", async () => {
  const call = loaded();
  const nearCapChunk = "c".repeat(MAX_BYTES - 10);
  const needed = Math.ceil(READ_BUDGET_WARN_BYTES / (MAX_BYTES - 10));
  let lastResult;
  for (let count = 0; count < needed; count += 1) {
    lastResult = await call("read", nearCapChunk, { path: `file-${count}.txt` });
  }
  assert.ok(lastResult, "expected budget warning once cumulative read bytes cross threshold");
  assert.match(lastResult.content[0].text, /\[Context budget: ~\d+ KB read this session/);
  assert.ok(Buffer.byteLength(lastResult.content[0].text, "utf8") <= MAX_BYTES);

  // Next 100 KB triggers another warning.
  let repeat;
  for (let i = 0; i < 14; i += 1) {
    const res = await call("read", nearCapChunk, { path: `step-${i}.txt` });
    if (res) repeat = res;
  }
  assert.ok(repeat && /Context budget/.test(repeat.content[0].text));

  call.emit("session_compact");
  assert.equal(await call("read", nearCapChunk, { path: "fresh.txt" }), undefined);
  assert.equal(await call("edit", numbered(500)), undefined);
});
