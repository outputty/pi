import { createEventBus, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { createDefaultOutputtyDeps } from "../extensions/index.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps, type PiqadoEvent } from "../extensions/lib/deps.ts";
import {
  INSTALL_INSTRUCTIONS,
  canonicalWorkspace,
  createPiqadoConnection,
  createPiqadoPort,
  defaultDataDir,
  readBearerToken,
  resolveBaseUrl,
} from "../extensions/outputty/piqado.ts";
import {
  INITIAL_OUTPUTTY_STATE,
  attachOutputtyStatus,
  extractSessionContext,
  forceNonBlockingAsk,
  formatFooterStatus,
  formatOpenQuestionsSystemPrompt,
  readAddressed,
  readOptionAnswer,
  reduceOutputtyState,
} from "../extensions/outputty/status.ts";

interface MockDaemonState {
  boardStatus: { open: number; blocking: number };
  boardQuestions: Array<Record<string, unknown>>;
  boardSummary?: string;
  v2SessionStatus: string;
  v2ActiveTaskId: string | null;
  v2ActiveTaskTitle?: string;
  v2Todos: Array<Record<string, unknown>>;
  healthy: boolean;
  v2Healthy: boolean;
  rpcLog: Array<{ method: string; params: Record<string, unknown>; headers: IncomingMessage["headers"] }>;
  v2RpcLog: Array<{ method: string; params: Record<string, unknown>; headers: IncomingMessage["headers"] }>;
  sseRequests: Array<{ url: string; headers: IncomingMessage["headers"] }>;
}

async function startMockPiqadoServer(overrides: Partial<MockDaemonState> = {}) {
  const state: MockDaemonState = {
    boardStatus: { open: 0, blocking: 0 },
    boardQuestions: [],
    v2SessionStatus: "live",
    v2ActiveTaskId: "task-1",
    v2ActiveTaskTitle: "Ticket #1",
    v2Todos: [],
    healthy: true,
    v2Healthy: true,
    rpcLog: [],
    v2RpcLog: [],
    sseRequests: [],
    ...overrides,
  };

  const boardStreams = new Set<ServerResponse>();
  const v2Streams = new Set<ServerResponse>();
  const waitForBoardStream: Array<() => void> = [];
  const waitForV2Stream: Array<() => void> = [];

  const readJson = (req: IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          resolve({});
        }
      });
    });

  const sendJson = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/health") {
      if (!state.healthy) return sendJson(res, 503, { ok: false });
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/v2/health") {
      if (!state.v2Healthy) return sendJson(res, 503, { ok: false });
      return sendJson(res, 200, { ok: true, version: "v2", latest_seq: 42 });
    }

    if (req.method === "GET" && url.pathname === "/events") {
      state.sseRequests.push({ url: req.url ?? "", headers: req.headers });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      boardStreams.add(res);
      req.on("close", () => boardStreams.delete(res));
      while (waitForBoardStream.length > 0) waitForBoardStream.shift()?.();
      return;
    }

    if (req.method === "GET" && url.pathname === "/v2/events") {
      state.sseRequests.push({ url: req.url ?? "", headers: req.headers });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      v2Streams.add(res);
      req.on("close", () => v2Streams.delete(res));
      while (waitForV2Stream.length > 0) waitForV2Stream.shift()?.();
      return;
    }

    if (req.method === "POST" && url.pathname === "/rpc") {
      const body = await readJson(req);
      const method = String(body.method ?? "");
      const params = (body.params as Record<string, unknown>) ?? {};
      state.rpcLog.push({ method, params, headers: req.headers });

      if (method === "board.status") return sendJson(res, 200, state.boardStatus);
      if (method === "board.get") {
        return sendJson(res, 200, {
          ...(state.boardSummary ? { summary: state.boardSummary } : {}),
          questions: state.boardQuestions,
        });
      }
      if (method === "board.answer") {
        const code = String(params.code ?? "");
        const target = state.boardQuestions.find((q) => q.code === code);
        if (target) {
          target.status = "answered";
          target.answer = params.answer;
        }
        state.boardStatus = {
          open: state.boardQuestions.filter((q) => q.status === "open").length,
          blocking: state.boardQuestions.filter((q) => q.status === "open" && q.blocking === true).length,
        };
        return sendJson(res, 200, { result: { ok: true, code } });
      }
      if (method === "board.archive") {
        state.boardQuestions = [];
        state.boardStatus = { open: 0, blocking: 0 };
        return sendJson(res, 200, { ok: true });
      }
      if (method === "board.fail") {
        return sendJson(res, 400, { error: { message: "bad board request" } });
      }
      return sendJson(res, 200, { result: { ok: true, method } });
    }

    if (req.method === "POST" && url.pathname === "/v2/rpc") {
      const body = await readJson(req);
      const method = String(body.method ?? "");
      const params = (body.params as Record<string, unknown>) ?? {};
      state.v2RpcLog.push({ method, params, headers: req.headers });

      if (method === "project.upsert") {
        return sendJson(res, 200, { ok: true, data: { id: params.id, name: params.name } });
      }
      if (method === "session.attach") {
        return sendJson(res, 200, { ok: true, data: { id: params.session_id, status: state.v2SessionStatus } });
      }
      if (method === "session.detach") {
        return sendJson(res, 200, { ok: true, data: { id: params.session_id, status: "disconnected" } });
      }
      if (method === "session.snapshot") {
        return sendJson(res, 200, {
          ok: true,
          data: {
            session: { status: state.v2SessionStatus, active_task_id: state.v2ActiveTaskId },
            active_task: state.v2ActiveTaskId ? { title: state.v2ActiveTaskTitle ?? "Active Task" } : null,
          },
        });
      }
      if (method === "task.snapshot") {
        return sendJson(res, 200, {
          ok: true,
          data: {
            task: {
              ...(state.boardSummary ? { summary: state.boardSummary } : {}),
              questions: state.boardQuestions,
            },
            todos: state.v2Todos,
          },
        });
      }
      if (method === "question.answer") {
        const code = String(params.code ?? "");
        const target = state.boardQuestions.find((q) => q.code === code);
        if (target) {
          target.status = "answered";
          target.answer = params.answer;
        }
        return sendJson(res, 200, { ok: true, data: { code, answer: params.answer } });
      }
      if (method === "task.update_status" && params.status === "archived") {
        state.boardQuestions = [];
        return sendJson(res, 200, { ok: true, data: { status: "archived" } });
      }
      if (method === "todo.list") {
        return sendJson(res, 200, { ok: true, data: state.v2Todos });
      }
      if (method === "task.create_conflict") {
        return sendJson(res, 409, { ok: false, error: "Conflict", message: "task already exists" });
      }
      return sendJson(res, 200, { ok: true, data: { method } });
    }

    sendJson(res, 404, { ok: false, error: "NotFound" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const pushSse = (streams: Set<ServerResponse>, event: string, data: unknown, id?: string) => {
    const lines = [...(id ? [`id: ${id}`] : []), `event: ${event}`, `data: ${JSON.stringify(data)}`, "", ""].join("\n");
    for (const stream of streams) stream.write(lines);
  };

  return {
    baseUrl,
    state,
    boardStreams,
    v2Streams,
    waitBoardConnected: () =>
      boardStreams.size > 0 ? Promise.resolve() : new Promise<void>((resolve) => waitForBoardStream.push(resolve)),
    waitV2Connected: () =>
      v2Streams.size > 0 ? Promise.resolve() : new Promise<void>((resolve) => waitForV2Stream.push(resolve)),
    emitBoard: (event: string, data: unknown, id?: string) => pushSse(boardStreams, event, data, id),
    emitV2: (event: string, data: unknown, id?: string) => pushSse(v2Streams, event, data, id),
    close: async () => {
      for (const stream of [...boardStreams, ...v2Streams]) {
        try {
          stream.end();
        } catch {}
      }
      boardStreams.clear();
      v2Streams.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

function createStatusHarness(depsOverrides: Partial<OutputtyDeps> = {}) {
  const handlers = new Map<string, Array<(...args: any[]) => any>>();
  const commands = new Map<string, any>();
  const mcpServers: Array<{ name: string; config: Record<string, unknown> }> = [];
  const sentMessages: Array<{ message: Record<string, unknown>; options?: Record<string, unknown> }> = [];
  const statuses: Array<{ key: string; text: string | undefined }> = [];
  const notifications: Array<{ message: string; level: string }> = [];
  const editorTexts: string[] = [];
  const bus = depsOverrides.bus ?? createEventBus();

  const pi = {
    events: bus,
    on: (event: string, fn: (...args: any[]) => any) => {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
    registerCommand: (name: string, def: any) => commands.set(name, def),
    registerMcpServer: (name: string, config: Record<string, unknown>) => mcpServers.push({ name, config }),
    sendMessage: (message: Record<string, unknown>, options?: Record<string, unknown>) =>
      sentMessages.push({ message, options }),
  } as unknown as ExtensionAPI;

  const deps = createDefaultOutputtyDeps(pi, { ...depsOverrides, bus });
  attachOutputtyStatus(pi, deps);

  const emitLifecycle = async (event: string, payload: unknown, ctx: ExtensionContext) => {
    let last: any;
    for (const fn of handlers.get(event) ?? []) {
      const res = await fn(payload, ctx);
      if (res !== undefined) last = res;
    }
    return last;
  };

  const makeCtx = (overrides: Record<string, unknown> = {}): ExtensionContext =>
    ({
      cwd: "/tmp/demo-repo",
      hasUI: true,
      model: { provider: "anthropic", id: "claude-sonnet" },
      modelRegistry: {
        getAvailable: () => [
          { provider: "anthropic", id: "claude-sonnet" },
          { provider: "openai", id: "gpt-5" },
        ],
      },
      sessionManager: {
        getBranch: () => [
          { type: "message", message: { role: "user", content: "Ship the refactor" } },
          { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Started layer 1." }] } },
        ],
      },
      ui: {
        theme: {
          fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
        },
        setStatus: (key: string, text: string | undefined) => statuses.push({ key, text }),
        notify: (message: string, level: string) => notifications.push({ message, level }),
        setEditorText: (text: string) => editorTexts.push(text),
      },
      ...overrides,
    }) as unknown as ExtensionContext;

  return {
    pi,
    deps,
    bus,
    handlers,
    commands,
    mcpServers,
    sentMessages,
    statuses,
    notifications,
    editorTexts,
    emitLifecycle,
    makeCtx,
  };
}

describe("piqado adapter: plain async RPC, health, daemon port, and real EventSource SSE", () => {
  test("executes v2Rpc, v2Health, and real EventSource /v2/events SSE against a local HTTP server", async () => {
    const srv = await startMockPiqadoServer({
      v2Todos: [{ id: "td-1", status: "pending" }],
    });
    const receivedV2: PiqadoEvent[] = [];
    let closeV2: (() => void) | undefined;

    try {
      const conn = createPiqadoConnection({
        baseUrl: `${srv.baseUrl}/`,
        workspace: "/tmp/demo-workspace",
        token: "secret-tok",
      });

      assert.deepEqual(await conn.v2Health(), { ok: true, version: "v2", latest_seq: 42 });

      // v2Rpc returns body.data directly and throws on non-ok.
      const todos = await conn.v2Rpc<Array<{ id: string }>>("todo.list", { project_id: "demo", filter: "all" });
      assert.deepEqual(todos, [{ id: "td-1", status: "pending" }]);
      assert.equal(srv.state.v2RpcLog[0].headers.authorization, "Bearer secret-tok");
      assert.equal(srv.state.v2RpcLog[0].headers["x-piqado-workspace"], "/tmp/demo-workspace");
      await assert.rejects(() => conn.v2Rpc("task.create_conflict"), /task already exists/);

      // Real EventSource SSE subscription over live /v2/events stream.
      closeV2 = conn.subscribeV2({ project: "demo", session: "s1", task: "t1" }, (ev) => receivedV2.push(ev));

      await srv.waitV2Connected();
      assert.ok(srv.state.sseRequests.some((r) => r.url === "/v2/events?project=demo&session=s1&task=t1"));

      srv.emitV2("todo.upserted", { todo_id: "td-2", status: "in_progress" }, "v2-1");
      srv.emitV2("plan.sent", { questions: [{ code: "Q1", answer: "JSON" }] }, "v2-2");

      await waitFor(() => receivedV2.length === 2);
      assert.deepEqual(receivedV2[0], {
        type: "todo.upserted",
        id: "v2-1",
        data: { todo_id: "td-2", status: "in_progress" },
      });
      assert.equal(receivedV2[1].type, "plan.sent");

      // Unhealthy responses return null.
      srv.state.v2Healthy = false;
      assert.equal(await conn.v2Health(), null);
    } finally {
      closeV2?.();
      await srv.close();
    }
  });

  test("createPiqadoPort connects, spawns daemon when unhealthy, surfaces missing binary, and reads tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "piqado-port-"));
    const srv = await startMockPiqadoServer({ healthy: false, v2Healthy: false });
    try {
      writeFileSync(join(dir, "token"), "  disk-token  \n", "utf8");
      assert.equal(readBearerToken(dir, {}), "disk-token");
      assert.equal(readBearerToken(dir, { PIQADO_TOKEN: "env-token" }), "env-token");
      assert.equal(resolveBaseUrl({ PIQADO_URL: "http://127.0.0.1:9999///" }), "http://127.0.0.1:9999");
      assert.equal(defaultDataDir("darwin", {}, "/Users/dev"), "/Users/dev/Library/Application Support/piqado");
      assert.equal(defaultDataDir("linux", { XDG_DATA_HOME: "/xdg" }, "/home/dev"), "/xdg/piqado");
      assert.equal(canonicalWorkspace(dir).length > 0, true);

      // Spawns daemon and waits until /v2/health turns healthy.
      let spawnedPort: string | undefined;
      const port = createPiqadoPort({
        baseUrl: srv.baseUrl,
        dataDir: dir,
        env: {},
        timeoutMs: 1000,
        pollIntervalMs: 20,
        spawnDaemon: async (p) => {
          spawnedPort = p;
          srv.state.v2Healthy = true;
          return { ok: true };
        },
      });
      const connected = await port.connect(dir);
      assert.equal(connected.ok, true);
      if (connected.ok) {
        assert.equal(connected.connection.token, "disk-token");
        assert.equal(spawnedPort, new URL(srv.baseUrl).port);
      }

      // Missing binary propagates install instructions.
      srv.state.v2Healthy = false;
      const missingPort = createPiqadoPort({
        baseUrl: srv.baseUrl,
        dataDir: dir,
        env: {},
        spawnDaemon: async () => ({ ok: false, missing: INSTALL_INSTRUCTIONS }),
      });
      const missingRes = await missingPort.connect(dir);
      assert.deepEqual(missingRes, { ok: false, missing: INSTALL_INSTRUCTIONS });
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("outputty status reducers, footer formatting, inline parsing, and context extraction", () => {
  test("reduceOutputtyState and formatFooterStatus handle connecting, offline, connected, and reset", () => {
    const theme = { fg: (color: "warning" | "dim", text: string) => `[${color}:${text}]` };

    assert.equal(formatFooterStatus(INITIAL_OUTPUTTY_STATE, theme), undefined);

    const withSteer = reduceOutputtyState(INITIAL_OUTPUTTY_STATE, { type: "steering", count: 2 });
    assert.equal(formatFooterStatus(withSteer, theme), "[dim:S: 2]");

    const offline = reduceOutputtyState(withSteer, { type: "daemon", status: { missing: "install" } });
    assert.equal(formatFooterStatus(offline, theme), "[warning:piqado: offline · S: 2]");

    let st = reduceOutputtyState(withSteer, { type: "daemon", status: "connected" });
    assert.equal(formatFooterStatus(st, theme), "[dim:S: 2]");

    st = reduceOutputtyState(st, {
      type: "board",
      counts: { open: 2, blocking: 1 },
      questions: [{ code: "Q1", question: "Choice?", status: "open" }],
    });
    st = reduceOutputtyState(st, { type: "todos", summary: { total: 4, open: 1 } });
    assert.equal(formatFooterStatus(st, theme), "[warning:Q: 2 · T: 3/4 · S: 2]");

    // Updating board with open=0 clears cached questions; reset preserves steeringCount.
    const cleared = reduceOutputtyState(st, { type: "board", counts: { open: 0, blocking: 0 } });
    assert.deepEqual(cleared.questions, []);
    assert.equal(formatFooterStatus(cleared, theme), "[dim:T: 3/4 · S: 2]");

    const reset = reduceOutputtyState(st, { type: "reset" });
    assert.equal(reset.daemon, "connecting");
    assert.equal(reset.steeringCount, 2);
    assert.equal(reset.counts.open, 0);

    const emptyConnected = reduceOutputtyState(INITIAL_OUTPUTTY_STATE, { type: "daemon", status: "connected" });
    assert.equal(formatFooterStatus(emptyConnected), "Q: 0");
  });

  test("readAddressed, readOptionAnswer, formatOpenQuestionsSystemPrompt, and extractSessionContext", () => {
    assert.deepEqual(readAddressed("@q1a = JSON lines"), { code: "Q1a", rest: "= JSON lines" });
    assert.deepEqual(readAddressed("  @Q3 B keep it fast "), { code: "Q3", rest: "B keep it fast" });
    assert.equal(readAddressed("normal user message"), undefined);

    assert.deepEqual(readOptionAnswer(3, "a"), { option: 0, notes: "" });
    assert.deepEqual(readOptionAnswer(3, "C with caveats"), { option: 2, notes: "with caveats" });
    assert.equal(readOptionAnswer(2, "C out of range"), undefined);
    assert.equal(readOptionAnswer(0, "A"), undefined);
    assert.equal(readOptionAnswer(4, "follow-up question"), undefined);

    assert.match(formatOpenQuestionsSystemPrompt(2, "Q1, Q2"), /2 open question\(s\) \(Q1, Q2\)/);

    const ctxPayload = extractSessionContext({
      entries: [
        { type: "message", message: { role: "user", content: "First prompt" } },
        { type: "message", message: { role: "assistant", content: "Reply 1" } },
        { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Reply 2" }] } },
        { type: "message", message: { role: "assistant", content: "Reply 3" } },
        { type: "message", message: { role: "assistant", content: "Reply 4" } },
      ],
      model: { provider: "anthropic", id: "claude-sonnet" },
      availableModels: [{ provider: "anthropic", id: "claude-sonnet" }],
    });
    assert.equal(ctxPayload.firstUserMessage, "First prompt");
    assert.deepEqual(ctxPayload.recentReplies, ["Reply 2", "Reply 3", "Reply 4"]);
    assert.equal(ctxPayload.activeModel, "anthropic/claude-sonnet");
    assert.deepEqual(ctxPayload.availableModels, ["anthropic/claude-sonnet"]);
    assert.match(ctxPayload.text, /user: First prompt/);
    assert.match(ctxPayload.text, /assistant: Reply 4/);
  });
});

describe("attachOutputtyStatus end-to-end DI behavior", () => {
  test("registers direct MCP (timeout 86400), updates 1-line footer, handles @Q1 input, answers context_request, steers on question_final/todo.upserted, and runs /piqado", async () => {
    const srv = await startMockPiqadoServer({
      boardStatus: { open: 2, blocking: 1 },
      boardSummary: "Design choices",
      boardQuestions: [
        { code: "Q1", question: "Output format?", status: "open", blocking: true, options: ["JSON", "YAML"] },
        { code: "Q2", question: "Caching?", status: "open", blocking: false, options: ["Memory", "Disk"] },
      ],
      v2Todos: [
        { id: "t1", status: "completed" },
        { id: "t2", status: "in_progress" },
        { id: "t3", status: "pending" },
      ],
    });

    const h = createStatusHarness({
      piqado: createPiqadoPort({
        baseUrl: srv.baseUrl,
        readToken: () => "tok-live",
      }),
    });
    const ctx = h.makeCtx();

    try {
      await h.emitLifecycle("session_start", {}, ctx);
      await srv.waitV2Connected();

      // Registers direct piqado MCP server with timeout 86400.
      assert.equal(h.mcpServers.length, 1);
      assert.equal(h.mcpServers[0].name, "piqado");
      assert.equal(h.mcpServers[0].config.url, `${srv.baseUrl}/mcp`);
      assert.equal(h.mcpServers[0].config.exposure, "direct");
      assert.equal(h.mcpServers[0].config.protocol, "2026-07-28");
      assert.equal(h.mcpServers[0].config.timeout, 86400);
      assert.deepEqual(h.mcpServers[0].config.headers, {
        "X-Piqado-Workspace": "/tmp/demo-repo",
        Authorization: "Bearer tok-live",
      });

      // Footer reflects Q + T, then updates reactively when steering changes.
      assert.equal(h.statuses.at(-1)?.key, "outputty");
      assert.equal(h.statuses.at(-1)?.text, "<warning>Q: 2 · T: 1/3</warning>");

      h.bus.emit(OUTPUTTY_EVENTS.STEERING_CHANGED, { activeCount: 3 });
      assert.equal(h.statuses.at(-1)?.text, "<warning>Q: 2 · T: 1/3 · S: 3</warning>");

      // before_agent_start injects Piqado MCP/codemode guidance and open question codes.
      const before = await h.emitLifecycle("before_agent_start", { systemPrompt: "Base." }, ctx);
      assert.match(before.systemPrompt, /## Piqado MCP & Codemode/);
      assert.match(before.systemPrompt, /## Open Board Questions/);
      assert.match(before.systemPrompt, /Q1, Q2/);

      // SSE plan.sent steers the session with consolidated answers.
      srv.emitV2("plan.sent", { questions: [{ code: "Q1", question: "Output format?", answer: "JSON" }] });
      await waitFor(() => h.sentMessages.some((m) => m.message.customType === "question-final"));
      const steerMsg = h.sentMessages.find((m) => m.message.customType === "question-final")!;
      assert.deepEqual(steerMsg.options, { deliverAs: "steer", triggerTurn: true });
      assert.match(String(steerMsg.message.content), /Q1.*JSON/);

      // SSE todo.upserted with steered_by_user updates footer count and steers.
      srv.state.v2Todos.push({ id: "t4", status: "completed" });
      srv.emitV2("todo.upserted", {
        todo_id: "t4",
        title: "Add tests",
        status: "completed",
        steered_by_user: true,
        plan: "Cover SSE",
      });
      await waitFor(() => h.sentMessages.some((m) => m.message.customType === "todo-steered"));
      assert.equal(h.statuses.at(-1)?.text, "<warning>Q: 2 · T: 2/4 · S: 3</warning>");

      // Input handling: non-addressed continues, @Q1 = ..., @Q2 A, and empty @Q1 = error.
      assert.deepEqual(await h.emitLifecycle("input", { text: "hello world" }, ctx), { action: "continue" });

      assert.deepEqual(await h.emitLifecycle("input", { text: "@Q1 = JSON lines" }, ctx), { action: "handled" });
      const ans1 = srv.state.v2RpcLog.filter((c) => c.method === "question.answer").at(-1)!;
      assert.equal(ans1.params.code, "Q1");
      assert.equal(ans1.params.answer, "JSON lines");

      assert.deepEqual(await h.emitLifecycle("input", { text: "@Q2 A prefer fast" }, ctx), { action: "handled" });
      const ans2 = srv.state.v2RpcLog.filter((c) => c.method === "question.answer").at(-1)!;
      assert.equal(ans2.params.code, "Q2");
      assert.equal(ans2.params.answer, "A");
      assert.equal(ans2.params.notes, "prefer fast");
      // Answering the last open question sends task.send_plan and clears Q count in footer.
      assert.ok(srv.state.v2RpcLog.some((c) => c.method === "task.send_plan"));
      assert.equal(h.statuses.at(-1)?.text, "<dim>T: 2/4 · S: 3</dim>");

      // Empty answer after `=` notifies error and restores editor text.
      assert.deepEqual(await h.emitLifecycle("input", { text: "@Q1 =   " }, ctx), { action: "handled" });
      assert.equal(h.notifications.at(-1)?.level, "error");
      assert.equal(h.editorTexts.at(-1), "@Q1 =   ");

      // /piqado command completions and subcommands: status, open, context, archive.
      const cmd = h.commands.get("piqado");
      assert.ok(cmd);
      assert.deepEqual(
        cmd.getArgumentCompletions("").map((c: { value: string }) => c.value),
        ["status", "open", "task", "todo", "archive", "context"],
      );
      await cmd.handler("status", ctx);
      assert.match(h.notifications.at(-1)?.message ?? "", /piqado daemon running.*2\/4 open todos/);

      await cmd.handler("open Q1", ctx);
      const focusCall = srv.state.v2RpcLog.find((c) => c.method === "workspace.focus")!;
      assert.equal(focusCall.params.code, "Q1");

      await cmd.handler("context", ctx);
      const ctxMsg = h.sentMessages.find((m) => m.message.customType === "piqado-context")!;
      assert.deepEqual(ctxMsg.options, { triggerTurn: false });
      assert.match(String(ctxMsg.message.content), /Design choices/);
      assert.match(String(ctxMsg.message.content), /\[answered\] Q1: Output format\? -> JSON lines/);

      await cmd.handler("archive", ctx);
      assert.ok(srv.state.v2RpcLog.some((c) => c.method === "task.update_status" && c.params.status === "archived"));
      assert.match(h.notifications.at(-1)?.message ?? "", /Archived current piqado task/);
    } finally {
      await h.emitLifecycle("session_shutdown", {}, ctx);
      assert.ok(srv.state.v2RpcLog.some((c) => c.method === "session.detach"));
      assert.equal(h.statuses.at(-1)?.text, undefined);
      await srv.close();
    }
  });

  test("skips UI, MCP, and /piqado registration for subagent children", async () => {
    let connectCalls = 0;
    const piqadoPort = {
      connect: async () => {
        connectCalls++;
        return { ok: false as const, error: "should not connect" };
      },
    };

    for (const envVar of ["PI_SUBAGENT_CHILD", "PIQADO_CHILD_AGENT"] as const) {
      const h = createStatusHarness({ env: { [envVar]: "1" }, piqado: piqadoPort });
      assert.equal(h.commands.has("piqado"), false);
      const ctx = h.makeCtx();
      await h.emitLifecycle("session_start", {}, ctx);
      assert.equal(connectCalls, 0);
      assert.equal(h.mcpServers.length, 0);
      assert.equal(h.statuses.length, 0);
      assert.deepEqual(await h.emitLifecycle("input", { text: "@Q1 = yes" }, ctx), { action: "continue" });
      assert.equal(await h.emitLifecycle("before_agent_start", { systemPrompt: "Sub." }, ctx), undefined);
    }

    // Headless child with parentSession is also treated as a subagent at runtime.
    const h = createStatusHarness({ env: {}, piqado: piqadoPort });
    const headlessChildCtx = h.makeCtx({
      hasUI: false,
      sessionManager: { getHeader: () => ({ parentSession: "/tmp/parent.jsonl" }) },
    });
    await h.emitLifecycle("session_start", {}, headlessChildCtx);
    assert.equal(connectCalls, 0);
    assert.equal(h.mcpServers.length, 0);
  });

  test("renders clickable 3-tab Outputty widget with orange unread dots, tab collapse, and checkbox option answers", async () => {
    const srv = await startMockPiqadoServer({
      boardStatus: { open: 2, blocking: 1 },
      boardQuestions: [
        { code: "Q1", question: "Output format?", status: "open", blocking: true, options: ["JSON", "YAML"] },
        { code: "Q2", question: "Caching?", status: "open", blocking: false, options: ["Memory", "Disk"] },
      ],
      v2Todos: [
        { id: "t1", status: "completed" },
        { id: "t2", status: "in_progress" },
        { id: "t3", status: "pending" },
      ],
    });
    let mounted: { render(w: number): string[]; handleMouse?(ev: any): any } | undefined;
    let renders = 0;
    const h = createStatusHarness({
      piqado: createPiqadoPort({ baseUrl: srv.baseUrl, readToken: () => "tok-live" }),
    });
    const ctx = h.makeCtx({
      ui: {
        theme: { fg: (c: string, t: string) => `<${c}>${t}</${c}>`, bold: (t: string) => `<b>${t}</b>` },
        setStatus: (key: string, text: string | undefined) => h.statuses.push({ key, text }),
        setWidget: (key: string, factory: any) => {
          if (key === "outputty" && typeof factory === "function") {
            mounted = factory({ requestRender: () => void renders++ }, ctx.ui.theme);
          }
        },
        notify: (message: string, level: string) => h.notifications.push({ message, level }),
        setEditorText: (text: string) => h.editorTexts.push(text),
      },
    });
    try {
      await h.emitLifecycle("session_start", {}, ctx);
      assert.ok(mounted, "outputty widget must mount aboveEditor");

      // Open questions auto-surface the Questions tab, with each option on its own clickable [ ] line, and Todos flagged orange.
      const qLines = mounted.render(120);
      assert.match(qLines[0], /▾ Questions \(2, 1 blocking\)/);
      assert.match(qLines[0], /<warning>● Todos \(1\/3\)<\/warning>/);
      assert.ok(
        qLines.some((l) => l.includes("[ ] A. JSON")),
        "option A must have clickable checkbox",
      );
      assert.ok(
        qLines.some((l) => l.includes("[ ] B. YAML")),
        "option B must have clickable checkbox",
      );

      // Clicking option A checkbox submits question.answer to Piqado v2 immediately.
      const optRow = qLines.findIndex((l) => l.includes("[ ] A. JSON"));
      assert.ok(optRow > 0);
      assert.deepEqual(mounted.handleMouse?.({ type: "click", button: "left", x: 6, y: optRow }), { handled: true });
      await waitFor(() => srv.state.v2RpcLog.some((c) => c.method === "question.answer" && c.params.code === "Q1"));
      // Clicking Todos tab switches panel and clears its orange dot; clicking Todos again collapses to 1 header line.
      const plainHeader = qLines[0].replace(/<\/?[a-z]+>/g, "");
      const todosX = plainHeader.indexOf("Todos") + 1;
      mounted.handleMouse?.({ type: "click", button: "left", x: todosX, y: 0 });
      const tLines = mounted.render(120);
      assert.ok(tLines.length > 2 && tLines[1].includes("[▾ steps]") && tLines[1].includes("[▾ done]"));
      const todosX2 = tLines[0].replace(/<\/?[a-z]+>/g, "").indexOf("Todos") + 1;
      mounted.handleMouse?.({ type: "click", button: "left", x: todosX2, y: 0 });
      assert.ok(renders > 0);
    } finally {
      await h.emitLifecycle("session_shutdown", {}, ctx);
      await srv.close();
    }
  });

  test("isolates each git worktree into its own Piqado project_id, session.attach, and MCP workspace header", async () => {
    const base = mkdtempSync(join(tmpdir(), "piqado-wt-"));
    const mainRepo = join(base, "my-app");
    const wtDir = join(mainRepo, ".worktrees", "ticket-42");
    execFileSync("git", ["init", "-q", mainRepo]);
    execFileSync("git", ["-C", mainRepo, "config", "user.email", "test@example.com"]);
    execFileSync("git", ["-C", mainRepo, "config", "user.name", "Test"]);
    writeFileSync(join(mainRepo, "README.md"), "hello\n");
    execFileSync("git", ["-C", mainRepo, "add", "README.md"]);
    execFileSync("git", ["-C", mainRepo, "commit", "-qm", "init"]);
    execFileSync("git", ["-C", mainRepo, "worktree", "add", "-q", "-b", "ticket-42", wtDir]);

    const expectedWt = realpathSync(wtDir);
    const srv = await startMockPiqadoServer({
      v2Todos: [{ id: "t1", status: "in_progress" }],
    });
    const h = createStatusHarness({
      piqado: createPiqadoPort({ baseUrl: srv.baseUrl, readToken: () => "tok-wt" }),
    });
    const ctx = h.makeCtx({ cwd: wtDir });
    try {
      await h.emitLifecycle("session_start", {}, ctx);
      await srv.waitV2Connected();

      const expectedPid = basename(expectedWt);
      assert.equal(expectedPid, "ticket-42");
      assert.equal(
        h.mcpServers[0]?.config.headers &&
          (h.mcpServers[0].config.headers as Record<string, string>)["X-Piqado-Workspace"],
        expectedWt,
      );
      const upsert = srv.state.v2RpcLog.find((c) => c.method === "project.upsert");
      assert.deepEqual(upsert?.params, { id: expectedPid, name: expectedPid, repo_root: expectedWt });
      const attach = srv.state.v2RpcLog.find((c) => c.method === "session.attach");
      assert.equal(attach?.params.project_id, expectedPid);
      assert.ok(srv.state.sseRequests.some((r) => r.url === `/v2/events?project=${expectedPid}`));
    } finally {
      await h.emitLifecycle("session_shutdown", {}, ctx);
      await srv.close();
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("coerces mcp__piqado__ask blocking=true or omitted to blocking=false on tool_call so chat is never blocked", async () => {
    const a1: Record<string, unknown> = { question: "Pick one", blocking: true };
    assert.equal(forceNonBlockingAsk("mcp__piqado__ask", a1), true);
    assert.equal(a1.blocking, false);

    const aOmit: Record<string, unknown> = { question: "Pick omitted" };
    assert.equal(forceNonBlockingAsk("mcp__piqado__ask", aOmit), true);
    assert.equal(aOmit.blocking, false);

    const a2: Record<string, unknown> = { question: "Pick two", blocking: false };
    assert.equal(forceNonBlockingAsk("mcp__piqado__ask", a2), false);
    assert.equal(a2.blocking, false);

    const other: Record<string, unknown> = { blocking: true };
    assert.equal(forceNonBlockingAsk("mcp__piqado__todo_manage", other), false);
    assert.equal(other.blocking, true);

    const h = createStatusHarness();
    const ctx = h.makeCtx({ cwd: tmpdir() });
    const input: Record<string, unknown> = { question: "Help me decide", blocking: true };
    await h.emitLifecycle("tool_call", { toolName: "mcp__piqado__ask", input }, ctx);
    assert.equal(input.blocking, false);
  });
});
