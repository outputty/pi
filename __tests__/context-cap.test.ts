import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import orchestrateContextCap, {
  ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
  AUTO_COMPACT_COOLDOWN_MS,
  COMPACT_RESUME_TYPE,
  COMPACT_SESSION_TOOL,
  estimateSerializedMessageBytes,
  buildCompactionPreparation,
  applyCompactionPreparation,
  fitMessagesToByteBudget,
  getContextCap,
  hasRunningSubagents,
  isOverCap,
  shouldCompactSession,
} from "../extensions/context-cap.ts";
import { clearBlockingQuestionsForTest, setBlockingQuestions } from "../extensions/lib/shared.ts";

const ROOT = resolve(import.meta.dirname, "..");

function sandboxAgentDir() {
  const agentDir = mkdtempSync(join(tmpdir(), "outputty-cap-"));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 0 } }));
  return agentDir;
}

function promptPi(env, message) {
  const args = [
    "--mode",
    "rpc",
    "--no-session",
    "-e",
    join(ROOT, "extensions/context-cap.ts"),
    ...(process.env.OUTPUTTY_LIVE_MODEL ? ["--model", process.env.OUTPUTTY_LIVE_MODEL] : []),
  ];
  const child = spawn("pi", args, { env: { ...process.env, ...env } });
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

test("subagent children skip context-cap, invalid caps throw, and stale UI errors on shutdown do not throw", async () => {
  assert.equal(getContextCap({}), 750_000);
  assert.throws(() => getContextCap({ OUTPUTTY_CONTEXT_CAP: "0" }), /positive whole number/);
  assert.throws(() => getContextCap({ OUTPUTTY_CONTEXT_CAP: "abc" }), /positive whole number/);
  assert.equal(isOverCap(null, 1_000_000, 750_000), false);
  assert.equal(isOverCap(750_000, 750_000, 750_000), false);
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

test("compact_session schedules intentional compaction and wakes cleanly on completion or benign small-session error", async () => {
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

  const skipped = await compactTool.execute("tc-skip", { reason: "Starting ticket #11" }, undefined, undefined, {
    getContextUsage: () => ({ tokens: 72_000, contextWindow: 900_000 }),
  });
  assert.equal(skipped.details.scheduled, false);
  assert.equal(skipped.details.alreadyCompact, true);

  const scheduled = await compactTool.execute("tc-1", {
    reason: "Starting ticket #11",
    resumePrompt: "Continue #11.",
  });
  assert.equal(scheduled.details.scheduled, true);

  let compactOpts;
  await handlers.agent_settled(
    {},
    {
      getContextUsage: () => ({ tokens: 500_000, contextWindow: 900_000 }),
      compact: (opts) => {
        compactOpts = opts;
        opts.onComplete();
      },
    },
  );
  assert.match(compactOpts.customInstructions, /Starting ticket #11/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msg.customType, COMPACT_RESUME_TYPE);
  assert.equal(sent[0].msg.content, "Continue #11.");
  assert.deepEqual(sent[0].opts, { triggerTurn: true });

  await compactTool.execute("tc-2", { reason: "Starting ticket #12", resumePrompt: "Continue #12." });
  await handlers.agent_settled(
    {},
    {
      getContextUsage: () => ({ tokens: 100, contextWindow: 900_000 }),
      compact: (opts) => opts.onError(new Error("Nothing to compact (session too small)")),
    },
  );
  assert.equal(sent.length, 2);
  assert.match(sent[1].msg.content, /already compact/i);
});

test("fitCompactionPreparation bounds antigravity or .pi/setup.json compactPromptMaxBytes within Pi's serialized limit", async () => {
  const bigSkill = `<skill name="build">\n${"rule line\n".repeat(2500)}</skill>\n\nFeature branch: feature/main`;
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
            path: `/repo/src/file-${i}.ts`,
            oldText: `export function oldFn${i}() {\n${"  const x = 1;\n".repeat(120)}}\n`,
            newText: `export function newFn${i}() {\n${"  const x = 2;\n".repeat(120)}}\n`,
          },
        },
      ],
    });
    messages.push({
      role: "toolResult",
      toolCallId: `tc-${i}`,
      content: [{ type: "text", text: `Replaced 1 block.\n${"log line\n".repeat(250)}` }],
    });
  }

  const preparation = {
    messagesToSummarize: messages.map((m) => structuredClone(m)),
    turnPrefixMessages: [],
    previousSummary: "Summary ".repeat(4000),
  };

  const handlers = {};
  orchestrateContextCap({ on: (event, handler) => (handlers[event] = handler) }, { OUTPUTTY_CONTEXT_CAP: "900000" });

  // Non-antigravity without setup limit stays untouched.
  const untouched = structuredClone(preparation);
  await handlers.session_before_compact(
    { preparation: untouched, customInstructions: "Keep ticket queue" },
    { model: { provider: "anthropic" } },
  );
  assert.equal(untouched.messagesToSummarize.length, messages.length);

  // Antigravity fits both estimator and real Pi serializeConversation output under 180KB.
  await handlers.session_before_compact(
    { preparation, customInstructions: "Keep ticket queue" },
    { model: { provider: "antigravity" } },
  );
  const serialized = serializeConversation(convertToLlm(preparation.messagesToSummarize));
  assert.ok(Buffer.byteLength(serialized, "utf8") < 170_000, "real serialized prompt fits antigravity 180KB cap");
  assert.ok(Buffer.byteLength(preparation.previousSummary, "utf8") <= 8_050);
  assert.match(
    preparation.messagesToSummarize[0].content,
    /<skill name="build">\[skill instructions omitted\]<\/skill>/,
  );
  assert.match(preparation.messagesToSummarize[0].content, /Feature branch: feature\/main/);

  // .pi/setup.json limits.compactPromptMaxBytes enforces payload bound for any provider.
  const repo = mkdtempSync(join(tmpdir(), "cap-setup-"));
  try {
    mkdirSync(join(repo, ".pi"), { recursive: true });
    writeFileSync(
      join(repo, ".pi", "setup.json"),
      JSON.stringify({ limits: { compactPromptMaxBytes: 40_000, compactAtTokens: 50_000 } }),
    );
    assert.equal(getContextCap({}, repo), 50_000);
    const customPrep = {
      messagesToSummarize: messages.slice(0, 60).map((m) => structuredClone(m)),
      turnPrefixMessages: [],
    };
    await handlers.session_before_compact({ preparation: customPrep }, { cwd: repo, model: { provider: "openai" } });
    const customBytes = customPrep.messagesToSummarize.reduce(
      (sum, msg) => sum + estimateSerializedMessageBytes(msg),
      0,
    );
    assert.ok(customBytes <= 40_000);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }

  const marathon = Array.from({ length: 1200 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "toolResult",
    content: [{ type: "text", text: `turn-${i} ${"payload ".repeat(150)}` }],
  }));
  const fittedMarathon = fitMessagesToByteBudget(marathon, 24_000);
  assert.ok(fittedMarathon.reduce((s, m) => s + estimateSerializedMessageBytes(m), 0) <= 24_000);
  assert.match(JSON.stringify(fittedMarathon), /turn-1199/);
  assert.equal(
    buildCompactionPreparation({ messagesToSummarize: [{ role: "user", content: "tiny" }], turnPrefixMessages: [] })
      .changed,
    false,
  );
  const unchangedTarget = { messagesToSummarize: [{ role: "user", content: "tiny" }], turnPrefixMessages: [] };
  applyCompactionPreparation(unchangedTarget, buildCompactionPreparation(unchangedTarget));
  assert.equal(unchangedTarget.messagesToSummarize.length, 1);
});

test("auto-compaction guards concurrent calls, defers on blocking questions/running subagents, and retries after error", async () => {
  clearBlockingQuestionsForTest();
  const handlers = {};
  let clock = 1_000_000;
  orchestrateContextCap(
    { on: (event, handler) => (handlers[event] = handler), registerTool: () => {} },
    { OUTPUTTY_CONTEXT_CAP: "200000" },
    () => clock,
  );

  let compactCalls = 0;
  let pendingCallback = null;
  let pendingError = null;
  const makeCtx = (tokens, cwd = "/tmp/cap-test") => ({
    cwd,
    getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
    compact: (opts) => {
      compactCalls++;
      pendingCallback = opts.onComplete;
      pendingError = opts.onError;
    },
    ui: { notify: () => {} },
  });

  // Blocking piqado questions defer auto-compaction.
  setBlockingQuestions("/tmp/cap-test", 1);
  await handlers.agent_settled({}, makeCtx(250_000));
  assert.equal(compactCalls, 0);
  setBlockingQuestions("/tmp/cap-test", 0);

  const runningBranch = [
    { type: "custom", customType: "subagents:record", data: { id: "r1", status: "running" } },
    { type: "custom", customType: "subagents:record", data: { id: "r1", status: "completed" } },
    { type: "custom", customType: "subagents:record", data: { id: "r2", status: "running" } },
  ];
  assert.equal(hasRunningSubagents(runningBranch), true);
  await handlers.agent_settled({}, { ...makeCtx(220_000), sessionManager: { getBranch: () => runningBranch } });
  assert.equal(compactCalls, 0);

  // An errored auto-compaction does NOT burn cooldown.
  await handlers.agent_settled({}, makeCtx(220_000));
  assert.equal(compactCalls, 1);
  pendingError(new Error("transient network failure"));
  clock += 5_000;
  await handlers.agent_settled({}, makeCtx(225_000));
  assert.equal(compactCalls, 2);

  // Successful auto-compaction enforces cooldown, unless usage >= 2 * cap.
  pendingCallback();
  clock += 30_000;
  await handlers.agent_settled({}, makeCtx(240_000));
  assert.equal(compactCalls, 2);
  await handlers.agent_settled({}, makeCtx(420_000));
  assert.equal(compactCalls, 3);
  pendingCallback();

  clock += AUTO_COMPACT_COOLDOWN_MS + 1_000;
  await handlers.agent_settled({}, makeCtx(210_000));
  assert.equal(compactCalls, 4);
  clearBlockingQuestionsForTest();
});

test(
  "live: a session settling past OUTPUTTY_CONTEXT_CAP compacts and one under does not",
  { skip: process.env.OUTPUTTY_LIVE_TESTS !== "1", timeout: 240_000 },
  async () => {
    const over = await promptPi({ PI_CODING_AGENT_DIR: sandboxAgentDir(), OUTPUTTY_CONTEXT_CAP: "1000" }, "Reply OK.");
    const end = over.find((event) => event.type === "compaction_end");
    assert.ok(end, "no compaction_end: " + over.map((event) => event.type).join(","));

    const under = await promptPi(
      { PI_CODING_AGENT_DIR: sandboxAgentDir(), OUTPUTTY_CONTEXT_CAP: "900000" },
      "Reply OK.",
    );
    assert.ok(under.some((event) => event.type === "agent_settled"));
    assert.equal(under.filter((event) => event.type.startsWith("compaction")).length, 0);
  },
);
