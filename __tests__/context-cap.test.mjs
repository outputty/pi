import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import orchestrateContextCap, { shouldCompactSession } from "../extensions/context-cap.ts";

const ROOT = resolve(import.meta.dirname, "..");
const ANTIGRAVITY = join(ROOT, "node_modules/pi-antigravity-acp-provider");

// A sandbox agent folder holding only the Antigravity provider's auth entry, so the real model answers and no user package loads.
function sandboxAgentDir() {
  const agentDir = mkdtempSync(join(tmpdir(), "outputty-cap-"));
  const auth = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"));
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ "antigravity-acp": auth["antigravity-acp"] }));
  const providerSource = join(homedir(), ".pi/agent/antigravity-acp-provider");
  const providerTarget = join(agentDir, "antigravity-acp-provider");
  mkdirSync(providerTarget, { recursive: true, mode: 0o700 });
  const geminiSource = join(providerSource, "gemini");
  if (existsSync(geminiSource)) symlinkSync(geminiSource, join(providerTarget, "gemini"));
  const configSource = join(providerSource, "config.json");
  if (existsSync(configSource)) copyFileSync(configSource, join(providerTarget, "config.json"));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 0 } }));
  return agentDir;
}

// Sends one prompt to the real pi on Neon and returns its JSON events once a compaction ends, or 5 seconds after
// a settle that started none.
function promptPi(env, message) {
  const extensions = ["-e", ANTIGRAVITY, "-e", join(ROOT, "extensions/context-cap.ts")];
  const args = ["--mode", "rpc", "--no-session", "--no-extensions", ...extensions];
  const child = spawn("pi", [...args, "--model", "antigravity-acp/gemini-4-neon"], {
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

test("subagent children skip context-cap, and late compaction errors after reload or shutdown do not throw", async () => {
  assert.equal(shouldCompactSession({ PI_SUBAGENT_CHILD: "1" }), false);
  assert.equal(shouldCompactSession({}), true);

  const childHandlers = {};
  orchestrateContextCap({ on: (event, handler) => (childHandlers[event] = handler) }, { PI_SUBAGENT_CHILD: "1" });
  assert.equal(childHandlers.agent_settled, undefined);

  const handlers = {};
  orchestrateContextCap({ on: (event, handler) => (handlers[event] = handler) }, { OUTPUTTY_CONTEXT_CAP: "1000" });
  let capturedOnError;
  const staleCtx = {
    getContextUsage: () => ({ tokens: 2000, contextWindow: 450_000 }),
    compact: ({ onError }) => {
      capturedOnError = onError;
    },
    get ui() {
      throw new Error("This extension ctx is stale after session replacement or reload.");
    },
  };
  await handlers.agent_settled({}, staleCtx);
  assert.equal(typeof capturedOnError, "function");
  assert.doesNotThrow(() => capturedOnError(new Error("aborted")));

  // Once session_shutdown fires, agent_settled does not start a new compaction.
  let compactedAfterShutdown = false;
  handlers.session_shutdown();
  await handlers.agent_settled(
    {},
    {
      getContextUsage: () => ({ tokens: 2000, contextWindow: 450_000 }),
      compact: () => {
        compactedAfterShutdown = true;
      },
    },
  );
  assert.equal(compactedAfterShutdown, false);
});

test("a session that settles past OUTPUTTY_CONTEXT_CAP compacts, and one under the cap does not", async () => {
  const over = await promptPi({ PI_CODING_AGENT_DIR: sandboxAgentDir(), OUTPUTTY_CONTEXT_CAP: "1000" }, "Reply OK.");
  const end = over.find((event) => event.type === "compaction_end");
  assert.ok(end, "no compaction_end: " + over.map((event) => event.type).join(","));
  assert.ok(end.result.tokensBefore > 1000, JSON.stringify(end));

  const under = await promptPi({ PI_CODING_AGENT_DIR: sandboxAgentDir(), OUTPUTTY_CONTEXT_CAP: "900000" }, "Reply OK.");
  assert.ok(under.some((event) => event.type === "agent_settled"));
  assert.equal(under.filter((event) => event.type.startsWith("compaction")).length, 0);
});
