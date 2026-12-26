import assert from "node:assert/strict";
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { orchestrateInitCheck } from "../cli/init/check.ts";

const ROOT = resolve(import.meta.dirname, "..");

describe("outputty init check --link", () => {
  test("creates missing AGENTS.md and rules.json symlinks without clobbering existing regular files", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-links-"));
    try {
      const runner = () => "";
      const before = orchestrateInitCheck({ agentDir, cwd: ROOT, runner });
      assert.deepEqual(
        before.links.map((entry) => [entry.file, entry.state]),
        [
          ["AGENTS.md", "missing"],
          ["rules.json", "missing"],
        ],
      );

      writeFileSync(join(agentDir, "AGENTS.md"), "# custom rules\n");
      const linked = orchestrateInitCheck({ link: true, agentDir, cwd: ROOT, runner });
      assert.equal(linked.links.find((entry) => entry.file === "AGENTS.md")?.state, "conflict");
      assert.equal(linked.links.find((entry) => entry.file === "rules.json")?.state, "linked");
      assert.equal(lstatSync(join(agentDir, "rules.json")).isSymbolicLink(), true);
      assert.equal(realpathSync(join(agentDir, "rules.json")), realpathSync(join(ROOT, "templates", "rules.json")));

      const rerun = orchestrateInitCheck({ link: true, agentDir, cwd: ROOT, runner });
      assert.equal(rerun.links.find((entry) => entry.file === "rules.json")?.state, "ok");
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
