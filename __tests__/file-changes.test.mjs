import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const { default: orchestrateFileChanges, fileWriteIn } = await import(join(ROOT, "extensions/file-changes.ts"));

// The extension as pi loads it: the tool it registers and the tool_call handler it adds.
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

test("a bash command that writes a file outside tmp/ is refused with the edit call to use", async () => {
  const { handlers } = loaded();
  const run = (command) => handlers.tool_call({ toolName: "bash", input: { command } });
  // Commands builders sent in #2250 L1 and #2260 L4.
  const refused = await run("python3 - <<'EOF'\np='src/kernel/engine.ts'\ns=open(p).read()\nopen(p,'w').write(s)\nEOF");
  assert.equal(refused.block, true);
  assert.match(refused.reason, /writes src\/kernel\/engine\.ts through bash/);
  assert.match(refused.reason, /replaceAll: true/);
  assert.equal(fileWriteIn("cat >> src/kernel/exact-json.ts <<'EOF'\nx\nEOF"), "src/kernel/exact-json.ts");
  assert.equal(fileWriteIn("sed -i '' 's/a/b/' src/a.ts"), "src/a.ts");
  assert.equal(fileWriteIn("sed -i 's/a/b/' tmp/pr.md src/a.ts"), "src/a.ts");
  assert.equal(fileWriteIn("perl -pi -e 's/a/b/' src/a.ts"), "src/a.ts");
  assert.equal(fileWriteIn("node -e \"require('fs').writeFileSync('src/a.ts','x')\""), "src/a.ts");
  assert.equal(fileWriteIn("echo x | tee -a src/a.ts"), "src/a.ts");
  // Logs, PR bodies and reads run as sent.
  assert.equal(await run("pnpm vitest run --project laygo > tmp/vitest.log 2>&1; rg FAIL tmp/vitest.log"), undefined);
  assert.equal(await run("cat > tmp/pr.md <<'EOF'\nsrc/a.ts > b\nEOF"), undefined);
  // The #2250 L2 builder's PR body fix, refused before.
  assert.equal(await run("sed -i 's/(15 and 16 tests pass)/(15 and 15 tests pass)/' tmp/pr.md"), undefined);
  assert.equal(
    await run("python3 - <<'EOF'\ns=open('tmp/pr.md').read()\nopen('tmp/pr.md','w').write(s)\nEOF"),
    undefined,
  );
  assert.equal(await run('rg -n "a > b" src | head; sed -n 1,40p src/a.ts; git fetch -q 2>/dev/null'), undefined);
  assert.equal(await run("pnpm exec prettier --write src/a.ts"), undefined);
  // JS arrow functions / comparisons and absolute repo tmp/ or outputty-builders cap files run as sent.
  assert.equal(await run("node -e 'const ok = (x) => x >= 1 && x => !x.clean; console.log(ok(2))'"), undefined);
  assert.equal(await run("node tmp/a.mjs > /Users/me/repo/tmp/out.txt"), undefined);
  assert.equal(
    await run('printf 2 > "$(git rev-parse --path-format=absolute --git-common-dir)/outputty-builders"'),
    undefined,
  );
  // Only bash is checked: edit and write are the routes this sends changes to.
  assert.equal(await handlers.tool_call({ toolName: "write", input: { path: "src/a.ts" } }), undefined);
});
