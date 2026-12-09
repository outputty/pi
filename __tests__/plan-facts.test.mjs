import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FACTS = join(ROOT, "skills/plan/scripts/facts.mjs");
const OBJECTION = join(ROOT, "skills/plan/scripts/objection.mjs");
const SECTIONS = ["Tree", "Settled", "Facts", "Rounds", "Corrections", "Reversals", "Spikes", "Attempted"];

/**
 * Builds a repo folder with a principles.md and a source file, a plan file holding the fact table, and a fake `claude` on PATH that
 * logs each call and prints `verdicts`. The fake stands in for Haiku because a live call needs a login, the network
 * and money on every test run; objection-agreement.mjs measures the live classifier.
 */
function setup({ table, verdicts = [] }) {
  const repo = mkdtempSync(join(tmpdir(), "facts-"));
  writeFileSync(join(repo, "principles.md"), "# Principles\n\nNo feature ships without a test case a user can run.\n");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/csv.ts"), "export const a = 1;\nexport function writeCsv(rows) {}\n");
  const tablePath = join(repo, "plan.md");
  const scoped = {
    ...table,
    facts: (table.facts ?? []).map((fact) => ("scope" in fact ? fact : { ...fact, scope: "today" })),
  };
  writeFileSync(tablePath, planFile(scoped));
  const bin = join(repo, "bin");
  mkdirSync(bin);
  const log = join(repo, "claude.log");
  const output = JSON.stringify({ structured_output: { verdicts } });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho call >> '${log}'\ncat <<'EOF'\n${output}\nEOF\n`);
  chmodSync(join(bin, "claude"), 0o755);
  return { repo, tablePath, log, env: { ...process.env, PATH: bin + ":" + process.env.PATH } };
}

/** Writes a plan file with every section references/plan-file.md names, the table in its Facts section. */
function planFile(table, sections = SECTIONS) {
  const body = sections.map((section) =>
    section === "Facts"
      ? "## Facts\n\n```json facts\n" + JSON.stringify(table, null, 2) + "\n```\n"
      : `## ${section}\n\nnone\n`,
  );
  return "# plan\n\n" + body.join("\n");
}

/** Runs a script from the repo and returns its exit code and its JSON lines. */
function run(script, { repo, tablePath, env }) {
  const result = spawnSync("node", [script, tablePath], { cwd: repo, env, encoding: "utf8" });
  const lines = result.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { status: result.status, lines, stderr: result.stderr };
}

describe("facts.mjs proves a planning session's facts again", () => {
  test("a quote is proved at its line and unproved once the line says something else", () => {
    const table = {
      facts: [
        { id: "F1", claim: "csv.ts writes CSV", quote: { file: "src/csv.ts", line: 2, text: "function writeCsv" } },
        { id: "F2", claim: "line 1 writes CSV", quote: { file: "src/csv.ts", line: 1, text: "function writeCsv" } },
      ],
    };

    const { status, lines } = run(FACTS, setup({ table }));

    assert.equal(status, 1);
    assert.deepEqual(
      lines.map((line) => [line.id, line.status]),
      [
        ["F1", "proved"],
        ["F2", "unproved"],
      ],
    );
    assert.match(lines[1].detail, /src\/csv.ts:1 reads "export const a = 1;"/);
  });

  test("a command is proved only when it prints what the claim expects", () => {
    const table = {
      facts: [
        { id: "F1", claim: "node prints 4", run: { cmd: "node -e 'console.log(2+2)'", expect: "4" } },
        { id: "F2", claim: "node prints 5", run: { cmd: "node -e 'console.log(2+2)'", expect: "5" } },
        { id: "F3", claim: "a missing tool", run: { cmd: "no-such-tool-xyz", expect: "" } },
        { id: "F4", claim: "a guess" },
      ],
    };

    const { lines } = run(FACTS, setup({ table }));

    assert.deepEqual(
      lines.map((line) => line.status),
      ["proved", "unproved", "unproved", "unproved"],
    );
  });

  test("a slowdown is proved only on a benchmark the user accepted, beyond the spread of the before runs", () => {
    const table = {
      constraints: [
        { id: "C1", text: "export time", origin: "#812", answer: "keep it", usable: true },
        { id: "C2", text: "old export time", origin: "#700", answer: "drop it, the query is gone", usable: false },
      ],
      facts: [
        { id: "F1", claim: "slower", perf: { constraint: "C1", before: "echo 10", after: "echo 20", runs: 3 } },
        { id: "F2", claim: "same", perf: { constraint: "C1", before: "echo 10", after: "echo 10", runs: 3 } },
        {
          id: "F3",
          claim: "unaccepted",
          perf: { constraint: "C2", before: "touch ran; echo 1", after: "echo 9", runs: 3 },
        },
      ],
    };
    const context = setup({ table });

    const { lines } = run(FACTS, context);

    assert.deepEqual(
      lines.map((line) => line.status),
      ["proved", "unproved", "unproved"],
    );
    assert.equal(lines[0].detail, "before median 10 (10..10), after median 20 (20..20)");
    assert.match(lines[2].detail, /ask the user whether benchmark C2 is usable here and matters/);
    assert.equal(existsSync(join(context.repo, "ran")), false, "ran a benchmark the user dropped");
  });
});

test("facts.mjs fails while the plan file lacks a section, and a fact with no scope is unproved", () => {
  const table = {
    facts: [
      {
        id: "F1",
        scope: "today",
        claim: "csv.ts writes CSV",
        quote: { file: "src/csv.ts", line: 2, text: "writeCsv" },
      },
      {
        id: "F2",
        scope: "",
        claim: "the design cannot stream",
        quote: { file: "src/csv.ts", line: 2, text: "writeCsv" },
      },
    ],
  };
  const context = setup({ table });
  writeFileSync(
    context.tablePath,
    planFile(
      table,
      SECTIONS.filter((section) => section !== "Settled"),
    ),
  );

  const { status, lines } = run(FACTS, context);

  assert.equal(status, 1);
  assert.deepEqual(
    lines.map((line) => [line.id, line.status]),
    [
      ["## Settled", "unproved"],
      ["F1", "proved"],
      ["F2", "unproved"],
    ],
  );
  assert.equal(lines[1].scope, "today");
  assert.equal(lines[2].detail, "no scope: today or end");
});

test("facts.mjs fails on a plan file with no table, naming the file", () => {
  const context = setup({ table: {} });
  writeFileSync(context.tablePath, "# plan\n\nno table\n");

  const { status, stderr } = run(FACTS, context);

  assert.equal(status, 1);
  assert.match(stderr, /plan.md holds no ```json facts block/);
});

describe("objection.mjs keeps only proved principle, implementation and performance objections", () => {
  const principle = {
    id: "F1",
    claim: "principles.md requires a runnable case",
    quote: { file: "principles.md", line: 3, text: "test case a user can run" },
  };
  const code = {
    id: "F2",
    claim: "src/csv.ts:2 already writes CSV",
    quote: { file: "src/csv.ts", line: 2, text: "writeCsv" },
  };

  test("an objection with no proof, an unproved fact or the wrong proof for its kind is dropped without a model call", () => {
    const table = {
      facts: [principle, code, { id: "F3", claim: "a guess" }],
      objections: [
        { kind: "scheduling", claim: "the pushdown ticket comes first, which delays this feature.", facts: [] },
        { kind: "implementation", claim: "it conflicts with the old writer", facts: ["F3"] },
        { kind: "implementation", claim: "it strays from the principles", facts: ["F1"] },
        { kind: "performance", claim: "it is slower", facts: ["F2"] },
      ],
    };
    const context = setup({ table });

    const { lines } = run(OBJECTION, context);

    assert.deepEqual(
      lines.map((line) => line.verdict),
      ["DROP", "DROP", "DROP", "DROP"],
    );
    assert.match(lines[0].why, /kind scheduling is not principle, implementation or performance/);
    assert.match(lines[1].why, /fact F3 is unproved/);
    assert.match(lines[2].why, /no fact proves this implementation objection/);
    assert.equal(existsSync(context.log), false, "called the classifier");
  });

  test("proved objections go to one classifier call, and only a KEEP of the same kind keeps one", () => {
    const table = {
      facts: [principle, code],
      objections: [
        { kind: "principle", claim: "the draft has no runnable case", facts: ["F1"] },
        { kind: "implementation", claim: "a second CSV writer beside src/csv.ts:2", facts: ["F2"] },
        { kind: "implementation", claim: "src/csv.ts:2 is ugly; rewrite it", facts: ["F2"] },
      ],
    };
    const verdicts = [
      { verdict: "KEEP", kind: "principle", why: "quotes a principle" },
      { verdict: "KEEP", kind: "performance", why: "filed as the wrong kind" },
      { verdict: "DROP", kind: "none", why: "taste" },
    ];
    const context = setup({ table, verdicts });

    const { lines } = run(OBJECTION, context);

    assert.deepEqual(
      lines.map((line) => line.verdict),
      ["KEEP", "DROP", "DROP"],
    );
    assert.equal(readFileSync(context.log, "utf8"), "call\n");
  });
});
