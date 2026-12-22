import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  CODEMODE_MAX_BYTES,
  MAX_BYTES,
  READ_BUDGET_WARN_BYTES,
  appendReadBudgetNote,
  attachOutputCap,
  cutOutput,
  cutReadOutput,
} from "../extensions/bash-output.ts";
import type { OutputtyDeps } from "../extensions/lib/deps.ts";
import { createRepoConfigPort } from "../skills/build/scripts/lib/setup.ts";

function loaded() {
  const handlers: Record<string, (event: any, ctx?: any) => any> = {};
  attachOutputCap(
    {
      on: (event: string, handler: any) => {
        handlers[event] = handler;
      },
    } as any,
    { config: createRepoConfigPort() } as OutputtyDeps,
  );
  const call = (toolName: string, text: string, input: Record<string, unknown> = {}, ctx?: any, isError = false) =>
    handlers.tool_result({ toolName, input, isError, content: [{ type: "text", text }] }, ctx);
  call.emit = (event: string, payload: Record<string, unknown> = {}, ctx?: any) => handlers[event]?.(payload, ctx);
  return call;
}

const numbered = (count: number) => Array.from({ length: count }, (_, index) => "line " + (index + 1)).join("\n");

test("a bash output under MAX_BYTES passes unchanged even when it has over 200 short lines", () => {
  const shortLines = numbered(250);
  assert.ok(Buffer.byteLength(shortLines, "utf8") <= MAX_BYTES);
  const result = loaded()("bash", shortLines);
  assert.equal(result, undefined);
});

test("bash and codemode outputs over MAX_BYTES cap via truncateHead/truncateTail, surface failure lines, and write overflow logs", () => {
  const middle = Array.from({ length: 140 }, (_, index) =>
    index === 55
      ? " ❯ __tests__/writes/history.test.ts (3 tests | 1 failed)"
      : index === 56
        ? "   × writes history rows in order"
        : `line ${index + 1}: ${"x".repeat(120)}`,
  ).join("\n");
  const savedPaths: string[] = [];
  try {
    const result = loaded()("bash", middle);
    const text = result.content[0].text;
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_BYTES);
    assert.ok(text.includes("line 1:"));
    assert.ok(text.includes("line 140:"));
    assert.ok(text.includes("history.test.ts"));
    assert.ok(text.includes("× writes history rows in order"));
    const savedMatch = text.match(/full output saved to ([^\s]+)/);
    assert.ok(savedMatch, "expected saved output path in cut note");
    savedPaths.push(savedMatch[1]);
    assert.equal(readFileSync(savedMatch[1], "utf8"), middle);

    // codemode keeps medium batches (<= 24 KB) inline and caps larger batches at CODEMODE_MAX_BYTES.
    assert.equal(loaded()("codemode", middle), undefined);
    const largeCodemode = `${middle}\n${middle}`;
    const codemodeRes = loaded()("codemode", largeCodemode);
    const cmText = codemodeRes.content[0].text;
    assert.ok(Buffer.byteLength(cmText, "utf8") <= CODEMODE_MAX_BYTES);
    const cmMatch = cmText.match(/full output saved to ([^\s]+)/);
    assert.ok(cmMatch, "expected saved output path in codemode cut note");
    savedPaths.push(cmMatch[1]);
    assert.equal(readFileSync(cmMatch[1], "utf8"), largeCodemode);
  } finally {
    for (const p of savedPaths) rmSync(p, { force: true });
  }
});

test("single huge lines, UTF-8 boundaries, read paging, structuredContent sync, and read isError ignore", () => {
  const singleHugeLine = JSON.stringify({ data: "😀".repeat(4000) });
  const cut = cutOutput(singleHugeLine);
  assert.ok(Buffer.byteLength(cut, "utf8") <= MAX_BYTES);
  assert.match(cut, /lines \(\d+ bytes\) cut/);

  const readSingle = cutReadOutput("a".repeat(20_000), 5);
  assert.ok(Buffer.byteLength(readSingle, "utf8") <= MAX_BYTES);
  assert.match(readSingle, /Truncated line 5 .* Use offset=6, limit=120/);

  const call = loaded();
  assert.equal(call("read", numbered(50)), undefined);
  assert.equal(call("read", "e".repeat(20_000), { offset: 1 }, undefined, true), undefined);

  const big = Array.from({ length: 120 }, (_, index) => `row ${index + 1}: ${"y".repeat(100)}`).join("\n");
  const result = call("read", big, { offset: 10 });
  assert.ok(Buffer.byteLength(result.content[0].text, "utf8") <= MAX_BYTES);
  assert.match(result.content[0].text, /Use offset=\d+, limit=120 for the next slice\./);
  assert.ok(result.content[0].text.startsWith("row 1:"));
  assert.equal(result.structuredContent, result.content[0].text);
});

test(".pi/setup.json limits.toolOutputMaxBytes overrides MAX_BYTES for bash and read", () => {
  const repo = mkdtempSync(join(tmpdir(), "bash-out-limit-"));
  let savedLog: string | undefined;
  try {
    mkdirSync(join(repo, ".pi"), { recursive: true });
    writeFileSync(join(repo, ".pi", "setup.json"), JSON.stringify({ limits: { toolOutputMaxBytes: 1_500 } }));

    const bashRes = loaded()("bash", "row ".repeat(800), {}, { cwd: repo });
    assert.ok(Buffer.byteLength(bashRes.content[0].text, "utf8") <= 1_500);
    const match = bashRes.content[0].text.match(/full output saved to ([^\s]+)/);
    assert.ok(match);
    savedLog = match[1];

    const readRes = loaded()(
      "read",
      Array.from({ length: 60 }, (_, i) => `l${i}: ${"z".repeat(40)}`).join("\n"),
      {},
      { cwd: repo },
    );
    assert.ok(Buffer.byteLength(readRes.content[0].text, "utf8") <= 1_500);
    assert.match(readRes.content[0].text, /1500 B inline cap/);
  } finally {
    if (savedLog) rmSync(savedLog, { force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("cumulative read bytes preserve paging footers before budget notes, repeat after 100KB, and reset on compact/start", () => {
  const sample = Array.from({ length: 200 }, (_, i) => `line ${i}: ${"k".repeat(40)}`).join("\n");
  const capped = cutReadOutput(sample, 1, 1_200);
  const noted = appendReadBudgetNote(capped, 400_000, 1_200);
  const footerIdx = noted.indexOf("[Truncated at ");
  const budgetIdx = noted.indexOf("[Context budget: ~400 KB read this session");
  assert.ok(footerIdx >= 0 && budgetIdx > footerIdx, "expected paging footer before budget note");
  assert.ok(Buffer.byteLength(noted, "utf8") <= 1_200);

  const call = loaded();
  const nearCapBody = Array.from({ length: 120 }, (_, i) => `row-${i}: ${"c".repeat(60)}`).join("\n");
  const withPiFooter = `${nearCapBody.slice(0, MAX_BYTES - 80)}\n\n[Showing lines 1-100 of 500. Use offset=101 to continue.]`;
  const chunkBytes = Buffer.byteLength(withPiFooter, "utf8");
  const needed = Math.ceil(READ_BUDGET_WARN_BYTES / chunkBytes);
  let lastResult: any;
  for (let count = 0; count < needed; count += 1) {
    lastResult = call("read", withPiFooter, { path: `file-${count}.txt` });
  }
  assert.ok(lastResult, "expected budget warning once cumulative read bytes cross threshold");
  const lastText = lastResult.content[0].text;
  const piFooterIdx = lastText.indexOf("[Showing lines 1-100 of 500. Use offset=101 to continue.]");
  const lastBudgetIdx = lastText.indexOf("[Context budget: ");
  assert.ok(piFooterIdx >= 0 && lastBudgetIdx > piFooterIdx, "expected Pi paging footer preserved before budget note");
  assert.ok(Buffer.byteLength(lastText, "utf8") <= MAX_BYTES);
  assert.equal(lastResult.structuredContent, lastText);

  // Next 100 KB triggers another warning.
  let repeat: any;
  for (let i = 0; i < 14; i += 1) {
    const res = call("read", withPiFooter, { path: `step-${i}.txt` });
    if (res) repeat = res;
  }
  assert.ok(repeat && /Context budget/.test(repeat.content[0].text));

  call.emit("session_compact");
  assert.equal(call("read", withPiFooter, { path: "fresh.txt" }), undefined);
  call.emit("session_start");
  assert.equal(call("read", withPiFooter, { path: "fresh-start.txt" }), undefined);
  assert.equal(call("edit", numbered(500)), undefined);

  // codemode allows up to CODEMODE_MAX_BYTES (24 KB) inline while bash stays capped at 8.5 KB.
  const midBatch = "x".repeat(MAX_BYTES + 4_000);
  assert.equal(call("codemode", midBatch), undefined);
  const bigBatch = "x".repeat(CODEMODE_MAX_BYTES + 4_000);
  const cappedCode = call("codemode", bigBatch);
  assert.ok(cappedCode && Buffer.byteLength(cappedCode.content[0].text, "utf8") <= CODEMODE_MAX_BYTES);
  const m = cappedCode.content[0].text.match(/full output saved to ([^\s]+)/);
  if (m) rmSync(m[1], { force: true });
});

test("nested codemode read/bash results skip the inline cap so scripts can JSON.parse large files", () => {
  const call = loaded();
  const big = JSON.stringify({ rows: Array.from({ length: 2_000 }, (_, i) => ({ id: i, name: `row-${i}` })) });
  assert.ok(Buffer.byteLength(big, "utf8") > MAX_BYTES);
  const nested = (toolName: string) =>
    call.emit("tool_result", {
      toolName,
      input: { path: "data.json" },
      isError: false,
      parentToolCallId: "call-1",
      toolCallId: "call-1/1",
      content: [{ type: "text", text: big }],
    });
  assert.equal(nested("read"), undefined);
  assert.equal(nested("bash"), undefined);
  assert.equal(JSON.parse(big).rows.length, 2_000);
  // The same read issued directly by the model is still capped.
  assert.match(call("read", big, { path: "data.json" }).content[0].text, /inline cap/);
});
