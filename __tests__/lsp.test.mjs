import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import orchestrateLsp from "../extensions/lsp.ts";

const ROOT = resolve(import.meta.dirname, "..");
const BRIDGE = join(ROOT, "node_modules/pi-claude-bridge/src/index.ts");

// A TypeScript 7 repo: engine.ts declares stateFor and the Store interface; layer.ts, claims.ts and a test call
// stateFor; MemoryStore implements Store. It borrows this package's node_modules for TypeScript 7's tsc.
function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), "lsp-"));
  const put = (path, text) => {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  put("package.json", JSON.stringify({ name: "shop", type: "module" }));
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { strict: true, module: "nodenext", allowImportingTsExtensions: true, noEmit: true },
      include: ["src", "__tests__"],
    }),
  );
  put(
    "src/engine.ts",
    "export function stateFor(name: string): string {\n  return name;\n}\n\nexport interface Store {\n  read(): string;\n}\n",
  );
  put(
    "src/memory-store.ts",
    'import type { Store } from "./engine.ts";\n\nexport class MemoryStore implements Store {\n  read(): string {\n    return "memory";\n  }\n}\n',
  );
  put(
    "src/layer.ts",
    'import { stateFor } from "./engine.ts";\n\nexport function buildLayer(): string {\n  return stateFor("layer");\n}\n',
  );
  put("src/claims.ts", 'import { stateFor } from "./engine.ts";\n\nexport const claims = stateFor("claims");\n');
  put(
    "__tests__/engine.test.ts",
    'import { stateFor } from "../src/engine.ts";\n\nexport const checked = stateFor("test");\n',
  );
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  spawnSync("git", ["init", "-q"], { cwd: repo });
  spawnSync("git", ["add", "-A"], { cwd: repo });
  return repo;
}

// pi has no way to run one tool without a model, so this stands in for pi's extension API: it keeps the tool the
// extension registers and the shutdown handler, and the tests call the tool as pi does.
function loadTool() {
  const registered = {};
  orchestrateLsp({
    registerTool: (tool) => (registered.tool = tool),
    on: (event, handler) => (registered[event] = handler),
  });
  return registered;
}

describe("the lsp tool navigates TypeScript by symbol name through tsc --lsp", () => {
  const repo = makeRepo();
  const loaded = loadTool();
  const lsp = async (input) =>
    (await loaded.tool.execute("call", input, undefined, undefined, { cwd: repo })).content[0].text;
  after(() => loaded.session_shutdown());

  test("refs lists every call site, the test file's included, without the declaration or the imports", async () => {
    assert.equal(
      await lsp({ action: "refs", file: "src/engine.ts", name: "stateFor" }),
      ["__tests__/engine.test.ts:3:24", "src/claims.ts:3:23", "src/layer.ts:4:10"].join("\n"),
    );
  });

  test("def goes from a use to the declaration", async () => {
    assert.equal(await lsp({ action: "def", file: "src/layer.ts", name: "stateFor" }), "src/engine.ts:1:17");
  });

  test("impls finds the class that implements an interface", async () => {
    assert.equal(await lsp({ action: "impls", file: "src/engine.ts", name: "Store" }), "src/memory-store.ts:3:14");
  });

  test("callers and callees follow the call hierarchy", async () => {
    assert.match(
      await lsp({ action: "callers", file: "src/engine.ts", name: "stateFor" }),
      /src\/layer\.ts:3:17  buildLayer/,
    );
    assert.equal(
      await lsp({ action: "callees", file: "src/layer.ts", name: "buildLayer" }),
      "src/engine.ts:1:17  stateFor",
    );
  });

  test("hover gives the type, find locates a declaration by name, symbols lists a file's declarations", async () => {
    assert.match(
      await lsp({ action: "hover", file: "src/engine.ts", name: "stateFor" }),
      /function stateFor\(name: string\): string/,
    );
    assert.equal(await lsp({ action: "find", name: "MemoryStore" }), "src/memory-store.ts:3:14  MemoryStore");
    assert.equal(await lsp({ action: "symbols", file: "src/memory-store.ts" }), "1  Store\n3  MemoryStore\n  4  read");
  });

  test("a file outside TypeScript and JavaScript is refused, so another language goes to its own server or rg", async () => {
    await assert.rejects(
      loaded.tool.execute("call", { action: "refs", file: "scripts/build.py", name: "main" }, undefined, undefined, {
        cwd: repo,
      }),
      /lsp answers TypeScript and JavaScript files only; scripts\/build\.py needs its language's server or rg/,
    );
  });

  test("a repo without TypeScript 7's tsc is refused with what to install", async () => {
    const bare = mkdtempSync(join(tmpdir(), "lsp-bare-"));
    await assert.rejects(
      loaded.tool.execute("call", { action: "find", name: "x" }, undefined, undefined, { cwd: bare }),
      /lsp needs TypeScript 7's tsc at .*node_modules\/\.bin\/tsc; install typescript@7/,
    );
  });
});

describe("a session reaches for lsp to navigate code", () => {
  test("asked for a function's callers, it calls lsp", { timeout: 180_000 }, () => {
    const repo = makeRepo();
    const run = spawnSync(
      "pi",
      [
        "-p",
        "--no-session",
        "--no-extensions",
        "-e",
        BRIDGE,
        "-e",
        join(ROOT, "extensions/lsp.ts"),
        "--no-skills",
        "--mode",
        "json",
        "--model",
        "claude-bridge/claude-haiku-5-5",
        "Which functions call stateFor, declared in src/engine.ts? Give file:line for each.",
      ],
      { cwd: repo, encoding: "utf8", timeout: 170_000 },
    );
    assert.equal(run.status, 0, run.stderr);
    const tools = run.stdout
      .split("\n")
      .filter((line) => line.includes('"type":"tool_execution_start"'))
      .map((line) => JSON.parse(line).toolName);
    assert.ok(tools.includes("lsp"), "the session called " + tools.join(", "));
  });
});
