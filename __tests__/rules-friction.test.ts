import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clusterFriction, logFriction, readFriction } from "../cli/build/friction.ts";
import { runStepCheck } from "../cli/build/step-check.ts";
import { matchingRuleFiles, parseRuleFrontmatter, validateRuleFiles } from "../cli/lib/rules.ts";

const makeGitRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), "outputty-rules-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Tester"], { cwd: dir });
  return dir;
};

test("parseRuleFrontmatter and matchingRuleFiles match nested .pi/rules globs and unconditional rules", () => {
  const repo = makeGitRepo();
  try {
    mkdirSync(join(repo, ".pi/rules/plugins"), { recursive: true });
    mkdirSync(join(repo, "packages/core/plugins/auth"), { recursive: true });
    mkdirSync(join(repo, "packages/ui"), { recursive: true });
    writeFileSync(join(repo, "packages/core/plugins/auth/index.ts"), "export default {};\n");
    writeFileSync(join(repo, "packages/ui/button.ts"), "export const b = 1;\n");

    writeFileSync(join(repo, ".pi/rules/general.md"), "Always keep root principles short.\n");
    writeFileSync(
      join(repo, ".pi/rules/plugins/auth.md"),
      '---\npaths:\n  - "packages/core/plugins/**"\n---\nMust export default.\n',
    );
    writeFileSync(join(repo, ".pi/rules/ui.md"), '---\npaths: "packages/ui/**"\n---\nUse tokens.\n');

    assert.deepEqual(parseRuleFrontmatter('---\npaths: "src/**"\n---\nBody\n'), { paths: ["src/**"], body: "Body\n" });
    assert.deepEqual(matchingRuleFiles(repo, ["packages/core/plugins/auth/index.ts"]), [
      ".pi/rules/general.md",
      ".pi/rules/plugins/auth.md",
    ]);
    assert.deepEqual(matchingRuleFiles(repo, ["packages/ui/button.ts"]), [".pi/rules/general.md", ".pi/rules/ui.md"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("validateRuleFiles and step-check reject zero-match globs, leading slashes, and > 3 KB rule files", () => {
  const repo = makeGitRepo();
  try {
    mkdirSync(join(repo, ".pi/rules"), { recursive: true });
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/a.ts"), "export const a = 1;\n");
    writeFileSync(join(repo, ".pi/rules/good.md"), '---\npaths:\n  - "src/**/*.ts"\n---\nOk.\n');
    writeFileSync(join(repo, ".pi/rules/bad-glob.md"), '---\npaths:\n  - "/src/**"\n  - "missing/**"\n---\nBad.\n');
    writeFileSync(join(repo, "AGENTS.md"), "x".repeat(3100));

    const issues = validateRuleFiles(repo);
    assert.equal(issues.length, 2);
    assert.ok(issues.some((i) => i.file === "AGENTS.md" && i.errors[0].includes("3072")));
    const bad = issues.find((i) => i.file === ".pi/rules/bad-glob.md")!;
    assert.equal(bad.errors.length, 2);

    const stepRes = runStepCheck({ cwd: repo });
    assert.equal(stepRes.ok, false);
    assert.equal(stepRes.ruleIssues.length, 2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("friction log and clusterFriction group recurring friction in shared git-common-dir feed", () => {
  const repo = makeGitRepo();
  try {
    logFriction(repo, {
      ticket: "101",
      area: "plugins",
      kind: "user-correction",
      summary: "Missing default export in plugin index.ts",
      paths: ["packages/core/plugins/a/index.ts"],
      proof: "User corrected PR #101",
    });
    logFriction(repo, {
      ticket: "104",
      area: "plugins",
      kind: "user-correction",
      summary: "Missing default export in plugin index.ts",
      paths: ["packages/core/plugins/b/index.ts"],
      proof: "User corrected PR #104",
    });
    logFriction(repo, {
      ticket: "105",
      area: "ui",
      kind: "halt-repeat",
      summary: "One-off spacing fix",
      paths: ["packages/ui/card.ts"],
    });

    const entries = readFriction(repo);
    assert.equal(entries.length, 3);
    const clusters = clusterFriction(entries, 2);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].area, "plugins");
    assert.equal(clusters[0].count, 2);
    assert.deepEqual(clusters[0].tickets, ["101", "104"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
