import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { basename } from "node:path";
import { OUTPUTTY_EVENTS, type OutputtyDeps, type PiqadoConnection, type TodoItem } from "../lib/deps.ts";
import { isRecord } from "../lib/shared.ts";

type GithubTicketEventPayload = {
  cwd?: string;
  number?: number;
  title?: string;
  reason?: string;
  closed?: number[];
};

const ticketSubject = (num: number, title?: string) => (title?.trim() ? `#${num} ${title.trim()}` : `#${num}`);

async function resolveActiveTaskId(conn: PiqadoConnection, projectId: string): Promise<string | undefined> {
  const raw = await conn.v2Rpc<unknown>("task.list", { project_id: projectId }).catch(() => null);
  const tasks = Array.isArray(raw)
    ? raw.filter(isRecord)
    : isRecord(raw) && Array.isArray(raw.tasks)
      ? raw.tasks.filter(isRecord)
      : [];
  const active = tasks.find((task) => task.status !== "archived" && task.status !== "completed") ?? tasks[0];
  return active && typeof active.id === "string" ? active.id : undefined;
}

async function listProjectTodos(conn: PiqadoConnection, projectId: string, taskId: string): Promise<TodoItem[]> {
  const raw = await conn
    .v2Rpc<unknown>("todo.list", { project_id: projectId, task_id: taskId, filter: "all" })
    .catch(() => []);
  const rows = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.todos) ? raw.todos : [];
  return rows.filter(
    (row): row is TodoItem => isRecord(row) && typeof row.id === "string" && typeof row.subject === "string",
  );
}

function findTicketTodo(todos: readonly TodoItem[], ticketNumber: number): TodoItem | undefined {
  const pattern = new RegExp(`^#${ticketNumber}(?:\\b|\\s|$)`);
  return todos.find((todo) => todo.kind === "ticket" && pattern.test(todo.subject));
}

async function syncTicketTodo(
  deps: OutputtyDeps,
  cwd: string,
  ticketNumber: number,
  mode: "upsert_pending" | "update_title" | "block" | "complete",
  title?: string,
  reason?: string,
): Promise<void> {
  const res = await deps.piqado.connect(cwd).catch(() => null);
  if (!res || !res.ok) return;
  const conn = res.connection;
  const projectId = basename(conn.workspace) || "default";
  const taskId = await resolveActiveTaskId(conn, projectId);
  if (!taskId) return;

  const todos = await listProjectTodos(conn, projectId, taskId);
  const existing = findTicketTodo(todos, ticketNumber);

  if (mode === "upsert_pending") {
    if (existing) {
      await conn.v2Rpc("todo.update", {
        todo_id: existing.id,
        status: "pending",
        ...(title ? { subject: ticketSubject(ticketNumber, title) } : {}),
      });
    } else {
      await conn.v2Rpc("todo.create", {
        project_id: projectId,
        task_id: taskId,
        kind: "ticket",
        subject: ticketSubject(ticketNumber, title),
        status: "pending",
      });
    }
    return;
  }

  if (mode === "update_title") {
    if (existing && title) {
      await conn.v2Rpc("todo.update", { todo_id: existing.id, subject: ticketSubject(ticketNumber, title) });
    }
    return;
  }

  if (mode === "block") {
    if (existing) {
      await conn.v2Rpc("todo.update", {
        todo_id: existing.id,
        status: "blocked",
        ...(reason ? { blocked_reason: reason } : {}),
      });
    } else {
      await conn.v2Rpc("todo.create", {
        project_id: projectId,
        task_id: taskId,
        kind: "ticket",
        subject: ticketSubject(ticketNumber, title),
        status: "blocked",
        ...(reason ? { blocked_reason: reason } : {}),
      });
    }
    return;
  }

  if (mode === "complete" && existing) {
    await conn.v2Rpc("todo.update", { todo_id: existing.id, status: "completed" });
  }
}

/**
 * Subscribes to `github:*` `pi.events` and reactively projects ticket lifecycle mutations into `piqado` `kind: "ticket"` todos.
 *
 * @example
 * attachGithubPiqadoSync(pi, deps);
 */
export function attachGithubPiqadoSync(_pi: ExtensionAPI, deps: OutputtyDeps): void {
  const safeSync = (raw: unknown, mode: "upsert_pending" | "update_title" | "block" | "complete") => {
    const payload = isRecord(raw) ? (raw as GithubTicketEventPayload) : {};
    const num = typeof payload.number === "number" ? payload.number : 0;
    const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();
    if (!num) return;
    void syncTicketTodo(deps, cwd, num, mode, payload.title, payload.reason).catch(() => {});
  };

  for (const ev of [
    OUTPUTTY_EVENTS.GITHUB_TICKET_CREATED,
    OUTPUTTY_EVENTS.GITHUB_TICKET_READY,
    OUTPUTTY_EVENTS.GITHUB_TICKET_REOPENED,
    OUTPUTTY_EVENTS.GITHUB_TICKET_UNHALTED,
  ]) {
    deps.bus.on(ev, (raw) => safeSync(raw, "upsert_pending"));
  }

  deps.bus.on(OUTPUTTY_EVENTS.GITHUB_TICKET_EDITED, (raw) => safeSync(raw, "update_title"));
  deps.bus.on(OUTPUTTY_EVENTS.GITHUB_TICKET_HALTED, (raw) => safeSync(raw, "block"));
  deps.bus.on(OUTPUTTY_EVENTS.GITHUB_TICKET_BLOCKED, (raw) => safeSync(raw, "block"));
  deps.bus.on(OUTPUTTY_EVENTS.GITHUB_TICKET_CLOSED, (raw) => safeSync(raw, "complete"));

  deps.bus.on(OUTPUTTY_EVENTS.GITHUB_PR_STACK_MERGED, (raw) => {
    const payload = isRecord(raw) ? (raw as GithubTicketEventPayload) : {};
    const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();
    const closed = Array.isArray(payload.closed)
      ? payload.closed.filter((n): n is number => typeof n === "number")
      : [];
    for (const num of closed) {
      void syncTicketTodo(deps, cwd, num, "complete").catch(() => {});
    }
  });
}
