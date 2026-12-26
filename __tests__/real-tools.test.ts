import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { createEventBus, createReadToolDefinition, initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { appendReadBudgetNote, attachOutputCap, cutReadOutput, MAX_BYTES } from "../extensions/bash-output.ts";
import {
  isBackgroundTestOrCheckCall,
  isMaskedCheckCommand,
  isReviewerBranchDiff,
  isReviewerWholeSuite,
  isRootFindCommand,
  LAYER_NEEDS_STEPS_REFUSED,
  normalizeTodoInput,
  PREFLIGHT_REQUIRED_REFUSED,
  STEP_MISSING_DOD_REFUSED,
  STEP_TOO_COARSE_REFUSED,
} from "../extensions/builder-runs.ts";
import {
  ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES,
  COMPACT_RESUME_TYPE,
  COMPACT_SESSION_TOOL,
  fitCompactionPreparation,
} from "../extensions/context-cap.ts";
import { attachFileTools } from "../extensions/file-changes.ts";
import { createDefaultOutputtyDeps, registerOutputty } from "../extensions/index.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "../extensions/lib/deps.ts";
import { attachLsp, diagnosticReport } from "../extensions/lsp.ts";
import { AGENT_UPDATE_ENTRY_TYPE, RESPOND_TOOL_NAME } from "../extensions/respond.ts";
import { verifyBeforeMerge } from "../cli/build/layer.ts";
import { createRepoConfigPort } from "../cli/lib/setup.ts";
import { prepareReview, splitDiffChunks } from "../cli/build/review-prep.ts";
import { dirtyFiles } from "../cli/build/step-check.ts";
import { planSession } from "../cli/herdr/lib/plan-session.ts";

initTheme();

const ROOT = resolve(import.meta.dirname, "..");
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2S0AAAAASUVORK5CYII=";

function createPiHarness() {
  const events = createEventBus();
  const handlers = new Map<string, Array<(ev: any, ctx?: any) => any>>();
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const entryRenderers = new Map<string, any>();
  const entries: Array<{ type: string; data: any }> = [];
  const sentMessages: Array<{ msg: any; opts: any }> = [];

  const pi = {
    events,
    on: (name: string, fn: (ev: any, ctx?: any) => any) => {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
    },
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: (name: string, def: any) => commands.set(name, def),
    registerEntryRenderer: (type: string, fn: any) => entryRenderers.set(type, fn),
    registerMcpServer: () => {},
    appendEntry: (type: string, data: any) => entries.push({ type, data }),
    sendMessage: (msg: any, opts?: any) => sentMessages.push({ msg, opts }),
  } as any;

  const emitEvent = async (name: string, event: any, ctx?: any) => {
    let last: any;
    for (const fn of handlers.get(name) ?? []) {
      const res = await fn(event, ctx);
      if (res !== undefined) last = res;
    }
    return last;
  };

  const runToolCall = async (event: any, ctx?: any) => {
    for (const fn of handlers.get("tool_call") ?? []) {
      const res = await fn(event, ctx);
      if (res?.block) return res;
    }
    return undefined;
  };

  const runToolResult = async (event: any, ctx?: any) => {
    const current = { ...event };
    let mutated = false;
    for (const fn of handlers.get("tool_result") ?? []) {
      const res = await fn(current, ctx);
      if (res !== undefined) {
        Object.assign(current, res);
        mutated = true;
      }
    }
    return mutated ? current : undefined;
  };

  return {
    pi,
    events,
    handlers,
    tools,
    commands,
    entryRenderers,
    entries,
    sentMessages,
    emitEvent,
    runToolCall,
    runToolResult,
  };
}

describe("real tool-call validation across @outputty/pi extensions and scripts", () => {
  test("real createReadToolDefinition + attachFileTools + attachOutputCap tool_result pipeline preserves footers, skips images, and syncs structuredContent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "real-file-tools-"));
    try {
      const harness = createPiHarness();
      const deps = { config: createRepoConfigPort() } as OutputtyDeps;
      attachFileTools(harness.pi, deps);
      attachOutputCap(harness.pi, deps);

      const readTool = createReadToolDefinition(dir);

      // 1. Small file read returns matching numbered text in content and structuredContent.
      writeFileSync(join(dir, "small.ts"), "const a = 1;\nconst b = 2;\n");
      const rawSmall = await readTool.execute("r1", { path: "small.ts" }, undefined, undefined, { cwd: dir } as any);
      assert.equal(typeof rawSmall.structuredContent, "string");
      const smallResult = await harness.runToolResult(
        {
          toolName: "read",
          toolCallId: "r1",
          input: { path: "small.ts" },
          content: rawSmall.content,
          structuredContent: rawSmall.structuredContent,
          isError: false,
        },
        { cwd: dir },
      );
      assert.equal(smallResult.content[0].text, "1: const a = 1;\n2: const b = 2;\n3: ");
      assert.equal(smallResult.structuredContent, smallResult.content[0].text);

      // 2. Real Pi truncation footer (sliced read of 2100-line file) is NOT numbered on footer lines.
      writeFileSync(join(dir, "big.ts"), Array.from({ length: 2100 }, (_, i) => `const v${i} = ${i};`).join("\n"));
      const rawSliced = await readTool.execute(
        "r2-slice",
        { path: "big.ts", offset: 1, limit: 5 },
        undefined,
        undefined,
        { cwd: dir } as any,
      );
      const slicedResult = await harness.runToolResult(
        {
          toolName: "read",
          toolCallId: "r2-slice",
          input: { path: "big.ts", offset: 1, limit: 5 },
          content: rawSliced.content,
          structuredContent: rawSliced.structuredContent,
          isError: false,
        },
        { cwd: dir },
      );
      assert.match(slicedResult.content[0].text, /^1: const v0 = 0;/);
      assert.match(slicedResult.content[0].text, /\n\n\[(?:Showing lines 1-5 of 2100|2095 more lines in file)/);
      assert.doesNotMatch(slicedResult.content[0].text, /^\d+: \[(?:Showing lines|\d+ more lines)/m);
      assert.equal(slicedResult.structuredContent, slicedResult.content[0].text);

      // 3. Full 2100-line read (> MAX_BYTES) gets numbered by attachFileTools and inline-capped by attachOutputCap with synced structuredContent.
      const rawBig = await readTool.execute(
        "r2-full",
        { path: "big.ts", offset: 1, limit: 2100 },
        undefined,
        undefined,
        { cwd: dir } as any,
      );
      assert.equal(rawBig.content[0].type, "text");
      assert.match((rawBig.content[0] as { type: "text"; text: string }).text, /\n\n\[Showing lines 1-\d+ of 2100/);
      const bigResult = await harness.runToolResult(
        {
          toolName: "read",
          toolCallId: "r2-full",
          input: { path: "big.ts", offset: 1, limit: 2100 },
          content: rawBig.content,
          structuredContent: rawBig.structuredContent,
          isError: false,
        },
        { cwd: dir },
      );
      assert.ok(Buffer.byteLength(bigResult.content[0].text, "utf8") <= MAX_BYTES);
      assert.match(bigResult.content[0].text, /^1: const v0 = 0;/);
      assert.match(
        bigResult.content[0].text,
        /\n\n\[Truncated at \d+ lines \(8500 B inline cap\)\. Use offset=\d+, limit=120 for the next slice\.\]$/,
      );
      assert.equal(bigResult.structuredContent, bigResult.content[0].text);

      // 4. Real image read keeps metadata un-numbered and preserves image content block.
      writeFileSync(join(dir, "dot.png"), Buffer.from(TINY_PNG_BASE64, "base64"));
      const rawImg = await readTool.execute("r-img", { path: "dot.png" }, undefined, undefined, { cwd: dir } as any);
      const imgResult = await harness.runToolResult(
        {
          toolName: "read",
          toolCallId: "r-img",
          input: { path: "dot.png" },
          content: rawImg.content,
          isError: false,
        },
        { cwd: dir },
      );
      assert.equal(imgResult, undefined);
      assert.equal(rawImg.content[0].type, "text");
      assert.match((rawImg.content[0] as { type: "text"; text: string }).text, /^Read image file \[image\/png\]/);

      // 5. Unchanged bash output returns undefined; appendReadBudgetNote preserves paging footer before budget note.
      const bashHandled = await harness.runToolResult(
        { toolName: "bash", toolCallId: "b1", content: [{ type: "text", text: "ok" }], isError: false, input: {} },
        { cwd: dir },
      );
      assert.equal(bashHandled, undefined);

      const bigSample = Array.from({ length: 300 }, (_, i) => `line-${i}: ${"x".repeat(60)}`).join("\n");
      const cut = cutReadOutput(bigSample, 1, 1000);
      const noted = appendReadBudgetNote(cut, 400_000, 1000);
      const footerIdx = noted.indexOf("[Truncated at ");
      const budgetIdx = noted.indexOf("[Context budget: ~400 KB read this session");
      assert.ok(footerIdx >= 0 && budgetIdx > footerIdx);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("registerOutputty end-to-end event choreography: subagents:*, compact:*, respond, atomic-step gate, and shell guards", async () => {
    const agentDir = mkdtempSync(join(tmpdir(), "real-outputty-di-"));
    const testCwd = mkdtempSync(join(tmpdir(), "real-outputty-cwd-"));
    const respondBus = createEventBus();
    const parent = createPiHarness();
    const child = createPiHarness();
    try {
      const offlinePiqado = { connect: async () => ({ ok: false as const, missing: "test-stub" }) };
      const parentDeps = createDefaultOutputtyDeps(parent.pi, {
        getAgentDir: () => agentDir,
        respondBus,
        piqado: offlinePiqado,
      });
      const childDeps = createDefaultOutputtyDeps(child.pi, {
        getAgentDir: () => agentDir,
        respondBus,
        piqado: offlinePiqado,
      });
      registerOutputty(parent.pi, parentDeps);
      registerOutputty(child.pi, childDeps);

      const parentCtx = {
        cwd: agentDir,
        hasUI: true,
        ui: { notify: () => {}, setStatus: () => {} },
        sessionManager: {
          getSessionId: () => "parent-1",
          getSessionFile: () => "/tmp/parent-real.jsonl",
          getSessionName: () => "app-builder-1",
          getBranch: () => [],
        },
        getContextUsage: () => ({ tokens: 195_000, contextWindow: 200_000, percent: 97.5 }),
        compact: ({ onComplete }: { onComplete?: () => void }) => onComplete?.(),
      };
      await parent.emitEvent("session_start", {}, parentCtx);

      // 1. Atomic-step gate in build mode: inline plan blocked, layer requires atomic steps with concrete DoD before editing code.
      await parent.emitEvent("input", { text: "/skill:build 42" }, parentCtx);
      const blockedPlan = await parent.runToolCall(
        { toolName: "read", toolCallId: "tp", input: { path: "/pkg/skills/plan/SKILL.md" } },
        parentCtx,
      );
      assert.equal(blockedPlan?.block, true);

      const createLayer = await parent.runToolCall(
        {
          toolName: "mcp__piqado__todo_manage",
          toolCallId: "td-layer",
          input: { action: "create", tasks: [{ kind: "layer", subject: "Layer 1", description: "Core layer" }] },
        },
        parentCtx,
      );
      assert.equal(createLayer, undefined);

      const blockedEditBeforePreflight = await parent.runToolCall(
        { toolName: "edit", toolCallId: "ed-0", input: { path: "src/app.ts" } },
        parentCtx,
      );
      assert.equal(blockedEditBeforePreflight?.block, true);
      assert.equal(blockedEditBeforePreflight?.reason, PREFLIGHT_REQUIRED_REFUSED);

      assert.equal(
        await parent.runToolCall(
          { toolName: "write", toolCallId: "pf-1", input: { path: "tmp/preflight-plan.md" } },
          parentCtx,
        ),
        undefined,
      );

      const blockedEditBeforeSteps = await parent.runToolCall(
        { toolName: "edit", toolCallId: "ed-1", input: { path: "src/app.ts" } },
        parentCtx,
      );
      assert.equal(blockedEditBeforeSteps?.block, true);
      assert.equal(blockedEditBeforeSteps?.reason, LAYER_NEEDS_STEPS_REFUSED);

      const blockedStepNoDod = await parent.runToolCall(
        {
          toolName: "mcp__piqado__todo_manage",
          toolCallId: "td-step-nodod",
          input: { action: "create", tasks: [{ kind: "step", subject: "Add parser", description: "  " }] },
        },
        parentCtx,
      );
      assert.equal(blockedStepNoDod?.block, true);
      assert.equal(blockedStepNoDod?.reason, STEP_MISSING_DOD_REFUSED);

      const blockedCoarseStep = await parent.runToolCall(
        {
          toolName: "mcp__piqado__todo_manage",
          toolCallId: "td-step-coarse",
          input: {
            action: "create",
            tasks: [{ kind: "step", subject: "Add parser, wire routes, update docs", description: "Run pnpm test" }],
          },
        },
        parentCtx,
      );
      assert.equal(blockedCoarseStep?.block, true);
      assert.equal(blockedCoarseStep?.reason, STEP_TOO_COARSE_REFUSED);

      const okStep = await parent.runToolCall(
        {
          toolName: "mcp__piqado__todo_manage",
          toolCallId: "td-step-ok",
          input: {
            action: "create",
            tasks: [
              { kind: "step", subject: "Add parser", description: "DoD: node --test __tests__/parser.test.ts passes" },
            ],
          },
        },
        parentCtx,
      );
      assert.equal(okStep, undefined);
      const unblockedEdit = await parent.runToolCall(
        { toolName: "edit", toolCallId: "ed-2", input: { path: "src/app.ts" } },
        parentCtx,
      );
      assert.equal(unblockedEdit, undefined);

      // 2. subagents:* event choreography suppresses premature settle while running, then resumes auto-continue until VERDICT: MERGED.
      parent.events.emit("subagents:created", { id: "rev-1" });
      assert.equal(parentDeps.subagents.hasActive(), true);
      const settleWhileActive = await parent.emitEvent(
        "agent_before_settle",
        {
          entries: [],
          continue: false,
          outcome: "completed",
          context: {
            contextMessages: [{ role: "assistant", content: "Spawning reviewers...", stopReason: "stop" }],
            pendingMessages: [],
          },
        },
        parentCtx,
      );
      assert.equal(settleWhileActive, undefined);

      parent.events.emit("subagents:completed", { id: "rev-1" });
      assert.equal(parentDeps.subagents.hasActive(), false);
      const midProseContinue = await parent.emitEvent(
        "agent_before_settle",
        {
          entries: [],
          continue: false,
          outcome: "completed",
          context: {
            contextMessages: [
              {
                role: "assistant",
                content: "Reviewer 1 returned VERDICT: PASS, Reviewer 2 returned VERDICT: HALT. Fixing next.",
                stopReason: "stop",
              },
            ],
            pendingMessages: [],
          },
        },
        parentCtx,
      );
      assert.equal(midProseContinue?.continue, true);

      const terminalVerdict = await parent.emitEvent(
        "agent_before_settle",
        {
          entries: [],
          continue: false,
          outcome: "completed",
          context: {
            contextMessages: [
              { role: "assistant", content: "All checks green.\n\nVERDICT: MERGED", stopReason: "stop" },
            ],
            pendingMessages: [],
          },
        },
        parentCtx,
      );
      assert.equal(terminalVerdict, undefined);

      // 3. compact:* choreography between attachCompaction and attachBuildGuards + image-heavy fitCompactionPreparation.
      const compactEvents: string[] = [];
      parent.events.on(OUTPUTTY_EVENTS.COMPACT_SCHEDULED, () => compactEvents.push("scheduled"));
      parent.events.on(OUTPUTTY_EVENTS.COMPACT_DONE, () => compactEvents.push("done"));

      const compactTool = parent.tools.get(COMPACT_SESSION_TOOL);
      assert.ok(compactTool);
      const compactRes = await compactTool.execute("c1", { reason: "Next ticket" }, undefined, undefined, parentCtx);
      assert.equal(compactRes.details.scheduled, true);
      assert.deepEqual(compactEvents, ["scheduled"]);

      // While compaction is pending, agent_before_settle does not inject auto-continue.
      const suppressedByCompact = await parent.emitEvent(
        "agent_before_settle",
        {
          entries: [],
          continue: false,
          outcome: "completed",
          context: {
            contextMessages: [{ role: "assistant", content: "Compacting before next ticket...", stopReason: "stop" }],
            pendingMessages: [],
          },
        },
        parentCtx,
      );
      assert.equal(suppressedByCompact, undefined);

      // agent_settled runs ctx.compact, emits COMPACT_DONE, and sends resume message.
      await parent.emitEvent("agent_settled", {}, parentCtx);
      assert.deepEqual(compactEvents, ["scheduled", "done"]);
      assert.equal(parent.sentMessages.length, 1);
      assert.equal(parent.sentMessages[0].msg.customType, COMPACT_RESUME_TYPE);
      assert.equal(parent.sentMessages[0].opts.triggerTurn, true);

      const imgPrep = {
        messagesToSummarize: Array.from({ length: 10 }, (_, i) => ({
          role: "user",
          content: [
            { type: "text", text: `turn ${i}` },
            { type: "image", data: "x".repeat(30_000), mimeType: "image/png" },
          ],
        })),
        turnPrefixMessages: [],
      };
      assert.equal(fitCompactionPreparation(imgPrep, undefined, ANTIGRAVITY_COMPACT_PROMPT_BUDGET_BYTES), false);
      assert.equal(imgPrep.messagesToSummarize.length, 10);

      // 4. respond over injected respondBus routes child subagent updates to parent and respects pi-tui widths.
      const childRespond = child.tools.get(RESPOND_TOOL_NAME);
      assert.ok(childRespond);
      const emptyResp = await childRespond.execute("e0", { message: "  " }, undefined, undefined, parentCtx);
      assert.equal(emptyResp.isError, true);

      const childCtx = {
        hasUI: false,
        sessionManager: {
          getSessionId: () => "child-rev-1",
          getSessionName: () => "reviewer#1",
          getHeader: () => ({ parentSession: "/tmp/parent-real.jsonl" }),
        },
      };
      await childRespond.execute("r-child", { message: "Checked diff", taskId: "7" }, undefined, undefined, childCtx);
      assert.equal(parent.entries.length, 1);
      assert.equal(parent.entries[0].type, AGENT_UPDATE_ENTRY_TYPE);
      assert.equal(parent.entries[0].data.sender, "reviewer#1");

      const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };
      const comp = parent.entryRenderers.get(AGENT_UPDATE_ENTRY_TYPE)(
        { data: { sender: "reviewer", message: `Line 1\nLine 2 ${"x".repeat(120)}` } },
        {},
        theme,
      );
      for (const line of comp.render(40)) {
        assert.ok(visibleWidth(line) <= 40, `line overflowed width 40: ${visibleWidth(line)}`);
      }
      const callLines = childRespond.renderCall({ label: "rev", message: "a".repeat(100) }, theme).render(40);
      assert.ok(visibleWidth(callLines[0]) <= 40);

      // 5. Shell guard precision & recursive todo ID normalization.
      assert.equal(
        isRootFindCommand("bash", { command: "find /home/ringolds/outputty/pi/extensions -maxdepth 1" }),
        false,
      );
      assert.equal(isRootFindCommand("bash", { command: 'echo "find /home/x"' }), false);
      assert.equal(isRootFindCommand("bash", { command: "env find /etc -name passwd" }), true);
      assert.equal(isReviewerBranchDiff("bash", { command: 'rg "git diff" extensions/' }), false);
      assert.equal(isReviewerBranchDiff("bash", { command: "git --no-pager diff origin/main...HEAD" }), true);
      assert.equal(isReviewerWholeSuite("bash", { command: "pnpm test -- __tests__/foo.ts" }), false);
      assert.equal(isReviewerWholeSuite("bash", { command: "pytest" }), true);
      assert.equal(isBackgroundTestOrCheckCall("bg_run", { command: "cd /tmp/vitest-app && node server.js" }), false);
      assert.equal(isMaskedCheckCommand("bash", { command: 'echo "tsc done" && rm -f tmp/x || true' }), false);
      assert.equal(isMaskedCheckCommand("bash", { command: "pnpm test \\\n  || true" }), true);
      assert.equal(isMaskedCheckCommand("bash", { command: "eslint src/ || true" }), true);

      const todoPayload: Record<string, unknown> = {
        action: "create",
        tasks: [{ id: "#10", parentId: "#1", steps: [{ id: "#11", blockedBy: ["#10"] }] }],
        updates: [{ id: "#11", parentId: "#1", addBlockedBy: ["#9"] }],
      };
      normalizeTodoInput("todo", todoPayload);
      assert.deepEqual(todoPayload, {
        action: "create",
        tasks: [{ id: "10", parentId: "1", steps: [{ id: "11", blockedBy: ["10"] }] }],
        updates: [{ id: "11", parentId: "1", addBlockedBy: ["9"] }],
      });
    } finally {
      await parent.emitEvent("session_shutdown", {});
      await child.emitEvent("session_shutdown", {});
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(testCwd, { recursive: true, force: true });
    }
  });

  test("real vscode-jsonrpc + tsc --lsp resolves $state references and formats non-TS LSP reports", async () => {
    assert.match(
      diagnosticReport(
        "app.py",
        0,
        [{ file: "app.py", diagnostic: { range: { start: { line: 0, character: 0 } }, message: "NameError" } }],
        [],
        "LSP",
      ),
      /^LSP after this change[\s\S]*app\.py:1 NameError/,
    );

    const repo = mkdtempSync(join(tmpdir(), "real-lsp-"));
    const harness = createPiHarness();
    try {
      mkdirSync(join(repo, "src"), { recursive: true });
      writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "dollar", type: "module" }));
      writeFileSync(
        join(repo, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
      );
      writeFileSync(
        join(repo, "src/state.ts"),
        "export function $state(v: string): string { return v; }\nexport const used = $state('ok');\n",
      );
      symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
      execFileSync("git", ["init", "-q"], { cwd: repo });
      execFileSync("git", ["add", "-A"], { cwd: repo });

      attachLsp(harness.pi, createDefaultOutputtyDeps(harness.pi));
      const lspTool = harness.tools.get("lsp");
      assert.ok(lspTool);

      const refs = await lspTool.execute(
        "l1",
        { action: "refs", file: "src/state.ts", name: "$state" },
        undefined,
        undefined,
        { cwd: repo },
      );
      assert.equal(refs.content[0].text, "src/state.ts:2:21");
    } finally {
      await harness.emitEvent("session_shutdown", {});
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("step-check, verifyBeforeMerge, planSession, and review-prep handle real git porcelain, feature bases, and long diffs", async () => {
    const repo = mkdtempSync(join(tmpdir(), "real-git-porcelain-"));
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      execFileSync(
        "git",
        ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "--allow-empty", "-q", "-m", "init"],
        { cwd: repo },
      );
      writeFileSync(join(repo, "alpha.ts"), "export const a = 1;\n");
      writeFileSync(join(repo, "beta.ts"), "export const b = 1;\n");
      execFileSync("git", ["add", "alpha.ts", "beta.ts"], { cwd: repo });
      execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "base"], { cwd: repo });

      // Modify ONLY alpha.ts -> raw porcelain starts with " M alpha.ts" on line 1.
      writeFileSync(join(repo, "alpha.ts"), "export const a = 2;\n");
      assert.deepEqual(dirtyFiles(repo), ["alpha.ts"]);
      assert.throws(() => verifyBeforeMerge(repo, { headRefName: "main" }), /uncommitted changes \(alpha\.ts\)/);

      // Build session defaults base to feature branch when --base omitted.
      assert.equal(planSession({ case: "build", ticket: "12", feature: "feature/x" }, "repo", []).base, "feature/x");

      // Single 10KB diff line splits cleanly within 7KB chunks and handles quoted paths with spaces.
      const chunkOut = join(repo, "chunks");
      const split = splitDiffChunks(`diff --git "a/my file.ts" "b/my file.ts"\n+${"z".repeat(10_500)}\n`, chunkOut);
      assert.ok(split.length >= 2);
      assert.equal(split[0].files[0], "my file.ts");
      for (const c of split) assert.ok(c.bytes <= 7_000, `chunk exceeded 7KB: ${c.bytes}`);

      // prepareReview with pr: "" falls back to origin/<base>...HEAD cleanly without spawning gh pr diff.
      const origin = mkdtempSync(join(tmpdir(), "real-rev-origin-"));
      try {
        execFileSync("git", ["init", "-q", "--bare", origin]);
        execFileSync("git", ["checkout", "--", "alpha.ts"], { cwd: repo });
        execFileSync("git", ["remote", "add", "origin", origin], { cwd: repo });
        execFileSync("git", ["push", "-q", "origin", "main"], { cwd: repo });
        execFileSync("git", ["checkout", "-q", "-b", "feat/ok"], { cwd: repo });
        writeFileSync(join(repo, "alpha.ts"), "export const a = 3;\n");
        mkdirSync(join(repo, "tmp"), { recursive: true });
        writeFileSync(join(repo, "tmp/ticket-1.md"), "# #1 Title\n\n### Done when\n- ok\n");
        execFileSync("git", ["add", "alpha.ts"], { cwd: repo });
        execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "c1"], { cwd: repo });
        const prepared = await prepareReview({ pr: "", ticket: 1, base: "main", cwd: repo });
        assert.equal(prepared.totalLines, 2);
      } finally {
        rmSync(origin, { recursive: true, force: true });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test(
    "real pi --no-session --no-skills -e extensions/index.ts --help starts cleanly in an isolated PI_CODING_AGENT_DIR",
    { timeout: 30_000 },
    () => {
      const agentDir = mkdtempSync(join(tmpdir(), "real-pi-start-"));
      try {
        const res = spawnSync(
          "pi",
          ["--no-session", "--no-skills", "-e", join(ROOT, "extensions/index.ts"), "--help"],
          {
            cwd: ROOT,
            encoding: "utf8",
            env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
            timeout: 20_000,
          },
        );
        assert.equal(res.status, 0, res.stderr);
        assert.equal(lstatSync(join(agentDir, "AGENTS.md")).isSymbolicLink(), true);
        assert.equal(realpathSync(join(agentDir, "AGENTS.md")), realpathSync(join(ROOT, "system/rules.md")));
        assert.equal(lstatSync(join(agentDir, "rules.json")).isSymbolicLink(), true);
        assert.equal(realpathSync(join(agentDir, "rules.json")), realpathSync(join(ROOT, "templates/rules.json")));
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    },
  );
});
