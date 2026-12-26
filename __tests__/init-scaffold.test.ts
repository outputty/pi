import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { orchestrateInitScaffold } from "../cli/init/scaffold.ts";

describe("outputty init scaffold", () => {
  test("dry-run reports missing entries and --write --review scaffolds templates, gitignore, .pi/package.json, and executable hunks.ts", () => {
    const repoDir = mkdtempSync(join(tmpdir(), "outputty-scaffold-"));
    try {
      writeFileSync(join(repoDir, "package.json"), JSON.stringify({ name: "cjs-app", type: "commonjs" }));
      writeFileSync(join(repoDir, ".gitignore"), "node_modules/\n");

      const preview = orchestrateInitScaffold({ cwd: repoDir, write: false, review: true });
      assert.ok(preview.templates.every((item) => item.status === "missing"));
      assert.equal(preview.gitignore.status, "missing");
      assert.equal(preview.plansGitkeep, "missing");
      assert.equal(preview.piPackageJson, "missing");
      assert.equal(preview.reviewHunks?.status, "missing");
      assert.equal(existsSync(join(repoDir, "plans", ".gitkeep")), false);

      const applied = orchestrateInitScaffold({ cwd: repoDir, write: true, review: true });
      assert.ok(applied.templates.every((item) => item.status === "created"));
      assert.equal(applied.gitignore.status, "updated");
      assert.deepEqual(applied.gitignore.added, ["plans/", ".worktrees/", "tmp/", ".pi/setup.local.json"]);
      assert.equal(applied.plansGitkeep, "created");
      assert.equal(applied.piPackageJson, "created");
      assert.equal(applied.reviewHunks?.status, "created");

      assert.equal(JSON.parse(readFileSync(join(repoDir, ".pi", "package.json"), "utf8")).type, "module");
      const hunksPath = join(repoDir, ".pi", "skills", "review", "scripts", "hunks.ts");
      assert.ok((statSync(hunksPath).mode & 0o111) !== 0);

      // Modifying a template preserves user edits and reports a diff on re-run.
      const prTemplate = join(repoDir, ".github", "PULL_REQUEST_TEMPLATE.md");
      writeFileSync(prTemplate, "# Custom PR template\n");
      const rerun = orchestrateInitScaffold({ cwd: repoDir, write: true, review: true });
      const prResult = rerun.templates.find((item) => item.target === ".github/PULL_REQUEST_TEMPLATE.md");
      assert.equal(prResult?.status, "differs");
      assert.ok(prResult?.diff && prResult.diff.includes("Custom PR template"));
      assert.equal(readFileSync(prTemplate, "utf8"), "# Custom PR template\n");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
