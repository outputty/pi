import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const { generatePreCommitHook, renderPreCommitHook } = await import(join(ROOT, "skills/init/scripts/pre-commit.ts"));

function repoWithGeneratedHook(setupFn) {
  const dir = mkdtempSync(join(tmpdir(), "pre-commit-gen-"));
  const git = (...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  setupFn(dir, git);
  execFileSync("node", [join(ROOT, "skills/init/scripts/pre-commit.ts"), "--cwd", dir, "--write"], {
    encoding: "utf8",
  });
  return { dir, git };
}

describe("the individual pre-commit generator", () => {
  test("passes exact staged files to prettier/oxlint, blocks stray copies/snapshots/failing format or lint, and skips non-matching extensions", () => {
    const { dir, git } = repoWithGeneratedHook((root, runGit) => {
      mkdirSync(join(root, ".pi"), { recursive: true });
      mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
      writeFileSync(
        join(root, ".pi/setup.json"),
        JSON.stringify({
          ecosystem: "typescript",
          env: { pathPrepend: ["node_modules/.bin"] },
          lintExtensions: [".ts", ".tsx", ".mts", ".cts"],
          checks: { format: "prettier --write --ignore-unknown {files}", lint: "oxlint --quiet {files}" },
        }),
      );
      writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
      runGit("add", "-A");
      runGit("commit", "-q", "--no-verify", "-m", "init");
    });

    try {
      const hookPath = join(dir, ".githooks/pre-commit");
      const hookText = readFileSync(hookPath, "utf8");
      assert.match(hookText, /prettier --check --ignore-unknown --log-level warn/);
      assert.match(hookText, /oxlint --quiet/);
      assert.ok((statSync(hookPath).mode & 0o111) !== 0, "pre-commit hook must be executable");

      // Stray copy refused
      writeFileSync(join(dir, "a.ts-z"), "export const a = 1;\n");
      git("add", "a.ts-z");
      const stray = git("commit", "-m", "stray");
      assert.notEqual(stray.status, 0);
      assert.match(stray.stdout + stray.stderr, /a\.ts-z looks like a copy of a \.ts file/);
      git("reset", "-q", "HEAD", "a.ts-z");

      // Fake binaries inspect argv to guarantee exact staged paths are forwarded.
      const fakePrettier = join(dir, "node_modules/.bin/prettier");
      const fakeOxlint = join(dir, "node_modules/.bin/oxlint");
      writeFileSync(fakePrettier, '#!/bin/sh\necho "PRETTIER:$*"\nexit 0\n');
      writeFileSync(fakeOxlint, '#!/bin/sh\necho "OXLINT:$*"\nexit 0\n');
      chmodSync(fakePrettier, 0o755);
      chmodSync(fakeOxlint, 0o755);

      // Snapshot without test refused, then accepted with test
      mkdirSync(join(dir, "__snapshots__"));
      writeFileSync(join(dir, "__snapshots__/x.test.ts.snap"), "exports[`x 1`] = 1;\n");
      git("add", "__snapshots__/x.test.ts.snap");
      const snapOnly = git("commit", "-m", "snap only");
      assert.notEqual(snapOnly.status, 0);
      assert.match(snapOnly.stdout + snapOnly.stderr, /staged without its test x\.test\.ts/);

      writeFileSync(join(dir, "x.test.ts"), "export const x = 1;\n");
      git("add", "x.test.ts");
      const snapOk = git("commit", "-m", "snap and test");
      assert.equal(snapOk.status, 0, snapOk.stdout + snapOk.stderr);

      // Non-TS file runs prettier only, NOT oxlint.
      writeFileSync(join(dir, "README.md"), "# Doc\n");
      git("add", "README.md");
      const mdCommit = git("commit", "-m", "docs");
      assert.equal(mdCommit.status, 0);
      assert.match(mdCommit.stdout + mdCommit.stderr, /PRETTIER:.*README\.md/);
      assert.doesNotMatch(mdCommit.stdout + mdCommit.stderr, /OXLINT:/);

      // Failing prettier blocks commit.
      writeFileSync(fakePrettier, '#!/bin/sh\necho "fmt fail: $*"\nexit 1\n');
      chmodSync(fakePrettier, 0o755);
      writeFileSync(join(dir, "b.ts"), "export const b = 2;\n");
      git("add", "b.ts");
      const fmtFail = git("commit", "-m", "fmt");
      assert.notEqual(fmtFail.status, 0);
      assert.match(fmtFail.stdout + fmtFail.stderr, /fmt fail:.*b\.ts/);

      // Failing oxlint blocks commit with exact filename.
      writeFileSync(fakePrettier, "#!/bin/sh\nexit 0\n");
      chmodSync(fakePrettier, 0o755);
      writeFileSync(fakeOxlint, '#!/bin/sh\necho "lint error in $*"\nexit 1\n');
      chmodSync(fakeOxlint, 0o755);
      const lintFail = git("commit", "-m", "lint");
      assert.notEqual(lintFail.status, 0);
      assert.match(lintFail.stdout + lintFail.stderr, /lint error in --quiet b\.ts/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("generates an individual Python hook with zero JS/TS assumptions and preserves existing core.hooksPath", () => {
    const { dir, git } = repoWithGeneratedHook((root, runGit) => {
      runGit("config", "core.hooksPath", ".custom-hooks");
      mkdirSync(join(root, ".venv/bin"), { recursive: true });
      writeFileSync(join(root, "pyproject.toml"), '[project]\nname = "py"\n');
      const fakeRuff = join(root, ".venv/bin/ruff");
      writeFileSync(fakeRuff, "#!/bin/sh\necho 'F401 unused import in '\"$@\"\nexit 1\n");
      chmodSync(fakeRuff, 0o755);
      writeFileSync(join(root, "app.py"), "x = 1\n");
      runGit("add", "-A");
      runGit("commit", "-q", "--no-verify", "-m", "init py");
    });

    try {
      assert.equal(git("config", "--get", "core.hooksPath").stdout.trim(), ".custom-hooks");
      git("config", "core.hooksPath", ".githooks");

      const hookText = readFileSync(join(dir, ".githooks/pre-commit"), "utf8");
      assert.match(hookText, /\.venv\/bin/);
      assert.match(hookText, /ruff check/);
      assert.doesNotMatch(hookText, /oxlint|prettier|node_modules|__snapshots__/);

      writeFileSync(join(dir, "bad.py"), "import os\n");
      git("add", "bad.py");
      const res = git("commit", "-m", "py lint fail");
      assert.notEqual(res.status, 0);
      assert.match(res.stdout + res.stderr, /F401 unused import in check bad\.py/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renders go/rust hooks cleanly and refuses when git cannot list staged files", () => {
    assert.equal(existsSync(join(ROOT, "templates/githooks/pre-commit")), false);
    const { dir } = repoWithGeneratedHook(() => {});
    try {
      const run = spawnSync("sh", [".githooks/pre-commit"], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: "/nonexistent" },
      });
      assert.notEqual(run.status, 0);
      assert.match(
        renderPreCommitHook({
          ecosystem: "rust",
          env: { pathPrepend: [] },
          lintExtensions: [".rs"],
          checks: { format: "rustfmt {files}", lint: "cargo clippy --all-targets" },
        }),
        /rustfmt \{files\} --check|rustfmt  --check|cargo clippy --all-targets/,
      );

      // generatePreCommitHook falls back to detectRepoSetupTemplate when .pi/setup.json is absent.
      const goDir = mkdtempSync(join(tmpdir(), "pre-commit-go-"));
      const rustDir = mkdtempSync(join(tmpdir(), "pre-commit-rust-"));
      const tsDir = mkdtempSync(join(tmpdir(), "pre-commit-ts-"));
      try {
        writeFileSync(join(goDir, "go.mod"), "module example.com/app\n");
        const goHook = generatePreCommitHook(goDir);
        assert.match(goHook, /this go repository/);
        assert.match(goHook, /go vet \.\//);

        writeFileSync(join(rustDir, "Cargo.toml"), '[package]\nname = "app"\n');
        const rustHook = generatePreCommitHook(rustDir);
        assert.match(rustHook, /this rust repository/);
        assert.match(rustHook, /rustfmt --check/);
        assert.match(rustHook, /cargo clippy --all-targets/);

        writeFileSync(join(tsDir, "package.json"), JSON.stringify({ name: "app" }));
        writeFileSync(join(tsDir, "tsconfig.json"), "{}");
        mkdirSync(join(tsDir, "node_modules/.bin"), { recursive: true });
        writeFileSync(join(tsDir, "node_modules/.bin/prettier"), "#!/bin/sh\nexit 0\n");
        const tsHook = generatePreCommitHook(tsDir);
        assert.match(tsHook, /this typescript repository/);
        assert.match(tsHook, /prettier --check/);

        // Explicit .pi/setup.json overrides detected markers.
        mkdirSync(join(tsDir, ".pi"), { recursive: true });
        writeFileSync(
          join(tsDir, ".pi/setup.json"),
          JSON.stringify({ ecosystem: "custom", env: { pathPrepend: [] }, checks: { lint: "custom-lint {files}" } }),
        );
        const customHook = generatePreCommitHook(tsDir);
        assert.match(customHook, /this custom repository/);
        assert.match(customHook, /custom-lint/);
        assert.doesNotMatch(customHook, /prettier/);
      } finally {
        rmSync(goDir, { recursive: true, force: true });
        rmSync(rustDir, { recursive: true, force: true });
        rmSync(tsDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
