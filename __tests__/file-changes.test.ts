import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachFileTools, lintEditedFile, numberReadLines } from "../extensions/file-changes.ts";
import type { OutputtyDeps } from "../extensions/lib/deps.ts";
import { createRepoConfigPort } from "../skills/build/scripts/lib/setup.ts";

function loaded() {
  let toolResultHandler: ((event: any, ctx?: any) => any) | undefined;
  let registeredTools = 0;
  const config = createRepoConfigPort();
  attachFileTools(
    {
      on: (event: string, handler: any) => {
        if (event === "tool_result") toolResultHandler = handler;
      },
      registerTool: () => {
        registeredTools += 1;
      },
    } as any,
    { config } as OutputtyDeps,
  );
  return {
    config,
    registeredTools,
    toolResult: (event: any, ctx?: any) => toolResultHandler?.(event, ctx),
  };
}

test("attachFileTools numbers read results purely via tool_result, skips images, preserves Pi footers, and syncs structuredContent", () => {
  const { registeredTools, toolResult } = loaded();
  assert.equal(registeredTools, 0);

  assert.equal(numberReadLines("", 1), "");
  assert.equal(numberReadLines("alpha\nbeta", 10), "10: alpha\n11: beta");
  assert.equal(
    numberReadLines("alpha\n\n[5 more lines in file. Use offset=2 to continue.]", 1),
    "1: alpha\n\n[5 more lines in file. Use offset=2 to continue.]",
  );
  assert.equal(
    numberReadLines("alpha\nbeta\n\n[Showing lines 2-3 of 50. Use offset=4 to continue.]", 2),
    "2: alpha\n3: beta\n\n[Showing lines 2-3 of 50. Use offset=4 to continue.]",
  );
  assert.equal(
    numberReadLines("long-line\n\n[Line 7 is 5000 chars, truncated to 2000 chars.]", 7),
    "7: long-line\n\n[Line 7 is 5000 chars, truncated to 2000 chars.]",
  );

  const readRes = toolResult({
    toolName: "read",
    isError: false,
    input: { path: "sample.ts", offset: 2, limit: 2 },
    content: [
      {
        type: "text",
        text: "export const b = 2;\nexport const c = 3;\n\n[10 more lines in file. Use offset=4 to continue.]",
      },
    ],
  });
  const expectedText =
    "2: export const b = 2;\n3: export const c = 3;\n\n[10 more lines in file. Use offset=4 to continue.]";
  assert.equal(readRes.content[0].text, expectedText);
  assert.equal(readRes.structuredContent, expectedText);

  const defaultOffsetRes = toolResult({
    toolName: "read",
    isError: false,
    input: { path: "sample.ts", offset: 0 },
    content: [{ type: "text", text: "first\nsecond" }],
  });
  assert.equal(defaultOffsetRes.content[0].text, "1: first\n2: second");
  assert.equal(defaultOffsetRes.structuredContent, "1: first\n2: second");

  // Image reads (image block or Pi's image text prefix) and error results are skipped untouched.
  assert.equal(
    toolResult({
      toolName: "read",
      isError: false,
      input: { path: "dot.png" },
      content: [
        { type: "text", text: "Read image file [image/png]" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ],
    }),
    undefined,
  );
  assert.equal(
    toolResult({
      toolName: "read",
      isError: false,
      input: { path: "dot.png" },
      content: [{ type: "text", text: "Read image file [image/png]" }],
    }),
    undefined,
  );
  assert.equal(
    toolResult({
      toolName: "read",
      isError: true,
      input: { path: "missing.ts" },
      content: [{ type: "text", text: "ENOENT" }],
    }),
    undefined,
  );
  assert.equal(
    toolResult({
      toolName: "bash",
      isError: false,
      input: { command: "echo hi" },
      content: [{ type: "text", text: "hi" }],
    }),
    undefined,
  );
});

test("write and edit tool_result auto-detect lintOne without .pi/setup.json, respect explicit checks, and run in target worktree", () => {
  const { config, toolResult } = loaded();
  const root = mkdtempSync(join(tmpdir(), "file-changes-lint-"));
  const worktree = mkdtempSync(join(tmpdir(), "file-changes-wt-"));
  try {
    const binDir = join(root, "node_modules/.bin");
    mkdirSync(binDir, { recursive: true });
    const fakeOxlint = join(binDir, "oxlint");
    writeFileSync(
      fakeOxlint,
      "#!/usr/bin/env node\n" +
        "const target = process.argv.at(-1);\n" +
        "if (!target) process.exit(2);\n" +
        "if (target.endsWith('warn.ts')) { console.log(`${target}:1:1: warning eslint(no-console): avoid`); process.exit(0); }\n" +
        "if (target.endsWith('clean.ts')) process.exit(0);\n" +
        "if (!target.endsWith('a.ts')) process.exit(2);\n" +
        "console.log(`${target}:1:7: error eslint(no-unused-vars): x unused`);\n" +
        "process.exit(1);\n",
    );
    chmodSync(fakeOxlint, 0o755);

    writeFileSync(join(root, "a.ts"), "const x = 1;\n");
    writeFileSync(join(root, "warn.ts"), "console.log(1);\n");
    writeFileSync(join(root, "clean.ts"), "export const ok = 1;\n");
    writeFileSync(join(root, "README.md"), "# readme\n");

    // 1. Without .pi/setup.json, runtime ecosystem detection finds node_modules/.bin/oxlint automatically.
    assert.match(lintEditedFile(root, "a.ts", config), /Oxlint errors in a\.ts:[\s\S]*no-unused-vars/);
    // Explicit checks: {} in .pi/setup.json opts out of auto-detected lintOne.
    mkdirSync(join(root, ".pi"), { recursive: true });
    writeFileSync(join(root, ".pi/setup.json"), JSON.stringify({ ecosystem: "node", checks: {} }));
    config.invalidate(root);
    assert.equal(lintEditedFile(root, "a.ts", config), "");
    assert.equal(
      toolResult(
        { toolName: "write", isError: false, input: { path: "a.ts" }, content: [{ type: "text", text: "wrote a.ts" }] },
        { cwd: root },
      ),
      undefined,
    );

    // 2. With explicit .pi/setup.json lintOne + lintExtensions, oxlint errors and warnings are reported.
    writeFileSync(
      join(root, ".pi/setup.json"),
      JSON.stringify({
        ecosystem: "node",
        lintExtensions: [".ts"],
        checks: { lintOne: "oxlint {file}" },
      }),
    );
    config.invalidate(root);

    const writeRes = toolResult(
      { toolName: "write", isError: false, input: { path: "a.ts" }, content: [{ type: "text", text: "wrote a.ts" }] },
      { cwd: root },
    );
    assert.match(writeRes.content.map((p: any) => p.text).join("\n"), /Oxlint errors in a\.ts:/);
    assert.equal(lintEditedFile(root, "README.md", config), "");

    const warnRes = toolResult(
      {
        toolName: "edit",
        isError: false,
        input: { path: "warn.ts" },
        content: [{ type: "text", text: "edited warn.ts" }],
      },
      { cwd: root },
    );
    assert.match(warnRes.content.map((p: any) => p.text).join("\n"), /Oxlint \(warn\.ts\): 0 errors, 1 warning\(s\)\./);

    assert.equal(
      toolResult(
        {
          toolName: "edit",
          isError: false,
          input: { path: "clean.ts" },
          content: [{ type: "text", text: "edited clean.ts" }],
        },
        { cwd: root },
      ),
      undefined,
    );
    assert.equal(
      toolResult(
        { toolName: "edit", isError: true, input: { path: "a.ts" }, content: [{ type: "text", text: "failed" }] },
        { cwd: root },
      ),
      undefined,
    );

    // 3. Sibling git worktree with Python .pi/setup.json lintOne runs when editing an absolute path from `root`.
    execFileSync("git", ["init", "-q"], { cwd: worktree });
    mkdirSync(join(worktree, ".pi"), { recursive: true });
    mkdirSync(join(worktree, ".venv/bin"), { recursive: true });
    writeFileSync(
      join(worktree, ".pi/setup.json"),
      JSON.stringify({
        ecosystem: "python",
        env: { pathPrepend: [".venv/bin"], node: false },
        lintExtensions: [".py"],
        checks: { lintOne: "ruff check {file}" },
      }),
    );
    const fakeRuff = join(worktree, ".venv/bin/ruff");
    writeFileSync(
      fakeRuff,
      "#!/usr/bin/env node\nconst args = process.argv.slice(2);\nif (args[0] !== 'check' || !args[1]?.endsWith('app.py')) process.exit(2);\nconsole.log('app.py:1:1: F401 unused import');\nprocess.exit(1);\n",
    );
    chmodSync(fakeRuff, 0o755);

    const appPy = join(worktree, "app.py");
    writeFileSync(appPy, "import os\n");
    const editRes = toolResult(
      { toolName: "edit", isError: false, input: { path: appPy }, content: [{ type: "text", text: "edited app.py" }] },
      { cwd: root },
    );
    const combined = editRes.content.map((p: any) => p.text).join("\n");
    assert.match(combined, /Lint errors in .*app\.py:/);
    assert.match(combined, /F401 unused import/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("nested codemode reads keep raw text (no line numbers) so JSON.parse(await tools.read(...)) works", () => {
  const { toolResult } = loaded();
  const json = '{\n  "a": 1,\n  "b": [2, 3]\n}';
  const nested = toolResult({
    toolName: "read",
    isError: false,
    parentToolCallId: "cm-1",
    toolCallId: "cm-1/1",
    input: { path: "pkg.json" },
    content: [{ type: "text", text: json }],
  });
  assert.equal(nested, undefined);
  assert.deepEqual(JSON.parse(json), { a: 1, b: [2, 3] });
  const direct = toolResult({
    toolName: "read",
    isError: false,
    input: { path: "pkg.json" },
    content: [{ type: "text", text: json }],
  });
  assert.equal(direct.content[0].text, '1: {\n2:   "a": 1,\n3:   "b": [2, 3]\n4: }');
});
