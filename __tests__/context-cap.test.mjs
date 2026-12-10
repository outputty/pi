import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const BRIDGE = join(homedir(), ".pi/agent/npm/node_modules/pi-claude-bridge/src/index.ts");

// A sandbox agent folder holding only the bridge's auth entry, so the real model answers and no user package loads.
function sandboxAgentDir() {
  const agentDir = mkdtempSync(join(tmpdir(), "outputty-cap-"));
  const auth = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"));
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ "claude-bridge": auth["claude-bridge"] }));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 0 } }));
  return agentDir;
}

// Sends one prompt to the real pi on Haiku and returns its JSON events once a compaction ends, or 5 seconds after
// a settle that started none.
function promptPi(env, message) {
  const extensions = ["-e", BRIDGE, "-e", join(ROOT, "extensions/context-cap.ts")];
  const args = ["--mode", "rpc", "--no-session", "--no-extensions", ...extensions];
  const child = spawn("pi", [...args, "--model", "claude-bridge/claude-haiku-5-5"], {
    env: { ...process.env, ...env },
  });
  const events = [];
  let buffer = "";
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      child.kill();
      done(events);
    };
    const timer = setTimeout(finish, 180_000);
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("{")) continue;
        const event = JSON.parse(line);
        events.push(event);
        if (event.type === "compaction_end") finish();
        const isCompacting = () => events.some((seen) => seen.type === "compaction_start");
        if (event.type === "agent_settled") setTimeout(() => isCompacting() || finish(), 5_000);
      }
    });
    child.stdin.write(JSON.stringify({ type: "prompt", message }) + "\n");
  });
}

test("a session that settles past OUTPUTTY_CONTEXT_CAP compacts, and one under the cap does not", async () => {
  const over = await promptPi({ PI_CODING_AGENT_DIR: sandboxAgentDir(), OUTPUTTY_CONTEXT_CAP: "1000" }, "Reply OK.");
  const end = over.find((event) => event.type === "compaction_end");
  assert.ok(end, "no compaction_end: " + over.map((event) => event.type).join(","));
  assert.ok(end.result.tokensBefore > 1000, JSON.stringify(end));

  const under = await promptPi({ PI_CODING_AGENT_DIR: sandboxAgentDir(), OUTPUTTY_CONTEXT_CAP: "900000" }, "Reply OK.");
  assert.ok(under.some((event) => event.type === "agent_settled"));
  assert.equal(under.filter((event) => event.type.startsWith("compaction")).length, 0);
});
