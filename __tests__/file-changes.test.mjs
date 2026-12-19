import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const { default: orchestrateFileChanges, lintEditedFile } = await import(join(ROOT, "extensions/file-changes.ts"));

// The extension as pi loads it: the tools it registers and any event handlers it adds.
function loaded() {
  const loaded = { tools: {}, handlers: {} };
  orchestrateFileChanges({
    registerTool: (tool) => (loaded.tools[tool.name] = tool),
    on: (event, handler) => (loaded.handlers[event] = handler),
  });
  return loaded;
}

test("edit replaces every occurrence with replaceAll, and a block named by from and to", async () => {
  const { tools } = loaded();
  const cwd = mkdtempSync(join(tmpdir(), "file-changes-"));
  writeFileSync(join(cwd, "a.ts"), "x as never;\ny as never;\nfunction old() {\n  1;\n}\nkeep\n");
  const result = await tools.edit.execute(
    "call-1",
    {
      path: "a.ts",
      edits: [
        { oldText: "as never", newText: "as any", replaceAll: true },
        { from: "function old(", to: "\n}\n", newText: "" },
      ],
    },
    undefined,
    undefined,
    { cwd },
  );
  assert.equal(readFileSync(join(cwd, "a.ts"), "utf8"), "x as any;\ny as any;\nkeep\n");
  // The built-in still renders the change as a diff.
  assert.match(result.details.diff, /as any/);
  // A start that names two blocks is refused, and the file stays as it was.
  await assert.rejects(
    tools.edit.execute(
      "call-2",
      { path: "a.ts", edits: [{ from: "as any", to: ";", newText: "" }] },
      undefined,
      undefined,
      { cwd },
    ),
    /from appears more than once/,
  );
  assert.equal(readFileSync(join(cwd, "a.ts"), "utf8"), "x as any;\ny as any;\nkeep\n");
});

test("file-changes does not block bash file writes and strips built-in read/write/edit prompt guidelines", async () => {
  const { tools, handlers } = loaded();
  assert.equal(handlers.tool_call, undefined);
  assert.deepEqual(tools.read.promptGuidelines, []);
  assert.match(tools.read.description, /~8\.5 KB/);
  assert.match(tools.read.description, /outline/i);
  assert.doesNotMatch(tools.read.description, /2000 lines or 50KB/);
  assert.deepEqual(tools.write.promptGuidelines, []);
  assert.deepEqual(tools.edit.promptGuidelines, []);
  // Overridden read and write still operate against ctx.cwd, and read prefixes 1-based line numbers.
  const cwd = mkdtempSync(join(tmpdir(), "file-changes-rw-"));
  await tools.write.execute("call-w", { path: "note.txt", content: "alpha\nbeta\n" }, undefined, undefined, { cwd });
  const readResult = await tools.read.execute("call-r", { path: "note.txt" }, undefined, undefined, { cwd });
  assert.equal(readResult.content[0].text, "1: alpha\n2: beta\n3: ");
  const sliced = await tools.read.execute("call-r2", { path: "note.txt", offset: 2 }, undefined, undefined, { cwd });
  assert.match(sliced.content[0].text, /^2: beta/);
});

test("edit supports 1-based startLine/endLine ranges, including repeated lines, oldText guard, and helpful miss tip", async () => {
  const { tools } = loaded();
  const cwd = mkdtempSync(join(tmpdir(), "file-changes-lines-"));
  writeFileSync(join(cwd, "b.ts"), "function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n");
  // Replace line 5 ("  return 1;") even though line 2 is identical.
  await tools.edit.execute(
    "call-line-1",
    { path: "b.ts", edits: [{ startLine: 5, newText: "  return 2;" }] },
    undefined,
    undefined,
    { cwd },
  );
  assert.equal(
    readFileSync(join(cwd, "b.ts"), "utf8"),
    "function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n",
  );
  // Mismatched optional oldText guard refuses before changing the file.
  await assert.rejects(
    tools.edit.execute(
      "call-line-err",
      { path: "b.ts", edits: [{ startLine: 1, endLine: 2, oldText: "missing", newText: "x" }] },
      undefined,
      undefined,
      { cwd },
    ),
    /oldText not found in lines 1\.\.2/,
  );
  // Missing oldText suggests startLine/endLine.
  await assert.rejects(
    tools.edit.execute(
      "call-oldtext-err",
      { path: "b.ts", edits: [{ oldText: "nonexistent line", newText: "x" }] },
      undefined,
      undefined,
      { cwd },
    ),
    /Tip: use startLine\/endLine from numbered read output/,
  );
});

test("edit and write report immediate single-file oxlint diagnostics when node_modules/.bin/oxlint exists", async () => {
  const { tools } = loaded();
  const cwd = mkdtempSync(join(tmpdir(), "file-changes-oxlint-"));
  const binDir = join(cwd, "node_modules/.bin");
  mkdirSync(binDir, { recursive: true });
  const fakeOxlint = join(binDir, "oxlint");
  writeFileSync(
    fakeOxlint,
    "#!/usr/bin/env node\nconsole.log('a.ts:1:7: error eslint(no-unused-vars): x unused');\nprocess.exit(1);\n",
  );
  chmodSync(fakeOxlint, 0o755);
  const res = await tools.write.execute("call-w", { path: "a.ts", content: "const x = 1;\n" }, undefined, undefined, {
    cwd,
  });
  const combined = res.content.map((p) => p.text).join("\n");
  assert.match(combined, /Oxlint errors in a\.ts:/);
  assert.match(combined, /no-unused-vars/);
  assert.equal(lintEditedFile(cwd, "README.md"), "");
});
