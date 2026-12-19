import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chunk, orchestrateOthers } from "../skills/plan/scripts/others.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "skills/plan/scripts/others.ts");

/** Builds a plans folder and a fake `gh` that logs argv and prints `tickets` (or invalid output / fails). */
function setup({ plans, tickets, ghFails = false, rawStdout }) {
  const base = mkdtempSync(join(tmpdir(), "others-"));
  const plansDir = join(base, "plans");
  const argsFile = join(base, "gh-args.txt");
  mkdirSync(plansDir);
  for (const name of plans) writeFileSync(join(plansDir, name), "draft");
  const bin = join(base, "bin");
  mkdirSync(bin);
  const gh = join(bin, "gh");
  const stdout = rawStdout !== undefined ? rawStdout : JSON.stringify(tickets);
  writeFileSync(
    gh,
    ghFails
      ? "#!/bin/sh\nprintf '%s\\n' \"$*\" > " + JSON.stringify(argsFile) + "\nexit 1\n"
      : "#!/bin/sh\nprintf '%s\\n' \"$*\" > " + JSON.stringify(argsFile) + "\ncat <<'EOF'\n" + stdout + "\nEOF\n",
  );
  chmodSync(gh, 0o755);
  return { plansDir, argsFile, env: { ...process.env, PATH: bin + ":" + process.env.PATH } };
}

describe("the plan's others script lists what a draft is checked against", () => {
  test("it passes --state open --limit 500 to gh, omits own/non-md files, and splits every ten items", () => {
    const tickets = Array.from({ length: 10 }, (_, index) => ({ number: index + 1, title: "Ticket " + (index + 1) }));
    const { plansDir, argsFile, env } = setup({ plans: ["own.md", "retry.md", "cache.md", "notes.txt"], tickets });

    const out = execFileSync("node", [SCRIPT, plansDir, "own"], { env, encoding: "utf8" });
    const lines = out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    assert.equal(readFileSync(argsFile, "utf8").trim(), "issue list --state open --limit 500 --json number,title");
    assert.deepEqual(
      lines.map((line) => line.length),
      [10, 2],
    );
    assert.deepEqual(lines[0].slice(0, 2), [
      "plan " + join(plansDir, "cache.md"),
      "plan " + join(plansDir, "retry.md"),
    ]);
    assert.ok(lines.flat().includes("ticket #10 Ticket 10"));
    assert.ok(!lines.flat().some((item) => item.includes("own.md") || item.includes("notes.txt")));
  });

  test("chunk boundaries, missing arguments, and malformed gh JSON fail explicitly", () => {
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
    assert.throws(() => orchestrateOthers("", "own"), /usage: others\.ts/);
    assert.throws(() => orchestrateOthers("/tmp/plans", ""), /usage: others\.ts/);

    const { plansDir, env } = setup({ plans: [], rawStdout: "not-json" });
    const bad = spawnSync("node", [SCRIPT, plansDir, "own"], { env, encoding: "utf8" });
    assert.notEqual(bad.status, 0);
  });

  test("it leaves filed plans out, so the conflict check reads only drafts in progress", () => {
    const { plansDir, env } = setup({ plans: ["retry.md"], tickets: [] });
    mkdirSync(join(plansDir, "filed"));
    writeFileSync(join(plansDir, "filed", "cache.md"), "Tickets: #4\n");

    const out = execFileSync("node", [SCRIPT, plansDir, "own"], { env, encoding: "utf8" });

    assert.deepEqual(JSON.parse(out.trim()), ["plan " + join(plansDir, "retry.md")]);
  });

  test("it fails when gh fails, so a check that cannot read the tickets does not pass", () => {
    const { plansDir, env } = setup({ plans: [], tickets: [], ghFails: true });

    const result = spawnSync("node", [SCRIPT, plansDir, "own"], { env, encoding: "utf8" });

    assert.notEqual(result.status, 0);
  });

  test("it runs through a symlinked path, as under a symlinked ~/.claude", () => {
    const { plansDir, env } = setup({ plans: ["retry.md"], tickets: [] });
    const link = join(dirname(plansDir), "others-link.ts");
    symlinkSync(SCRIPT, link);

    const out = execFileSync("node", [link, plansDir, "own"], { env, encoding: "utf8" });

    assert.deepEqual(JSON.parse(out.trim()), ["plan " + join(plansDir, "retry.md")]);
  });

  test("a folder that does not exist is no plans", () => {
    const { env } = setup({ plans: [], tickets: [{ number: 7, title: "Only" }] });

    const out = execFileSync("node", [SCRIPT, "/nonexistent-plans-dir", "own"], { env, encoding: "utf8" });

    assert.deepEqual(JSON.parse(out.trim()), ["ticket #7 Only"]);
  });
});
