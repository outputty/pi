import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { analyzeComplexity, parseFunctionsInSource } from "../cli/build/complexity.ts";
import { readReceipt } from "../cli/build/lib/verify.ts";
import { prepareReview } from "../cli/build/review-prep.ts";
import { loadRepoSetup } from "../cli/lib/setup.ts";
import { initFanOut } from "../cli/research/fan-out.ts";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "cli/index.ts");

/** Initializes a temporary git repository on branch `main` for complexity tests. */
function initGitRepo(dir: string): void {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test User");
}

/** Stages and commits all files in a temporary test repository. */
function commitAll(dir: string, message: string): void {
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", message], { cwd: dir, stdio: "pipe" });
}

test("parseFunctionsInSource extracts all four metrics, visibility, and docstrings in one pass", () => {
  const source = [
    "/** Existing hotspot untouched later. */",
    "export function untouchedHotspot(x: number) {",
    "  if (x > 0) {",
    "    for (let i = 0; i < x; i++) {",
    "      if (i % 2 === 0 && x > 10) return i;",
    "    }",
    "  }",
    "  return 0;",
    "}",
    "",
    "const helperArrow = (flag: boolean) => (flag ? 1 : 0);",
  ].join("\n");

  const parsed = parseFunctionsInSource("src/sample.ts", source);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.functions.length, 2);

  const [hotspot, helper] = parsed.functions;
  assert.equal(hotspot?.id, "untouchedHotspot");
  assert.equal(hotspot?.visibility, "exported");
  assert.equal(hotspot?.docstring, "Existing hotspot untouched later.");
  assert.equal(hotspot?.metrics.cyclomatic, 5);
  assert.equal(hotspot?.metrics.nesting, 3);
  assert.equal(hotspot?.metrics.loc, 8);
  assert.ok((hotspot?.metrics.cognitive ?? 0) >= 6);

  assert.equal(helper?.id, "helperArrow");
  assert.equal(helper?.visibility, "internal");
  assert.equal(helper?.docstring, null);
  assert.equal(helper?.metrics.cyclomatic, 2);
});

test("analyzeComplexity enforces docstring states, hotspot/delta thresholds, determinism, and skips non-code/unparseable/deleted functions", () => {
  const dir = mkdtempSync(join(tmpdir(), "complexity-e2e-"));
  try {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });

    const deepLines = Array.from({ length: 20 }, (_, i) => `  if (n === ${i}) return ${i};`).join("\n");
    writeFileSync(
      join(dir, "src/app.ts"),
      [
        "/** Pre-existing hotspot outside diff. */",
        "export function legacyHotspot(n: number) {",
        "  if (n > 0) {",
        "    if (n > 1) {",
        "      if (n > 2) {",
        "        if (n > 3) {",
        "          if (n > 4) {",
        deepLines,
        "          }",
        "        }",
        "      }",
        "    }",
        "  }",
        "  return 0;",
        "}",
        "",
        "/** Keeps docstring unchanged. */",
        "export function keepDoc(x: number) { return x + 1; }",
        "",
        "/** Will be stripped. */",
        "function stripDoc(x: number) { return x + 2; }",
        "",
        "/** Will be deleted. */",
        "function removedFn() { return 1; }",
        "",
        "/** Will get large delta. */",
        "export function largeDeltaFn(x: number) { return x; }",
      ].join("\n"),
    );
    commitAll(dir, "base");

    execFileSync("git", ["checkout", "-b", "feature"], { cwd: dir, stdio: "pipe" });
    writeFileSync(
      join(dir, "src/app.ts"),
      [
        "/** Pre-existing hotspot outside diff. */",
        "export function legacyHotspot(n: number) {",
        "  if (n > 0) {",
        "    if (n > 1) {",
        "      if (n > 2) {",
        "        if (n > 3) {",
        "          if (n > 4) {",
        deepLines,
        "          }",
        "        }",
        "      }",
        "    }",
        "  }",
        "  return 0;",
        "}",
        "",
        "/** Keeps docstring unchanged. */",
        "export function keepDoc(x: number) { if (x > 0) return x + 1; return 0; }",
        "",
        "function stripDoc(x: number) { return x + 3; }",
        "",
        "function missingDoc(x: number) { return x; }",
        "",
        "/** Updated docstring for modified complex fn. */",
        "export function largeDeltaFn(x: number) {",
        "  if (x > 1 && x < 2 && x !== 3 && x !== 4 && x !== 5 && x !== 6 && x !== 7) return 1;",
        "  return 0;",
        "}",
      ].join("\n"),
    );
    writeFileSync(join(dir, "src/broken.ts"), "export function broken( {");
    writeFileSync(join(dir, "README.md"), "# Docs\n");
    commitAll(dir, "feature changes");

    const run1 = spawnSync(process.execPath, [CLI, "build", "complexity", "--base", "main", "--cwd", dir], {
      encoding: "utf8",
    });
    const run2 = spawnSync(process.execPath, [CLI, "build", "complexity", "--base", "main", "--cwd", dir], {
      encoding: "utf8",
    });

    assert.equal(run1.status, 1);
    assert.equal(run2.status, 1);
    assert.equal(run1.stdout, run2.stdout);

    assert.doesNotMatch(run1.stdout, /legacyHotspot/);
    assert.match(
      run1.stdout,
      /src\/app\.ts#keepDoc \(exported\).*\[WARN: minor delta\].*UNCHANGED \[REVIEW: verify accuracy\]/,
    );
    assert.match(run1.stdout, /src\/app\.ts#stripDoc \(internal\).*STRIPPED \[FAIL: docstring stripped\]/);
    assert.match(run1.stdout, /src\/app\.ts#missingDoc \(internal\).*MISSING \[FAIL: docstring required\]/);
    assert.match(
      run1.stdout,
      /src\/app\.ts#largeDeltaFn \(exported\).*\[FAIL: large delta breach \(cyclomaticDelta > 5\)\].*UPDATED \[REVIEW: semantic audit\]/,
    );

    const report = analyzeComplexity({ base: "main", cwd: dir });
    assert.equal(report.ok, false);
    assert.deepEqual(report.deletedFunctions, ["src/app.ts#removedFn"]);
    assert.deepEqual(report.skippedFiles, ["README.md", "src/broken.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(".pi/setup.json overrides complexity thresholds and minor warnings keep review-prep receipt ok: true", async () => {
  const dir = mkdtempSync(join(tmpdir(), "complexity-setup-"));
  let bundleDir = "";
  try {
    initGitRepo(dir);
    mkdirSync(join(dir, ".pi"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, ".pi/setup.json"),
      JSON.stringify({
        complexity: {
          hotspot: { loc: 120 },
          delta: { cyclomaticDelta: 10 },
        },
      }),
    );
    writeFileSync(join(dir, "src/mod.ts"), "/** Base fn. */\nexport function calc(x: number) { return x; }\n");
    commitAll(dir, "base");
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", "main"], { cwd: dir, stdio: "pipe" });

    execFileSync("git", ["checkout", "-b", "feat"], { cwd: dir, stdio: "pipe" });
    writeFileSync(
      join(dir, "src/mod.ts"),
      "/** Base fn. */\nexport function calc(x: number) { if (x > 0) return x; return 0; }\n",
    );
    writeFileSync(join(dir, "todos.md"), "- [x] Done\n");
    writeFileSync(join(dir, "ticket.md"), "# #1 Test\n");
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(join(dir, "tmp/ticket-1.md"), "# #1 Test\n");
    commitAll(dir, "feat");

    const setup = loadRepoSetup(dir);
    assert.equal(setup.complexity.hotspot.loc, 120);
    assert.equal(setup.complexity.hotspot.cyclomatic, 15);
    assert.equal(setup.complexity.delta.cyclomaticDelta, 10);

    const prep = await prepareReview({
      pr: 0,
      ticket: 1,
      base: "main",
      cwd: dir,
      todosFile: join(dir, "todos.md"),
    });
    bundleDir = prep.tmpDir;
    assert.equal(prep.preflightOk, true);
    assert.equal(prep.complexityOk, true);
    const preflightText = readFileSync(prep.preflightFile, "utf8");
    assert.match(preflightText, /## Complexity & Docstring Delta/);
    assert.match(preflightText, /\[WARN: minor delta\]/);
    const receipt = readReceipt(dir);
    assert.equal(receipt?.ok, true);

    const fanOut = initFanOut({
      statePath: join(dir, "tmp/fanout.json"),
      cwd: dir,
      base: "main",
      mode: "review",
      topic: "feat -> main",
      axes: [],
    });
    assert.equal(fanOut.complexity?.ok, true);
    assert.match(fanOut.complexity?.text ?? "", /src\/mod\.ts#calc/);
    assert.match(fanOut.agents[0]?.prompt ?? "", /Deterministic complexity & docstring report:/);
  } finally {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeComplexity compares against merge-base when base branch advances after branch point", () => {
  const dir = mkdtempSync(join(tmpdir(), "complexity-mergebase-"));
  try {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/feature.ts"), "/** Initial. */\nexport function f() { return 1; }\n");
    writeFileSync(join(dir, "src/unrelated.ts"), "/** Unrelated. */\nexport function u() { return 1; }\n");
    commitAll(dir, "base");

    execFileSync("git", ["checkout", "-b", "feat"], { cwd: dir, stdio: "pipe" });
    writeFileSync(
      join(dir, "src/feature.ts"),
      "/** Updated. */\nexport function f(x: number) { return x > 0 ? x : 0; }\n",
    );
    commitAll(dir, "feat change");

    execFileSync("git", ["checkout", "main"], { cwd: dir, stdio: "pipe" });
    writeFileSync(join(dir, "src/unrelated.ts"), "export function u() { return 2; }\n");
    commitAll(dir, "main advances without docstring");

    execFileSync("git", ["checkout", "feat"], { cwd: dir, stdio: "pipe" });
    const report = analyzeComplexity({ base: "main", cwd: dir });
    assert.equal(report.ok, true);
    assert.deepEqual(report.changedFiles, ["src/feature.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
