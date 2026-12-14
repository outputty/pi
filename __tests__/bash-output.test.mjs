import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import orchestrateBashOutput, { MAX_BYTES, READ_BUDGET_WARN_BYTES } from "../extensions/bash-output.ts";

// pi has no way to run one tool call without a model, so this stands in for pi's extension API and keeps the handler.
function loaded() {
  const handlers = {};
  orchestrateBashOutput({ on: (event, handler) => (handlers[event] = handler) });
  const call = (toolName, text, input = {}, ctx = undefined) =>
    handlers.tool_result({ toolName, input, content: [{ type: "text", text }] }, ctx);
  call.emit = (event, payload = {}) => handlers[event]?.(payload);
  return call;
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

test("a targeted read over MAX_BYTES returns exact lines with an offset/limit hint, while short reads pass unchanged", async () => {
  const call = loaded();
  assert.equal(await call("read", numbered(50)), undefined);
  const big = Array.from({ length: 120 }, (_, index) => `row ${index + 1}: ${"y".repeat(100)}`).join("\n");
  const result = await call("read", big, { offset: 10 });
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.match(text, /Use offset=\d+, limit=120 for the next slice\./);
  assert.ok(text.startsWith("row 1:"));
});

test("a wide offset=1 read of a large TypeScript file returns head lines plus a full-file symbol outline from disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bash-output-outline-"));
  const filePath = join(dir, "engine.ts");
  const header = Array.from({ length: 55 }, (_, index) => `// header comment line ${index + 1}`).join("\n");
  const functions = Array.from(
    { length: 24 },
    (_, index) =>
      `export function handleStep${index + 1}(input: string): string {\n${`  const padded = "${"x".repeat(120)}";\n`.repeat(4)}  return input + padded;\n}\n`,
  ).join("\n");
  const fullSource = `${header}\n\n${functions}`;
  assert.ok(Buffer.byteLength(fullSource, "utf8") > MAX_BYTES);
  writeFileSync(filePath, fullSource);

  const call = loaded();
  // Simulate Pi truncating its own read output before passing to tool_result; the outline still sees the tail on disk.
  const partialFromPi = fullSource.slice(0, 12_000) + "\n\n[100 more lines in file. Use offset=150 to continue.]";
  const result = await call("read", partialFromPi, { path: "engine.ts" }, { cwd: dir });
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.ok(text.includes("// header comment line 1"));
  assert.ok(text.includes("[Outline of lines "));
  assert.ok(text.includes("export function handleStep1("));
  assert.ok(text.includes("export function handleStep24("));
  assert.doesNotMatch(text, /Use offset=\d+ to continue\./);

  // A narrow limit<=150 read on the same file returns exact lines instead of an outline.
  const narrow = await call("read", partialFromPi, { path: "engine.ts", offset: 1, limit: 120 }, { cwd: dir });
  assert.ok(!narrow.content[0].text.includes("[Outline of lines "));
  assert.match(narrow.content[0].text, /Use offset=\d+, limit=120 for the next slice\./);
});

test("a wide offset=1 read of a large markdown file outlines headings and ignores comments inside fenced blocks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bash-output-md-"));
  const filePath = join(dir, "guide.md");
  const intro = Array.from({ length: 55 }, (_, index) => `Intro paragraph line ${index + 1}: ${"a".repeat(120)}`).join(
    "\n",
  );
  const sections = [
    "## Architecture",
    "```bash\n# not a heading inside code fence\n```",
    "### Storage",
    "## Validation",
    "## Rollout",
    "## Metrics",
  ].join("\n" + "body ".repeat(80) + "\n");
  const fullDoc = `${intro}\n\n${sections}`;
  assert.ok(Buffer.byteLength(fullDoc, "utf8") > MAX_BYTES);
  writeFileSync(filePath, fullDoc);

  const result = await loaded()("read", fullDoc, { path: "guide.md" }, { cwd: dir });
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.ok(text.includes("## Architecture"));
  assert.ok(text.includes("## Metrics"));
  assert.ok(!text.includes("# not a heading inside code fence"));
});

test("a wide offset=1 read of a large plain-text log with no declarations falls back to a normal head slice", async () => {
  const plainLog = Array.from(
    { length: 140 },
    (_, index) => `2026-12-14 INFO row ${index + 1}: ${"z".repeat(90)}`,
  ).join("\n");
  const result = await loaded()("read", plainLog, { path: "app.log" });
  const text = result.content[0].text;
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
  assert.ok(!text.includes("[Outline of lines "));
  assert.match(text, /Use offset=\d+, limit=120 for the next slice\./);
});

test("cumulative read bytes trigger a non-blocking budget warning at 350 KB, stay under MAX_BYTES, and reset on compact", async () => {
  const call = loaded();
  const chunk = "c".repeat(8_000);
  const needed = Math.ceil(READ_BUDGET_WARN_BYTES / 8_000);
  let lastResult;
  for (let count = 0; count < needed; count += 1) {
    lastResult = await call("read", chunk, { path: `file-${count}.txt` });
  }
  assert.ok(lastResult, "expected budget warning once cumulative read bytes cross threshold");
  assert.match(lastResult.content[0].text, /\[Context budget: ~\d+ KB read this session/);
  assert.ok(Buffer.byteLength(lastResult.content[0].text, "utf8") <= MAX_BYTES);

  // Next small read stays quiet until the next 100 KB step.
  assert.equal(await call("read", "short\n", { path: "tiny.txt" }), undefined);

  // Compaction resets the session read budget.
  call.emit("session_compact");
  assert.equal(await call("read", chunk, { path: "fresh.txt" }), undefined);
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
