import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { cleanReviewDirs } from "../skills/build/scripts/review-prep.ts";
import { archivePlan } from "../skills/plan/scripts/archive.ts";
import { validateTicketDraft } from "../skills/plan/scripts/check-draft.ts";

const ROOT = resolve(import.meta.dirname, "..");

test("rg-gate.ts passes --zero on absent matches, skips missing dirs, and fails on --nonzero / --absent violations", () => {
  const dir = mkdtempSync(join(tmpdir(), "rg-gate-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/a.ts"), "export const keepMe = 1;\n");
    const pass = runRgGateOrThrow(dir);
    assert.equal(pass.ok, true);
    assert.deepEqual(pass.dirs, ["src"]);

    const fail = rgGateSafe(dir);
    assert.equal(fail.ok, false);
    assert.equal(fail.failures.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runRgGateOrThrow(dir: string) {
  return JSON.parse(
    execFileSync(
      "node",
      [
        join(ROOT, "skills/build/scripts/rg-gate.ts"),
        "--cwd",
        dir,
        "--dir",
        "src",
        "--dir",
        "types",
        "--zero",
        "legacyShim",
        "--nonzero",
        "keepMe",
        "--exists",
        "src/a.ts",
        "--absent",
        "src/old.ts",
      ],
      { encoding: "utf8" },
    ),
  );
}

function rgGateSafe(dir: string) {
  try {
    execFileSync(
      "node",
      [
        join(ROOT, "skills/build/scripts/rg-gate.ts"),
        "--cwd",
        dir,
        "--zero",
        "keepMe",
        "--nonzero",
        "missingSymbol",
        "--absent",
        "src/a.ts",
      ],
      { encoding: "utf8", stdio: "pipe" },
    );
    return { ok: true, failures: [] };
  } catch (e: any) {
    return JSON.parse(String(e.stdout));
  }
}

test("check-draft.ts validates rewrite-first headings and rejects Files: / missing Negative outcomes", () => {
  const good = `## Problem\nx\n## Assumptions\nNone\n## Solution\nx\n### Outcomes\n#### Positive\n- ok\n#### Negative\n- remove old\n## Decisions\nNone\n## Attempted\nNone\n## Next\n- Area: lsp\n- Base: main\n`;
  assert.equal(validateTicketDraft(good, "good.md").ok, true);

  const bad = `## Problem\nReplace old thing\n## Assumptions\nNone\n## Solution\nx\n### Outcomes\n#### Positive\n- ok\nFiles: a.ts\n## Decisions\nNone\n## Attempted\nNone\n## Next\n- Base: main\n`;
  const res = validateTicketDraft(bad, "bad.md");
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("Files:")));
  assert.ok(res.errors.some((e) => e.includes("#### Negative")));
  assert.ok(res.errors.some((e) => e.includes("- Area:")));
});

test("archivePlan writes Tickets header into git common root plans/filed and cleans tmp drafts", () => {
  const dir = mkdtempSync(join(tmpdir(), "archive-plan-"));
  try {
    execFileSync("git", ["init", dir], { stdio: "ignore" });
    mkdirSync(join(dir, "plans"), { recursive: true });
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(join(dir, "plans/my-slug.md"), "# plan my-slug\n\nBody\n");
    writeFileSync(join(dir, "tmp/ticket-my-slug.md"), "draft");
    writeFileSync(join(dir, "tmp/ops.json"), "{}");

    const res = archivePlan({ cwd: dir, slug: "my-slug", tickets: [101, 102] });
    assert.equal(res.removedPlan, true);
    assert.equal(existsSync(join(dir, "plans/my-slug.md")), false);
    assert.equal(existsSync(join(dir, "tmp/ticket-my-slug.md")), false);
    assert.equal(existsSync(join(dir, "tmp/ops.json")), false);
    const archived = readFileSync(res.filedPath, "utf8");
    assert.match(archived, /^Tickets: #101 #102\n\n# plan my-slug/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cleanReviewDirs removes matching /tmp/<repo>-review-pr-<pr>-* directories", () => {
  const fakeRepo = join(tmpdir(), "fake-repo-clean-test");
  const d1 = mkdtempSync(join(tmpdir(), "fake-repo-clean-test-review-pr-42-"));
  const d2 = mkdtempSync(join(tmpdir(), "fake-repo-clean-test-review-pr-99-"));
  try {
    const removed = cleanReviewDirs(fakeRepo, 42);
    assert.deepEqual(removed, [d1]);
    assert.equal(existsSync(d1), false);
    assert.equal(existsSync(d2), true);
  } finally {
    rmSync(d1, { recursive: true, force: true });
    rmSync(d2, { recursive: true, force: true });
  }
});

test("all new workflow scripts support --help (exit 0) and reject unknown flags (exit 2)", () => {
  const scripts = [
    "skills/build/scripts/exec.ts",
    "skills/build/scripts/base-verify.ts",
    "skills/build/scripts/rg-gate.ts",
    "skills/build/scripts/commit.ts",
    "skills/build/scripts/pr-draft.ts",
    "skills/build/scripts/file-followup.ts",
    "skills/plan/scripts/context.ts",
    "skills/plan/scripts/archive.ts",
    "skills/plan/scripts/check-draft.ts",
    "skills/plan/scripts/spec-pr.ts",
    "skills/herdr/scripts/fleet.ts",
  ];
  for (const rel of scripts) {
    const full = join(ROOT, rel);
    execFileSync("node", [full, "--help"], { encoding: "utf8" });
    assert.throws(
      () => execFileSync("node", [full, "--nonexistent-flag-xyz"], { encoding: "utf8", stdio: "pipe" }),
      (e: any) => e.status === 2,
      `${rel} should exit 2 on unknown flag`,
    );
  }
});
