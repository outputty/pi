import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { PiqadoClient, parseSseChunk } from "../extensions/outputty/bridge.ts";
import outputtyExtension, { normalizeTodoId, normalizeTodoStatus } from "../extensions/outputty/index.ts";
import {
  footerStatus,
  layoutQuestionsPanel,
  outputtyTabBadges,
  renderOutputtyHeader,
  renderTodoTreeLines,
  todoFilterBadges,
} from "../extensions/outputty/panel.ts";

const plainStyle = {
  fg: (_color, text) => text,
  bold: (text) => text,
};

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function sseResponse(payload, headers = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream", ...headers },
  });
}

describe("piqado bridge v2 RPC, MCP 2.0 skills, and scoped SSE", () => {
  test("dispatches v2 session, task, todo, and sync RPCs with Bearer auth", async () => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      const parsed = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: String(url), method: init.method, headers: init.headers, body: parsed });

      if (String(url).endsWith("/v2/health")) {
        return jsonResponse({ ok: true, version: "v2", latest_seq: 12 });
      }
      if (String(url).endsWith("/v2/rpc")) {
        switch (parsed.method) {
          case "project.upsert":
            return jsonResponse({ ok: true, data: { id: parsed.params.id, name: parsed.params.name } });
          case "session.attach":
          case "session.heartbeat":
          case "session.set_active_task":
            return jsonResponse({
              ok: true,
              data: {
                id: parsed.params.session_id,
                project_id: "demo",
                status: "live",
                active_task_id: parsed.params.task_id ?? null,
              },
            });
          case "session.detach":
            return jsonResponse({ ok: true, data: { id: parsed.params.session_id, status: "disconnected" } });
          case "task.create":
            return jsonResponse(
              {
                ok: false,
                error: "Conflict",
                message: "task 't1' already exists",
              },
              409,
            );
          case "task.list":
            return jsonResponse({
              ok: true,
              data: [{ id: "t1", project_id: "demo", title: "Task One", status: "in_progress" }],
            });
          case "task.update_status":
            return jsonResponse({
              ok: true,
              data: { id: parsed.params.task_id, project_id: "demo", title: "Task One", status: parsed.params.status },
            });
          case "todo.create":
            return jsonResponse({
              ok: true,
              data: {
                id: "td-1",
                project_id: "demo",
                task_id: parsed.params.task_id,
                kind: "step",
                subject: parsed.params.subject,
                status: "pending",
              },
            });
          case "todo.list":
            return jsonResponse({
              ok: true,
              data: [
                { id: "td-1", project_id: "demo", task_id: "t1", kind: "step", subject: "Ship v2", status: "pending" },
              ],
            });
          case "todo.update":
            return jsonResponse({
              ok: true,
              data: {
                id: parsed.params.todo_id,
                project_id: "demo",
                task_id: "t1",
                kind: "step",
                subject: "Ship v2",
                status: parsed.params.status,
              },
            });
          case "todo.delete":
            return jsonResponse({ ok: true, data: { deleted: true, todo_id: parsed.params.todo_id } });
          case "sync.providers":
            return jsonResponse({ ok: true, data: { providers: ["github", "linear"] } });
          case "sync.run":
            return jsonResponse({
              ok: true,
              data: {
                provider: parsed.params.provider,
                project_id: parsed.params.project_id,
                pulled: 2,
                pushed: 1,
                conflicts: 0,
              },
            });
        }
      }
      return jsonResponse({ ok: false, error: "NotFound" }, 404);
    };

    const client = new PiqadoClient({
      baseUrl: "http://127.0.0.1:4191",
      workspace: "/tmp/demo",
      token: "secret-tok",
      fetchImpl,
    });

    const health = await client.v2Health();
    assert.deepEqual(health, { ok: true, version: "v2", latest_seq: 12 });

    await client.attachSession("demo", "s1", "pi (demo)", "/tmp/demo");
    const hb = await client.heartbeatSession("s1");
    assert.equal(hb.status, "live");

    // activateTask tolerates "already exists" on task.create and sets active task
    const activated = await client.activateTask("demo", "s1", "t1", "Task One");
    assert.equal(activated.active_task_id, "t1");

    const tasks = await client.listTasks("demo");
    assert.equal(tasks.length, 1);

    const updatedTask = await client.updateTaskStatus("s1", "t1", "done");
    assert.equal(updatedTask.status, "done");

    const createdTodo = await client.createTodo({ task_id: "t1", subject: "Ship v2" });
    assert.equal(createdTodo.id, "td-1");

    const todos = await client.listTodos({ taskId: "t1", filter: "active" });
    assert.equal(todos.length, 1);

    const doneTodo = await client.updateTodo("td-1", { status: "completed" });
    assert.equal(doneTodo.status, "completed");

    const deleted = await client.deleteTodo("td-1");
    assert.equal(deleted.deleted, true);

    const providers = await client.listSyncProviders();
    assert.deepEqual(providers, ["github", "linear"]);

    const report = await client.runSync("demo", "github", "t1");
    assert.equal(report.pulled, 2);
    assert.equal(report.pushed, 1);

    await client.detachSession("s1");
    assert.equal(calls[1].headers.Authorization, "Bearer secret-tok");
  });

  test("lists and fetches MCP 2.0 SEP-2640 skills over Streamable HTTP SSE", async () => {
    const fetchImpl = async (_url, init = {}) => {
      const body = JSON.parse(String(init.body));
      if (body.method === "initialize") {
        return jsonResponse({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2026-07-28" } }, 200, {
          "mcp-session-id": "mcp-sess-1",
        });
      }
      if (body.method === "notifications/initialized") {
        assert.equal(init.headers["Mcp-Session-Id"], "mcp-sess-1");
        return new Response(null, { status: 202 });
      }
      if (body.method === "skills/list") {
        assert.equal(init.headers["Mcp-Session-Id"], "mcp-sess-1");
        return sseResponse(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            result: {
              skills: [
                {
                  uri: "skill://questions/SKILL.md",
                  frontmatter: { name: "questions", description: "Ask structured questions" },
                  resources: [{ uri: "skill://questions/SKILL.md", digest: "sha256:q1", size: 100 }],
                },
                {
                  uri: "skill://tasks/SKILL.md",
                  frontmatter: { name: "tasks", description: "Manage tasks and todos" },
                  resources: [{ uri: "skill://tasks/SKILL.md", digest: "sha256:t1", size: 200 }],
                },
              ],
            },
          })}\n\n`,
        );
      }
      if (body.method === "skills/get") {
        assert.equal(body.params.uri, "skill://tasks/SKILL.md");
        return jsonResponse({
          jsonrpc: "2.0",
          id: 2,
          result: {
            skill: {
              uri: body.params.uri,
              frontmatter: { name: "tasks", description: "Manage tasks and todos" },
              resources: [{ uri: body.params.uri, digest: "sha256:abc123", size: 200 }],
            },
          },
        });
      }
      return jsonResponse({}, 404);
    };

    const client = new PiqadoClient({
      baseUrl: "http://127.0.0.1:4191",
      workspace: "/tmp/demo",
      fetchImpl,
    });

    const skills = await client.listMcpSkills();
    assert.deepEqual(
      skills.map((s) => s.name),
      ["questions", "tasks"],
    );

    const detail = await client.getMcpSkill("tasks");
    assert.equal(detail?.name, "tasks");
    assert.equal(detail?.digest, "sha256:abc123");
  });

  test("parseSseChunk preserves SSE id and connectV2Events handles resync_required", async () => {
    const parsed = [];
    parseSseChunk('id: 42\nevent: todo.upserted\ndata: {"seq":42,"event":{"todo_id":"td-1"}}\n\n', (ev) =>
      parsed.push(ev),
    );
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, "42");
    assert.equal(parsed[0].type, "todo.upserted");

    const received = [];
    let resynced = false;
    let seenLastEventId;
    let close;
    const fetchImpl = async (_url, init = {}) => {
      seenLastEventId = init.headers?.["Last-Event-ID"];
      return sseResponse(
        'event: resync_required\ndata: {"reason":"cursor_expired"}\n\n' +
          'id: 50\nevent: session.state\ndata: {"seq":50,"event":{"status":"readonly"}}\n\n',
      );
    };

    const client = new PiqadoClient({
      baseUrl: "http://127.0.0.1:4191",
      workspace: "/tmp/demo",
      fetchImpl,
      reconnectDelayMs: 5000,
    });

    await new Promise((resolve) => {
      close = client.connectV2Events(
        { project: "demo", session: "s1" },
        (ev) => {
          received.push(ev);
          close?.();
          resolve();
        },
        undefined,
        {
          lastEventId: "10",
          onResyncRequired: () => {
            resynced = true;
          },
        },
      );
    });

    assert.equal(seenLastEventId, "10");
    assert.equal(resynced, true);
    assert.equal(received[0].id, "50");
    assert.equal(received[0].type, "session.state");
  });
});

describe("outputty unified panel status, tabs, and trees", () => {
  test("renders 3-tab header with orange ● attention circle and no duplicate footer status when connected", () => {
    const taggedStyle = {
      fg: (color, text) => `<${color}>${text}</${color}>`,
      bold: (text) => `<b>${text}</b>`,
    };
    const header = renderOutputtyHeader(
      {
        activePanel: null,
        counts: { open: 3, blocking: 1 },
        questionsAttention: true,
        todos: [{ id: "1", project_id: "p", task_id: "t", kind: "plan", subject: "Plan", status: "completed" }],
        todosAttention: true,
        rules: [{ text: "Keep concise", enabled: true }],
        daemon: "connected",
        v2: { sessionStatus: "readonly" },
      },
      taggedStyle,
    );
    assert.match(header, /<warning>● Questions \(3, 1 blocking\)<\/warning>/);
    assert.match(header, /<warning>● Todos \(1\/1\)<\/warning>/);
    assert.match(header, /<dim>○ Steering \(1 · \d+ tok\)<\/dim>|<muted>○ Steering \(1 · \d+ tok\)<\/muted>/);
    assert.match(header, /<warning>READ-ONLY<\/warning>/);

    assert.equal(footerStatus({ open: 13, blocking: 2 }, "connected", plainStyle), undefined);
    assert.match(footerStatus({ open: 0, blocking: 0 }, { error: "down" }, plainStyle) ?? "", /piqado: offline/);

    const badges = outputtyTabBadges({
      activePanel: "questions",
      counts: { open: 2, blocking: 0 },
      todos: [{ id: "1", project_id: "p", task_id: "t", kind: "step", subject: "S1", status: "pending" }],
      rules: [],
    });
    const plainBar = `${badges.questionsText} · ${badges.todosText} · ${badges.steeringText}`;
    assert.equal(plainBar.slice(...badges.questionsRange), "▾ Questions (2)");
    assert.equal(plainBar.slice(...badges.todosRange), "○ Todos (0/1)");
    assert.equal(plainBar.slice(...badges.steeringRange), "○ Steering (0)");

    const todos = [
      {
        id: "1",
        project_id: "p",
        task_id: "t",
        kind: "ticket",
        subject: "Migrate todos",
        status: "in_progress",
        active_form: "Migrating",
        steered_by_user: true,
      },
      {
        id: "2",
        project_id: "p",
        task_id: "t",
        parent_id: "1",
        kind: "step",
        subject: "Add parity columns",
        status: "completed",
      },
    ];
    const expanded = renderTodoTreeLines(todos, plainStyle, { collapseSteps: false });
    assert.match(expanded[0], /\[▾ steps\] \[▾ done\]/);
    assert.match(expanded[1], /^  ▸ Migrate todos \[ticket\] \(1\/1\) \(Migrating\) ✎$/);
    assert.match(expanded[2], /^  └─ ✓ Add parity columns \[step\]$/);

    const collapsed = renderTodoTreeLines(todos, plainStyle, { collapseSteps: true });
    assert.match(collapsed[0], /\[▸ 1 steps\]/);
    assert.match(collapsed[1], /Migrate todos \[ticket\] \(1\/1 steps ▸\)/);
    assert.equal(collapsed.length, 2);

    const qPanel = layoutQuestionsPanel(
      [
        {
          code: "Q1",
          question: "Keep fluent API?",
          blocking: true,
          status: "open",
          options: [{ label: "Single builder" }, { label: "Drop fluent" }],
        },
        { code: "Q2", question: "Done", blocking: false, status: "final" },
      ],
      { open: 1, blocking: 1 },
      plainStyle,
    );
    assert.match(qPanel.lines[0], /● Q1 \[blocking\] Keep fluent API\?/);
    assert.match(qPanel.lines[1], /A\. Single builder {2}B\. Drop fluent/);
    assert.equal(
      qPanel.lines.some((l) => l.includes("Q2")),
      false,
    );
  });

  test("hides finished todos and scrolls with scrollOffset", () => {
    const todos = Array.from({ length: 15 }, (_, i) => ({
      id: String(i + 1),
      parent_id: null,
      kind: "step",
      subject: `Task ${i + 1}`,
      status: i < 2 ? "completed" : "pending",
    }));

    const hidden = renderTodoTreeLines(todos, plainStyle, { hideFinished: true, maxRows: 5, scrollOffset: 2 });
    assert.match(hidden[0], /\[▸ 2 done\]/);
    assert.match(hidden[1], /▲ 2 above/);
    assert.match(hidden[2], /^  ○ Task 5 \[step\]$/);
    assert.match(hidden[hidden.length - 1], /▼ 6 more/);
    assert.equal(
      hidden.some((l) => l.includes("Task 1")),
      false,
    );
    assert.equal(
      hidden.some((l) => l.includes("Task 2")),
      false,
    );
  });

  test("todoFilterBadges computes exact clickable ranges for steps and done toggles", () => {
    const todos = [
      { id: "1", parent_id: null, kind: "ticket", subject: "Root", status: "in_progress" },
      { id: "2", parent_id: "1", kind: "step", subject: "Done step", status: "completed" },
      { id: "3", parent_id: "1", kind: "step", subject: "Open step", status: "pending" },
    ];
    const badges = todoFilterBadges(todos, { collapseSteps: false, hideFinished: false });
    const toolbar = `  ${badges.stepsText} ${badges.doneText}`;
    assert.equal(toolbar.slice(...badges.stepsRange), "[▾ steps]");
    assert.equal(toolbar.slice(...badges.doneRange), "[▾ done]");

    const collapsed = todoFilterBadges(todos, { collapseSteps: true, hideFinished: true });
    const collapsedToolbar = `  ${collapsed.stepsText} ${collapsed.doneText}`;
    assert.equal(collapsedToolbar.slice(...collapsed.stepsRange), "[▸ 1 steps]");
    assert.equal(collapsedToolbar.slice(...collapsed.doneRange), "[▸ 1 done]");
  });

  test("highlights active in green, unblocked in yellow, and blocked/done in gray", () => {
    const taggedStyle = {
      fg: (color, text) => `<${color}>${text}</${color}>`,
      bold: (text) => `<b>${text}</b>`,
    };
    const todos = [
      {
        id: "1",
        parent_id: null,
        kind: "ticket",
        subject: "Active item",
        status: "in_progress",
        active_form: "Working",
      },
      { id: "2", parent_id: null, kind: "ticket", subject: "Next item", status: "pending" },
      { id: "3", parent_id: null, kind: "ticket", subject: "Blocked item", status: "pending", blocked_by: ["1"] },
      { id: "4", parent_id: null, kind: "ticket", subject: "Done item", status: "completed" },
    ];
    const lines = renderTodoTreeLines(todos, taggedStyle, {});
    assert.match(
      lines[1],
      /<success>▸<\/success>.*<success><b>Active item<\/b><\/success>.* <success>\(Working\)<\/success>/,
    );
    assert.match(lines[2], /<warning>○<\/warning>.*<warning>Next item<\/warning>/);
    assert.match(lines[3], /<dim>⊘<\/dim>.*<dim>Blocked item<\/dim>.*<dim>⛓ Active item<\/dim>/);
    assert.match(lines[4], /<dim>✓<\/dim>.*<dim>Done item<\/dim>/);
  });

  test("omits raw piqado UUIDs, draws tree connectors, and formats PR/blocker/multiline cleanly", () => {
    const todos = [
      {
        id: "todo-6944bcc88bb24e088a0f20fcefe41932",
        parent_id: null,
        kind: "plan",
        subject: "Plan Track 1/5:\nCorrectness, Tests & CI audit tickets",
        status: "pending",
        pr_url: "https://github.com/outputty/pi/pull/124",
      },
      {
        id: "todo-ee5fa66f0dc94864933b6a30de96f074",
        parent_id: "todo-6944bcc88bb24e088a0f20fcefe41932",
        kind: "step",
        subject: "Load specs, audit report, and existing tickets",
        status: "completed",
      },
      {
        id: "todo-3b820b81b74d45888d21db28ffac742b",
        parent_id: "todo-6944bcc88bb24e088a0f20fcefe41932",
        kind: "step",
        subject: "Verify all Track 1/5 findings against code",
        status: "in_progress",
        active_form: "Checking\tfiles",
      },
      {
        id: "todo-32676171a7834401a870628204205c2a",
        parent_id: "todo-6944bcc88bb24e088a0f20fcefe41932",
        kind: "step",
        subject: "Settle open decisions and draft ticket breakdown",
        status: "pending",
        blocked_by: ["todo-3b820b81b74d45888d21db28ffac742b"],
      },
      {
        id: "todo-80a6a3be871f4a3abe22b0f57df85772",
        parent_id: "todo-6944bcc88bb24e088a0f20fcefe41932",
        kind: "step",
        subject: "File tickets and archive plan",
        status: "pending",
        blocked_reason: "awaiting review",
      },
    ];

    const lines = renderTodoTreeLines(todos, plainStyle, {});
    assert.equal(
      lines.some((l) => /todo-[0-9a-f]{8,}|#todo-/i.test(l)),
      false,
      "must not render raw UUID ids in the todo widget",
    );
    assert.equal(lines[1], "  ○ Plan Track 1/5: Correctness, Tests & CI audit tickets [plan] (1/4) PR #124");
    assert.equal(lines[2], "  ├─ ✓ Load specs, audit report, and existing tickets [step]");
    assert.equal(lines[3], "  ├─ ▸ Verify all Track 1/5 findings against code [step] (Checking files)");
    assert.equal(
      lines[4],
      "  ├─ ⊘ Settle open decisions and draft ticket breakdown [step] ⛓ Verify all Track 1/5 findin…",
    );
    assert.equal(lines[5], "  └─ ⊘ File tickets and archive plan [step] (blocked: awaiting review)");
  });
});

describe("piqado extension v2 commands", () => {
  test("handles /piqado status, task, todo, sync, and skills end-to-end", async () => {
    const handlers = new Map();
    const commands = new Map();
    const tools = new Map();
    const notifications = [];

    const registeredMcp = [];
    const pi = {
      on: (event, fn) => handlers.set(event, fn),
      registerCommand: (name, def) => commands.set(name, def),
      registerTool: (def) => tools.set(def.name, def),
      registerMcpServer: (name, config) => registeredMcp.push({ name, config }),
      sendMessage: () => {},
    };

    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith("/v2/health")) return jsonResponse({ ok: true, version: "v2", latest_seq: 7 });
      if (u.endsWith("/health")) return jsonResponse({ ok: true, workspaces: 1, open: 0 });
      if (u.includes("/events")) return sseResponse("");
      if (u.endsWith("/mcp")) {
        const body = JSON.parse(String(init.body));
        if (body.method === "initialize") return jsonResponse({ jsonrpc: "2.0", id: 1, result: {} });
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (body.method === "skills/list") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: 2,
            result: { skills: [{ name: "questions", description: "Ask questions" }] },
          });
        }
      }
      if (u.endsWith("/v2/rpc")) {
        const body = JSON.parse(String(init.body));
        switch (body.method) {
          case "project.upsert":
            return jsonResponse({ ok: true, data: { id: body.params.id, name: body.params.name } });
          case "session.attach":
          case "session.set_active_task":
            return jsonResponse({
              ok: true,
              data: {
                id: body.params.session_id,
                project_id: "demo",
                status: "live",
                active_task_id: body.params.task_id ?? null,
              },
            });
          case "session.snapshot":
            return jsonResponse({
              ok: true,
              data: {
                last_seq: 7,
                project: { id: "demo", name: "demo" },
                session: { id: body.params.session_id, project_id: "demo", status: "live", active_task_id: "t1" },
                active_task: { id: "t1", project_id: "demo", title: "Demo Task", status: "open" },
                tasks: [{ id: "t1", project_id: "demo", title: "Demo Task", status: "open" }],
              },
            });
          case "task.snapshot":
            return jsonResponse({
              ok: true,
              data: {
                last_seq: 7,
                task: { id: "t1", project_id: "demo", title: "Demo Task", status: "open" },
                todos: [
                  {
                    id: "td-1",
                    project_id: "demo",
                    task_id: "t1",
                    kind: "step",
                    subject: "Wire v2",
                    status: "pending",
                  },
                ],
              },
            });
          case "task.create":
            return jsonResponse({
              ok: true,
              data: { id: body.params.task_id, project_id: "demo", title: body.params.title, status: "open" },
            });
          case "task.list":
            return jsonResponse({
              ok: true,
              data: [{ id: "t1", project_id: "demo", title: "Demo Task", status: "open" }],
            });
          case "todo.list":
            return jsonResponse({
              ok: true,
              data: [
                { id: "td-1", project_id: "demo", task_id: "t1", kind: "step", subject: "Wire v2", status: "pending" },
              ],
            });
          case "todo.create":
            return jsonResponse({
              ok: true,
              data: {
                id: "td-2",
                project_id: "demo",
                task_id: "t1",
                kind: "step",
                subject: body.params.subject,
                status: "pending",
              },
            });
          case "todo.update":
            return jsonResponse({
              ok: true,
              data: {
                id: body.params.todo_id,
                project_id: "demo",
                task_id: "t1",
                kind: "step",
                subject: "Wire v2",
                status: body.params.status ?? "completed",
              },
            });
          case "sync.providers":
            return jsonResponse({ ok: true, data: { providers: ["github"] } });
          case "sync.run":
            return jsonResponse({
              ok: true,
              data: { provider: "github", project_id: "demo", pulled: 1, pushed: 0, conflicts: 0 },
            });
          case "session.detach":
            return jsonResponse({ ok: true, data: { id: body.params.session_id, status: "disconnected" } });
        }
      }
      if (u.endsWith("/rpc")) return jsonResponse({ result: { total: 0, open: 0, blocking: 0 } });
      return jsonResponse({ ok: true, data: {} });
    };

    outputtyExtension(pi, {
      baseUrl: "http://127.0.0.1:4191",
      fetchImpl,
      ensureDaemon: async () => ({ ok: true, started: false }),
      readToken: () => "tok",
      reconnectDelayMs: 60000,
    });

    const statuses = [];
    let widgetFactory;
    const ctx = {
      cwd: "/tmp/demo",
      ui: {
        theme: plainStyle,
        notify: (msg, level) => notifications.push({ msg, level }),
        setStatus: (key, val) => statuses.push({ key, val }),
        setWidget: (_key, factory) => {
          if (typeof factory === "function") widgetFactory = factory;
        },
        setEditorText: () => {},
      },
      sessionManager: { getBranch: () => [] },
    };

    await handlers.get("session_start")({}, ctx);
    try {
      const cmd = commands.get("piqado");
      assert.ok(cmd);
      const completions = cmd.getArgumentCompletions("");
      assert.deepEqual(
        completions.map((c) => c.value),
        ["open", "status", "task", "todo", "sync", "skills", "archive", "context"],
      );

      await cmd.handler("status", ctx);
      assert.match(notifications.at(-1).msg, /v2 seq=7/);
      assert.match(notifications.at(-1).msg, /task t1 \(Demo Task\)/);
      assert.match(notifications.at(-1).msg, /1 open todo/);

      await cmd.handler("task list", ctx);
      assert.match(notifications.at(-1).msg, /● t1 \[open\] Demo Task/);

      await cmd.handler("todo add Ship extension", ctx);
      assert.match(notifications.at(-1).msg, /Created todo 'td-2': Ship extension/);

      await cmd.handler("todo done td-1", ctx);
      assert.match(notifications.at(-1).msg, /Marked todo 'td-1' completed/);

      await cmd.handler("sync providers", ctx);
      assert.match(notifications.at(-1).msg, /piqado sync providers: github/);

      await cmd.handler("sync github", ctx);
      assert.match(notifications.at(-1).msg, /Synced 'github'.*pulled 1/);

      const todoTool = tools.get("todo");
      assert.ok(todoTool, "registers todo tool");
      const listed = await todoTool.execute("t1", { action: "list" });
      assert.match(listed.content[0].text, /#td-1/);
      const created = await todoTool.execute("t2", { action: "create", subject: "L14 layer", kind: "layer" });
      assert.match(created.content[0].text, /Created #td-2: L14 layer/);
      const updated = await todoTool.execute("t3", {
        action: "update",
        id: "td-1",
        status: "done",
        summary: "Done",
      });
      assert.match(updated.content[0].text, /Updated #td-1 \(completed\)/);

      const batchUpdated = await todoTool.execute("t4", {
        action: "update",
        updates: [
          { id: "td-1", status: "done" },
          { id: "td-2", status: "doing" },
        ],
      });
      assert.match(batchUpdated.content[0].text, /Updated #td-1 \(completed\)/);
      assert.match(batchUpdated.content[0].text, /Updated #td-2 \(in_progress\)/);
      assert.equal(normalizeTodoStatus("done"), "completed");
      assert.equal(normalizeTodoStatus("doing"), "in_progress");
      assert.equal(normalizeTodoStatus("todo"), "pending");

      await cmd.handler("skills", ctx);
      assert.match(notifications.at(-1).msg, /questions \(Ask questions\)/);

      assert.ok(widgetFactory, "registers outputty widget factory");
      assert.equal(registeredMcp.length, 1);
      assert.equal(registeredMcp[0].name, "piqado");
      assert.equal(registeredMcp[0].config.timeout, 86400);
      assert.equal(statuses.at(-1)?.val, undefined, "no duplicate footer status when widget is active");
      const widget = widgetFactory({ requestRender: () => {} }, plainStyle);
      const tabBadges = outputtyTabBadges({
        activePanel: null,
        counts: { open: 0, blocking: 0 },
        todos: [{ id: "td-1", project_id: "demo", task_id: "t1", kind: "step", subject: "Wire v2", status: "pending" }],
        rules: [],
      });
      assert.equal(
        widget.handleMouse({
          type: "click",
          button: "left",
          x: tabBadges.todosRange[0] + 1,
          y: 0,
          shift: false,
          alt: false,
          ctrl: false,
        }).handled,
        true,
      );
      const narrowLines = widget.render(42);
      assert.ok(narrowLines.length >= 2);
      for (const line of narrowLines) {
        assert.ok(visibleWidth(line) <= 42, `expected visible width <= 42, got ${visibleWidth(line)}: ${line}`);
      }
      // Clicking the selected Todos tab again collapses it back to 1 header line
      const openBadges = outputtyTabBadges({
        activePanel: "todos",
        counts: { open: 0, blocking: 0 },
        todos: [{ id: "td-1", project_id: "demo", task_id: "t1", kind: "step", subject: "Wire v2", status: "pending" }],
        rules: [],
      });
      assert.equal(
        widget.handleMouse({
          type: "click",
          button: "left",
          x: openBadges.todosRange[0] + 1,
          y: 0,
          shift: false,
          alt: false,
          ctrl: false,
        }).handled,
        true,
      );
      assert.equal(widget.render(90).length, 1);
    } finally {
      await handlers.get("session_shutdown")({}, ctx);
    }
  });

  test("surfaces new open questions immediately in TUI and blocks execution tools until answered", async () => {
    const handlers = new Map();
    const widgets = new Map();
    let openCount = 0;
    let boardQuestions = [];

    const pi = {
      on: (event, fn) => handlers.set(event, fn),
      registerCommand: () => {},
      registerTool: () => {},
      registerMcpServer: () => {},
      sendMessage: () => {},
    };

    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith("/v2/health")) return jsonResponse({ ok: false });
      if (u.endsWith("/health")) return jsonResponse({ ok: true, workspaces: 1, open: openCount });
      if (u.includes("/events")) return sseResponse("");
      if (u.endsWith("/rpc")) {
        const body = JSON.parse(String(init.body));
        if (body.method === "board.status") {
          const questions = {};
          for (const q of boardQuestions) questions[q.code] = { code: q.code, optionCount: q.options?.length ?? 0 };
          return jsonResponse({ result: { total: boardQuestions.length, open: openCount, blocking: 0, questions } });
        }
        if (body.method === "board.get") {
          return jsonResponse({ result: { questions: boardQuestions } });
        }
      }
      return jsonResponse({ ok: true, data: {} });
    };

    outputtyExtension(pi, {
      baseUrl: "http://127.0.0.1:4191",
      fetchImpl,
      ensureDaemon: async () => ({ ok: true, started: false }),
      readToken: () => "tok",
      reconnectDelayMs: 60000,
    });

    const ctx = {
      cwd: "/tmp/demo",
      ui: {
        theme: {
          fg: (color, text) => (color === "warning" ? `<orange>${text}</orange>` : text),
          bold: (text) => text,
        },
        notify: () => {},
        setStatus: () => {},
        setWidget: (key, factory) => {
          if (!factory) {
            widgets.delete(key);
            return;
          }
          widgets.set(key, factory({ requestRender: () => {} }, plainStyle));
        },
        setEditorText: () => {},
      },
      sessionManager: { getBranch: () => [] },
    };

    await handlers.get("session_start")({}, ctx);
    try {
      const widget = widgets.get("outputty");
      assert.ok(widget);
      assert.equal(widget.render(100).length, 1);

      // Simulate agent calling ask -> board immediately gets Q1 (even with blocking: false)
      openCount = 1;
      boardQuestions = [
        {
          code: "Q1",
          question: "Which cursor format should we keep?",
          blocking: false,
          status: "open",
          options: [{ label: "Opaque token" }, { label: "Structured tuple" }],
        },
      ];
      await handlers.get("tool_result")({ toolName: "mcp__piqado__ask" }, ctx);

      // Questions tab flags orange ● and surfaces Q1 immediately in TUI
      const surfaced = widget.render(120);
      assert.match(surfaced[0], /<orange>● Questions \(1\)<\/orange>/);
      assert.match(surfaced[1], /<orange>Q1<\/orange> Which cursor format should we keep\?/);
      assert.match(surfaced[2], /A\. Opaque token {2}B\. Structured tuple/);

      // Mutating / execution tools and todo completion are blocked while Q1 is open
      const bashBlock = await handlers.get("tool_call")(
        { toolName: "bash", input: { command: "gh issue create" } },
        ctx,
      );
      assert.equal(bashBlock?.block, true);
      assert.match(bashBlock?.reason ?? "", /Q1/);

      const todoDoneBlock = await handlers.get("tool_call")(
        { toolName: "todo", input: { action: "update", id: "td-1", status: "completed" } },
        ctx,
      );
      assert.equal(todoDoneBlock?.block, true);

      // Read-only / question tools remain allowed
      const readRes = await handlers.get("tool_call")({ toolName: "read", input: { path: "README.md" } }, ctx);
      assert.equal(readRes, undefined);

      // Prompt reminder injects blocking notice
      const promptStart = await handlers.get("before_agent_start")({ systemPrompt: "Base" }, ctx);
      assert.match(promptStart.systemPrompt, /Open Questions Blocking Execution/);
      assert.match(promptStart.systemPrompt, /Q1/);

      // Once user answers Q1, execution unblocks immediately on next tool_call
      openCount = 0;
      boardQuestions = [{ ...boardQuestions[0], status: "final", answer: "A" }];
      const unblocked = await handlers.get("tool_call")({ toolName: "bash", input: { command: "pnpm test" } }, ctx);
      assert.equal(unblocked, undefined);
    } finally {
      await handlers.get("session_shutdown")({}, ctx);
    }
  });

  test("normalizes #todo- IDs on get/update/delete/dependencies", () => {
    assert.equal(normalizeTodoId("#todo-abc123"), "todo-abc123");
    assert.equal(normalizeTodoId("  #42  "), "42");
    assert.equal(normalizeTodoId(null), "");
  });
});
