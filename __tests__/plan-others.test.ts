import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chunk, orchestrateOthers } from "../cli/plan/others.ts";

const execFileAsync = promisify(execFile);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "cli/plan/others.ts");

async function setup({
  plans,
  tickets,
  apiFails = false,
}: {
  plans: string[];
  tickets?: Array<{ number: number; title: string }>;
  apiFails?: boolean;
}) {
  const base = mkdtempSync(join(tmpdir(), "others-"));
  const plansDir = join(base, "plans");
  mkdirSync(plansDir);
  for (const name of plans) writeFileSync(join(plansDir, name), "draft");

  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: base });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/o/r.git"], { cwd: base });

  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "gh"), 0o755);

  let lastUrl = "";
  const server = createServer((req, res) => {
    lastUrl = req.url ?? "";
    res.setHeader("Content-Type", "application/json");
    if (apiFails) {
      res.statusCode = 500;
      res.end(JSON.stringify({ message: "boom" }));
      return;
    }
    res.end(JSON.stringify(tickets ?? []));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    base,
    plansDir,
    getLastUrl: () => lastUrl,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_TOKEN: "test-token",
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
    },
    close: () => {
      server.closeAllConnections();
      server.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}

describe("the plan's others script lists what a draft is checked against", () => {
  test("it fetches open issues via Octokit, omits own/non-md files, and splits every ten items", async () => {
    const tickets = Array.from({ length: 10 }, (_, index) => ({ number: index + 1, title: "Ticket " + (index + 1) }));
    const ctx = await setup({ plans: ["own.md", "retry.md", "cache.md", "notes.txt"], tickets });
    try {
      const { stdout: out } = await execFileAsync("node", [SCRIPT, ctx.plansDir, "own"], {
        cwd: ctx.base,
        env: ctx.env,
        encoding: "utf8",
      });
      const lines = out
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));

      assert.match(ctx.getLastUrl(), /^\/repos\/o\/r\/issues\?state=open/);
      assert.deepEqual(
        lines.map((line) => line.length),
        [10, 2],
      );
      assert.deepEqual(lines[0].slice(0, 2), [
        "plan " + join(ctx.plansDir, "cache.md"),
        "plan " + join(ctx.plansDir, "retry.md"),
      ]);
      assert.ok(lines.flat().includes("ticket #10 Ticket 10"));
      assert.ok(!lines.flat().some((item) => item.includes("own.md") || item.includes("notes.txt")));
    } finally {
      ctx.close();
    }
  });

  test("chunk boundaries, missing arguments, and API failures fail explicitly", async () => {
    assert.deepEqual(chunk([1, 2, 3, 4], 2), [
      [1, 2],
      [3, 4],
    ]);
    assert.deepEqual(
      chunk(
        Array.from({ length: 10 }, (_, i) => i),
        10,
      ).length,
      1,
    );
    assert.deepEqual(
      chunk(
        Array.from({ length: 11 }, (_, i) => i),
        10,
      ).map((c) => c.length),
      [10, 1],
    );
    await assert.rejects(async () => orchestrateOthers("", "own"), /usage: outputty plan others/);
    await assert.rejects(async () => orchestrateOthers("/tmp/plans", ""), /usage: outputty plan others/);

    const ctx = await setup({ plans: [], apiFails: true });
    try {
      await assert.rejects(() => execFileAsync("node", [SCRIPT, ctx.plansDir, "own"], { cwd: ctx.base, env: ctx.env }));
    } finally {
      ctx.close();
    }
  });

  test("running through a symlink executes the CLI entrypoint", async () => {
    const ctx = await setup({ plans: ["alpha.md"], tickets: [] });
    try {
      const link = join(ctx.base, "others-link.ts");
      symlinkSync(SCRIPT, link);
      const { stdout: out } = await execFileAsync("node", [link, ctx.plansDir, "own"], {
        cwd: ctx.base,
        env: ctx.env,
        encoding: "utf8",
      });
      assert.deepEqual(JSON.parse(out.trim()), ["plan " + join(ctx.plansDir, "alpha.md")]);
    } finally {
      ctx.close();
    }
  });

  test("a missing plans directory returns only open tickets instead of throwing", async () => {
    const ctx = await setup({ plans: [], tickets: [{ number: 42, title: "Only ticket" }] });
    try {
      const { stdout: out } = await execFileAsync("node", [SCRIPT, "/nonexistent-plans-dir", "own"], {
        cwd: ctx.base,
        env: ctx.env,
        encoding: "utf8",
      });
      assert.deepEqual(JSON.parse(out.trim()), ["ticket #42 Only ticket"]);
    } finally {
      ctx.close();
    }
  });
});
