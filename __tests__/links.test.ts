import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import orchestrateRuleLinks from "../extensions/links.ts";

const ROOT = resolve(import.meta.dirname, "..");

function runLinksWithAgentDir(agentDir) {
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const handlers = {};
  const notifications = [];
  try {
    orchestrateRuleLinks({
      on: (event, handler) => {
        handlers[event] = handler;
      },
    });
    const ctx = {
      ui: {
        notify: (message, level) => notifications.push({ message, level }),
      },
    };
    return handlers.session_start?.({}, ctx).then(() => notifications);
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
  }
}

describe("links extension installs missing AGENTS.md and rules.json symlinks safely", () => {
  test("a fresh nested agent folder gets symlinks and startup notifications; reloading creates nothing twice", async () => {
    const base = mkdtempSync(join(tmpdir(), "outputty-links-"));
    const agentDir = join(base, "nested", "agent");
    try {
      const firstNotes = await runLinksWithAgentDir(agentDir);
      assert.equal(readlinkSync(join(agentDir, "AGENTS.md")), join(ROOT, "system/rules.md"));
      assert.equal(readlinkSync(join(agentDir, "rules.json")), join(ROOT, "templates/rules.json"));
      assert.equal(existsSync(join(agentDir, "rules/typescript.md")), false);
      assert.equal(firstNotes.length, 2);
      assert.match(firstNotes[0].message, /AGENTS\.md/);

      const secondNotes = await runLinksWithAgentDir(agentDir);
      assert.equal(secondNotes.length, 0);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("existing user AGENTS.md and broken symlinks are left intact without throwing EEXIST", async () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-links-"));
    try {
      writeFileSync(join(agentDir, "AGENTS.md"), "# mine\n");
      symlinkSync("/nonexistent/target/rules.json", join(agentDir, "rules.json"));

      const notes = await runLinksWithAgentDir(agentDir);
      assert.equal(readFileSync(join(agentDir, "AGENTS.md"), "utf8"), "# mine\n");
      assert.ok(lstatSync(join(agentDir, "rules.json")).isSymbolicLink());
      assert.equal(readlinkSync(join(agentDir, "rules.json")), "/nonexistent/target/rules.json");
      assert.equal(notes.length, 0);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
