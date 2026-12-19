/**
 * Unified Outputty extension combining session steering, piqado questions/todos,
 * immediate TUI question surfacing, open-question execution blocking, and the single 3-tab widget.
 */
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  PiqadoClient,
  canonicalWorkspace,
  defaultDataDir,
  ensureDaemon,
  readBearerToken,
  resolveBaseUrl,
  type BoardQuestion,
  type BoardStatus,
  type CreateTodoInput,
  type EnsureDaemonOptions,
  type FetchLike,
  type PiqadoEvent,
  type QuestionSummary,
  type TodoFilter,
  type TodoKind,
  type TodoStatus,
  type UpdateTodoInput,
  type V2SessionStatus,
  type V2TaskStatus,
  type V2TodoItem,
} from "./bridge.ts";
import {
  footerStatus,
  readAddressed,
  readOptionAnswer,
  renderOutputtyWidget,
  type BoardCounts,
  type DaemonState,
  type OutputtyPanelTab,
  type OutputtyWidgetLayout,
  type PanelStyle,
  type V2StatusContext,
} from "./panel.ts";
import { latestReply, sessionContext } from "./reply.ts";
import { createSteeringController, type SteeringController } from "./steering.ts";

const WIDGET_KEY = "outputty";
const LEGACY_WIDGET_KEYS = ["piqado", "outputty-steering"] as const;
const OWN_ANSWER = /^=\s*/;
const PIQADO_MCP_TIMEOUT_SECONDS = 86400;
const BLOCKED_MUTATING_TOOLS = new Set(["bash", "edit", "write", "codemode", "compact_session"]);

export interface OutputtyExtensionOptions {
  baseUrl?: string;
  dataDir?: string;
  fetchImpl?: FetchLike;
  ensureDaemon?: (options?: EnsureDaemonOptions) => ReturnType<typeof ensureDaemon>;
  readToken?: (dataDir?: string) => string | undefined;
  reconnectDelayMs?: number;
  env?: Record<string, string | undefined>;
}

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

/** Normalizes a todo ID passed by the model, stripping any `#` prefix rendered in tool outputs. */
export function normalizeTodoId(raw: unknown): string {
  if (raw == null) return "";
  return String(raw).trim().replace(/^#/, "");
}

/**
 * Normalizes common status aliases (`done` -> `completed`, `todo` -> `pending`) to piqado's canonical `TodoStatus`.
 *
 * @example
 * normalizeTodoStatus("done"); // "completed"
 */
export function normalizeTodoStatus(raw: unknown): TodoStatus | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  return STATUS_ALIASES[trimmed] ?? (trimmed as TodoStatus);
}

function isCompletingTodoCall(input: Record<string, unknown>): boolean {
  if (String(input.action ?? "") !== "update") return false;
  if (normalizeTodoStatus(input.status) === "completed") return true;
  if (input.completeChildren === true || input.complete_children === true) return true;
  if (Array.isArray(input.updates)) {
    return input.updates.some(
      (entry) =>
        Boolean(entry && typeof entry === "object") &&
        (normalizeTodoStatus((entry as Record<string, unknown>).status) === "completed" ||
          (entry as Record<string, unknown>).completeChildren === true ||
          (entry as Record<string, unknown>).complete_children === true),
    );
  }
  return false;
}

class OutputtyBridge {
  private readonly pi: ExtensionAPI;
  private readonly options: OutputtyExtensionOptions;
  private readonly env: Record<string, string | undefined>;
  private readonly steering?: SteeringController;
  private ctx?: ExtensionContext;
  private client?: PiqadoClient;
  private closeEvents?: () => void;
  private closeV2Events?: () => void;
  private panelTui?: { requestRender(): void };
  private lastLayout?: OutputtyWidgetLayout;
  private daemonState: DaemonState = "connecting";
  private counts: BoardCounts = { open: 0, blocking: 0 };
  private totalQuestions = 0;
  private questions: Record<string, QuestionSummary> = {};
  private boardQuestions: BoardQuestion[] = [];
  private knownOpenQuestionCodes = new Set<string>();
  private questionsInitialized = false;
  private v2ProjectId?: string;
  private v2SessionId?: string;
  private v2SessionStatus?: V2SessionStatus;
  private v2ActiveTaskId?: string;
  private v2ActiveTaskTitle?: string;
  private v2Todos: V2TodoItem[] = [];
  private v2OpenTodos = 0;
  private activePanel: OutputtyPanelTab | null = null;
  private questionsNeedsAttention = false;
  private todosNeedsAttention = false;
  private steeringNeedsAttention = false;
  private v2TodosInitialized = false;
  private v2TodosDigest = "";
  private v2CollapseSteps = false;
  private v2HideFinished = false;
  private questionsScrollOffset = 0;
  private v2ScrollOffset = 0;
  private steeringScrollOffset = 0;
  private v2LastSeq?: number;
  private askPendingSync = false;
  private readonly syncTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(pi: ExtensionAPI, options: OutputtyExtensionOptions = {}) {
    this.pi = pi;
    this.options = options;
    this.env = options.env ?? process.env;

    if (this.env.PI_SUBAGENT_CHILD !== "1") {
      this.steering = createSteeringController(this.pi, {
        env: this.env,
        onChange: ({ attention, ctx }) => {
          if (ctx) this.ctx = ctx as ExtensionContext;
          if (attention && this.activePanel !== "steering") {
            this.steeringNeedsAttention = true;
          }
          this.refreshWidget();
        },
      });
      this.steering.registerToolAndCommand();
    }

    this.pi.on("session_start", async (_event, ctx) => {
      this.panelTui = undefined;
      this.steering?.loadForSession(ctx);
      await this.start(ctx);
    });
    this.pi.on("session_tree", async (_event, ctx) => {
      this.panelTui = undefined;
      this.steering?.loadForSession(ctx);
      await this.start(ctx);
    });
    this.pi.on("before_agent_start", async (event, ctx) => {
      this.ctx = ctx;
      const steeringChanged = this.steering?.syncFromDisk() ?? false;
      if (steeringChanged && this.activePanel !== "steering") {
        this.steeringNeedsAttention = true;
      }
      if (this.counts.open > 0 || this.askPendingSync) {
        await this.syncBoardStatus({ surfaceNewQuestions: true });
      }
      this.refreshWidget();

      const blocks: string[] = [];
      const steeringBlock = this.steering?.getPromptBlock();
      if (steeringBlock) blocks.push(steeringBlock);
      if (this.counts.open > 0) {
        const codes = this.openQuestionCodesLabel();
        blocks.push(
          `## Open Questions Blocking Execution\n${this.counts.open} question(s) (${codes}) are open in piqado. Do not run commands, edit/write files, compact, or mark todos completed until the user answers or drops them.`,
        );
      }
      if (blocks.length === 0) return;
      const joined = blocks.join("\n\n");
      return {
        systemPrompt: event.systemPrompt ? `${event.systemPrompt}\n\n${joined}` : joined,
      };
    });
    this.pi.on("session_before_compact", (event) => {
      const block = this.steering?.getPromptBlock();
      if (!block) return;
      const existing = event.customInstructions?.trim();
      event.customInstructions = existing ? `${existing}\n\n${block}` : block;
    });
    this.pi.on("agent_end", async (_event, ctx) => this.pushLatestReply(ctx));
    this.pi.on("tool_call", async (event, ctx) => {
      this.ctx = ctx;
      if (event.toolName === "mcp__piqado__ask") {
        this.askPendingSync = true;
        this.scheduleFastBoardSync();
        return;
      }
      const input = (event.input ?? {}) as Record<string, unknown>;
      const isGatedTool =
        BLOCKED_MUTATING_TOOLS.has(event.toolName) || (event.toolName === "todo" && isCompletingTodoCall(input));
      if (!isGatedTool) return;

      if (this.counts.open > 0 || this.askPendingSync) {
        await this.syncBoardStatus({ surfaceNewQuestions: true });
      }
      if (this.counts.open > 0) {
        const codes = this.openQuestionCodesLabel();
        return {
          block: true,
          reason: `Blocked: ${this.counts.open} open question(s) (${codes}) must be answered before executing ${event.toolName}. Wait for the user's answer (or answer/drop via piqado) first.`,
        };
      }
    });
    this.pi.on("tool_result", async (event, ctx) => {
      if (event.toolName.startsWith("mcp__piqado__")) {
        this.ctx = ctx;
        this.askPendingSync = false;
        await this.syncBoardStatus({ surfaceNewQuestions: true });
        if (
          event.toolName === "mcp__piqado__session_attach" ||
          event.toolName === "mcp__piqado__task_activate" ||
          event.toolName === "mcp__piqado__todo_manage" ||
          event.toolName === "mcp__piqado__sync_run"
        ) {
          await this.syncV2Snapshot();
        }
      }
    });
    this.pi.on("session_shutdown", async () => {
      await this.shutdown();
    });
    this.pi.on("input", async (event, ctx) => this.routeInput(event.text, ctx));

    this.pi.registerCommand("piqado", {
      description: "Inspect piqado status or manage v2 tasks, todos, sync, MCP skills, and board archive/context",
      getArgumentCompletions: (prefix: string) => {
        const subcommands = [
          { value: "open", label: "open", description: "Open and focus this worktree in piqado" },
          { value: "status", label: "status", description: "Show daemon, v2 session/task, question, and todo status" },
          { value: "task", label: "task", description: "List, activate, or update v2 tasks on this session" },
          { value: "todo", label: "todo", description: "List, add, complete, or delete v2 hierarchical todos" },
          { value: "sync", label: "sync", description: "List SyncProviders or run a bidirectional sync pass" },
          { value: "skills", label: "skills", description: "List or inspect skills served over MCP 2.0 SEP-2640" },
          { value: "archive", label: "archive", description: "Archive the current workspace board" },
          { value: "context", label: "context", description: "Add board context to this session" },
        ];
        return subcommands.filter((item) => item.value.startsWith(prefix.trim().toLowerCase()));
      },
      handler: async (args, ctx) => this.handleCommand(args, ctx),
    });

    this.pi.registerCommand("todos", {
      description: "Inspect or toggle piqado hierarchical todos (alias for /piqado todo)",
      handler: async (args, ctx) => this.handleCommand(`todo ${args}`.trim(), ctx),
    });

    this.pi.registerShortcut?.("ctrl+shift+e", {
      description: "Show or collapse runtime steps in Todos panel",
      handler: (ctx) => {
        this.v2CollapseSteps = !this.v2CollapseSteps;
        this.v2ScrollOffset = 0;
        this.activePanel = "todos";
        this.todosNeedsAttention = false;
        this.refreshWidget();
        ctx.ui.notify(
          this.v2CollapseSteps ? "Collapsed runtime steps in Todos panel." : "Expanded runtime steps in Todos panel.",
          "info",
        );
      },
    });

    this.pi.registerShortcut?.("ctrl+shift+h", {
      description: "Show or hide finished todos in Todos panel",
      handler: (ctx) => {
        this.v2HideFinished = !this.v2HideFinished;
        this.v2ScrollOffset = 0;
        this.activePanel = "todos";
        this.todosNeedsAttention = false;
        this.refreshWidget();
        ctx.ui.notify(
          this.v2HideFinished ? "Hiding finished todos in Todos panel." : "Showing finished todos in Todos panel.",
          "info",
        );
      },
    });

    this.registerTodoTool();
  }

  private openQuestionCodesLabel(): string {
    const open = this.boardQuestions.filter((question) => question.status === "open").map((question) => question.code);
    if (open.length > 0) return open.join(", ");
    const keys = Object.keys(this.questions);
    return keys.length > 0 ? keys.slice(0, this.counts.open || keys.length).join(", ") : `${this.counts.open} open`;
  }

  private scheduleFastBoardSync(): void {
    for (const delayMs of [120, 500]) {
      const timer = setTimeout(() => {
        this.syncTimers.delete(timer);
        void this.syncBoardStatus({ surfaceNewQuestions: true });
      }, delayMs);
      this.syncTimers.add(timer);
    }
  }

  private async ensureActiveTaskId(): Promise<string> {
    if (this.v2ActiveTaskId) return this.v2ActiveTaskId;
    if (!this.client) throw new Error("piqado is not connected");
    const projectId = this.v2ProjectId || "default";
    const sessionId = this.v2SessionId ?? `pi-${process.pid}-${projectId}`;
    const taskId = `${projectId}-todos`;
    await this.client.attachSession(projectId, sessionId, `pi (${projectId})`, this.client.workspace);
    await this.client.activateTask(projectId, sessionId, taskId, `${projectId} todos`);
    this.v2ProjectId = projectId;
    this.v2SessionId = sessionId;
    this.v2ActiveTaskId = taskId;
    return taskId;
  }

  private mapCreateTodoInput(raw: Record<string, unknown>, taskId?: string): CreateTodoInput {
    const parentRaw = raw.parentId ?? raw.parent_id;
    const parentId = parentRaw != null && parentRaw !== 0 && parentRaw !== "" ? normalizeTodoId(parentRaw) : "";
    const blockedRaw = raw.blockedBy ?? raw.blocked_by;
    const subtasksRaw = Array.isArray(raw.subtasks) ? raw.subtasks : undefined;
    const stepsRaw = Array.isArray(raw.steps) ? raw.steps : undefined;
    const subjectRaw = raw.subject ?? raw.title ?? raw.name ?? "";
    return {
      ...(taskId ? { task_id: taskId } : {}),
      ...(parentId ? { parent_id: parentId } : {}),
      ...(typeof raw.kind === "string" ? { kind: raw.kind as TodoKind } : {}),
      subject: String(subjectRaw),
      ...(typeof raw.description === "string" ? { description: raw.description } : {}),
      ...(typeof (raw.activeForm ?? raw.active_form) === "string"
        ? { active_form: String(raw.activeForm ?? raw.active_form) }
        : {}),
      ...(typeof raw.owner === "string" ? { owner: raw.owner } : {}),
      ...(normalizeTodoStatus(raw.status) ? { status: normalizeTodoStatus(raw.status) } : {}),
      ...(typeof raw.plan === "string" ? { plan: raw.plan } : {}),
      ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}),
      ...(typeof (raw.codeExample ?? raw.code_example) === "string"
        ? { code_example: String(raw.codeExample ?? raw.code_example) }
        : {}),
      ...(Array.isArray(blockedRaw) ? { blocked_by: blockedRaw.map((b) => normalizeTodoId(b)).filter(Boolean) } : {}),
      ...(typeof (raw.blockedReason ?? raw.blocked_reason) === "string"
        ? { blocked_reason: String(raw.blockedReason ?? raw.blocked_reason) }
        : {}),
      ...(typeof (raw.url ?? raw.pr_url) === "string" ? { pr_url: String(raw.url ?? raw.pr_url) } : {}),
      ...(raw.metadata && typeof raw.metadata === "object"
        ? { metadata: raw.metadata as Record<string, unknown> }
        : {}),
      ...(subtasksRaw
        ? {
            subtasks: subtasksRaw
              .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
              .map((item) => this.mapCreateTodoInput(item)),
          }
        : {}),
      ...(stepsRaw
        ? {
            steps: stepsRaw
              .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
              .map((item) => this.mapCreateTodoInput(item)),
          }
        : {}),
    };
  }

  private registerTodoTool(): void {
    if (typeof this.pi.registerTool !== "function") return;
    this.pi.registerTool({
      name: "todo",
      label: "Todo",
      description:
        "Manage the hierarchical todo list (list, get, create, update, delete, clear) synced with piqado. Every created todo/step must include a concrete Definition of Done in `description`.",
      promptSnippet: "Track hierarchical todos with an explicit Definition of Done on every item",
      promptGuidelines: [
        "Every created todo item or step (`ticket`, `layer`, `step`, `fix`) MUST include a verifiable Definition of Done in `description` (e.g. negative grep `rg ... = 0`, targeted test, or deletion check).",
      ],
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal("list"),
          Type.Literal("get"),
          Type.Literal("create"),
          Type.Literal("update"),
          Type.Literal("delete"),
          Type.Literal("clear"),
        ]),
        id: Type.Optional(Type.Union([Type.Integer(), Type.String()])),
        subject: Type.Optional(Type.String()),
        status: Type.Optional(Type.String()),
        kind: Type.Optional(Type.String()),
        description: Type.Optional(Type.String()),
        activeForm: Type.Optional(Type.String()),
        owner: Type.Optional(Type.String()),
        parentId: Type.Optional(Type.Union([Type.Integer(), Type.String(), Type.Null()])),
        plan: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        summary: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        codeExample: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        url: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        blockedBy: Type.Optional(Type.Array(Type.Union([Type.Integer(), Type.String()]))),
        addBlockedBy: Type.Optional(Type.Array(Type.Union([Type.Integer(), Type.String()]))),
        removeBlockedBy: Type.Optional(Type.Array(Type.Union([Type.Integer(), Type.String()]))),
        blockedReason: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        completeChildren: Type.Optional(Type.Boolean()),
        includeSteps: Type.Optional(Type.Boolean()),
        filter: Type.Optional(Type.String()),
        subtasks: Type.Optional(Type.Array(Type.Any())),
        steps: Type.Optional(Type.Array(Type.Any())),
        tasks: Type.Optional(Type.Array(Type.Any())),
        updates: Type.Optional(
          Type.Array(Type.Any(), {
            description: "Batch multiple updates in one call (each entry takes id and any update fields).",
          }),
        ),
      }),
      execute: async (
        _toolCallId,
        params,
      ): Promise<{ content: { type: "text"; text: string }[]; details: Record<string, unknown> }> => {
        if (!this.client) {
          return {
            content: [{ type: "text", text: "piqado is not connected. Run /piqado status to check daemon state." }],
            details: { error: "not_connected" },
          };
        }
        const action = String(params.action ?? "list");
        if (action === "list") {
          const filter = (typeof params.filter === "string" ? params.filter : "all") as TodoFilter;
          const todos = await this.client.listTodos({
            ...(this.v2ActiveTaskId ? { taskId: this.v2ActiveTaskId } : { projectId: this.v2ProjectId }),
            filter,
            ...(params.includeSteps !== undefined ? { includeSteps: Boolean(params.includeSteps) } : {}),
          });
          const text =
            todos.length === 0
              ? "No todos."
              : todos.map((todo) => `[${todo.status}] #${todo.id} [${todo.kind}] ${todo.subject}`).join("\n");
          return { content: [{ type: "text", text }], details: { todos } };
        }
        if (action === "get") {
          const id = normalizeTodoId(params.id);
          const todos = await this.client.listTodos({
            ...(this.v2ActiveTaskId ? { taskId: this.v2ActiveTaskId } : { projectId: this.v2ProjectId }),
            filter: "all",
          });
          const item = todos.find((todo) => todo.id === id);
          if (!item) {
            return { content: [{ type: "text", text: `Todo #${id} not found.` }], details: { found: false } };
          }
          const children = todos.filter((todo) => todo.parent_id === id);
          return {
            content: [{ type: "text", text: JSON.stringify({ ...item, children }, null, 2) }],
            details: { todo: item, children },
          };
        }
        if (action === "create") {
          const taskId = await this.ensureActiveTaskId();
          if (Array.isArray(params.tasks) && params.tasks.length > 0) {
            const batch = params.tasks
              .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
              .map((item) => this.mapCreateTodoInput(item, taskId));
            const created = await this.client.createTodoBatch(taskId, batch);
            await this.syncV2Snapshot();
            return {
              content: [{ type: "text", text: `Created ${created.length} todo(s) in task '${taskId}'.` }],
              details: { created },
            };
          }
          const input = this.mapCreateTodoInput(params as Record<string, unknown>, taskId);
          const created = await this.client.createTodo(input);
          await this.syncV2Snapshot();
          return {
            content: [{ type: "text", text: `Created #${created.id}: ${created.subject}` }],
            details: { todo: created },
          };
        }
        if (action === "update") {
          const buildUpdate = (raw: Record<string, unknown>): UpdateTodoInput => {
            const update: UpdateTodoInput = {};
            const parentRaw = raw.parentId ?? raw.parent_id;
            if (parentRaw !== undefined) {
              const normalizedParent = normalizeTodoId(parentRaw);
              update.parent_id = parentRaw === null || parentRaw === 0 || !normalizedParent ? null : normalizedParent;
            }
            if (typeof raw.kind === "string") update.kind = raw.kind as TodoKind;
            if (typeof raw.subject === "string") update.subject = raw.subject;
            if (raw.description !== undefined) update.description = raw.description as string | null;
            const activeForm = raw.activeForm ?? raw.active_form;
            if (activeForm !== undefined) update.active_form = activeForm as string | null;
            if (raw.owner !== undefined) update.owner = raw.owner as string | null;
            const normalizedStatus = normalizeTodoStatus(raw.status);
            if (normalizedStatus) update.status = normalizedStatus;
            if (raw.plan !== undefined) update.plan = raw.plan as string | null;
            if (raw.summary !== undefined) update.summary = raw.summary as string | null;
            const codeExample = raw.codeExample ?? raw.code_example;
            if (codeExample !== undefined) update.code_example = codeExample as string | null;
            const url = raw.url ?? raw.pr_url;
            if (url !== undefined) update.pr_url = url as string | null;
            const addBlocked = raw.addBlockedBy ?? raw.add_blocked_by;
            if (Array.isArray(addBlocked))
              update.add_blocked_by = addBlocked.map((b) => normalizeTodoId(b)).filter(Boolean);
            const removeBlocked = raw.removeBlockedBy ?? raw.remove_blocked_by;
            if (Array.isArray(removeBlocked))
              update.remove_blocked_by = removeBlocked.map((b) => normalizeTodoId(b)).filter(Boolean);
            const blockedReason = raw.blockedReason ?? raw.blocked_reason;
            if (blockedReason !== undefined) update.blocked_reason = blockedReason as string | null;
            const completeChildren = raw.completeChildren ?? raw.complete_children;
            if (completeChildren !== undefined) update.complete_children = Boolean(completeChildren);
            return update;
          };

          if (Array.isArray(params.updates) && params.updates.length > 0) {
            const entries = params.updates.filter(
              (entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object",
            );
            const results: V2TodoItem[] = [];
            for (const entry of entries) {
              const id = normalizeTodoId(entry.id);
              if (!id) {
                return {
                  content: [{ type: "text", text: "Missing todo id in updates batch." }],
                  details: { error: "missing_id" },
                };
              }
              results.push(await this.client.updateTodo(id, buildUpdate(entry)));
            }
            await this.syncV2Snapshot();
            return {
              content: [
                {
                  type: "text",
                  text: results.map((todo) => `Updated #${todo.id} (${todo.status}): ${todo.subject}`).join("\n"),
                },
              ],
              details: { todos: results },
            };
          }

          const id = normalizeTodoId(params.id);
          if (!id) {
            return {
              content: [{ type: "text", text: "Missing todo id for update." }],
              details: { error: "missing_id" },
            };
          }
          const updated = await this.client.updateTodo(id, buildUpdate(params as Record<string, unknown>));
          await this.syncV2Snapshot();
          return {
            content: [{ type: "text", text: `Updated #${updated.id} (${updated.status}): ${updated.subject}` }],
            details: { todo: updated },
          };
        }
        if (action === "delete") {
          const id = normalizeTodoId(params.id);
          const deleted = await this.client.deleteTodo(id);
          await this.syncV2Snapshot();
          return {
            content: [{ type: "text", text: `Deleted todo #${deleted.todo_id}.` }],
            details: deleted,
          };
        }
        if (action === "clear") {
          const taskId = await this.ensureActiveTaskId();
          const cleared = await this.client.clearTodos(taskId);
          await this.syncV2Snapshot();
          return {
            content: [{ type: "text", text: `Cleared ${cleared.cleared} todo(s) in task '${cleared.task_id}'.` }],
            details: cleared,
          };
        }
        return { content: [{ type: "text", text: `Unknown todo action: ${action}` }], details: { error: "unknown" } };
      },
    });
  }

  private async start(ctx: ExtensionContext): Promise<void> {
    await this.shutdown({ preserveSteering: true });
    this.ctx = ctx;

    const workspace = canonicalWorkspace(ctx.cwd);
    const baseUrl = (this.options.baseUrl || resolveBaseUrl()).replace(/\/+$/, "");
    const dataDir = this.options.dataDir || defaultDataDir();
    const ensure = this.options.ensureDaemon ?? ensureDaemon;
    const readToken = this.options.readToken ?? readBearerToken;

    if (this.env.PIQADO_CHILD_AGENT === "1") {
      const token = readToken(dataDir);
      const headers: Record<string, string> = {
        "X-Piqado-Workspace": workspace,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      };
      this.pi.registerMcpServer("piqado", {
        url: `${baseUrl}/mcp`,
        headers,
        protocol: "2026-07-28",
        exposure: "direct",
        timeout: PIQADO_MCP_TIMEOUT_SECONDS,
      });
      return;
    }

    this.daemonState = "connecting";
    const daemonResult = await ensure({
      baseUrl,
      fetchImpl: this.options.fetchImpl,
    });

    if (!daemonResult.ok) {
      if ("missing" in daemonResult) {
        this.daemonState = { missing: daemonResult.missing };
        ctx.ui.notify(daemonResult.missing, "warning");
      } else {
        this.daemonState = { error: daemonResult.error };
        ctx.ui.notify(`piqado daemon error: ${daemonResult.error}`, "error");
      }
      this.refreshWidget();
      return;
    }

    this.daemonState = "connected";
    const token = readToken(dataDir);
    const headers: Record<string, string> = {
      "X-Piqado-Workspace": workspace,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };

    this.pi.registerMcpServer("piqado", {
      url: `${baseUrl}/mcp`,
      headers,
      protocol: "2026-07-28",
      exposure: "direct",
      timeout: PIQADO_MCP_TIMEOUT_SECONDS,
    });

    this.client = new PiqadoClient({
      baseUrl,
      workspace,
      token,
      fetchImpl: this.options.fetchImpl,
      reconnectDelayMs: this.options.reconnectDelayMs,
    });

    this.closeEvents = this.client.connectEvents(
      (event) => void this.handleEvent(event),
      (err) => {
        this.daemonState = { error: err.message };
        this.refreshWidget();
      },
    );

    await this.syncBoardStatus({ surfaceNewQuestions: true });

    const projectId = basename(workspace) || "default";
    const sessionId = `pi-${process.pid}-${projectId}`;
    const prevSessionId = this.v2SessionId;
    if (prevSessionId && prevSessionId !== sessionId) {
      await this.client.detachSession(prevSessionId).catch(() => {});
    }
    this.v2ProjectId = projectId;
    this.v2SessionId = sessionId;
    try {
      await this.client.attachSession(projectId, sessionId, `pi (${projectId})`, workspace);
      this.v2SessionStatus = "live";
      await this.syncV2Snapshot();
      this.closeV2Events = this.client.connectV2Events(
        { project: projectId },
        (event) => void this.handleV2Event(event),
        undefined,
        {
          ...(this.v2LastSeq !== undefined ? { lastEventId: String(this.v2LastSeq) } : {}),
          onResyncRequired: () => void this.syncV2Snapshot(),
        },
      );
    } catch {
      // Best-effort v2 session attach; older daemons without /v2 stay compatible.
    }
    this.refreshWidget();
  }

  private async shutdown(options: { preserveSteering?: boolean } = {}): Promise<void> {
    for (const timer of this.syncTimers) {
      clearTimeout(timer);
    }
    this.syncTimers.clear();
    const client = this.client;
    const sessionId = this.v2SessionId;
    this.closeEvents?.();
    this.closeEvents = undefined;
    this.closeV2Events?.();
    this.closeV2Events = undefined;
    if (!options.preserveSteering) {
      this.removeWidget();
    }
    this.client = undefined;
    this.v2SessionId = undefined;
    this.v2ProjectId = undefined;
    this.v2SessionStatus = undefined;
    this.v2ActiveTaskId = undefined;
    this.v2ActiveTaskTitle = undefined;
    this.v2Todos = [];
    this.v2OpenTodos = 0;
    this.todosNeedsAttention = false;
    this.v2TodosInitialized = false;
    this.v2TodosDigest = "";
    this.questionsNeedsAttention = false;
    this.questionsInitialized = false;
    this.knownOpenQuestionCodes.clear();
    this.boardQuestions = [];
    this.v2LastSeq = undefined;
    this.askPendingSync = false;
    if (client && sessionId) {
      try {
        await client.detachSession(sessionId);
      } catch {
        // Best-effort detach on exit.
      }
    }
  }

  private async syncV2Snapshot(): Promise<void> {
    if (!this.client || !this.v2SessionId) return;
    try {
      const snap = await this.client.getSessionSnapshot(this.v2SessionId);
      this.v2LastSeq = snap.last_seq;
      this.v2SessionStatus = snap.session.status;
      this.v2ActiveTaskId = snap.session.active_task_id ?? undefined;
      this.v2ActiveTaskTitle = snap.active_task?.title;
      if (this.v2ActiveTaskId) {
        const taskSnap = await this.client.getTaskSnapshot(this.v2ActiveTaskId);
        this.v2LastSeq = Math.max(this.v2LastSeq, taskSnap.last_seq);
        this.setV2Todos(taskSnap.todos);
        this.v2OpenTodos = taskSnap.todos.filter((t) => t.status !== "completed" && t.status !== "cancelled").length;
      } else if (this.v2ProjectId) {
        const todos = await this.client.listTodos({
          projectId: this.v2ProjectId,
          filter: "all",
        });
        this.setV2Todos(todos);
        this.v2OpenTodos = todos.filter((t) => t.status !== "completed" && t.status !== "cancelled").length;
      } else {
        this.setV2Todos([]);
        this.v2OpenTodos = 0;
      }
      this.refreshWidget();
    } catch {
      // Best-effort v2 snapshot sync.
    }
  }

  private async handleV2Event(event: PiqadoEvent): Promise<void> {
    if (event.id) {
      const seq = Number(event.id);
      if (Number.isFinite(seq)) {
        this.v2LastSeq = Math.max(this.v2LastSeq ?? 0, seq);
      }
    }
    const envelope = event.data;
    const payload =
      envelope.event && typeof envelope.event === "object" && !Array.isArray(envelope.event)
        ? (envelope.event as Record<string, unknown>)
        : envelope;

    switch (event.type) {
      case "session.state": {
        if (payload.session_id === this.v2SessionId && typeof payload.status === "string") {
          this.v2SessionStatus = payload.status as V2SessionStatus;
          this.refreshWidget();
        }
        break;
      }
      case "session.active_task": {
        if (payload.session_id === this.v2SessionId) {
          this.v2ActiveTaskId = typeof payload.task_id === "string" && payload.task_id ? payload.task_id : undefined;
          await this.syncV2Snapshot();
        }
        break;
      }
      case "task.upserted": {
        if (payload.task_id === this.v2ActiveTaskId && typeof payload.title === "string") {
          this.v2ActiveTaskTitle = payload.title;
          this.refreshWidget();
        }
        break;
      }
      case "todo.upserted": {
        await this.syncV2Snapshot();
        if (payload.steered_by_user === true) {
          const todoId = typeof payload.todo_id === "string" ? payload.todo_id : "?";
          const title = typeof payload.title === "string" ? payload.title : "";
          const status = typeof payload.status === "string" ? payload.status : "";
          const plan = typeof payload.plan === "string" && payload.plan.trim() ? `\nPlan: ${payload.plan}` : "";
          this.steer(
            "todo-steered",
            `The user updated todo #${todoId} (${title}) in piqado -> status=${status}.${plan}\nFollow the updated plan and adjust any affected downstream todos.`,
          );
        }
        break;
      }
      case "todo.deleted": {
        await this.syncV2Snapshot();
        break;
      }
    }
  }

  private async syncBoardStatus(options: { surfaceNewQuestions?: boolean } = {}): Promise<void> {
    if (!this.client) return;
    try {
      const status = await this.client.rpc<BoardStatus>("board.status");
      let fullQuestions: BoardQuestion[] | undefined;
      if (typeof status.open === "number" && status.open > 0) {
        try {
          const board = await this.client.getBoard();
          if (Array.isArray(board.questions)) {
            fullQuestions = board.questions;
          }
        } catch {
          // Graceful fallback when daemon or mock only implements board.status.
        }
      } else if (status.open === 0) {
        fullQuestions = [];
      }
      this.applyBoardStatus(status, fullQuestions, options);
    } catch {
      // Initial board sync is best-effort; SSE updates will refresh when available.
    }
  }

  private applyBoardStatus(
    status: Partial<BoardStatus>,
    fullQuestions?: BoardQuestion[],
    options: { surfaceNewQuestions?: boolean } = {},
  ): void {
    this.counts = {
      open: typeof status.open === "number" ? status.open : this.counts.open,
      blocking: typeof status.blocking === "number" ? status.blocking : this.counts.blocking,
    };
    if (typeof status.total === "number") {
      this.totalQuestions = status.total;
    } else if (status.questions) {
      this.totalQuestions = Object.keys(status.questions).length;
    } else if (this.counts.open > 0) {
      this.totalQuestions = Math.max(this.totalQuestions, this.counts.open);
    }
    if (status.questions) {
      this.questions = status.questions;
    }
    if (fullQuestions !== undefined) {
      this.boardQuestions = fullQuestions;
    } else if (this.counts.open === 0) {
      this.boardQuestions = [];
    }

    const openCodes =
      fullQuestions !== undefined
        ? fullQuestions.filter((question) => question.status === "open").map((question) => question.code)
        : this.counts.open > 0
          ? Object.keys(this.questions).slice(0, this.counts.open)
          : [];

    const hasNewOpen =
      openCodes.length > 0 &&
      (this.questionsInitialized
        ? openCodes.some((code) => !this.knownOpenQuestionCodes.has(code))
        : openCodes.length > 0);
    this.questionsInitialized = true;
    this.knownOpenQuestionCodes = new Set(openCodes);

    if (this.counts.open === 0) {
      this.questionsNeedsAttention = false;
    } else if (hasNewOpen) {
      this.questionsNeedsAttention = true;
      if (options.surfaceNewQuestions && this.activePanel === null) {
        this.activePanel = "questions";
        this.questionsScrollOffset = 0;
      }
    }
    this.refreshWidget();
  }

  private async pushLatestReply(ctx: ExtensionContext): Promise<void> {
    this.ctx = ctx;
    if (!this.client) return;
    const reply = latestReply(ctx.sessionManager.getBranch());
    if (!reply) return;
    try {
      await this.client.rpc("summary.update", { reply });
    } catch {
      // Summary sync should never interrupt the session if daemon is temporarily unavailable.
    }
  }

  private async handleEvent(event: PiqadoEvent): Promise<void> {
    const { type, data } = event;
    const payload =
      data.data && typeof data.data === "object" && !Array.isArray(data.data)
        ? (data.data as Record<string, unknown>)
        : data;
    if (this.daemonState !== "connected") {
      this.daemonState = "connected";
    }

    switch (type) {
      case "question_final": {
        this.steer("question-final", formatQuestionFinalPayload(payload));
        await this.syncBoardStatus({ surfaceNewQuestions: true });
        break;
      }
      case "question_changed": {
        this.steer("question-changed", formatQuestionChanged(payload));
        await this.syncBoardStatus({ surfaceNewQuestions: true });
        break;
      }
      case "question_undone": {
        this.steer("question-undone", formatQuestionUndone(payload));
        await this.syncBoardStatus({ surfaceNewQuestions: true });
        break;
      }
      case "summary_steer": {
        const text = typeof payload.text === "string" ? payload.text : "";
        if (text) this.steer("summary-steer", text);
        break;
      }
      case "context_request": {
        await this.respondContextRequest(payload);
        break;
      }
      case "board_updated":
      case "question_asked":
      case "question_reopened":
      case "question_dropped":
      case "board_archived": {
        await this.syncBoardStatus({ surfaceNewQuestions: true });
        break;
      }
    }
  }

  private steer(customType: string, content: string): void {
    this.pi.sendMessage({ customType, display: true, content }, { deliverAs: "steer", triggerTurn: true });
  }

  private async respondContextRequest(data: Record<string, unknown>): Promise<void> {
    if (!this.client || !this.ctx) return;
    const requestId =
      typeof data.request_id === "string"
        ? data.request_id
        : typeof data.requestId === "string"
          ? data.requestId
          : undefined;
    const context = sessionContext(this.ctx);
    await this.client.rpc("context.respond", {
      ...(requestId ? { requestId } : {}),
      ...context,
    });
  }

  private async routeInput(text: string, ctx: ExtensionContext): Promise<{ action: "continue" | "handled" }> {
    const line = readAddressed(text);
    if (!line) return { action: "continue" };
    this.ctx = ctx;

    if (!this.client) {
      ctx.ui.notify("piqado is not connected. Run /piqado status to check daemon state.", "error");
      ctx.ui.setEditorText(text);
      return { action: "handled" };
    }

    try {
      await this.dispatchAddressed(line.code, line.rest);
    } catch (err) {
      ctx.ui.notify((err as Error).message, "error");
      ctx.ui.setEditorText(text);
    }
    return { action: "handled" };
  }

  private async dispatchAddressed(code: string, rest: string): Promise<void> {
    if (!this.client) throw new Error("piqado is not connected");
    if (!rest) {
      await this.client.rpc("question.focus", { code });
      return;
    }
    if (OWN_ANSWER.test(rest)) {
      const answer = rest.replace(OWN_ANSWER, "").trim();
      if (!answer) throw new Error("Type your answer after the =, such as @Q1 = JSON lines");
      await this.client.rpc("question.answer", { code, answer });
      await this.syncBoardStatus();
      return;
    }
    const optionCount = this.questions[code]?.optionCount ?? 26;
    const picked = readOptionAnswer(optionCount, rest);
    if (picked) {
      await this.client.rpc("question.answer", {
        code,
        answer: String.fromCharCode(65 + picked.option),
        notes: picked.notes,
      });
      await this.syncBoardStatus();
      return;
    }
    await this.client.rpc("question.ask", { code, text: rest });
  }

  private async handleCommand(args: string, ctx: ExtensionCommandContext): Promise<void> {
    this.ctx = ctx;
    const [rawSub = "status", ...rest] = args.trim().split(/\s+/);
    const sub = rawSub.toLowerCase();

    if (sub === "status" || !sub) {
      if (!this.client) {
        const msg =
          typeof this.daemonState === "object" && "missing" in this.daemonState
            ? this.daemonState.missing
            : typeof this.daemonState === "object" && "error" in this.daemonState
              ? `piqado error: ${this.daemonState.error}`
              : "piqado is not connected";
        ctx.ui.notify(msg, "warning");
        return;
      }
      const [health, v2Health] = await Promise.all([this.client.health(), this.client.v2Health()]);
      await this.syncBoardStatus();
      await this.syncV2Snapshot();
      const healthText = health?.ok || v2Health?.ok ? "running" : "unreachable";
      const v2Parts: string[] = [];
      if (v2Health?.version) {
        v2Parts.push(
          `${v2Health.version}${typeof v2Health.latest_seq === "number" ? ` seq=${v2Health.latest_seq}` : ""}`,
        );
      }
      if (this.v2SessionStatus) {
        v2Parts.push(`session ${this.v2SessionStatus}`);
      }
      if (this.v2ActiveTaskId) {
        v2Parts.push(
          `task ${this.v2ActiveTaskId}${this.v2ActiveTaskTitle && this.v2ActiveTaskTitle !== this.v2ActiveTaskId ? ` (${this.v2ActiveTaskTitle})` : ""}`,
        );
      }
      if (this.v2OpenTodos > 0) {
        v2Parts.push(`${this.v2OpenTodos} open ${this.v2OpenTodos === 1 ? "todo" : "todos"}`);
      }
      const v2Suffix = v2Parts.length > 0 ? ` · ${v2Parts.join(" · ")}` : "";
      ctx.ui.notify(
        `piqado daemon ${healthText} (${this.client.baseUrl}) · workspace ${this.client.workspace} · ${this.counts.open} open, ${this.counts.blocking} blocking${v2Suffix}`,
        health?.ok || v2Health?.ok ? "info" : "warning",
      );
      return;
    }

    if (!this.client) {
      ctx.ui.notify("piqado is not connected", "error");
      return;
    }

    if (sub === "task") {
      const projectId = this.v2ProjectId ?? (basename(this.client.workspace) || "default");
      const sessionId = this.v2SessionId ?? `pi-${process.pid}-${projectId}`;
      const action = rest[0]?.toLowerCase();

      if (!action || action === "list") {
        try {
          const tasks = await this.client.listTasks(projectId);
          if (tasks.length === 0) {
            ctx.ui.notify(
              `No tasks in project '${projectId}'. Run /piqado task <task-id> [title] to create and activate one.`,
              "info",
            );
            return;
          }
          const lines = tasks.map((t) => {
            const active = t.id === this.v2ActiveTaskId ? "● " : "  ";
            return `${active}${t.id} [${t.status}] ${t.title}`;
          });
          ctx.ui.notify(`piqado tasks (${projectId}):\n${lines.join("\n")}`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to list tasks: ${(err as Error).message}`, "error");
        }
        return;
      }

      if (action === "status") {
        const taskId = rest[1];
        const status = rest[2] as V2TaskStatus | undefined;
        const validStatuses: V2TaskStatus[] = ["open", "in_progress", "done", "archived"];
        if (!taskId || !status || !validStatuses.includes(status)) {
          ctx.ui.notify("Usage: /piqado task status <task-id> <open|in_progress|done|archived>", "warning");
          return;
        }
        try {
          await this.client.attachSession(projectId, sessionId, `pi (${projectId})`, this.client.workspace);
          const updated = await this.client.updateTaskStatus(sessionId, taskId, status);
          await this.syncV2Snapshot();
          ctx.ui.notify(`Updated task '${updated.id}' status to ${updated.status}.`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to update task status: ${(err as Error).message}`, "error");
        }
        return;
      }

      const taskId = rest[0];
      const title = rest.slice(1).join(" ") || taskId;
      try {
        await this.client.attachSession(projectId, sessionId, `pi (${projectId})`, this.client.workspace);
        await this.client.activateTask(projectId, sessionId, taskId, title);
        this.v2ActiveTaskId = taskId;
        this.v2ActiveTaskTitle = title;
        await this.syncV2Snapshot();
        ctx.ui.notify(`Activated piqado task '${taskId}' (${title}).`, "info");
      } catch (err) {
        ctx.ui.notify(`Failed to activate task: ${(err as Error).message}`, "error");
      }
      return;
    }

    if (sub === "todo") {
      const projectId = this.v2ProjectId ?? (basename(this.client.workspace) || "default");
      const action = (rest[0] ?? "list").toLowerCase();

      if (action === "list") {
        const rawFilter = (rest[1] ?? "all").toLowerCase();
        const validFilters: TodoFilter[] = ["all", "active", "unblocked", "blocked", "completed"];
        const filter: TodoFilter = validFilters.includes(rawFilter as TodoFilter) ? (rawFilter as TodoFilter) : "all";
        try {
          const todos = await this.client.listTodos(
            this.v2ActiveTaskId ? { taskId: this.v2ActiveTaskId, filter } : { projectId, filter },
          );
          if (todos.length === 0) {
            ctx.ui.notify(
              `No ${filter} todos${this.v2ActiveTaskId ? ` in task '${this.v2ActiveTaskId}'` : ` in project '${projectId}'`}.`,
              "info",
            );
            return;
          }
          const lines = todos.map((t) => {
            const icon = t.status === "completed" ? "✓" : t.status === "in_progress" ? "●" : "○";
            const parent = t.parent_id ? ` (parent ${t.parent_id})` : "";
            return `${icon} ${t.id} [${t.kind}] ${t.subject}${parent}`;
          });
          ctx.ui.notify(`piqado todos (${filter}):\n${lines.join("\n")}`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to list todos: ${(err as Error).message}`, "error");
        }
        return;
      }

      if (action === "add") {
        const subject = rest.slice(1).join(" ").trim();
        if (!subject) {
          ctx.ui.notify("Usage: /piqado todo add <subject>", "warning");
          return;
        }
        if (!this.v2ActiveTaskId) {
          ctx.ui.notify("No active task. Run /piqado task <task-id> [title] first, then add todos.", "warning");
          return;
        }
        try {
          const created = await this.client.createTodo({
            task_id: this.v2ActiveTaskId,
            subject,
          });
          await this.syncV2Snapshot();
          ctx.ui.notify(`Created todo '${created.id}': ${created.subject}`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to create todo: ${(err as Error).message}`, "error");
        }
        return;
      }

      if (action === "done") {
        const todoId = rest[1];
        if (!todoId) {
          ctx.ui.notify("Usage: /piqado todo done <todo-id>", "warning");
          return;
        }
        try {
          const updated = await this.client.updateTodo(todoId, { status: "completed" });
          await this.syncV2Snapshot();
          ctx.ui.notify(`Marked todo '${updated.id}' completed.`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to complete todo: ${(err as Error).message}`, "error");
        }
        return;
      }

      if (action === "delete") {
        const todoId = rest[1];
        if (!todoId) {
          ctx.ui.notify("Usage: /piqado todo delete <todo-id>", "warning");
          return;
        }
        try {
          await this.client.deleteTodo(todoId);
          await this.syncV2Snapshot();
          ctx.ui.notify(`Deleted todo '${todoId}'.`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to delete todo: ${(err as Error).message}`, "error");
        }
        return;
      }

      if (action === "steps") {
        this.v2CollapseSteps = !this.v2CollapseSteps;
        this.v2ScrollOffset = 0;
        this.activePanel = "todos";
        this.todosNeedsAttention = false;
        this.refreshWidget();
        ctx.ui.notify(
          this.v2CollapseSteps ? "Collapsed runtime steps in Todos panel." : "Expanded runtime steps in Todos panel.",
          "info",
        );
        return;
      }

      if (action === "hide-done" || action === "done") {
        this.v2HideFinished = !this.v2HideFinished;
        this.v2ScrollOffset = 0;
        this.activePanel = "todos";
        this.todosNeedsAttention = false;
        this.refreshWidget();
        ctx.ui.notify(
          this.v2HideFinished ? "Hiding finished todos in Todos panel." : "Showing finished todos in Todos panel.",
          "info",
        );
        return;
      }

      if (action === "scroll") {
        const dir = (rest[1] ?? "down").toLowerCase();
        const maxScroll = Math.max(0, this.visibleTodoCount() - 12);
        if (dir === "up") this.v2ScrollOffset = Math.max(0, this.v2ScrollOffset - 4);
        else if (dir === "down") this.v2ScrollOffset = Math.min(maxScroll, this.v2ScrollOffset + 4);
        else if (dir === "top") this.v2ScrollOffset = 0;
        else if (dir === "bottom") this.v2ScrollOffset = maxScroll;
        this.activePanel = "todos";
        this.todosNeedsAttention = false;
        this.refreshWidget();
        return;
      }

      if (action === "clear") {
        if (!this.v2ActiveTaskId) {
          ctx.ui.notify("No active task to clear.", "warning");
          return;
        }
        try {
          const res = await this.client.clearTodos(this.v2ActiveTaskId);
          await this.syncV2Snapshot();
          ctx.ui.notify(`Cleared ${res.cleared} todos from task '${res.task_id}'.`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to clear todos: ${(err as Error).message}`, "error");
        }
        return;
      }

      ctx.ui.notify(
        "Usage: /piqado todo [list [all|active|unblocked|blocked|completed] | add <subject> | done <id> | delete <id> | steps | hide-done | scroll <up|down|top|bottom> | clear]",
        "info",
      );
      return;
    }

    if (sub === "sync") {
      const projectId = this.v2ProjectId ?? (basename(this.client.workspace) || "default");
      const target = rest[0];
      if (!target || target.toLowerCase() === "providers") {
        try {
          const providers = await this.client.listSyncProviders();
          const summary = providers.length > 0 ? providers.join(", ") : "none registered on daemon";
          ctx.ui.notify(`piqado sync providers: ${summary}`, "info");
        } catch (err) {
          ctx.ui.notify(`Failed to list sync providers: ${(err as Error).message}`, "error");
        }
        return;
      }
      try {
        const report = await this.client.runSync(projectId, target, this.v2ActiveTaskId);
        await this.syncV2Snapshot();
        ctx.ui.notify(
          `Synced '${report.provider}' (${report.project_id}): pulled ${report.pulled}, pushed ${report.pushed}, conflicts ${report.conflicts}.`,
          report.conflicts > 0 ? "warning" : "info",
        );
      } catch (err) {
        ctx.ui.notify(`Sync failed: ${(err as Error).message}`, "error");
      }
      return;
    }

    if (sub === "skills") {
      const skillName = rest[0];
      if (skillName) {
        const detail = await this.client.getMcpSkill(skillName);
        if (!detail) {
          ctx.ui.notify(`Skill '${skillName}' not found on piqado MCP server.`, "warning");
          return;
        }
        const desc = detail.description ? ` — ${detail.description}` : "";
        const digest = detail.digest ? ` (${detail.digest})` : "";
        ctx.ui.notify(`piqado skill '${detail.name}'${desc}${digest}`, "info");
        return;
      }
      const skills = await this.client.listMcpSkills();
      const summary =
        skills.length > 0
          ? skills.map((s) => (s.description ? `${s.name} (${s.description})` : s.name)).join("\n")
          : "none (daemon MCP skills endpoint unavailable)";
      ctx.ui.notify(`piqado MCP 2.0 skills:\n${summary}`, "info");
      return;
    }

    if (sub === "open" || sub === "focus") {
      await this.focusWorkspaceInPiqado(rest[0]);
      return;
    }

    if (sub === "archive") {
      await this.client.rpc("board.archive", {});
      this.counts = { open: 0, blocking: 0 };
      this.totalQuestions = 0;
      this.questions = {};
      this.boardQuestions = [];
      this.knownOpenQuestionCodes.clear();
      this.questionsNeedsAttention = false;
      this.refreshWidget();
      ctx.ui.notify("Archived current piqado workspace board.", "info");
      return;
    }

    if (sub === "context") {
      const boardId = rest[0];
      const result = await this.client.rpc<{
        content?: string;
        summary?: string;
      }>("board.context", {
        ...(boardId ? { boardId } : {}),
      });
      const content =
        typeof result.content === "string"
          ? result.content
          : typeof result.summary === "string"
            ? result.summary
            : JSON.stringify(result, null, 2);
      this.pi.sendMessage({ customType: "piqado-context", content, display: true }, { triggerTurn: false });
      ctx.ui.notify("Added piqado board context to this session.", "info");
      return;
    }

    ctx.ui.notify("Usage: /piqado [status | open | task | todo | sync | skills | archive | context [boardId]]", "info");
  }

  private v2StatusContext(): V2StatusContext {
    return {
      ...(this.v2SessionStatus ? { sessionStatus: this.v2SessionStatus } : {}),
      ...(this.v2ActiveTaskId ? { activeTaskId: this.v2ActiveTaskId } : {}),
      ...(this.v2ActiveTaskTitle ? { activeTaskTitle: this.v2ActiveTaskTitle } : {}),
      ...(this.v2OpenTodos > 0 ? { openTodos: this.v2OpenTodos } : {}),
    };
  }

  private setV2Todos(todos: V2TodoItem[]): void {
    const nextDigest = todos.map((t) => `${t.id}:${t.status}:${t.subject}:${t.parent_id ?? ""}`).join("|");
    if (!this.v2TodosInitialized) {
      this.v2TodosInitialized = true;
      this.v2TodosDigest = nextDigest;
      if (todos.length > 0 && this.activePanel !== "todos") {
        this.todosNeedsAttention = true;
      }
    } else if (nextDigest !== this.v2TodosDigest) {
      this.v2TodosDigest = nextDigest;
      if (this.activePanel !== "todos") {
        this.todosNeedsAttention = true;
      }
    }
    this.v2Todos = todos;
  }

  private computeLayout(theme?: PanelStyle, width?: number): OutputtyWidgetLayout {
    const style = (this.ctx?.ui.theme ?? theme ?? { fg: (_c, text) => text, bold: (text) => text }) as PanelStyle;
    const layout = renderOutputtyWidget(
      {
        activePanel: this.activePanel,
        counts: this.counts,
        questions: this.boardQuestions,
        questionsAttention: this.questionsNeedsAttention,
        questionsScrollOffset: this.questionsScrollOffset,
        todos: this.v2Todos,
        todosAttention: this.todosNeedsAttention,
        collapseSteps: this.v2CollapseSteps,
        hideFinished: this.v2HideFinished,
        todosScrollOffset: this.v2ScrollOffset,
        rules: this.steering?.getRules() ?? [],
        steeringAttention: this.steeringNeedsAttention,
        steeringScrollOffset: this.steeringScrollOffset,
        daemon: this.daemonState,
        v2: this.v2StatusContext(),
        width,
      },
      style,
    );
    this.lastLayout = layout;
    return layout;
  }

  private refreshWidget(): void {
    if (!this.ctx) return;
    const v2 = this.v2StatusContext();
    for (const legacyKey of LEGACY_WIDGET_KEYS) {
      this.ctx.ui.setStatus?.(legacyKey, undefined);
      this.ctx.ui.setWidget?.(legacyKey, undefined);
    }

    const hasWidgetApi = typeof this.ctx.ui.setWidget === "function";
    const statusText = footerStatus(this.counts, this.daemonState, this.ctx.ui.theme, v2);
    this.ctx.ui.setStatus?.(WIDGET_KEY, hasWidgetApi ? undefined : statusText);

    if (!hasWidgetApi) return;
    if (this.panelTui) {
      this.panelTui.requestRender();
      return;
    }
    this.ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => {
      this.panelTui = tui;
      return {
        render: (width?: number) => {
          const layout = this.computeLayout(theme as PanelStyle, width);
          if (typeof width === "number" && width > 0) {
            return layout.lines.map((line) => truncateToWidth(line, width, "…"));
          }
          return layout.lines;
        },
        invalidate: () => {},
        handleMouse: (event: TuiMouseEvent) => this.handleWidgetClick(event),
      };
    });
  }

  private visibleTodoCount(): number {
    const stepKinds = new Set(["step", "review", "fix"]);
    return this.v2Todos.filter((item) => {
      if (this.v2HideFinished && (item.status === "completed" || item.status === "cancelled")) return false;
      if (this.v2CollapseSteps && stepKinds.has(item.kind)) return false;
      return true;
    }).length;
  }

  private togglePanelTab(tab: OutputtyPanelTab): void {
    if (this.activePanel === tab) {
      this.activePanel = null;
    } else {
      this.activePanel = tab;
    }
    if (tab === "questions") this.questionsNeedsAttention = false;
    if (tab === "todos") this.todosNeedsAttention = false;
    if (tab === "steering") this.steeringNeedsAttention = false;
    this.refreshWidget();
  }

  private handleWidgetClick(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const layout = this.lastLayout ?? this.computeLayout();

    if (event.type === "wheel") {
      const delta = event.wheelDelta ?? 0;
      if (delta === 0 || !this.activePanel) return undefined;
      if (this.activePanel === "questions" && layout.questionsLayout && layout.questionsLayout.maxScroll > 0) {
        this.questionsScrollOffset = Math.max(
          0,
          Math.min(layout.questionsLayout.maxScroll, this.questionsScrollOffset + delta),
        );
        this.questionsNeedsAttention = false;
        this.refreshWidget();
        return { handled: true };
      }
      if (this.activePanel === "todos" && layout.todosLayout && layout.todosLayout.maxScroll > 0) {
        this.v2ScrollOffset = Math.max(0, Math.min(layout.todosLayout.maxScroll, this.v2ScrollOffset + delta));
        this.todosNeedsAttention = false;
        this.refreshWidget();
        return { handled: true };
      }
      if (this.activePanel === "steering" && layout.steeringLayout && layout.steeringLayout.maxScroll > 0) {
        this.steeringScrollOffset = Math.max(
          0,
          Math.min(layout.steeringLayout.maxScroll, this.steeringScrollOffset + delta),
        );
        this.steeringNeedsAttention = false;
        this.refreshWidget();
        return { handled: true };
      }
      return undefined;
    }

    if (event.type !== "click" || event.button !== "left" || event.shift || event.alt || event.ctrl) {
      return undefined;
    }

    if (event.y === 0) {
      const { questionsRange, todosRange, steeringRange } = layout.headerBadges;
      if (event.x >= questionsRange[0] && event.x < questionsRange[1]) {
        this.togglePanelTab("questions");
        return { handled: true };
      }
      if (event.x >= todosRange[0] && event.x < todosRange[1]) {
        this.togglePanelTab("todos");
        return { handled: true };
      }
      if (event.x >= steeringRange[0] && event.x < steeringRange[1]) {
        this.togglePanelTab("steering");
        return { handled: true };
      }
      return undefined;
    }

    const bodyIndex = event.y - 1;
    if (bodyIndex < 0) return undefined;

    if (this.activePanel === "questions" && layout.questionsLayout) {
      const qLayout = layout.questionsLayout;
      if (qLayout.aboveRow !== null && bodyIndex === qLayout.aboveRow) {
        this.questionsScrollOffset = Math.max(0, this.questionsScrollOffset - 4);
        this.refreshWidget();
        return { handled: true };
      }
      if (qLayout.belowRow !== null && bodyIndex === qLayout.belowRow) {
        this.questionsScrollOffset = Math.min(qLayout.maxScroll, this.questionsScrollOffset + 4);
        this.refreshWidget();
        return { handled: true };
      }
      const code = qLayout.lineQuestionCodes[bodyIndex] ?? undefined;
      void this.focusWorkspaceInPiqado(code);
      return { handled: true };
    }

    if (this.activePanel === "todos" && layout.todosLayout) {
      const tLayout = layout.todosLayout;
      if (tLayout.toolbarRow !== null && bodyIndex === tLayout.toolbarRow) {
        if (event.x >= tLayout.stepsRange[0] && event.x < tLayout.stepsRange[1]) {
          this.v2CollapseSteps = !this.v2CollapseSteps;
          this.v2ScrollOffset = 0;
          this.todosNeedsAttention = false;
          this.refreshWidget();
          return { handled: true };
        }
        if (event.x >= tLayout.doneRange[0] && event.x < tLayout.doneRange[1]) {
          this.v2HideFinished = !this.v2HideFinished;
          this.v2ScrollOffset = 0;
          this.todosNeedsAttention = false;
          this.refreshWidget();
          return { handled: true };
        }
      }
      if (tLayout.aboveRow !== null && bodyIndex === tLayout.aboveRow) {
        this.v2ScrollOffset = Math.max(0, this.v2ScrollOffset - 6);
        this.refreshWidget();
        return { handled: true };
      }
      if (tLayout.belowRow !== null && bodyIndex === tLayout.belowRow) {
        this.v2ScrollOffset = Math.min(tLayout.maxScroll, this.v2ScrollOffset + 6);
        this.refreshWidget();
        return { handled: true };
      }
      void this.focusWorkspaceInPiqado();
      return { handled: true };
    }

    if (this.activePanel === "steering" && layout.steeringLayout) {
      const sLayout = layout.steeringLayout;
      if (sLayout.aboveRow !== null && bodyIndex === sLayout.aboveRow) {
        this.steeringScrollOffset = Math.max(0, this.steeringScrollOffset - 4);
        this.refreshWidget();
        return { handled: true };
      }
      if (sLayout.belowRow !== null && bodyIndex === sLayout.belowRow) {
        this.steeringScrollOffset = Math.min(sLayout.maxScroll, this.steeringScrollOffset + 4);
        this.refreshWidget();
        return { handled: true };
      }
      const ruleIndex = sLayout.lineRuleIndices[bodyIndex];
      if (typeof ruleIndex === "number" && ruleIndex >= 0 && this.steering) {
        this.steering.toggleRule(ruleIndex + 1);
        this.steeringNeedsAttention = false;
        this.refreshWidget();
        return { handled: true };
      }
    }

    return undefined;
  }

  private async focusWorkspaceInPiqado(code?: string): Promise<void> {
    if (!this.client) {
      this.ctx?.ui.notify("piqado is not connected. Run /piqado status to check daemon state.", "warning");
      return;
    }
    try {
      await this.client.rpc("board.focus", {
        workspace: this.client.workspace,
        ...(code ? { code } : {}),
      });
    } catch (err) {
      this.ctx?.ui.notify(`Failed to open worktree in piqado: ${(err as Error).message}`, "error");
    }
  }

  private removeWidget(): void {
    this.ctx?.ui.setStatus?.(WIDGET_KEY, undefined);
    for (const legacyKey of LEGACY_WIDGET_KEYS) {
      this.ctx?.ui.setStatus?.(legacyKey, undefined);
      this.ctx?.ui.setWidget?.(legacyKey, undefined);
    }
    if (!this.panelTui) return;
    this.ctx?.ui.setWidget?.(WIDGET_KEY, undefined);
    this.panelTui = undefined;
    this.lastLayout = undefined;
  }
}

function formatQuestionFinalPayload(data: Record<string, unknown>): string {
  if (Array.isArray(data.questions) && data.questions.length > 0) {
    return data.questions
      .filter((q): q is Record<string, unknown> => Boolean(q) && typeof q === "object")
      .map((q) => formatQuestionFinal(q))
      .join("\n");
  }
  return formatQuestionFinal(data);
}

function formatQuestionFinal(data: Record<string, unknown>): string {
  if (typeof data.message === "string" && data.message) return data.message;
  const code = typeof data.code === "string" ? data.code : "Q?";
  const question = typeof data.question === "string" ? ` (${data.question})` : "";
  const answer = typeof data.answer === "string" ? data.answer : "";
  const notes = typeof data.notes === "string" && data.notes ? ` — ${data.notes}` : "";
  return `The user answered ${code}${question}: ${answer}${notes}.`;
}

function formatQuestionChanged(data: Record<string, unknown>): string {
  if (typeof data.message === "string" && data.message) return data.message;
  const code = typeof data.code === "string" ? data.code : "Q?";
  const question = typeof data.question === "string" ? ` (${data.question})` : "";
  const answer = typeof data.answer === "string" ? data.answer : "";
  const notes = typeof data.notes === "string" && data.notes ? ` — ${data.notes}` : "";
  return `The user changed their answer to ${code}${question}: ${answer}${notes}.`;
}

function formatQuestionUndone(data: Record<string, unknown>): string {
  if (typeof data.message === "string" && data.message) return data.message;
  const code = typeof data.code === "string" ? data.code : "Q?";
  const question = typeof data.question === "string" ? ` (${data.question})` : "";
  const undone = typeof data.undone === "string" ? data.undone : "";
  const dependents = Array.isArray(data.dependents)
    ? data.dependents.filter((d): d is string => typeof d === "string")
    : [];
  const lines = [
    `The user undid their answer to ${code}${question}${undone ? `; it was: ${undone}` : ""}. ${code} is open again.`,
    ...(dependents.length ? [`${dependents.join(", ")} waited for it and are open again too.`] : []),
    "Find every other answer, question, and piece of work that relied on it, reopen any answer that no longer holds, and correct any work built on the undone answer.",
  ];
  return lines.join("\n");
}

/**
 * Registers the unified Outputty extension (Questions, Todos, Steering) with Pi.
 *
 * @example
 * outputtyExtension(pi);
 */
export default function outputtyExtension(pi: ExtensionAPI, options?: OutputtyExtensionOptions): void {
  new OutputtyBridge(pi, options);
}
