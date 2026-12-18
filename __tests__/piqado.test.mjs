import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PiqadoClient, parseSseChunk } from "../extensions/piqado/bridge.ts";
import piqadoExtension, { normalizeTodoStatus } from "../extensions/piqado/index.ts";
import {
  footerStatus,
  questionsHeaderBadge,
  renderTodoTreeLines,
  statusLine,
  todoHeaderBadges,
} from "../extensions/piqado/panel.ts";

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

describe("piqado panel v2 status indicators", () => {
  test("renders READ-ONLY badge, active task, and open todo counts", () => {
    const line = statusLine({ open: 1, blocking: 0 }, "connected", plainStyle, {
      sessionStatus: "readonly",
      activeTaskId: "t1",
      activeTaskTitle: "Cutover",
      openTodos: 3,
    });
    assert.match(line, /READ-ONLY/);
    assert.match(line, /task t1 \(Cutover\)/);
    assert.match(line, /3 todos/);

    const footer = footerStatus({ open: 0, blocking: 0 }, "connected", plainStyle, {
      sessionStatus: "readonly",
      openTodos: 2,
    });
    assert.match(footer ?? "", /READ-ONLY/);
    assert.match(footer ?? "", /2 todos/);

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
    assert.match(expanded[0], /○ Todos \(1\/2\) \[▾ hide\] \[▾ steps\]/);
    assert.match(expanded[1], /#1 \[ticket\] Migrate todos \(Migrating\) ✎/);
    assert.match(expanded[2], /#2 \[step\] Add parity columns/);

    const collapsed = renderTodoTreeLines(todos, plainStyle, { collapseSteps: true });
    assert.match(collapsed[0], /\[▸ 1 steps\]/);
    assert.equal(collapsed.length, 2);

    const hiddenPanel = renderTodoTreeLines(todos, plainStyle, { expanded: false, needsAttention: true });
    assert.deepEqual(hiddenPanel, ["● Todos (1/2) [▸ show]"]);

    const collapsedQuestions = statusLine(
      { open: 0, blocking: 0 },
      "connected",
      plainStyle,
      {
        activeTaskId: "t1",
      },
      { expanded: false },
    );
    assert.equal(collapsedQuestions, "○ Questions (0 open) [▸ show]");
    const qBadge = questionsHeaderBadge({ open: 0, blocking: 0 }, false);
    assert.equal(collapsedQuestions.slice(...qBadge.toggleRange), "[▸ show]");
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
    assert.match(hidden[2], /#5 \[step\] Task 5/);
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

  test("todoHeaderBadges computes exact clickable ranges for steps and done toggles", () => {
    const todos = [
      { id: "1", parent_id: null, kind: "ticket", subject: "Root", status: "in_progress" },
      { id: "2", parent_id: "1", kind: "step", subject: "Done step", status: "completed" },
      { id: "3", parent_id: "1", kind: "step", subject: "Open step", status: "pending" },
    ];
    const badges = todoHeaderBadges(todos, { expanded: true, collapseSteps: false, hideFinished: false });
    const header = badges.prefixText + badges.showText + badges.stepsText + badges.doneText;
    assert.equal(header.slice(...badges.showRange), "[▾ hide]");
    assert.equal(header.slice(...badges.stepsRange), "[▾ steps]");
    assert.equal(header.slice(...badges.doneRange), "[▾ done]");

    const collapsed = todoHeaderBadges(todos, { expanded: false, collapseSteps: true, hideFinished: true });
    const collapsedHeader = collapsed.prefixText + collapsed.showText + collapsed.stepsText + collapsed.doneText;
    assert.equal(collapsedHeader.slice(...collapsed.showRange), "[▸ show]");
    assert.equal(collapsedHeader.slice(...collapsed.stepsRange), "[▸ 1 steps]");
    assert.equal(collapsedHeader.slice(...collapsed.doneRange), "[▸ 1 done]");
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
      /<success>▸<\/success>.*<success><b>Active item<\/b><\/success>.*<success> \(Working\)<\/success>/,
    );
    assert.match(lines[2], /<warning>○<\/warning>.*<warning>Next item<\/warning>/);
    assert.match(lines[3], /<dim>⊘<\/dim>.*<dim>Blocked item<\/dim>/);
    assert.match(lines[4], /<dim>✓<\/dim>.*<dim>Done item<\/dim>/);
  });
});

describe("piqado extension v2 commands", () => {
  test("handles /piqado status, task, todo, sync, and skills end-to-end", async () => {
    const handlers = new Map();
    const commands = new Map();
    const tools = new Map();
    const notifications = [];

    const pi = {
      on: (event, fn) => handlers.set(event, fn),
      registerCommand: (name, def) => commands.set(name, def),
      registerTool: (def) => tools.set(def.name, def),
      registerMcpServer: () => {},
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

    piqadoExtension(pi, {
      baseUrl: "http://127.0.0.1:4191",
      fetchImpl,
      ensureDaemon: async () => ({ ok: true, started: false }),
      readToken: () => "tok",
      reconnectDelayMs: 60000,
    });

    const ctx = {
      cwd: "/tmp/demo",
      ui: {
        theme: plainStyle,
        notify: (msg, level) => notifications.push({ msg, level }),
        setStatus: () => {},
        setWidget: () => {},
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
    } finally {
      await handlers.get("session_shutdown")({}, ctx);
    }
  });
});
