import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { OutputtyDeps } from "../extensions/lib/deps.ts";
import { attachLinks } from "../extensions/links.ts";

const ROOT = resolve(import.meta.dirname, "..");

function expectedDisplayPath(full: string): string {
  const home = homedir();
  return full === home || full.startsWith(`${home}/`) ? `~${full.slice(home.length)}` : full;
}

function runLinksWithAgentDir(agentDir: string) {
  const handlers: Record<string, (event: any, ctx: any) => any> = {};
  const notifications: Array<{ message: string; level: string }> = [];
  attachLinks(
    {
      on: (event: string, handler: any) => {
        handlers[event] = handler;
      },
    } as any,
    { getAgentDir: () => agentDir } as OutputtyDeps,
  );
  handlers.session_start?.(
    {},
    {
      ui: {
        notify: (message: string, level: string) => notifications.push({ message, level }),
      },
    },
  );
  return notifications;
}

describe("links extension installs missing AGENTS.md and rules.json symlinks safely", () => {
  test("a fresh nested agent folder gets symlinks and resolved display-path notifications; reloading creates nothing twice", () => {
    const base = mkdtempSync(join(tmpdir(), "outputty-links-"));
    const agentDir = join(base, "nested", "agent");
    try {
      const firstNotes = runLinksWithAgentDir(agentDir);
      assert.equal(readlinkSync(join(agentDir, "AGENTS.md")), join(ROOT, "system/rules.md"));
      assert.equal(readlinkSync(join(agentDir, "rules.json")), join(ROOT, "templates/rules.json"));
      assert.equal(existsSync(join(agentDir, "rules/typescript.md")), false);
      assert.deepEqual(firstNotes, [
        { message: `outputty: linked ${expectedDisplayPath(join(agentDir, "AGENTS.md"))}`, level: "info" },
        { message: `outputty: linked ${expectedDisplayPath(join(agentDir, "rules.json"))}`, level: "info" },
      ]);

      const secondNotes = runLinksWithAgentDir(agentDir);
      assert.equal(secondNotes.length, 0);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("existing user AGENTS.md stays intact while broken symlinks are repaired cleanly without EEXIST", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "outputty-links-"));
    try {
      writeFileSync(join(agentDir, "AGENTS.md"), "# mine\n");
      symlinkSync("/nonexistent/target/rules.json", join(agentDir, "rules.json"));

      const notes = runLinksWithAgentDir(agentDir);
      assert.equal(readFileSync(join(agentDir, "AGENTS.md"), "utf8"), "# mine\n");
      assert.ok(lstatSync(join(agentDir, "rules.json")).isSymbolicLink());
      assert.equal(readlinkSync(join(agentDir, "rules.json")), join(ROOT, "templates", "rules.json"));
      assert.deepEqual(notes, [
        { message: `outputty: linked ${expectedDisplayPath(join(agentDir, "rules.json"))}`, level: "info" },
      ]);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
