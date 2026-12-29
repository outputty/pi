import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildCloseComment, buildNotifyMessage, parseCloseReason } from "../cli/build/close-ticket.ts";
import { layerBranchName } from "../cli/build/layer.ts";
import { missingReportSections, validateReport } from "../cli/build/post-report.ts";
import { cleanReviewDirs } from "../cli/build/review-prep.ts";
import { linkWorktreeEntries } from "../cli/lib/fs.ts";
import { archivePlan } from "../cli/plan/archive.ts";
import { validateTicketDraft } from "../cli/plan/check-draft.ts";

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
        join(ROOT, "cli/build/rg-gate.ts"),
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
        join(ROOT, "cli/build/rg-gate.ts"),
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

test("all CLI entrypoints support --help (exit 0) and reject unknown flags (exit 2)", () => {
  const scripts = [
    "cli/index.ts",
    "cli/build/base-verify.ts",
    "cli/build/classify.ts",
    "cli/build/close-ticket.ts",
    "cli/build/commit.ts",
    "cli/build/exec.ts",
    "cli/build/file-followup.ts",
    "cli/build/layer.ts",
    "cli/build/ledger.ts",
    "cli/build/pick.ts",
    "cli/build/post-report.ts",
    "cli/build/pr-draft.ts",
    "cli/build/review-prep.ts",
    "cli/build/rg-gate.ts",
    "cli/build/step-check.ts",
    "cli/build/unwrap.ts",
    "cli/plan/archive.ts",
    "cli/plan/check-draft.ts",
    "cli/plan/context.ts",
    "cli/plan/others.ts",
    "cli/plan/spec-pr.ts",
    "cli/herdr/fleet.ts",
    "cli/herdr/session.ts",
    "cli/init/check.ts",
    "cli/init/detect.ts",
    "cli/init/pre-commit.ts",
    "cli/research/fan-out.ts",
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

test("cli/index.ts dispatches subcommands and preserves -- pass-through for build exec", () => {
  const router = join(ROOT, "cli/index.ts");
  for (const sub of ["build", "plan", "herdr", "init", "research"]) {
    const help = execFileSync("node", [router, sub, "--help"], { encoding: "utf8" });
    assert.match(help, new RegExp(`USAGE.*${sub}`));
  }
  const pass = execFileSync("node", [router, "build", "exec", "--", "node", "-e", "console.log('PASS_THROUGH')"], {
    encoding: "utf8",
  });
  assert.match(pass, /PASS_THROUGH/);
});

test("close-ticket helpers validate reasons and format comments and orchestrator messages", () => {
  assert.equal(parseCloseReason("already-fixed"), "already-fixed");
  assert.equal(parseCloseReason("deferred"), "deferred");
  assert.equal(parseCloseReason("spec-conflict"), "spec-conflict");
  assert.throws(() => parseCloseReason("invalid"), /invalid --reason/);

  assert.match(
    buildCloseComment({ reason: "already-fixed", base: "main", proof: "all green" }),
    /Already fixed on main; verified on HEAD\.\n\nall green/,
  );
  assert.match(
    buildCloseComment({ reason: "deferred", followup: 200, proof: "needs UX call" }),
    /deferred blocker to #200 \(needs-planning\): needs UX call/,
  );
  assert.equal(
    buildNotifyMessage({ ticket: 132, reason: "spec-conflict", why: "prd.md:12" }),
    "NEEDS USER #132: premise conflicts with prd.md:12",
  );
});

test("post-report validates all 6 required sections of tmp/report.md", () => {
  const full = [
    "- **PR**: https://github.com/o/r/pull/1",
    "- **Criteria**: PASS",
    "- **Review**: VERDICT: PASS",
    "- **Delivered**: Shipped CLI commands",
    "- **Inferences / follow-ups**: None",
    "- **Skipped / unchecked**: None",
  ].join("\n");
  assert.deepEqual(missingReportSections(full), []);
  assert.doesNotThrow(() => validateReport(full));

  const partial = "- **PR**: #1\n- **Criteria**: PASS\n";
  const missing = missingReportSections(partial);
  assert.deepEqual(missing, ["Review", "Delivered", "Inferences / follow-ups", "Skipped / unchecked"]);
  assert.throws(() => validateReport(partial), /report lacks required sections: Review/);
});

test("layerBranchName computes single-layer and L2+ stack branch names", () => {
  assert.equal(layerBranchName({ ticket: 123, slug: "cli" }), "feature/cli-123");
  assert.equal(layerBranchName({ ticket: 123, layer: 1, slug: "cli" }), "feature/cli-123-l1");
  assert.equal(layerBranchName({ ticket: 123, layer: 2, below: "feature/x-123-l1" }), "feature/x-123-l2");
  assert.equal(layerBranchName({ ticket: 123, layer: 3, slug: "x" }), "feature/x-123-l3");
});

test("review-prep --clean removes a temporary review directory without --ticket or --base", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-prep-clean-unit-"));
  try {
    const out = JSON.parse(
      execFileSync("node", [join(ROOT, "cli/index.ts"), "build", "review-prep", "--clean", dir], { encoding: "utf8" }),
    );
    assert.equal(out.removed, true);
    assert.equal(existsSync(dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("linkWorktreeEntries strips trailing slashes when symlinking pnpm workspace node_modules", () => {
  const src = mkdtempSync(join(tmpdir(), "wt-link-src-"));
  const dst = mkdtempSync(join(tmpdir(), "wt-link-dst-"));
  try {
    writeFileSync(join(src, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    mkdirSync(join(src, "node_modules"), { recursive: true });
    mkdirSync(join(src, "packages/core/node_modules"), { recursive: true });
    mkdirSync(join(dst, "packages/core"), { recursive: true });

    const excluded: string[] = [];
    const linked = linkWorktreeEntries(src, dst, ["node_modules"], { exclude: (_d, e) => excluded.push(e) });

    assert.deepEqual(linked, ["node_modules", "packages/core/node_modules"]);
    assert.deepEqual(excluded, ["node_modules", "packages/core/node_modules"]);
    assert.equal(lstatSync(join(dst, "node_modules")).isSymbolicLink(), true);
    assert.equal(lstatSync(join(dst, "packages/core/node_modules")).isSymbolicLink(), true);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});
