/** CQRS command/query router for `/piqado` and `/todos`. */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { basename } from "node:path";
import type { PiqadoClient } from "../adapters/piqado-client.ts";
import type { DaemonState, TodoFilter, V2TaskStatus } from "../domain/types.ts";
import type { PanelService } from "./panel-service.ts";
import type { QuestionsService } from "./questions-service.ts";
import type { TodosService } from "./todos-service.ts";

async function withNotifyError(ctx: ExtensionCommandContext, label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    ctx.ui.notify(`${label}: ${(err as Error).message}`, "error");
  }
}

export function createPiqadoCommandHandler(deps: {
  getClient: () => PiqadoClient | undefined;
  getDaemonState: () => DaemonState;
  questions: QuestionsService;
  todos: TodosService;
  panel: PanelService;
  focusWorkspace: (code?: string) => Promise<void>;
  sendContextMessage: (content: string) => void;
}) {
  return async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    const [rawSub = "status", ...rest] = args.trim().split(/\s+/);
    const sub = rawSub.toLowerCase();
    const client = deps.getClient();

    if (sub === "status" || !sub) {
      if (!client) {
        const state = deps.getDaemonState();
        const msg =
          typeof state === "object" && "missing" in state
            ? state.missing
            : typeof state === "object" && "error" in state
              ? `piqado error: ${state.error}`
              : "piqado is not connected";
        ctx.ui.notify(msg, "warning");
        return;
      }
      const [health, v2Health] = await Promise.all([client.queries.health(), client.queries.v2Health()]);
      await deps.questions.commands.sync();
      await deps.todos.commands.sync();
      const healthText = health?.ok || v2Health?.ok ? "running" : "unreachable";
      const v2 = deps.todos.queries.statusContext();
      const v2Parts: string[] = [];
      if (v2Health?.version) {
        v2Parts.push(
          `${v2Health.version}${typeof v2Health.latest_seq === "number" ? ` seq=${v2Health.latest_seq}` : ""}`,
        );
      }
      if (v2.sessionStatus) v2Parts.push(`session ${v2.sessionStatus}`);
      if (v2.activeTaskId) {
        v2Parts.push(
          `task ${v2.activeTaskId}${v2.activeTaskTitle && v2.activeTaskTitle !== v2.activeTaskId ? ` (${v2.activeTaskTitle})` : ""}`,
        );
      }
      if ((v2.openTodos ?? 0) > 0) v2Parts.push(`${v2.openTodos} open ${v2.openTodos === 1 ? "todo" : "todos"}`);
      const v2Suffix = v2Parts.length > 0 ? ` · ${v2Parts.join(" · ")}` : "";
      const counts = deps.questions.queries.counts();
      ctx.ui.notify(
        `piqado daemon ${healthText} (${client.baseUrl}) · workspace ${client.workspace} · ${counts.open} open, ${counts.blocking} blocking${v2Suffix}`,
        health?.ok || v2Health?.ok ? "info" : "warning",
      );
      return;
    }

    if (!client) {
      ctx.ui.notify("piqado is not connected", "error");
      return;
    }

    const projectId = deps.todos.queries.projectId() ?? (basename(client.workspace) || "default");
    const sessionId = deps.todos.queries.sessionId() ?? `pi-${process.pid}-${projectId}`;

    if (sub === "task") {
      const action = rest[0]?.toLowerCase();
      if (!action || action === "list") {
        await withNotifyError(ctx, "Failed to list tasks", async () => {
          const tasks = await client.queries.tasks(projectId);
          const activeTaskId = deps.todos.queries.activeTaskId();
          ctx.ui.notify(
            tasks.length === 0
              ? `No tasks in project '${projectId}'. Run /piqado task <task-id> [title] to create and activate one.`
              : `piqado tasks (${projectId}):\n${tasks.map((t) => `${t.id === activeTaskId ? "● " : "  "}${t.id} [${t.status}] ${t.title}`).join("\n")}`,
            "info",
          );
        });
        return;
      }
      if (action === "status") {
        const taskId = rest[1];
        const status = rest[2] as V2TaskStatus | undefined;
        if (!taskId || !status || !["open", "in_progress", "done", "archived"].includes(status)) {
          ctx.ui.notify("Usage: /piqado task status <task-id> <open|in_progress|done|archived>", "warning");
          return;
        }
        await withNotifyError(ctx, "Failed to update task status", async () => {
          await client.commands.attachSession(projectId, sessionId, `pi (${projectId})`, client.workspace);
          await client.commands.updateTaskStatus(sessionId, taskId, status);
          await deps.todos.commands.sync();
          const updated = client.queries.lastUpdatedTask();
          ctx.ui.notify(`Updated task '${updated?.id ?? taskId}' status to ${updated?.status ?? status}.`, "info");
        });
        return;
      }
      const taskId = rest[0];
      const title = rest.slice(1).join(" ") || taskId;
      await withNotifyError(ctx, "Failed to activate task", async () => {
        await client.commands.attachSession(projectId, sessionId, `pi (${projectId})`, client.workspace);
        await client.commands.activateTask(projectId, sessionId, taskId, title);
        deps.todos.commands.setActiveTask(taskId, title);
        await deps.todos.commands.sync();
        ctx.ui.notify(`Activated piqado task '${taskId}' (${title}).`, "info");
      });
      return;
    }

    if (sub === "todo") {
      const action = (rest[0] ?? "list").toLowerCase();
      const activeTaskId = deps.todos.queries.activeTaskId();
      if (action === "list") {
        const rawFilter = (rest[1] ?? "all").toLowerCase();
        const filter: TodoFilter = ["all", "active", "unblocked", "blocked", "completed"].includes(rawFilter)
          ? (rawFilter as TodoFilter)
          : "all";
        await withNotifyError(ctx, "Failed to list todos", async () => {
          const items = await client.queries.todos(
            activeTaskId ? { taskId: activeTaskId, filter } : { projectId, filter },
          );
          ctx.ui.notify(
            items.length === 0
              ? `No ${filter} todos${activeTaskId ? ` in task '${activeTaskId}'` : ` in project '${projectId}'`}.`
              : `piqado todos (${filter}):\n${items.map((t) => `${t.status === "completed" ? "✓" : t.status === "in_progress" ? "●" : "○"} ${t.id} [${t.kind}] ${t.subject}${t.parent_id ? ` (parent ${t.parent_id})` : ""}`).join("\n")}`,
            "info",
          );
        });
        return;
      }
      if (action === "add") {
        const subject = rest.slice(1).join(" ").trim();
        if (!subject || !activeTaskId) {
          ctx.ui.notify(
            subject ? "No active task. Run /piqado task <task-id> first." : "Usage: /piqado todo add <subject>",
            "warning",
          );
          return;
        }
        await withNotifyError(ctx, "Failed to create todo", async () => {
          await client.commands.createTodo({ task_id: activeTaskId, subject });
          await deps.todos.commands.sync();
          const created = client.queries.lastCreatedTodo();
          ctx.ui.notify(`Created todo '${created?.id ?? "?"}': ${created?.subject ?? subject}`, "info");
        });
        return;
      }
      if (action === "done" || action === "delete") {
        const todoId = rest[1];
        if (!todoId) {
          ctx.ui.notify(`Usage: /piqado todo ${action} <todo-id>`, "warning");
          return;
        }
        await withNotifyError(ctx, `Failed to ${action} todo`, async () => {
          if (action === "done") await client.commands.updateTodo(todoId, { status: "completed" });
          else await client.commands.deleteTodo(todoId);
          await deps.todos.commands.sync();
          ctx.ui.notify(action === "done" ? `Marked todo '${todoId}' completed.` : `Deleted todo '${todoId}'.`, "info");
        });
        return;
      }
      if (action === "steps" || action === "hide-done") {
        deps.panel.commands.setActivePanel("todos");
        deps.panel.commands.resetTodosScroll();
        if (action === "steps") {
          deps.todos.commands.toggleCollapseSteps();
          const enabled = deps.todos.queries.isCollapseSteps();
          ctx.ui.notify(
            enabled ? "Collapsed runtime steps in Todos panel." : "Expanded runtime steps in Todos panel.",
            "info",
          );
        } else {
          deps.todos.commands.toggleHideFinished();
          const enabled = deps.todos.queries.isHideFinished();
          ctx.ui.notify(
            enabled ? "Hiding finished todos in Todos panel." : "Showing finished todos in Todos panel.",
            "info",
          );
        }
        return;
      }
      if (action === "scroll") {
        const dir = (rest[1] ?? "down").toLowerCase();
        deps.panel.commands.scrollTodos(
          dir === "up" || dir === "top" || dir === "bottom" ? (dir as "up" | "top" | "bottom") : "down",
        );
        return;
      }
      if (action === "clear") {
        if (!activeTaskId) {
          ctx.ui.notify("No active task to clear.", "warning");
          return;
        }
        await withNotifyError(ctx, "Failed to clear todos", async () => {
          await client.commands.clearTodos(activeTaskId);
          await deps.todos.commands.sync();
          const cleared = client.queries.lastClearedTodos();
          ctx.ui.notify(
            `Cleared ${cleared?.cleared ?? 0} todos from task '${cleared?.task_id ?? activeTaskId}'.`,
            "info",
          );
        });
        return;
      }
      ctx.ui.notify(
        "Usage: /piqado todo [list [all|active|unblocked|blocked|completed] | add <subject> | done <id> | delete <id> | steps | hide-done | scroll <up|down|top|bottom> | clear]",
        "info",
      );
      return;
    }

    if (sub === "sync") {
      const target = rest[0];
      if (!target || target.toLowerCase() === "providers") {
        await withNotifyError(ctx, "Failed to list sync providers", async () => {
          const providers = await client.queries.syncProviders();
          ctx.ui.notify(
            `piqado sync providers: ${providers.length ? providers.join(", ") : "none registered on daemon"}`,
            "info",
          );
        });
        return;
      }
      await withNotifyError(ctx, "Sync failed", async () => {
        await client.commands.runSync(projectId, target, deps.todos.queries.activeTaskId());
        await deps.todos.commands.sync();
        const report = client.queries.lastSyncReport();
        ctx.ui.notify(
          `Synced '${report?.provider ?? target}' (${report?.project_id ?? projectId}): pulled ${report?.pulled ?? 0}, pushed ${report?.pushed ?? 0}, conflicts ${report?.conflicts ?? 0}.`,
          (report?.conflicts ?? 0) > 0 ? "warning" : "info",
        );
      });
      return;
    }

    if (sub === "skills") {
      const skillName = rest[0];
      if (skillName) {
        const detail = await client.queries.mcpSkill(skillName);
        ctx.ui.notify(
          detail
            ? `piqado skill '${detail.name}'${detail.description ? ` — ${detail.description}` : ""}${detail.digest ? ` (${detail.digest})` : ""}`
            : `Skill '${skillName}' not found on piqado MCP server.`,
          detail ? "info" : "warning",
        );
        return;
      }
      const skills = await client.queries.mcpSkills();
      ctx.ui.notify(
        `piqado MCP 2.0 skills:\n${skills.length ? skills.map((s) => (s.description ? `${s.name} (${s.description})` : s.name)).join("\n") : "none (daemon MCP skills endpoint unavailable)"}`,
        "info",
      );
      return;
    }

    if (sub === "open" || sub === "focus") {
      await deps.focusWorkspace(rest[0]);
      return;
    }

    if (sub === "archive") {
      await client.commands.archiveBoard();
      deps.questions.commands.markArchived(ctx.cwd);
      ctx.ui.notify("Archived current piqado workspace board.", "info");
      return;
    }

    if (sub === "context") {
      const result = await client.queries.boardContext(rest[0]);
      const content =
        typeof result.content === "string"
          ? result.content
          : typeof result.summary === "string"
            ? result.summary
            : JSON.stringify(result, null, 2);
      deps.sendContextMessage(content);
      ctx.ui.notify("Added piqado board context to this session.", "info");
      return;
    }

    ctx.ui.notify("Usage: /piqado [status | open | task | todo | sync | skills | archive | context [boardId]]", "info");
  };
}
