import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "../extensions/lib/deps.ts";
import { attachGithubPiqadoSync } from "../extensions/outputty/github-sync.ts";

describe("reactive piqado sync for github events", () => {
  test("upserts, updates, blocks, and completes kind:ticket todos on pi.events", async () => {
    const bus = createEventBus();
    const todos: Array<{ id: string; kind: string; subject: string; status: string; blocked_reason?: string }> = [];
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];

    const deps = {
      bus,
      respondBus: createEventBus(),
      subagents: { hasActive: () => false, count: () => 0, clear: () => {}, dispose: () => {} },
      config: { load: () => ({}) as never, invalidate: () => {} },
      piqado: {
        connect: async (ws: string) => ({
          ok: true as const,
          connection: {
            baseUrl: "http://127.0.0.1:4191",
            workspace: ws,
            v2Health: async () => ({ ok: true }),
            subscribeV2: () => () => {},
            v2Rpc: async (method: string, params: Record<string, unknown> = {}) => {
              rpcCalls.push({ method, params });
              if (method === "task.list") return [{ id: "task-1", status: "active" }] as never;
              if (method === "todo.list") return todos as never;
              if (method === "todo.create") {
                const created = {
                  id: `todo-${todos.length + 1}`,
                  kind: String(params.kind),
                  subject: String(params.subject),
                  status: String(params.status ?? "pending"),
                };
                todos.push(created);
                return created as never;
              }
              if (method === "todo.update") {
                const hit = todos.find((t) => t.id === params.todo_id);
                if (hit) {
                  if (typeof params.status === "string") hit.status = params.status;
                  if (typeof params.subject === "string") hit.subject = params.subject;
                  if (typeof params.blocked_reason === "string") hit.blocked_reason = params.blocked_reason;
                }
                return (hit ?? {}) as never;
              }
              return {} as never;
            },
          },
        }),
      },
      steering: { resolveFile: () => "", read: () => [], write: () => {}, watch: () => () => {} },
      lsp: { start: async () => ({}) as never },
      env: {},
      getAgentDir: () => "/tmp",
      now: () => 1,
    } satisfies OutputtyDeps;

    attachGithubPiqadoSync({} as ExtensionAPI, deps);

    bus.emit(OUTPUTTY_EVENTS.GITHUB_TICKET_CREATED, { cwd: "/tmp/proj", number: 134, title: "Add sync" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(todos.length, 1);
    assert.deepEqual(todos[0], { id: "todo-1", kind: "ticket", subject: "#134 Add sync", status: "pending" });

    bus.emit(OUTPUTTY_EVENTS.GITHUB_TICKET_HALTED, { cwd: "/tmp/proj", number: 134, reason: "Needs spec" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(todos[0].status, "blocked");
    assert.equal(todos[0].blocked_reason, "Needs spec");

    bus.emit(OUTPUTTY_EVENTS.GITHUB_PR_STACK_MERGED, { cwd: "/tmp/proj", closed: [134] });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(todos[0].status, "completed");
    assert.ok(rpcCalls.some((c) => c.method === "todo.update"));
  });

  test("degrades gracefully when piqado is offline", async () => {
    const bus = createEventBus();
    const deps = {
      bus,
      respondBus: createEventBus(),
      subagents: { hasActive: () => false, count: () => 0, clear: () => {}, dispose: () => {} },
      config: { load: () => ({}) as never, invalidate: () => {} },
      piqado: { connect: async () => ({ ok: false as const, error: "daemon offline" }) },
      steering: { resolveFile: () => "", read: () => [], write: () => {}, watch: () => () => {} },
      lsp: { start: async () => ({}) as never },
      env: {},
      getAgentDir: () => "/tmp",
      now: () => 1,
    } satisfies OutputtyDeps;

    attachGithubPiqadoSync({} as ExtensionAPI, deps);
    bus.emit(OUTPUTTY_EVENTS.GITHUB_TICKET_CREATED, { cwd: "/tmp/proj", number: 1, title: "Offline test" });
    await new Promise((r) => setTimeout(r, 20));
  });
});
