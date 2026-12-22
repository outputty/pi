import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  convertToLlm,
  createEventBus,
  serializeConversation,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import {
  ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
  attachCompaction,
  AUTO_COMPACT_COOLDOWN_MS,
  AUTO_COMPACT_RESUME,
  COMPACT_RESUME_TYPE,
  HARD_CAP_FACTOR,
  COMPACT_SESSION_TOOL,
  fitCompactionPreparation,
  getContextCap,
  isOverCap,
  shouldCompactSession,
} from "../extensions/context-cap.ts";
import { createDefaultOutputtyDeps } from "../extensions/index.ts";
import { createSubagentTracker, OUTPUTTY_EVENTS, type OutputtyDeps } from "../extensions/lib/deps.ts";

const ROOT = resolve(import.meta.dirname, "..");

function loadCompaction(env: Record<string, string | undefined> = {}, overrides: Partial<OutputtyDeps> = {}) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const tools = new Map<string, any>();
  const sent: Array<{ msg: any; opts: any }> = [];
  const bus = overrides.bus ?? createEventBus();
  const subagents = overrides.subagents ?? createSubagentTracker(bus);
  const pi = {
    events: bus,
    on: (event: string, handler: (...args: any[]) => any) => {
      handlers[event] = handler;
    },
    registerTool: (def: any) => tools.set(def.name, def),
    sendMessage: (msg: any, opts: any) => sent.push({ msg, opts }),
  } as unknown as ExtensionAPI;
  const deps = createDefaultOutputtyDeps(pi, { ...overrides, bus, subagents, env });
  attachCompaction(pi, deps);
  return { handlers, tools, sent, bus, deps };
}

function sandboxAgentDir() {
  const agentDir = mkdtempSync(join(tmpdir(), "outputty-cap-"));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 0 } }));
  return agentDir;
}

function promptPi(env: Record<string, string>, message: string) {
  const args = [
    "--mode",
    "rpc",
    "--no-session",
    "-e",
    join(ROOT, "extensions/index.ts"),
    ...(process.env.OUTPUTTY_LIVE_MODEL ? ["--model", process.env.OUTPUTTY_LIVE_MODEL] : []),
  ];
  const child = spawn("pi", args, { env: { ...process.env, ...env } });
  const events: any[] = [];
  let buffer = "";
  return new Promise<any[]>((done) => {
    const finish = () => {
      clearTimeout(timer);
      child.kill();
      done(events);
    };
    const timer = setTimeout(finish, 180_000);
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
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
  assert.equal(getContextCap({}), 350_000);
  assert.throws(() => getContextCap({ OUTPUTTY_CONTEXT_CAP: "0" }), /positive whole number/);
  assert.throws(() => getContextCap({ OUTPUTTY_CONTEXT_CAP: "abc" }), /positive whole number/);
  assert.equal(isOverCap(null, 1_000_000, 350_000), false);
  assert.equal(isOverCap(350_000, 350_000, 350_000), false);
  assert.equal(shouldCompactSession({ PI_SUBAGENT_CHILD: "1" }), false);
  assert.equal(shouldCompactSession({}), true);

  const child = loadCompaction({ PI_SUBAGENT_CHILD: "1" });
  assert.equal(child.handlers.agent_settled, undefined);

  const { handlers } = loadCompaction({ OUTPUTTY_CONTEXT_CAP: "1000" });
  let capturedOnError: ((err: Error) => void) | undefined;
  const staleCtx = {
    getContextUsage: () => ({ tokens: 2000, contextWindow: 450_000 }),
    compact: ({ onError }: { onError: (err: Error) => void }) => {
      capturedOnError = onError;
    },
    get ui() {
      throw new Error("This extension ctx is stale after session replacement or reload.");
    },
  };
  await handlers.agent_settled({}, staleCtx);
  assert.equal(typeof capturedOnError, "function");
  assert.doesNotThrow(() => capturedOnError!(new Error("aborted")));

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

test("compact_session emits COMPACT_SCHEDULED/COMPACT_DONE, clamps against contextWindow, and wakes cleanly", async () => {
  const { handlers, tools, sent, bus } = loadCompaction({ OUTPUTTY_CONTEXT_CAP: "900000" });
  const scheduledEvents: unknown[] = [];
  let doneCount = 0;
  bus.on(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, (data) => scheduledEvents.push(data));
  bus.on(OUTPUTTY_EVENTS.COMPACT_DONE, () => {
    doneCount += 1;
  });

  const compactTool = tools.get(COMPACT_SESSION_TOOL);
  assert.ok(compactTool, "registers compact_session");

  // Below threshold on a large contextWindow (threshold = min(450_000, 585_000) = 450_000): skips without emitting.
  const skipped = await compactTool.execute("tc-skip", { reason: "Starting ticket #11" }, undefined, undefined, {
    getContextUsage: () => ({ tokens: 72_000, contextWindow: 900_000 }),
  });
  assert.equal(skipped.details.scheduled, false);
  assert.equal(skipped.details.alreadyCompact, true);
  assert.equal(scheduledEvents.length, 0);

  // Clamps threshold against smaller contextWindow: min(450_000, floor(200_000 * 0.65) = 130_000) = 130_000.
  const skippedSmallWindow = await compactTool.execute(
    "tc-skip-small",
    { reason: "Starting ticket #11" },
    undefined,
    undefined,
    { getContextUsage: () => ({ tokens: 120_000, contextWindow: 200_000 }) },
  );
  assert.equal(skippedSmallWindow.details.scheduled, false);
  assert.equal(skippedSmallWindow.details.alreadyCompact, true);

  const clampedScheduled = await compactTool.execute(
    "tc-1",
    { reason: "Starting ticket #11", resumePrompt: "Continue #11." },
    undefined,
    undefined,
    { getContextUsage: () => ({ tokens: 140_000, contextWindow: 200_000 }) },
  );
  assert.equal(clampedScheduled.details.scheduled, true);
  assert.deepEqual(scheduledEvents, [{ reason: "Starting ticket #11" }]);

  let compactOpts: any;
  await handlers.agent_settled(
    {},
    {
      getContextUsage: () => ({ tokens: 140_000, contextWindow: 200_000 }),
      compact: (opts: any) => {
        compactOpts = opts;
        opts.onComplete();
      },
    },
  );
  assert.match(compactOpts.customInstructions, /Starting ticket #11/);
  assert.equal(doneCount, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msg.customType, COMPACT_RESUME_TYPE);
  assert.equal(sent[0].msg.content, "Continue #11.");
  assert.deepEqual(sent[0].opts, { triggerTurn: true });

  // Benign small-session error still emits COMPACT_DONE and resumes cleanly.
  await compactTool.execute("tc-2", { reason: "Starting ticket #12", resumePrompt: "Continue #12." });
  assert.equal(scheduledEvents.length, 2);
  await handlers.agent_settled(
    {},
    {
      getContextUsage: () => ({ tokens: 100, contextWindow: 900_000 }),
      compact: (opts: any) => opts.onError(new Error("Nothing to compact (session too small)")),
    },
  );
  assert.equal(doneCount, 2);
  assert.equal(sent.length, 2);
  assert.match(sent[1].msg.content, /already compact/i);
});

test("fitCompactionPreparation bounds antigravity or .pi/setup.json compactPromptMaxBytes within Pi's real serializeConversation limit", async () => {
  const bigSkill = `<skill name="build">\n${"rule line\n".repeat(2500)}</skill>\n\nFeature branch: feature/main`;
  const messages: any[] = [{ role: "user", content: bigSkill }];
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

  const { handlers } = loadCompaction({ OUTPUTTY_CONTEXT_CAP: "900000" });

  // Non-antigravity without setup limit stays untouched.
  const untouched = structuredClone(preparation);
  await handlers.session_before_compact(
    { preparation: untouched, customInstructions: "Keep ticket queue" },
    { model: { provider: "anthropic" } },
  );
  assert.equal(untouched.messagesToSummarize.length, messages.length);

  // Antigravity bounds real Pi serializeConversation output strictly within budget.
  await handlers.session_before_compact(
    { preparation, customInstructions: "Keep ticket queue" },
    { model: { provider: "antigravity" } },
  );
  const serialized = serializeConversation(convertToLlm(preparation.messagesToSummarize));
  assert.ok(
    Buffer.byteLength(serialized, "utf8") <= ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
    "real serialized prompt fits antigravity budget",
  );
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
    const customSerialized = serializeConversation(convertToLlm(customPrep.messagesToSummarize));
    assert.ok(Buffer.byteLength(customSerialized, "utf8") <= 40_000);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }

  // Direct fitCompactionPreparation on a marathon conversation bounds real serialized output and keeps the tail.
  const marathonPrep = {
    messagesToSummarize: Array.from({ length: 1200 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "toolResult",
      content: [{ type: "text", text: `turn-${i} ${"payload ".repeat(150)}` }],
    })),
    turnPrefixMessages: [],
  };
  assert.equal(fitCompactionPreparation(marathonPrep, undefined, 24_000), true);
  const marathonSerialized = serializeConversation(convertToLlm(marathonPrep.messagesToSummarize as any));
  assert.ok(Buffer.byteLength(marathonSerialized, "utf8") <= 24_000);
  assert.match(marathonSerialized, /turn-1199/);

  // Small payload returns false and stays unmodified.
  const tinyPrep = { messagesToSummarize: [{ role: "user", content: "tiny" }], turnPrefixMessages: [] };
  assert.equal(fitCompactionPreparation(tinyPrep), false);
  assert.equal(tinyPrep.messagesToSummarize.length, 1);
  assert.equal(tinyPrep.messagesToSummarize[0].content, "tiny");
});

test("auto-compaction guards concurrent calls, defers on subagents:started/completed via deps.bus, and retries after error", async () => {
  let clock = 1_000_000;
  const bus = createEventBus();
  const subagents = createSubagentTracker(bus);
  const { handlers } = loadCompaction({ OUTPUTTY_CONTEXT_CAP: "200000" }, { bus, subagents, now: () => clock });
  let doneCount = 0;
  bus.on(OUTPUTTY_EVENTS.COMPACT_DONE, () => {
    doneCount += 1;
  });

  let compactCalls = 0;
  let pendingCallback: (() => void) | null = null;
  let pendingError: ((err: Error) => void) | null = null;
  const makeCtx = (tokens: number, cwd = "/tmp/cap-test") => ({
    cwd,
    getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
    compact: (opts: { onComplete: () => void; onError: (err: Error) => void }) => {
      compactCalls++;
      pendingCallback = opts.onComplete;
      pendingError = opts.onError;
    },
    ui: { notify: () => {} },
  });

  // subagents:started defers auto-compaction; subagents:completed resumes it.
  bus.emit("subagents:started", { id: "r1" });
  bus.emit("subagents:completed", { id: "r1" });
  bus.emit("subagents:started", { id: "r2" });
  assert.equal(subagents.hasActive(), true);
  await handlers.agent_settled({}, makeCtx(220_000));
  assert.equal(compactCalls, 0);

  bus.emit("subagents:completed", { id: "r2" });
  assert.equal(subagents.hasActive(), false);

  // An errored auto-compaction respects cooldown instead of spinning every settled turn.
  await handlers.agent_settled({}, makeCtx(220_000));
  assert.equal(compactCalls, 1);
  // Concurrent settle while autoCompacting is ignored.
  await handlers.agent_settled({}, makeCtx(225_000));
  assert.equal(compactCalls, 1);

  pendingError!(new Error("transient network failure"));
  assert.equal(doneCount, 1);
  clock += 5_000;
  await handlers.agent_settled({}, makeCtx(225_000));
  assert.equal(compactCalls, 1);
  clock += AUTO_COMPACT_COOLDOWN_MS;
  await handlers.agent_settled({}, makeCtx(225_000));
  assert.equal(compactCalls, 2);

  // Successful auto-compaction enforces cooldown, unless usage >= 1.4 * cap.
  pendingCallback!();
  assert.equal(doneCount, 2);
  clock += 30_000;
  await handlers.agent_settled({}, makeCtx(279_000));
  assert.equal(compactCalls, 2);
  await handlers.agent_settled({}, makeCtx(280_000));
  assert.equal(compactCalls, 3);
  pendingCallback!();
  assert.equal(doneCount, 3);

  clock += AUTO_COMPACT_COOLDOWN_MS + 1_000;
  await handlers.agent_settled({}, makeCtx(210_000));
  assert.equal(compactCalls, 4);
  subagents.dispose();
});

test("turn_end auto-compacts mid-run past the cap, resumes with a hidden message, and caps subagent deferral at 1.4x", async () => {
  let clock = 1_000_000;
  const bus = createEventBus();
  const subagents = createSubagentTracker(bus);
  const { handlers, sent } = loadCompaction({ OUTPUTTY_CONTEXT_CAP: "350000" }, { bus, subagents, now: () => clock });
  const calls: Array<{ onComplete: () => void; onError: (err: Error) => void; customInstructions: string }> = [];
  const notes: string[] = [];
  const makeCtx = (tokens: number) => ({
    cwd: "/tmp/cap-turn-end",
    getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
    compact: (opts: any) => void calls.push(opts),
    ui: { notify: (m: string) => void notes.push(m) },
  });
  const toolTurn = { outcome: "completed", toolResults: [{ role: "toolResult" }] };
  assert.equal(HARD_CAP_FACTOR, 1.4);

  // Under the cap, text-only, errored, or aborted turns never compact.
  await handlers.turn_end(toolTurn, makeCtx(349_000));
  await handlers.turn_end({ outcome: "completed", toolResults: [] }, makeCtx(500_000));
  await handlers.turn_end({ outcome: "error", toolResults: [{}] }, makeCtx(500_000));
  await handlers.turn_end({ outcome: "aborted", toolResults: [{}] }, makeCtx(500_000));
  assert.equal(calls.length, 0);

  // A long tool chain past the cap compacts between turns, emits COMPACT_SCHEDULED, and resumes with a hidden triggerTurn message.
  let scheduled = 0;
  bus.on(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, () => void scheduled++);
  await handlers.turn_end(toolTurn, makeCtx(360_000));
  assert.equal(calls.length, 1);
  assert.equal(scheduled, 1);
  // The abort that compaction causes settles the run: no second compaction while one is in flight.
  await handlers.agent_settled({ aborted: true }, makeCtx(360_000));
  await handlers.turn_end(toolTurn, makeCtx(370_000));
  assert.equal(calls.length, 1);
  calls[0].onComplete();
  assert.deepEqual(sent.at(-1), {
    msg: { customType: COMPACT_RESUME_TYPE, content: AUTO_COMPACT_RESUME(350_000), display: false },
    opts: { triggerTurn: true },
  });

  // Post-success cooldown holds below 1.4x cap and is bypassed at or above it.
  clock += 10_000;
  await handlers.turn_end(toolTurn, makeCtx(480_000));
  assert.equal(calls.length, 1);
  await handlers.turn_end(toolTurn, makeCtx(490_000));
  assert.equal(calls.length, 2);

  // A failed compaction still resumes the run, reports the error, and always cools down, even past 1.4x.
  calls[1].onError(new Error("summarizer down"));
  assert.match(sent.at(-1)!.msg.content, /Compaction failed: summarizer down/);
  assert.ok(notes.some((n) => n.includes("summarizer down")));
  clock += 10_000;
  await handlers.turn_end(toolTurn, makeCtx(900_000));
  assert.equal(calls.length, 2);
  clock += AUTO_COMPACT_COOLDOWN_MS;

  // Active subagents defer compaction only below 1.4x cap (490k at the 350k default), not 2x (700k).
  bus.emit("subagents:started", { id: "w1" });
  await handlers.turn_end(toolTurn, makeCtx(489_000));
  assert.equal(calls.length, 2);
  await handlers.turn_end(toolTurn, makeCtx(500_000));
  assert.equal(calls.length, 3);
  calls[2].onComplete();

  // agent_settled compaction never injects a resume message (the run already ended).
  bus.emit("subagents:completed", { id: "w1" });
  clock += AUTO_COMPACT_COOLDOWN_MS + 1;
  const before = sent.length;
  await handlers.agent_settled({ aborted: false }, makeCtx(360_000));
  assert.equal(calls.length, 4);
  calls[3].onComplete();
  assert.equal(sent.length, before);

  // After shutdown, completion callbacks send nothing.
  clock += AUTO_COMPACT_COOLDOWN_MS + 1;
  await handlers.turn_end(toolTurn, makeCtx(360_000));
  handlers.session_shutdown();
  calls[4].onComplete();
  assert.equal(sent.length, before);
  subagents.dispose();
});

test("subagent child ctx skips turn_end auto-compaction", async () => {
  const { handlers } = loadCompaction({ OUTPUTTY_CONTEXT_CAP: "1000" });
  let called = false;
  const ctx = {
    cwd: "/tmp/cap-child",
    getContextUsage: () => ({ tokens: 5_000, contextWindow: 1_000_000 }),
    compact: () => void (called = true),
    ui: { notify: () => {} },
    hasUI: false,
    sessionManager: { getHeader: () => ({ parentSession: "/tmp/parent.jsonl" }) },
  };
  await handlers.turn_end({ outcome: "completed", toolResults: [{}] }, ctx);
  assert.equal(called, false);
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
