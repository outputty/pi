import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import orchestrateFileChanges, { expandEdits, lintEditedFile, numberReadLines } from "../extensions/file-changes.ts";

function loaded() {
  const tools = {};
  orchestrateFileChanges({ registerTool: (tool) => (tools[tool.name] = tool) });
  return { tools };
}

test("edit replaces every occurrence with replaceAll, and a block named by from and to", () => {
  assert.deepEqual(expandEdits("a.b a.b", [{ oldText: "a.b", newText: "$&", replaceAll: true }]), [
    { oldText: "a.b a.b", newText: "$& $&" },
  ]);

  assert.deepEqual(
    expandEdits("before\nfunction old() {\n  return 1;\n}\nafter\n", [
      { from: "function old(", to: "\n}", newText: "function fresh() {}" },
    ]),
    [{ oldText: "function old() {\n  return 1;\n}", newText: "function fresh() {}" }],
  );

  assert.throws(() => expandEdits("one\ntwo", [{ newText: "x" }]), /needs oldText, from\/to, or startLine/);
  assert.throws(() => expandEdits("one", [{ from: "missing", to: "x", newText: "y" }]), /from is not in/);
  assert.throws(() => expandEdits("a\na", [{ from: "a", to: "b", newText: "y" }]), /appears more than once/);
  assert.throws(() => expandEdits("a", [{ from: "a", newText: "y" }]), /needs to/);
  assert.throws(() => expandEdits("a", [{ from: "a", to: "z", newText: "y" }]), /to is not in the file/);
});

test("file-changes leaves bash file writes unblocked, numbers read lines, and clears built-in tool guidelines", async () => {
  const { tools } = loaded();
  assert.equal(tools.read.promptGuidelines.length, 0);
  assert.equal(tools.write.promptGuidelines.length, 0);
  assert.equal(tools.edit.promptGuidelines.length, 0);
  assert.equal(numberReadLines("alpha\nbeta", 10), "10: alpha\n11: beta");
  assert.equal(
    numberReadLines("alpha\n\n[5 more lines in file. Use offset=2 to continue.]", 1),
    "1: alpha\n\n[5 more lines in file. Use offset=2 to continue.]",
  );

  const cwd = mkdtempSync(join(tmpdir(), "file-changes-read-"));
  try {
    writeFileSync(join(cwd, "sample.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
    const res = await tools.read.execute("call-1", { path: "sample.ts", offset: 2, limit: 2 }, undefined, undefined, {
      cwd,
    });
    assert.match(res.content[0].text, /^2: export const b = 2;\n3: export const c = 3;/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("edit supports 1-based startLine/endLine ranges (handling CRLF/BOM) and gives helpful miss tips", async () => {
  const { tools } = loaded();
  const cwd = mkdtempSync(join(tmpdir(), "file-changes-lines-"));
  try {
    writeFileSync(join(cwd, "a.ts"), "\uFEFFconst a = 1;\r\nconst dup = 1;\r\nconst tail = 2;\r\nconst dup = 1;\r\n");

    await tools.edit.execute(
      "call-line-edit",
      { path: "a.ts", edits: [{ startLine: 2, endLine: 2, newText: "const dup = 2;" }] },
      undefined,
      undefined,
      { cwd },
    );
    assert.match(readFileSync(join(cwd, "a.ts"), "utf8"), /const dup = 2;\r?\nconst tail = 2;\r?\nconst dup = 1;/);

    assert.throws(() => expandEdits("one\ntwo", [{ startLine: 0, newText: "x" }]), /positive integer/);
    assert.throws(() => expandEdits("one\ntwo", [{ startLine: 2, endLine: 1, newText: "x" }]), /endLine must be/);
    assert.throws(() => expandEdits("one\ntwo", [{ startLine: 1, endLine: 5, newText: "x" }]), /exceeds 2 lines/);

    await assert.rejects(
      tools.edit.execute(
        "call-oldtext-err",
        { path: "a.ts", edits: [{ oldText: "nonexistent line", newText: "x" }] },
        undefined,
        undefined,
        { cwd },
      ),
      /Tip: .*startLine, endLine.*from numbered read output/,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("edit and write pass the exact target file to oxlint and .pi/setup.json lintOne in the target worktree", async () => {
  const { tools } = loaded();
  const root = mkdtempSync(join(tmpdir(), "file-changes-lint-"));
  const worktree = mkdtempSync(join(tmpdir(), "file-changes-wt-"));
  try {
    // 1. JS/TS auto-detected oxlint checks exact argv file path.
    const binDir = join(root, "node_modules/.bin");
    mkdirSync(binDir, { recursive: true });
    const fakeOxlint = join(binDir, "oxlint");
    writeFileSync(
      fakeOxlint,
      "#!/usr/bin/env node\nconst target = process.argv.at(-1);\nif (!target || !target.endsWith('a.ts')) process.exit(2);\nconsole.log(`${target}:1:7: error eslint(no-unused-vars): x unused`);\nprocess.exit(1);\n",
    );
    chmodSync(fakeOxlint, 0o755);
    const res = await tools.write.execute("call-w", { path: "a.ts", content: "const x = 1;\n" }, undefined, undefined, {
      cwd: root,
    });
    assert.match(res.content.map((p) => p.text).join("\n"), /Oxlint errors in a\.ts:/);
    assert.equal(lintEditedFile(root, "README.md"), "");

    // 2. Sibling worktree with Python .pi/setup.json lintOne runs when editing an absolute path from `root`.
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
    writeFileSync(appPy, "import sys\n");
    const editRes = await tools.edit.execute(
      "call-py-edit",
      { path: appPy, edits: [{ startLine: 1, endLine: 1, newText: "import os" }] },
      undefined,
      undefined,
      { cwd: root },
    );
    const combined = editRes.content.map((p) => p.text).join("\n");
    assert.match(combined, /Lint errors in .*app\.py:/);
    assert.match(combined, /F401 unused import/);
    assert.throws(
      () =>
        expandEdits("line1\nline2\nline3\n", [
          { startLine: 1, endLine: 2, newText: "a" },
          { startLine: 2, endLine: 3, newText: "b" },
        ]),
      /Overlapping startLine ranges/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  }
});
