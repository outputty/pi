/**
 * Hierarchical todos CQRS service split strictly into read-only `queries` and void-returning `commands`.
 */
import { countOpenTodos, todosDigest } from "../domain/todos.ts";
import type {
  PiqadoEvent,
  V2SessionSnapshot,
  V2SessionStatus,
  V2StatusContext,
  V2TaskSnapshot,
  V2TodoItem,
} from "../domain/types.ts";

export interface TodosClientPort {
  readonly queries: {
    sessionSnapshot(sessionId: string): Promise<V2SessionSnapshot>;
    taskSnapshot(taskId: string): Promise<V2TaskSnapshot>;
    todos(options: { projectId?: string; filter?: "all" }): Promise<V2TodoItem[]>;
  };
  readonly commands: {
    attachSession(projectId: string, sessionId: string, name?: string, repoRoot?: string): Promise<void>;
    detachSession(sessionId: string): Promise<void>;
  };
}

export interface TodosService {
  readonly queries: {
    projectId(): string | undefined;
    sessionId(): string | undefined;
    sessionAttached(): boolean;
    activeTaskId(): string | undefined;
    items(): V2TodoItem[];
    statusContext(): V2StatusContext;
    isCollapseSteps(): boolean;
    isHideFinished(): boolean;
    hasAttention(): boolean;
  };
  readonly commands: {
    attach(projectId: string, sessionId: string, workspace: string): Promise<void>;
    sync(): Promise<void>;
    handleEvent(event: PiqadoEvent): Promise<void>;
    setActiveTask(taskId: string, title?: string): void;
    toggleCollapseSteps(): void;
    toggleHideFinished(): void;
    clearAttention(): void;
    reset(): void;
  };
}

export function createTodosService(deps: {
  getClient: () => TodosClientPort | undefined;
  isTodosPanelActive: () => boolean;
  onSteer: (customType: string, content: string) => void;
  onChanged: () => void;
}): TodosService {
  let projectId: string | undefined;
  let sessionId: string | undefined;
  let attached = false;
  let sessionStatus: V2SessionStatus | undefined;
  let activeTaskId: string | undefined;
  let activeTaskTitle: string | undefined;
  let todos: V2TodoItem[] = [];
  let openTodos = 0;
  let initialized = false;
  let digest = "";
  let collapseSteps = false;
  let hideFinished = false;
  let needsAttention = false;

  const applyTodos = (next: V2TodoItem[]) => {
    const nextDigest = todosDigest(next);
    if (!initialized || nextDigest !== digest) {
      initialized = true;
      digest = nextDigest;
      if (next.length > 0 && !deps.isTodosPanelActive()) needsAttention = true;
    }
    todos = next;
    openTodos = countOpenTodos(next);
  };

  const sync = async (): Promise<void> => {
    const client = deps.getClient();
    if (!client || !sessionId) return;
    try {
      const snap = await client.queries.sessionSnapshot(sessionId);
      sessionStatus = snap.session.status;
      activeTaskId = snap.session.active_task_id ?? undefined;
      activeTaskTitle = snap.active_task?.title;
      const nextTodos = activeTaskId
        ? (await client.queries.taskSnapshot(activeTaskId)).todos
        : projectId
          ? await client.queries.todos({ projectId, filter: "all" })
          : [];
      applyTodos(nextTodos);
      deps.onChanged();
    } catch {
      // Best-effort v2 snapshot sync.
    }
  };

  return {
    queries: {
      projectId: () => projectId,
      sessionId: () => sessionId,
      sessionAttached: () => attached,
      activeTaskId: () => activeTaskId,
      items: () => todos,
      statusContext: () => ({
        ...(sessionStatus ? { sessionStatus } : {}),
        ...(activeTaskId ? { activeTaskId } : {}),
        ...(activeTaskTitle ? { activeTaskTitle } : {}),
        ...(openTodos > 0 ? { openTodos } : {}),
      }),
      isCollapseSteps: () => collapseSteps,
      isHideFinished: () => hideFinished,
      hasAttention: () => needsAttention,
    },
    commands: {
      async attach(nextProjectId, nextSessionId, workspace) {
        projectId = nextProjectId;
        sessionId = nextSessionId;
        attached = false;
        const client = deps.getClient();
        if (!client) return;
        try {
          await client.commands.attachSession(nextProjectId, nextSessionId, `pi (${nextProjectId})`, workspace);
          sessionStatus = "live";
          attached = true;
          await sync();
        } catch {
          attached = false;
        }
      },
      sync,
      async handleEvent(event) {
        const envelope = event.data;
        const payload =
          envelope.event && typeof envelope.event === "object" && !Array.isArray(envelope.event)
            ? (envelope.event as Record<string, unknown>)
            : envelope;

        switch (event.type) {
          case "session.state":
            if (payload.session_id === sessionId && typeof payload.status === "string") {
              sessionStatus = payload.status as V2SessionStatus;
              deps.onChanged();
            }
            break;
          case "session.active_task":
            if (payload.session_id === sessionId) {
              activeTaskId = typeof payload.task_id === "string" && payload.task_id ? payload.task_id : undefined;
              await sync();
            }
            break;
          case "task.upserted":
            if (payload.task_id === activeTaskId && typeof payload.title === "string") {
              activeTaskTitle = payload.title;
              deps.onChanged();
            }
            break;
          case "todo.upserted":
            await sync();
            if (payload.steered_by_user === true) {
              const todoId = typeof payload.todo_id === "string" ? payload.todo_id : "?";
              const title = typeof payload.title === "string" ? payload.title : "";
              const status = typeof payload.status === "string" ? payload.status : "";
              const plan = typeof payload.plan === "string" && payload.plan.trim() ? `\nPlan: ${payload.plan}` : "";
              deps.onSteer(
                "todo-steered",
                `The user updated todo #${todoId} (${title}) in piqado -> status=${status}.${plan}\nFollow the updated plan and adjust any affected downstream todos.`,
              );
            }
            break;
          case "todo.deleted":
            await sync();
            break;
        }
      },
      setActiveTask(taskId, title) {
        activeTaskId = taskId;
        if (title) activeTaskTitle = title;
      },
      toggleCollapseSteps() {
        collapseSteps = !collapseSteps;
        needsAttention = false;
        deps.onChanged();
      },
      toggleHideFinished() {
        hideFinished = !hideFinished;
        needsAttention = false;
        deps.onChanged();
      },
      clearAttention() {
        needsAttention = false;
      },
      reset() {
        projectId = undefined;
        sessionId = undefined;
        attached = false;
        sessionStatus = undefined;
        activeTaskId = undefined;
        activeTaskTitle = undefined;
        todos = [];
        openTodos = 0;
        needsAttention = false;
        initialized = false;
        digest = "";
      },
    },
  };
}
