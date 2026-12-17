import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import orchestrateContextCap, {
  ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
  AUTO_COMPACT_COOLDOWN_MS,
  COMPACT_RESUME_TYPE,
  COMPACT_SESSION_TOOL,
  estimateSerializedMessageBytes,
  fitCompactionPreparation,
  fitMessagesToByteBudget,
  getContextCap,
  hasRunningSubagents,
  parseUnwrapCommand,
  shouldCompactSession,
} from "../extensions/context-cap.ts";

const ROOT = resolve(import.meta.dirname, "..");
const ANTIGRAVITY = join(ROOT, "node_modules/@estebanforge/pi-antigravity-bridge/extensions/index.ts");

// A sandbox agent folder with compaction settings so the real model answers and no user package loads.
function sandboxAgentDir() {
  const agentDir = mkdtempSync(join(tmpdir(), "outputty-cap-"));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 0 } }));
  return agentDir;
}

// Sends one prompt to the real pi on Neon and returns its JSON events once a compaction ends, or 5 seconds after
// a settle that started none.
function promptPi(env, message) {
  const extensions = ["-e", ANTIGRAVITY, "-e", join(ROOT, "extensions/context-cap.ts")];
  const args = ["--mode", "rpc", "--no-session", "--no-extensions", ...extensions];
  const child = spawn("pi", [...args, "--model", "antigravity/gemini-4-neon"], {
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
  assert.equal(getContextCap({}), 750_000);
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

test("parseUnwrapCommand distinguishes new tickets from stack layers in bash and codemode", () => {
  assert.deepEqual(parseUnwrapCommand("node ../build/scripts/unwrap.mjs 42 --base feature/x"), {
    ticket: "42",
    isLayer: false,
  });
  assert.deepEqual(parseUnwrapCommand("node unwrap.mjs #42 --base main --layer 2 --no-claim"), {
    ticket: "42",
    isLayer: true,
  });
  assert.deepEqual(parseUnwrapCommand('execFileSync("node", ["unwrap.mjs", "99", "--layer=3"])'), {
    ticket: "99",
    isLayer: true,
  });
  assert.deepEqual(parseUnwrapCommand('execFileSync("node", ["unwrap.mjs", "99", "--base", "main"])'), {
    ticket: "99",
    isLayer: false,
  });
  assert.equal(parseUnwrapCommand("git status"), null);
});

test("compact_session runs on agent_settled, wakes automatically, and guards new tickets without blocking stack layers", async () => {
  const handlers = {};
  const tools = new Map();
  const sent = [];
  orchestrateContextCap(
    {
      on: (event, handler) => (handlers[event] = handler),
      registerTool: (def) => tools.set(def.name, def),
      sendMessage: (msg, opts) => sent.push({ msg, opts }),
    },
    { OUTPUTTY_CONTEXT_CAP: "900000" },
  );

  const compactTool = tools.get(COMPACT_SESSION_TOOL);
  assert.ok(compactTool, "registers compact_session");

  // Unwrapping the first ticket is allowed, and unwrapping its next stack layer needs no compaction.
  assert.equal(
    await handlers.tool_call({
      toolName: "bash",
      input: { command: "node ../build/scripts/unwrap.mjs 10 --base feature/a" },
    }),
    undefined,
  );
  assert.equal(
    await handlers.tool_call({
      toolName: "bash",
      input: { command: "node ../build/scripts/unwrap.mjs 10 --base feature/a --layer 2 --no-claim" },
    }),
    undefined,
  );

  // Starting a distinct new ticket without compacting first is allowed when context is well below half cap,
  // and blocked when context is unknown or at/above half cap.
  assert.equal(
    await handlers.tool_call(
      {
        toolName: "bash",
        input: { command: "node ../build/scripts/unwrap.mjs 11 --base feature/a" },
      },
      { getContextUsage: () => ({ tokens: 200_000, contextWindow: 1_000_000 }) },
    ),
    undefined,
  );
  const blocked = await handlers.tool_call(
    {
      toolName: "codemode",
      input: { code: 'bash({ command: "node ../build/scripts/unwrap.mjs 12 --base feature/a" })' },
    },
    { getContextUsage: () => ({ tokens: 500_000, contextWindow: 1_000_000 }) },
  );
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /compact_session/);
  assert.match(blocked.reason, /--layer/);

  // Scheduling compact_session compacts on agent_settled, wakes the session, and unlocks ticket #11.
  const scheduled = await compactTool.execute("tc-1", {
    reason: "Starting ticket #11",
    resumePrompt: "Continue unwrapping #11.",
  });
  assert.equal(scheduled.details.scheduled, true);

  let compactOpts;
  await handlers.agent_settled(
    {},
    {
      getContextUsage: () => ({ tokens: 5000, contextWindow: 450_000 }),
      compact: (opts) => {
        compactOpts = opts;
        opts.onComplete();
      },
    },
  );
  assert.match(compactOpts.customInstructions, /Starting ticket #11/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msg.customType, COMPACT_RESUME_TYPE);
  assert.equal(sent[0].msg.content, "Continue unwrapping #11.");
  assert.deepEqual(sent[0].opts, { triggerTurn: true });

  // If already compacted recently and still under half cap / 100k tokens, compact_session is a no-op.
  const skipped = await compactTool.execute("tc-skip", { reason: "Starting ticket #11" }, undefined, undefined, {
    getContextUsage: () => ({ tokens: 72_000, contextWindow: 450_000 }),
  });
  assert.equal(skipped.details.scheduled, false);
  assert.equal(skipped.details.alreadyCompact, true);

  // Ticket #11 now unwraps cleanly, and its layer 2 still requires no compaction.
  assert.equal(
    await handlers.tool_call({
      toolName: "bash",
      input: { command: "node ../build/scripts/unwrap.mjs 11 --base feature/a" },
    }),
    undefined,
  );
  assert.equal(
    await handlers.tool_call({
      toolName: "bash",
      input: { command: "node ../build/scripts/unwrap.mjs 11 --base feature/a --layer 2 --no-claim" },
    }),
    undefined,
  );

  // Benign "Nothing to compact" error on a fresh session still resumes and unlocks the next ticket.
  await compactTool.execute("tc-2", { reason: "Starting ticket #12", resumePrompt: "Continue #12." });
  await handlers.agent_settled(
    {},
    {
      getContextUsage: () => ({ tokens: 100, contextWindow: 450_000 }),
      compact: (opts) => opts.onError(new Error("Nothing to compact (session too small)")),
    },
  );
  assert.equal(sent.length, 2);
  assert.match(sent[1].msg.content, /already compact/i);
  assert.equal(
    await handlers.tool_call({
      toolName: "bash",
      input: { command: "node ../build/scripts/unwrap.mjs 12 --base feature/a" },
    }),
    undefined,
  );
});

test("fitCompactionPreparation bounds huge antigravity transcripts below 180KB while leaving other providers untouched", async () => {
  const bigSkill = `<skill name="build">\n${"rule line\n".repeat(2500)}</skill>\n\nFeature branch: feature/consistency-pass`;
  const messages = [{ role: "user", content: bigSkill }];
  for (let i = 0; i < 180; i++) {
    messages.push({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "secret reasoning ".repeat(200) },
        { type: "text", text: `Applying edit #${i} to src/file-${i}.ts` },
        {
          type: "toolCall",
          id: `tc-${i}`,
          name: "edit",
          arguments: {
            path: `/repo/.worktrees/ticket-2401/src/file-${i}.ts`,
            oldText: `export function oldFn${i}() {\n${"  const x = 1;\n".repeat(120)}}\n`,
            newText: `export function newFn${i}() {\n${"  const x = 2;\n".repeat(120)}}\n`,
          },
        },
      ],
    });
    messages.push({
      role: "toolResult",
      toolCallId: `tc-${i}`,
      content: [{ type: "text", text: `Successfully replaced 1 block.\n${"log line\n".repeat(250)}` }],
    });
  }

  const rawBytes = messages.reduce((sum, msg) => sum + estimateSerializedMessageBytes(msg), 0);
  assert.ok(rawBytes > 400_000, `expected raw transcript >400KB, got ${rawBytes}`);

  const preparation = {
    messagesToSummarize: messages.map((m) => structuredClone(m)),
    turnPrefixMessages: [],
    previousSummary: "Summary ".repeat(4000),
  };

  const handlers = {};
  orchestrateContextCap({ on: (event, handler) => (handlers[event] = handler) }, { OUTPUTTY_CONTEXT_CAP: "900000" });

  // Non-antigravity providers are left untouched.
  const untouched = structuredClone(preparation);
  await handlers.session_before_compact(
    { preparation: untouched, customInstructions: "Keep ticket queue" },
    { model: { provider: "anthropic" } },
  );
  assert.equal(untouched.messagesToSummarize.length, messages.length);
  assert.equal(untouched.previousSummary.length, preparation.previousSummary.length);

  // antigravity bounds messages and previousSummary strictly below ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES (<180KB).
  await handlers.session_before_compact(
    { preparation, customInstructions: "Keep ticket queue" },
    { model: { provider: "antigravity" } },
  );
  const fittedBytes = preparation.messagesToSummarize.reduce(
    (sum, msg) => sum + estimateSerializedMessageBytes(msg),
    0,
  );
  const totalBytes = fittedBytes + Buffer.byteLength(preparation.previousSummary, "utf8");
  assert.ok(
    totalBytes < ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
    `expected total < ${ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES}, got ${totalBytes}`,
  );
  assert.ok(Buffer.byteLength(preparation.previousSummary, "utf8") <= 20_000);
  assert.match(
    preparation.messagesToSummarize[0].content,
    /<skill name="build">\[skill instructions omitted\]<\/skill>/,
  );
  assert.match(preparation.messagesToSummarize[0].content, /Feature branch: feature\/consistency-pass/);

  // Extreme marathon history (>1200 messages) triggers tail retention and stays within a tight budget.
  const marathon = Array.from({ length: 1200 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "toolResult",
    content: [{ type: "text", text: `turn-${i} ${"payload ".repeat(150)}` }],
  }));
  const fittedMarathon = fitMessagesToByteBudget(marathon, 24_000);
  const marathonBytes = fittedMarathon.reduce((sum, msg) => sum + estimateSerializedMessageBytes(msg), 0);
  assert.ok(marathonBytes <= 24_000, `expected marathon <= 24000, got ${marathonBytes}`);
  assert.match(JSON.stringify(fittedMarathon), /turn-1199/);
  assert.equal(
    fitCompactionPreparation({ messagesToSummarize: [{ role: "user", content: "tiny" }], turnPrefixMessages: [] }),
    false,
  );
});

test("auto-compaction guards against concurrent calls and cools down after reviewer bursts", async () => {
  const handlers = {};
  let clock = 1_000_000;
  orchestrateContextCap(
    { on: (event, handler) => (handlers[event] = handler), registerTool: () => {} },
    { OUTPUTTY_CONTEXT_CAP: "200000" },
    () => clock,
  );

  let compactCalls = 0;
  let pendingCallback = null;
  const makeCtx = (tokens) => ({
    getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
    compact: (opts) => {
      compactCalls++;
      pendingCallback = opts.onComplete;
    },
  });

  // First settle over cap defers when a background subagent is still running, then compacts once finished.
  let runningBranch = [
    { type: "custom", customType: "subagents:record", data: { id: "r1", status: "running" } },
    { type: "custom", customType: "subagents:record", data: { id: "r2", status: "running" } },
    { type: "custom", customType: "subagents:record", data: { id: "r1", status: "completed" } },
  ];
  assert.equal(hasRunningSubagents(runningBranch), true);
  await handlers.agent_settled({}, { ...makeCtx(220_000), sessionManager: { getBranch: () => runningBranch } });
  assert.equal(compactCalls, 0);

  runningBranch = [
    ...runningBranch,
    { type: "custom", customType: "subagents:record", data: { id: "r2", status: "completed" } },
  ];
  assert.equal(hasRunningSubagents(runningBranch), false);
  await handlers.agent_settled({}, makeCtx(220_000));
  await handlers.agent_settled({}, makeCtx(230_000));
  assert.equal(compactCalls, 1);

  // Complete first compaction; another settle 30s later (within cooldown) is skipped.
  pendingCallback();
  clock += 30_000;
  await handlers.agent_settled({}, makeCtx(240_000));
  assert.equal(compactCalls, 1);

  // Critically high usage (>= 2 * cap) bypasses cooldown.
  await handlers.agent_settled({}, makeCtx(420_000));
  assert.equal(compactCalls, 2);
  pendingCallback();

  // After cooldown elapses, normal over-cap compaction resumes.
  clock += AUTO_COMPACT_COOLDOWN_MS + 1_000;
  await handlers.agent_settled({}, makeCtx(210_000));
  assert.equal(compactCalls, 3);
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
