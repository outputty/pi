import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import orchestrateLsp, {
  checkedTarget,
  collectDiagnosticsWithinBudget,
  resolveLspTarget,
  worktreeRootOf,
} from "../extensions/lsp.ts";
import { cdTargetOf, searchedDir, searchedSymbols } from "../extensions/symbol-searches.ts";

const ROOT = resolve(import.meta.dirname, "..");
const ANTIGRAVITY = join(ROOT, "node_modules/@estebanforge/pi-antigravity-bridge/extensions/index.ts");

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
  put(
    "src/money.ts",
    "/** Rounds a price to cents. */\nexport function rounded(price: number): number {\n  return Math.round(price * 100) / 100;\n}\n",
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
    }
  });
});

describe("an edit or write ends with where TypeScript stands on the file and the files that import it", () => {
  const repo = makeRepo();
  const loaded = loadTool();
  after(() => loaded.session_shutdown());
  // pi runs tool_call before the tool and tool_result after it; the write between them stands in for the edit.
  async function change(file, text, toolName = "edit") {
    const event = { toolName, toolCallId: "call-" + Math.random(), input: { path: file } };
    await loaded.tool_call(event, { cwd: repo });
    writeFileSync(join(repo, file), text);
    const done = { ...event, content: [{ type: "text", text: "Successfully replaced 1 block(s)." }], isError: false };
    return loaded.tool_result(done, { cwd: repo });
  }
  const reportOf = (result) => result.content.at(-1).text;

  test(
    "a changed signature reports the callers it broke, then what remains, then that none are left",
    { timeout: 60_000 },
    async () => {
      const changed = await change(
        "src/engine.ts",
        'export function stateFor(id: number): string {\n  return "state-" + id;\n}\n\nexport interface Store {\n  read(): string;\n}\n',
      );
      assert.equal(changed.content[0].text, "Successfully replaced 1 block(s).");
      assert.match(
        reportOf(changed),
        /^TypeScript after this change, in src\/engine\.ts and the 4 files that import it: 3 new errors\./,
      );
      assert.match(reportOf(changed), /src\/layer\.ts:4 TS2345/);
      assert.match(reportOf(changed), /src\/claims\.ts:3 TS2345/);
      const fixed = await change(
        "src/layer.ts",
        'import { stateFor } from "./engine.ts";\n\nexport function buildLayer(): string {\n  return stateFor(1);\n}\n',
      );
      assert.match(
        reportOf(fixed),
        /^TypeScript after this change, in src\/layer\.ts and the 0 files that import it: no errors\.$/,
      );
      const claims = await change(
        "src/claims.ts",
        'import { stateFor } from "./engine.ts";\n\nexport const claims = stateFor(2);\n',
      );
      assert.match(reportOf(claims), /no errors\.$/);
    },
  );

  test(
    "an edit that breaks its own file gets the new error, and the same error moved down a line is not new",
    { timeout: 60_000 },
    async () => {
      const broken =
        'import { stateFor } from "./engine.ts";\n\nexport function buildLayer(): number {\n  return stateFor(1);\n}\n';
      assert.match(
        reportOf(await change("src/layer.ts", broken)),
        /1 new error\.\nsrc\/layer\.ts:4 TS2322 Type 'string' is not assignable to type 'number'\./,
      );
      assert.match(
        reportOf(await change("src/layer.ts", "// layer\n" + broken)),
        /no new errors; 1 remain\.\nsrc\/layer\.ts:5 TS2322/,
      );
    },
  );

  test(
    "a new file is checked, and a file outside TypeScript leaves the result as written",
    { timeout: 60_000 },
    async () => {
      assert.match(
        reportOf(await change("src/fresh.ts", "export const fresh: number = 'x';\n", "write")),
        /src\/fresh\.ts:1 TS2322/,
      );
      assert.equal(await change("notes.md", "# notes\n", "write"), undefined);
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

describe("a text search for a symbol ends with where it is declared and its type", () => {
  const repo = makeRepo();
  const loaded = loadTool();
  after(() => loaded.session_shutdown());
  // pi runs tool_result after bash; the rg output stands in for the search's own result.
  const searched = (command, isError = false) =>
    loaded.tool_result(
      {
        toolName: "bash",
        toolCallId: "call-" + Math.random(),
        input: { command },
        content: [{ type: "text", text: "src/layer.ts:1:..." }],
        isError,
      },
      { cwd: repo },
    );

  test("an rg for stateFor gets its declaration and signature after the matches", { timeout: 60_000 }, async () => {
    // A command the #2250 L2 builder sent, with the fixture's symbol.
    const result = await searched("rg -n 'stateFor\\(' src | head -20");
    assert.equal(result.content[0].text, "src/layer.ts:1:...");
    assert.match(
      result.content.at(-1).text,
      /^lsp: stateFor is declared at src\/engine\.ts:1:17  function stateFor\(name: string\): string\nlsp refs, callers and hover/,
    );
  });

  test("a declaration with a doc comment shows its signature alone", { timeout: 60_000 }, async () => {
    const result = await searched("rg -n -w rounded src");
    assert.match(
      result.content.at(-1).text,
      /^lsp: rounded is declared at src\/money\.ts:2:17  function rounded\(price: number\): number\n/,
    );
  });

  test("a search for text, or one that failed, is left as it came back", { timeout: 60_000 }, async () => {
    assert.equal(await searched("rg -n 'TODO|FIXME' src"), undefined);
    assert.equal(await searched("rg -n memory src"), undefined);
    assert.equal(await searched("rg -n stateFor src", true), undefined);
  });

  test(
    "a multi-symbol identifier alternation gets lsp declaration hints while TODO|FIXME stays skipped",
    { timeout: 60_000 },
    async () => {
      assert.deepEqual(searchedSymbols("rg -n 'stateFor|rounded' src"), ["stateFor", "rounded"]);
      assert.deepEqual(searchedSymbols("rg -n '\\b(stateFor|rounded)\\b' src"), ["stateFor", "rounded"]);
      assert.deepEqual(searchedSymbols("rg -n 'TODO|FIXME' src"), []);
      const result = await searched("rg -n 'stateFor|rounded' src");
      assert.ok(result);
      assert.match(result.content.at(-1).text, /lsp: stateFor is declared at src\/engine\.ts:1:17/);
      assert.match(result.content.at(-1).text, /lsp: rounded is declared at src\/money\.ts:2:17/);
    },
  );
});

describe("sibling ticket worktrees get edit diagnostics, lsp queries, and search hints from their own worktree", () => {
  const mainRepo = makeRepo();
  const git = (args, cwd = mainRepo) => {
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

  test("checkedTarget, resolveLspTarget, worktreeRootOf, and searchedDir resolve sibling worktrees", () => {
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
    assert.equal(searchedDir(`cd ${ticketWt} && rg -n 'ticketOnlyHelper' src`, buildLoop), join(ticketWt, "src"));
    assert.equal(searchedDir(`git -C ${ticketWt} grep -n ticketOnlyHelper`, buildLoop), ticketWt);
    assert.equal(cdTargetOf(`cd ${ticketWt} && pnpm vitest run`, buildLoop), ticketWt);
    assert.deepEqual(searchedSymbols(`git -C ${ticketWt} grep -n ticketOnlyHelper`), ["ticketOnlyHelper"]);
  });

  test(
    "editing an absolute path in a sibling worktree from build-loop reports TypeScript diagnostics",
    { timeout: 60_000 },
    async () => {
      const absFile = join(ticketWt, "src/ticket-only.ts");
      const event = { toolName: "edit", toolCallId: "wt-edit-1", input: { path: absFile } };
      await loaded.tool_call(event, { cwd: buildLoop });
      writeFileSync(
        absFile,
        'import { stateFor } from "./engine.ts";\n\nexport function ticketOnlyHelper(id: number): string {\n  return stateFor(String(id));\n}\n',
      );
      const result = await loaded.tool_result(
        { ...event, content: [{ type: "text", text: "Successfully replaced 1 block(s)." }], isError: false },
        { cwd: buildLoop },
      );
      assert.ok(result, "expected TypeScript diagnostic footer on sibling worktree edit");
      assert.match(
        result.content.at(-1).text,
        /^TypeScript after this change, in src\/ticket-only\.ts and the 1 file that imports it: 1 new error\./,
      );
      assert.match(result.content.at(-1).text, /src\/ticket-caller\.ts:3 TS2345/);

      // Fix the caller so subsequent tests see a clean worktree.
      const fixEvent = {
        toolName: "edit",
        toolCallId: "wt-edit-2",
        input: { path: join(ticketWt, "src/ticket-caller.ts") },
      };
      await loaded.tool_call(fixEvent, { cwd: buildLoop });
      writeFileSync(
        join(ticketWt, "src/ticket-caller.ts"),
        'import { ticketOnlyHelper } from "./ticket-only.ts";\n\nexport const used = ticketOnlyHelper(42);\n',
      );
      const fixed = await loaded.tool_result(
        { ...fixEvent, content: [{ type: "text", text: "Successfully replaced 1 block(s)." }], isError: false },
        { cwd: buildLoop },
      );
      assert.match(fixed.content.at(-1).text, /no errors\.$/);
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

  test(
    "bash cd <worktree> && rg and git -C <worktree> grep resolve symbols in that worktree",
    { timeout: 60_000 },
    async () => {
      const rgResult = await loaded.tool_result(
        {
          toolName: "bash",
          toolCallId: "wt-rg-1",
          input: { command: `cd ${ticketWt} && rg -n 'ticketOnlyHelper\\(' src` },
          content: [{ type: "text", text: "src/ticket-caller.ts:3:..." }],
          isError: false,
        },
        { cwd: buildLoop },
      );
      assert.ok(rgResult, "expected lsp declaration hint for cd <worktree> && rg");
      assert.match(
        rgResult.content.at(-1).text,
        /^lsp: ticketOnlyHelper is declared at src\/ticket-only\.ts:3:17  function ticketOnlyHelper\(id: number\): string/,
      );

      const gitGrepResult = await loaded.tool_result(
        {
          toolName: "bash",
          toolCallId: "wt-gg-1",
          input: { command: `git -C ${ticketWt} grep -n ticketOnlyHelper` },
          content: [{ type: "text", text: "src/ticket-caller.ts:3:..." }],
          isError: false,
        },
        { cwd: buildLoop },
      );
      assert.ok(gitGrepResult, "expected lsp declaration hint for git -C <worktree> grep");
      assert.match(
        gitGrepResult.content.at(-1).text,
        /^lsp: ticketOnlyHelper is declared at src\/ticket-only\.ts:3:17/,
      );
    },
  );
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
          join(ROOT, "extensions/lsp.ts"),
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
    const started = Date.now();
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
    const elapsed = Date.now() - started;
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
