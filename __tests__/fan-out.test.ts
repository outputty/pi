import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { advanceFanOut, configFanOut, initFanOut } from "../cli/research/fan-out.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "cli/research/fan-out.ts");

test("fan-out.ts is model-agnostic by default, reads .pi/setup.json models, deduplicates across levels, and stops on convergence", () => {
  const dir = mkdtempSync(join(tmpdir(), "fan-out-"));
  const statePath = join(dir, "state.json");
  try {
    const agnostic = initFanOut({
      statePath,
      cwd: dir,
      topic: "Agnostic",
      axes: ["Axis A"],
    });
    assert.equal(agnostic.model, "");
    assert.equal(agnostic.thinking, "");
    assert.equal("model" in agnostic.agents[0]!, false);
    assert.equal("thinking" in agnostic.agents[0]!, false);

    mkdirSync(join(dir, ".pi"), { recursive: true });
    writeFileSync(
      join(dir, ".pi/setup.json"),
      JSON.stringify({ models: { researcher: "helium", thinking: { researcher: "medium" } } }),
    );
    const init = initFanOut({
      statePath,
      cwd: dir,
      topic: "Builder architecture",
      axes: ["DAG leaks", "Proxy casts"],
    });
    assert.equal(init.level, 1);
    assert.equal(init.depth, 2);
    assert.equal(init.model, "helium");
    assert.equal(init.thinking, "medium");
    assert.equal(init.agents.length, 2);
    assert.equal(init.agents[0]?.subagent_type, "scout");
    assert.equal(init.agents[0]?.model, "helium");
    assert.equal(init.agents[0]?.thinking, "medium");
    assert.equal(init.agents[0]?.thinking, "medium");

    const cfg = configFanOut(statePath, { depth: 3, model: "neon", thinking: "high" });
    assert.equal(cfg.depth, 3);
    assert.equal(cfg.updatedPending, 2);

    const l2 = advanceFanOut(statePath, [
      {
        nodeId: "L1-1",
        findings: [
          { summary: "Verified leak", source: "src/a.ts:10" },
          { summary: "Unsourced claim", source: "" },
        ],
        surfaced: [
          { key: "child-knobs", title: "ChildKnobs coupling", question: "Where is ChildKnobs used?" },
          { key: "dag-leaks", title: "Already seen at L1", question: "Duplicate of L1 axis" },
        ],
      },
      {
        nodeId: "L1-2",
        findings: [{ summary: "Proxy replay", source: "src/b.ts:20" }],
        surfaced: [{ key: "child-knobs", title: "Duplicate across L1", question: "Should be deduped" }],
      },
    ]);
    assert.equal(l2.done, false);
    assert.equal(l2.level, 2);
    assert.deepEqual(l2.skippedDuplicates, ["dag-leaks", "child-knobs"]);
    assert.equal(l2.rejectedFindings.length, 1);
    assert.equal(l2.agents?.length, 1);
    assert.equal(l2.agents?.[0]?.model, "neon");
    assert.equal(l2.agents?.[0]?.thinking, "high");

    const done = advanceFanOut(statePath, [
      {
        nodeId: "L2-1",
        findings: [{ summary: "All callers mapped", source: "src/c.ts:5" }],
        surfaced: [],
      },
    ]);
    assert.equal(done.done, true);
    assert.equal(done.reason, "converged");
    assert.equal(done.totalFindings, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fan-out.ts CLI supports init, status, advance, and exits 2 on unknown flags", () => {
  const dir = mkdtempSync(join(tmpdir(), "fan-out-cli-"));
  const statePath = join(dir, "state.json");
  const inputPath = join(dir, "l1.json");
  try {
    const out = JSON.parse(
      execFileSync("node", [SCRIPT, "init", "--state", statePath, "--topic", "Test", "--axes", "Axis A,Axis B"], {
        encoding: "utf8",
      }),
    );
    assert.equal(out.level, 1);
    assert.equal(out.agents.length, 2);

    const status = JSON.parse(execFileSync("node", [SCRIPT, "status", "--state", statePath], { encoding: "utf8" }));
    assert.equal(status.pending, 2);
    assert.equal(status.completed, 0);

    writeFileSync(
      inputPath,
      JSON.stringify([
        { nodeId: "L1-1", findings: [{ summary: "f1", source: "a.ts:1" }], surfaced: [] },
        { nodeId: "L1-2", findings: [{ summary: "f2", source: "b.ts:2" }], surfaced: [] },
      ]),
    );
    const adv = JSON.parse(
      execFileSync("node", [SCRIPT, "advance", "--state", statePath, "--input", inputPath], { encoding: "utf8" }),
    );
    assert.equal(adv.done, true);
    assert.equal(adv.reason, "converged");
    assert.equal(adv.totalFindings, 2);

    assert.throws(
      () => execFileSync("node", [SCRIPT, "status", "--bogus"], { encoding: "utf8", stdio: "pipe" }),
      (e: any) => e.status === 2,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fan-out.ts --mode review defaults to reviewer subagents and carries review contract into prompts", () => {
  const dir = mkdtempSync(join(tmpdir(), "fan-out-rev-"));
  const statePath = join(dir, "review.json");
  try {
    const init = initFanOut({
      statePath,
      mode: "review",
      topic: "PR #99 (feature/x -> main)",
      axes: ["API surface & DX", "Onion DAG & invariants"],
    });
    assert.equal(init.mode, "review");
    assert.equal(init.agentType, "reviewer");
    assert.equal(init.agents[0]?.subagent_type, "reviewer");
    assert.match(init.agents[0]?.prompt ?? "", /Edit nothing, create no mcp__piqado__todo_manage items/);

    const l2 = advanceFanOut(statePath, [
      {
        nodeId: "L1-1",
        findings: [{ summary: "Leaky option", source: "src/api.ts:12", severity: "high", fix: "Narrow type" }],
        surfaced: [{ key: "leaky-option", title: "Caller spread", question: "Audit all callers" }],
      },
      { nodeId: "L1-2", findings: [], surfaced: [] },
    ]);
    assert.equal(l2.done, false);
    assert.equal(l2.agents?.[0]?.subagent_type, "reviewer");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fan-out.ts defaults to import-graph traversal with bidirectional deps and requires --horizontal for repo-wide sweeps", () => {
  const dir = mkdtempSync(join(tmpdir(), "fan-out-graph-"));
  try {
    execFileSync("mkdir", ["-p", join(dir, "src")]);
    writeFileSync(
      join(dir, "src/a.ts"),
      'import { b } from "./b.ts";\n// import { u } from "./unrelated.ts";\nexport const a = b + 1;\n',
    );
    writeFileSync(join(dir, "src/b.ts"), "export const b = 42;\n");
    writeFileSync(join(dir, "src/c.ts"), 'import { a } from "./a.ts";\nexport const c = a + 1;\n');
    writeFileSync(join(dir, "src/unrelated.ts"), "export const u = 0;\n");

    const statePath = join(dir, "state.json");
    const init = initFanOut({
      statePath,
      cwd: dir,
      mode: "review",
      topic: "Diff review",
      axes: ["src/a.ts"],
    });
    assert.equal(init.traversal, "import-graph");
    assert.deepEqual(init.agents[0]?.allowedPaths, ["src/a.ts"]);
    assert.match(init.agents[0]?.prompt ?? "", /Allowed paths\/globs \(STRICT.*src\/a\.ts/);
    assert.match(init.agents[0]?.prompt ?? "", /Repo structure: src\//);

    const l2 = advanceFanOut(statePath, [
      {
        nodeId: "L1-1",
        findings: [{ summary: "Type change", source: "src/a.ts:2" }],
        surfaced: [
          { key: "a-deps", title: "Check a deps", question: "Verify callers and callees", paths: ["src/a.ts"] },
        ],
      },
    ]);
    assert.equal(l2.done, false);
    assert.deepEqual(l2.agents?.[0]?.allowedPaths, ["src/a.ts", "src/b.ts", "src/c.ts"]);
    assert.equal(l2.agents?.[0]?.allowedPaths.includes("src/unrelated.ts"), false);

    const hState = join(dir, "horiz.json");
    const horiz = initFanOut({
      statePath: hState,
      cwd: dir,
      horizontal: true,
      topic: "Horizontal sweep",
      axes: ["All builders"],
    });
    assert.equal(horiz.traversal, "horizontal");
    assert.match(horiz.agents[0]?.prompt ?? "", /Horizontal sweep \(opt-in\)/);

    const globState = join(dir, "glob.json");
    const globInit = initFanOut({
      statePath: globState,
      cwd: dir,
      topic: "Glob discovery",
      axes: ["src/{a,b}.ts"],
    });
    assert.deepEqual(globInit.agents[0]?.allowedPaths, ["src/a.ts", "src/b.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
