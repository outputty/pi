/** Pure domain logic for hierarchical todo statuses, completion checks, and tree digests. */
import type { TodoStatus, V2TodoItem } from "./types.ts";

export const STEP_KINDS = new Set(["step", "review", "fix"]);

const STATUS_ALIASES: Record<string, TodoStatus> = {
  done: "completed",
  complete: "completed",
  todo: "pending",
  open: "pending",
  doing: "in_progress",
  active: "in_progress",
  working: "in_progress",
  cancel: "cancelled",
};

/** Normalizes common status aliases (`done` -> `completed`, `todo` -> `pending`). */
export function normalizeTodoStatus(raw: unknown): TodoStatus | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  return trimmed ? (STATUS_ALIASES[trimmed] ?? (trimmed as TodoStatus)) : undefined;
}

/** Returns true when a `mcp__piqado__todo_manage` payload attempts to complete any todo or subtree. */
export function isCompletingTodoCall(input: Record<string, unknown>): boolean {
  if (String(input.action ?? "") !== "update") return false;
  if (normalizeTodoStatus(input.status) === "completed") return true;
  if (input.completeChildren === true || input.complete_children === true) return true;
  if (!Array.isArray(input.updates)) return false;
  return input.updates.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const rec = entry as Record<string, unknown>;
    return (
      normalizeTodoStatus(rec.status) === "completed" || rec.completeChildren === true || rec.complete_children === true
    );
  });
}

export function todosDigest(todos: readonly V2TodoItem[]): string {
  return todos.map((t) => `${t.id}:${t.status}:${t.subject}:${t.parent_id ?? ""}`).join("|");
}

export function countOpenTodos(todos: readonly V2TodoItem[]): number {
  return todos.filter((t) => t.status !== "completed" && t.status !== "cancelled").length;
}
