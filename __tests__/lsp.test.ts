import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createDefaultOutputtyDeps } from "../extensions/index.ts";
import type { OutputtyDeps } from "../extensions/lib/deps.ts";
import {
  attachLsp,
  checkedTarget,
  collectDiagnosticsWithinBudget,
  createLspPort,
  resolveLspTarget,
  worktreeRootOf,
} from "../extensions/lsp.ts";

const ROOT = resolve(import.meta.dirname, "..");

// A TypeScript 7 repo: engine.ts declares stateFor and the Store interface; layer.ts, claims.ts and a test call
// stateFor; MemoryStore implements Store; money.ts declares rounded and $formatPrice. It borrows this package's
// node_modules for TypeScript 7's tsc.
function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), "lsp-"));
  const put = (path: string, text: string) => {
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
  put(
    "src/money.ts",
    "/** Rounds a price to cents. */\nexport function rounded(price: number): number {\n  return Math.round(price * 100) / 100;\n}\n\nexport function $formatPrice(price: number): string {\n  return `$${rounded(price).toFixed(2)}`;\n}\n",
  );
  put(
    "src/dollars.ts",
    'import { $formatPrice } from "./money.ts";\n\nexport const displayPrice = $formatPrice(12.5);\n',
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
// extension registers and the lifecycle handlers, wired via explicit DI with the real createLspPort().
function loadTool(overrides: Partial<OutputtyDeps> = {}): Record<string, any> & { deps: OutputtyDeps } {
  const registered: Record<string, any> = {};
  const bus = overrides.bus ?? createEventBus();
  const pi = {
    events: bus,
    registerTool: (tool: any) => (registered.tool = tool),
    on: (event: string, handler: any) => (registered[event] = handler),
  } as unknown as ExtensionAPI;
  const deps = createDefaultOutputtyDeps(pi, { lsp: createLspPort(), ...overrides, bus });
  attachLsp(pi, deps);
  return { ...registered, deps };
}

describe("the lsp tool navigates TypeScript by symbol name through tsc --lsp", () => {
  const repo = makeRepo();
  const loaded = loadTool();
  const lsp = async (input: Record<string, unknown>) =>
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
    assert.equal(await lsp({ action: "symbols", file: "src/memory-store.ts" }), "3  MemoryStore\n  4  read");
  });

  test("refs, callers, def, impls, and hover work in one shot without passing file when the symbol is declared in the repo", async () => {
    assert.equal(
      await lsp({ action: "refs", name: "stateFor" }),
      ["__tests__/engine.test.ts:3:24", "src/claims.ts:3:23", "src/layer.ts:4:10"].join("\n"),
    );
    assert.match(await lsp({ action: "callers", name: "stateFor" }), /src\/layer\.ts:3:17  buildLayer/);
    assert.equal(await lsp({ action: "def", name: "stateFor" }), "src/engine.ts:1:17");
    assert.equal(await lsp({ action: "impls", name: "Store" }), "src/memory-store.ts:3:14");
    assert.match(await lsp({ action: "hover", name: "stateFor" }), /function stateFor\(name: string\): string/);
  });

  test("$-prefixed identifiers resolve cleanly across def, refs, hover, and find", async () => {
    assert.equal(await lsp({ action: "find", name: "$formatPrice" }), "src/money.ts:6:17  $formatPrice");
    assert.equal(await lsp({ action: "def", file: "src/dollars.ts", name: "$formatPrice" }), "src/money.ts:6:17");
    assert.equal(await lsp({ action: "refs", file: "src/money.ts", name: "$formatPrice" }), "src/dollars.ts:3:29");
    assert.match(
      await lsp({ action: "hover", name: "$formatPrice" }),
      /function \$formatPrice\(price: number\): string/,
    );
  });

  test("a file outside TypeScript and JavaScript is refused, so another language goes to its own server or rg", async () => {
    await assert.rejects(
      loaded.tool.execute("call", { action: "refs", file: "scripts/build.py", name: "main" }, undefined, undefined, {
        cwd: repo,
      }),
      /lsp answers TypeScript and JavaScript files only; scripts\/build\.py needs its language's server or rg/,
    );
  });

  test("a repo without TypeScript 7's tsc, on a machine without a global one, is refused with what to install", async () => {
    const bare = mkdtempSync(join(tmpdir(), "lsp-bare-"));
    const path = process.env.PATH;
    // A PATH of system tools alone stands in for a machine with no global TypeScript 7.
    process.env.PATH = "/usr/bin:/bin";
    try {
      await assert.rejects(
        loaded.tool.execute("call", { action: "find", name: "x" }, undefined, undefined, { cwd: bare }),
        /lsp needs TypeScript 7's tsc in .*node_modules\/\.bin or on PATH; run npm install -g typescript@7/,
      );
    } finally {
      process.env.PATH = path;
      rmSync(bare, { recursive: true, force: true });
    }
  });
});

describe("a TypeScript edit or write is checked speculatively before disk write", () => {
  const repo = makeRepo();
  const loaded = loadTool();
  after(() => loaded.session_shutdown());
  async function change(file: string, text: string, toolName: "edit" | "write" = "edit") {
    const abs = join(repo, file);
    const input =
      toolName === "write"
        ? { path: file, content: text }
        : { path: file, edits: [{ oldText: readFileSync(abs, "utf8"), newText: text }] };
    const event = { toolName, toolCallId: "call-" + Math.random(), input };
    const gate = await loaded.tool_call(event, { cwd: repo });
    if (gate?.block) return { blocked: true as const, reason: gate.reason as string };
    writeFileSync(abs, text);
    const done = { ...event, content: [{ type: "text", text: "Successfully replaced 1 block(s)." }], isError: false };
    const result = await loaded.tool_result(done, { cwd: repo });
    return { blocked: false as const, result };
  }

  test(
    "a changed signature blocks before disk write with the callers it would break, while valid edits proceed without post-edit TS diagnostics",
    { timeout: 60_000 },
    async () => {
      const beforeDisk = readFileSync(join(repo, "src/engine.ts"), "utf8");
      const blocked = await change(
        "src/engine.ts",
        'export function stateFor(id: number): string {\n  return "state-" + id;\n}\n\nexport interface Store {\n  read(): string;\n}\n',
      );
      assert.equal(blocked.blocked, true);
      assert.match(
        blocked.reason,
        /^Blocked edit to src\/engine\.ts — TypeScript after this change, in src\/engine\.ts and the 4 files that import it: 3 new errors\./,
      );
      assert.match(blocked.reason, /src\/layer\.ts:4 TS2345/);
      assert.match(blocked.reason, /src\/claims\.ts:3 TS2345/);
      assert.equal(readFileSync(join(repo, "src/engine.ts"), "utf8"), beforeDisk);

      const valid = await change(
        "src/layer.ts",
        'import { stateFor } from "./engine.ts";\n\nexport function buildLayer(): string {\n  return stateFor("ok");\n}\n',
      );
      assert.equal(valid.blocked, false);
      assert.equal(valid.result, undefined);
    },
  );

  test(
    "an edit introducing a new error is blocked, while shifting a pre-existing error down a line is allowed",
    { timeout: 60_000 },
    async () => {
      const broken =
        'import { stateFor } from "./engine.ts";\n\nexport function buildLayer(): number {\n  return stateFor("1");\n}\n';
      const blocked = await change("src/layer.ts", broken);
      assert.equal(blocked.blocked, true);
      assert.match(
        blocked.reason,
        /1 new error\.\nsrc\/layer\.ts:4 TS2322 Type 'string' is not assignable to type 'number'\./,
      );

      // Put the pre-existing error on disk, then shift it down a line: no new errors, so allowed.
      writeFileSync(join(repo, "src/layer.ts"), broken);
      const shifted = await change("src/layer.ts", "// layer\n" + broken);
      assert.equal(shifted.blocked, false);
      assert.equal(shifted.result, undefined);
    },
  );

  test(
    "a new TypeScript file with errors is blocked before disk write, valid TS and non-TS files succeed",
    { timeout: 60_000 },
    async () => {
      const blocked = await change("src/fresh.ts", "export const fresh: number = 'x';\n", "write");
      assert.equal(blocked.blocked, true);
      assert.match(blocked.reason, /src\/fresh\.ts:1 TS2322/);
      assert.equal(existsSync(join(repo, "src/fresh.ts")), false);

      const valid = await change("src/fresh.ts", "export const fresh: number = 1;\n", "write");
      assert.equal(valid.blocked, false);
      assert.equal(valid.result, undefined);

      const md = await change("notes.md", "# notes\n", "write");
      assert.equal(md.blocked, false);
      assert.equal(md.result, undefined);
    },
  );
});

test(
  "a repo without its own TypeScript 7, such as a fresh worktree, is served by the tsc on PATH",
  { timeout: 60_000 },
  async () => {
    const repo = makeRepo();
    rmSync(join(repo, "node_modules"));
    const path = process.env.PATH;
    // This package's TypeScript 7 stands in for a global install.
    process.env.PATH = join(ROOT, "node_modules/.bin") + ":" + path;
    const loaded = loadTool();
    try {
      const refs = await loaded.tool.execute(
        "call",
        { action: "refs", file: "src/engine.ts", name: "stateFor" },
        undefined,
        undefined,
        { cwd: repo },
      );
      assert.match(refs.content[0].text, /src\/layer\.ts:4:10/);
    } finally {
      process.env.PATH = path;
      await loaded.session_shutdown();
    }
  },
);

describe("sibling ticket worktrees get edit diagnostics and lsp queries from their own worktree", () => {
  const mainRepo = makeRepo();
  const git = (args: string[], cwd = mainRepo) => {
    const res = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
  };
  git(["commit", "-q", "-m", "init"]);

  const buildLoop = join(mainRepo, ".worktrees", "build-loop");
  const ticketWt = join(mainRepo, ".worktrees", "ticket-1");
  git(["worktree", "add", "-q", buildLoop, "-b", "build-loop"]);
  git(["worktree", "add", "-q", ticketWt, "-b", "ticket-1"]);

  // Add a file that exists ONLY in ticket-1 (absent in build-loop), reproducing inline builds.
  writeFileSync(
    join(ticketWt, "src/ticket-only.ts"),
    'import { stateFor } from "./engine.ts";\n\nexport function ticketOnlyHelper(id: string): string {\n  return stateFor(id);\n}\n',
  );
  writeFileSync(
    join(ticketWt, "src/ticket-caller.ts"),
    'import { ticketOnlyHelper } from "./ticket-only.ts";\n\nexport const used = ticketOnlyHelper("ok");\n',
  );
  git(["add", "src/ticket-only.ts", "src/ticket-caller.ts"], ticketWt);

  const loaded = loadTool();
  after(() => loaded.session_shutdown());

  test("checkedTarget, resolveLspTarget, and worktreeRootOf resolve sibling worktrees", () => {
    const absFile = join(ticketWt, "src/ticket-only.ts");
    assert.equal(worktreeRootOf(absFile), ticketWt);
    assert.deepEqual(checkedTarget(buildLoop, "edit", { path: absFile }), {
      repo: ticketWt,
      file: "src/ticket-only.ts",
    });
    assert.equal(checkedTarget(buildLoop, "write", { path: join(ticketWt, "tmp/scratch.ts") }), undefined);
    assert.deepEqual(resolveLspTarget(buildLoop, { action: "refs", file: absFile, name: "ticketOnlyHelper" }), {
      repo: ticketWt,
      input: { action: "refs", file: "src/ticket-only.ts", name: "ticketOnlyHelper" },
    });
    assert.deepEqual(resolveLspTarget(buildLoop, { action: "find", name: "ticketOnlyHelper", worktree: ticketWt }), {
      repo: ticketWt,
      input: { action: "find", name: "ticketOnlyHelper", worktree: ticketWt },
    });
  });

  test(
    "editing an absolute path in a sibling worktree from build-loop blocks broken TypeScript edits before disk write",
    { timeout: 60_000 },
    async () => {
      const absFile = join(ticketWt, "src/ticket-only.ts");
      const beforeDisk = readFileSync(absFile, "utf8");
      const brokenText =
        'import { stateFor } from "./engine.ts";\n\nexport function ticketOnlyHelper(id: number): string {\n  return stateFor(String(id));\n}\n';
      const event = {
        toolName: "edit",
        toolCallId: "wt-edit-1",
        input: { path: absFile, edits: [{ oldText: beforeDisk, newText: brokenText }] },
      };
      const gate = await loaded.tool_call(event, { cwd: buildLoop });
      assert.ok(gate?.block, "expected speculative pre-edit block on sibling worktree edit");
      assert.match(
        gate.reason,
        /^Blocked edit to src\/ticket-only\.ts — TypeScript after this change, in src\/ticket-only\.ts and the 1 file that imports it: 1 new error\./,
      );
      assert.match(gate.reason, /src\/ticket-caller\.ts:3 TS2345/);
      assert.equal(readFileSync(absFile, "utf8"), beforeDisk);

      const validText = beforeDisk.replace("return stateFor(id);", "return stateFor(id.trim());");
      const validEvent = {
        toolName: "edit",
        toolCallId: "wt-edit-2",
        input: { path: absFile, edits: [{ oldText: beforeDisk, newText: validText }] },
      };
      const validGate = await loaded.tool_call(validEvent, { cwd: buildLoop });
      assert.equal(validGate, undefined);
      writeFileSync(absFile, validText);
      const validResult = await loaded.tool_result(
        { ...validEvent, content: [{ type: "text", text: "Successfully replaced 1 block(s)." }], isError: false },
        { cwd: buildLoop },
      );
      assert.equal(validResult, undefined);
    },
  );

  test("lsp tool queries a sibling worktree via absolute file or worktree parameter", { timeout: 60_000 }, async () => {
    const refs = await loaded.tool.execute(
      "call-wt-refs",
      { action: "refs", file: join(ticketWt, "src/ticket-only.ts"), name: "ticketOnlyHelper" },
      undefined,
      undefined,
      { cwd: buildLoop },
    );
    assert.equal(refs.content[0].text, "src/ticket-caller.ts:3:21");

    const found = await loaded.tool.execute(
      "call-wt-find",
      { action: "find", name: "ticketOnlyHelper", worktree: ticketWt },
      undefined,
      undefined,
      { cwd: buildLoop },
    );
    assert.equal(found.content[0].text, "src/ticket-only.ts:3:17  ticketOnlyHelper");
  });
});

describe("a session reaches for lsp to navigate code", () => {
  test(
    "live: asked for a function's callers, it calls lsp",
    { skip: process.env.OUTPUTTY_LIVE_TESTS !== "1", timeout: 180_000 },
    () => {
      const repo = makeRepo();
      const run = spawnSync(
        "pi",
        [
          "-p",
          "--no-session",
          "-e",
          join(ROOT, "extensions/index.ts"),
          "--no-skills",
          "--mode",
          "json",
          ...(process.env.OUTPUTTY_LIVE_MODEL ? ["--model", process.env.OUTPUTTY_LIVE_MODEL] : []),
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
    },
  );
});

test("collectDiagnosticsWithinBudget runs concurrently and stops cleanly at budgetMs", async () => {
  const repo = makeRepo();
  try {
    const started = performance.now();
    const { errors, timedOut } = await collectDiagnosticsWithinBudget(
      repo,
      ["src/engine.ts", "src/layer.ts"],
      async (file) => {
        if (file === "src/engine.ts") return [];
        await new Promise((r) => setTimeout(r, 500));
        return [];
      },
      60,
    );
    const elapsed = Math.round(performance.now() - started);
    assert.equal(timedOut, true);
    assert.equal(errors.has("src/engine.ts"), true);
    assert.equal(errors.has("src/layer.ts"), false);
    assert.ok(elapsed < 300, `expected timeout near 60ms, got ${elapsed}ms`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("checkedTarget and lsp execute honor .pi/setup.json lsp config (disable and custom extensions)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lsp-config-"));
  const loaded = loadTool();
  try {
    mkdirSync(join(dir, ".git"), { recursive: true });
    mkdirSync(join(dir, ".pi"), { recursive: true });
    writeFileSync(join(dir, ".pi/setup.json"), JSON.stringify({ lsp: false }));
    assert.equal(checkedTarget(dir, "edit", { path: "src/app.ts" }), undefined);
    await assert.rejects(
      loaded.tool.execute("call-disabled", { action: "find", name: "x" }, undefined, undefined, { cwd: dir }),
      /lsp is disabled for this repo in \.pi\/setup\.json/,
    );

    writeFileSync(
      join(dir, ".pi/setup.json"),
      JSON.stringify({ lsp: { command: ["pyright-langserver", "--stdio"], extensions: [".py"] } }),
    );
    assert.deepEqual(checkedTarget(dir, "edit", { path: "app/main.py" }), { repo: dir, file: "app/main.py" });
    assert.equal(checkedTarget(dir, "edit", { path: "src/app.ts" }), undefined);
  } finally {
    await loaded.session_shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("non-TypeScript LSPs continue receiving post-edit textDocument/diagnostic feedback on tool_result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lsp-non-ts-"));
  let calls = 0;
  const loaded = loadTool({
    lsp: {
      async start(repo) {
        return {
          repo,
          uriOf: (file) => `file://${join(repo, file)}`,
          syncDocument: () => {},
          request: (async () => null) as <T = unknown>() => Promise<T>,
          diagnostics: async () =>
            calls++ === 0
              ? []
              : [{ range: { start: { line: 0, character: 0 } }, code: "E1", severity: 1, message: "NameError" }],
          stop: () => {},
        };
      },
    },
  });
  try {
    mkdirSync(join(dir, ".git"), { recursive: true });
    mkdirSync(join(dir, ".pi"), { recursive: true });
    mkdirSync(join(dir, "app"), { recursive: true });
    writeFileSync(
      join(dir, ".pi/setup.json"),
      JSON.stringify({ lsp: { command: ["pyright-langserver", "--stdio"], extensions: [".py"] } }),
    );
    writeFileSync(join(dir, "app/main.py"), "x = 1\n");
    const event = { toolName: "edit", toolCallId: "py-1", input: { path: "app/main.py" } };
    const gate = await loaded.tool_call(event, { cwd: dir });
    assert.equal(gate, undefined);
    const result = await loaded.tool_result(
      { ...event, content: [{ type: "text", text: "Edited app/main.py" }], isError: false },
      { cwd: dir },
    );
    assert.match(result.content.at(-1).text, /^LSP after this change[\s\S]*app\/main\.py:1 \[E1\] NameError/);
  } finally {
    await loaded.session_shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});
