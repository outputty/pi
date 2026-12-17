/**
 * Hierarchical task list and live progress Pi extension (`todo` tool, `respond` tool, `/todos` modal app, and
 * clickable `aboveEditor` tree overlay).
 *
 * Orchestrated as an XState v5 state machine (`todoAppMachine`) that drives distinct UI pages (`OverlayPage`,
 * `TaskListPage`, `TaskDetailPage`) composed from reusable components under `extensions/todo/`.
 */
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { Type, type TSchema } from "typebox";
import {
  formatTodosCommandOutput,
  renderAgentUpdateEntry,
  renderRespondCall,
  renderRespondResult,
  renderTodoCall,
  renderTodoResult,
} from "./todo/components/agent-update.ts";
import {
  createTodoAppActor,
  selectActiveTaskState,
  selectModalBusy,
  selectSessionTaskState,
  selectStepsCollapsed,
  todoAppMachine,
  type TodoAppActor,
} from "./todo/machine/todo-app.machine.ts";
import { todoModalMachine } from "./todo/machine/modal.machine.ts";
import { taskLifecycleMachine } from "./todo/machine/task-lifecycle.machine.ts";
import { TodoModalApp, type TodoModalResult } from "./todo/pages/modal-app.ts";
import {
  COLLAPSE_KEY_OFF,
  resolveCollapseKey,
  resolveCollapseStepsKey,
  resolveDefaultCollapseSteps,
  resolveRepoWebUrl,
  TodoOverlay,
} from "./todo/pages/overlay.page.ts";
import {
  AGENT_UPDATE_ENTRY_TYPE,
  parentSessionFileOf,
  registerParentBridge,
  resolveParentBridge,
  RESPOND_TOOL_NAME,
  sessionLabelOf,
  unregisterParentBridge,
  type AgentUpdateData,
  type ParentSessionBridge,
} from "./todo/state/bridge.ts";
import {
  buildSteerMessage,
  cloneTaskState,
  formatTaskForEditor,
  parseTaskFromEditor,
  replayFromBranch,
  sanitizeTerminalText,
  STATE_ENTRY_TYPE,
  TOOL_NAME,
  type CreateTaskInput,
  type MutationResult,
  type TaskAction,
  type TaskDetails,
  type TaskMutationParams,
  type TaskState,
} from "./todo/state/task-store.ts";

export { taskLifecycleMachine, todoAppMachine, todoModalMachine };

/** Slash command registered to open the interactive todo modal app (or print the tree in headless/RPC mode). */
export const COMMAND_NAME = "todos" as const;

const STATUS_SCHEMA = Type.Union([
  Type.Literal("pending"),
  Type.Literal("in_progress"),
  Type.Literal("completed"),
  Type.Literal("deleted"),
]);

const FREEFORM_METADATA_SCHEMA = Type.Object(
  {},
  { additionalProperties: true, description: "Optional freeform key-value metadata" },
);

function makeTaskItemSchema(subtasksSchema?: TSchema, stepsSchema?: TSchema) {
  return Type.Object({
    subject: Type.String({ description: "Short imperative task label" }),
    description: Type.Optional(Type.String({ description: "Optional background notes or constraints" })),
    plan: Type.Optional(
      Type.String({
        description: "Plan of what will be done for this item; populate when work actually starts on it",
      }),
    ),
    summary: Type.Optional(
      Type.String({
        description: "Maximally concise one-paragraph outcome (why it was done + what was done)",
      }),
    ),
    codeExample: Type.Optional(
      Type.String({
        description:
          "Optional granular PR-style before/after production code diff (- old / + new with path:line). Never test or documentation changes.",
      }),
    ),
    activeForm: Type.Optional(Type.String({ description: "Present-continuous status text shown while in_progress" })),
    kind: Type.Optional(
      Type.String({
        description:
          "Optional badge tag: planned tasks/subtasks use ticket, layer, plan, ruling, research (or omit); runtime progress items use step (or review/fix under a task/subtask)",
      }),
    ),
    url: Type.Optional(
      Type.String({ description: "Optional HTTP(S) URL for this item (for example, a layer or ticket PR URL)" }),
    ),
    parentId: Type.Optional(Type.Integer({ description: "Existing parent task id to attach this subtask/step under" })),
    blockedBy: Type.Optional(Type.Array(Type.Integer(), { description: "Existing task ids that block this task" })),
    blockedReason: Type.Optional(
      Type.String({ description: "Optional external blocker note when blocked outside the todo tree (e.g. #2399)" }),
    ),
    owner: Type.Optional(Type.String({ description: "Agent or owner handling this task" })),
    metadata: Type.Optional(FREEFORM_METADATA_SCHEMA),
    ...(subtasksSchema ? { subtasks: Type.Optional(subtasksSchema) } : {}),
    ...(stepsSchema ? { steps: Type.Optional(stepsSchema) } : {}),
  });
}

// Three nested inline levels (e.g. ticket -> layer -> step/review) with zero JSON Schema $refs for Gemini compatibility;
// deeper hierarchies can always be attached via parentId.
const LEAF_SUBTASK_SCHEMA = makeTaskItemSchema();
const MID_SUBTASK_SCHEMA = makeTaskItemSchema(Type.Array(LEAF_SUBTASK_SCHEMA), Type.Array(LEAF_SUBTASK_SCHEMA));
const TOP_SUBTASK_SCHEMA = makeTaskItemSchema(Type.Array(MID_SUBTASK_SCHEMA), Type.Array(LEAF_SUBTASK_SCHEMA));

/** TypeBox parameter schema for the `todo` tool. */
export const TodoParamsSchema = Type.Object({
  action: Type.Union([
    Type.Literal("create"),
    Type.Literal("update"),
    Type.Literal("list"),
    Type.Literal("get"),
    Type.Literal("delete"),
    Type.Literal("clear"),
  ]),
  subject: Type.Optional(Type.String({ description: "Short imperative subject (create single or update)" })),
  description: Type.Optional(Type.String({ description: "Optional background notes" })),
  plan: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description: "Plan of what will be done; generate as work starts on this item (null clears)",
    }),
  ),
  summary: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description:
        "Maximally concise one-paragraph outcome recorded on completion: why this task/subtask was done and what was done (null clears)",
    }),
  ),
  codeExample: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description:
        "Optional granular PR-style before/after production code snippet (- old / + new with path:line) when applicable. Never test or doc changes; omit if no production code changed (null clears).",
    }),
  ),
  activeForm: Type.Optional(Type.String({ description: "Present-continuous label shown while in_progress" })),
  kind: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description: "Optional badge tag (ticket, layer, plan, review, fix, ruling, research, step); null clears",
    }),
  ),
  url: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description:
        "Optional HTTP(S) URL for this item (for example, a layer or ticket PR URL; rendered as a clickable link in place of [layer]); null clears",
    }),
  ),
  parentId: Type.Optional(
    Type.Union([Type.Integer(), Type.Null()], {
      description: "Parent task id to nest under (create/update/list); null or 0 promotes to root on update",
    }),
  ),
  blockedBy: Type.Optional(Type.Array(Type.Integer(), { description: "Initial dependency task ids (create)" })),
  addBlockedBy: Type.Optional(Type.Array(Type.Integer(), { description: "Dependency ids to add (update)" })),
  removeBlockedBy: Type.Optional(Type.Array(Type.Integer(), { description: "Dependency ids to remove (update)" })),
  blockedReason: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description: "Optional external blocker note (e.g. 'open blocker #2399'); null clears",
    }),
  ),
  owner: Type.Optional(Type.String({ description: "Owner or subagent name" })),
  metadata: Type.Optional(FREEFORM_METADATA_SCHEMA),
  tasks: Type.Optional(Type.Array(TOP_SUBTASK_SCHEMA, { description: "Batch create multiple tasks/trees at once" })),
  subtasks: Type.Optional(
    Type.Array(MID_SUBTASK_SCHEMA, { description: "Planned subtasks created inline under this task (single create)" }),
  ),
  steps: Type.Optional(
    Type.Array(LEAF_SUBTASK_SCHEMA, {
      description: "Runtime execution steps created inline under this task/subtask (default kind: step)",
    }),
  ),
  id: Type.Optional(Type.Integer({ description: "Task id (update, get, delete)" })),
  status: Type.Optional(STATUS_SCHEMA),
  completeChildren: Type.Optional(
    Type.Boolean({ description: "When updating a parent to completed, also mark its non-deleted subtasks completed" }),
  ),
  includeDeleted: Type.Optional(Type.Boolean({ description: "Include tombstoned deleted tasks in list" })),
  includeSteps: Type.Optional(
    Type.Boolean({ description: "Set false on list to collapse runtime steps under parents" }),
  ),
});

/** TypeBox parameter schema for the live `respond` tool. */
export const RespondParamsSchema = Type.Object({
  message: Type.String({
    description: "Concise progress update, finding, or response shown live to the user while you keep working",
  }),
  label: Type.Optional(
    Type.String({ description: "Optional short sender label (defaults to the current agent or subagent name)" }),
  ),
  taskId: Type.Optional(Type.Integer({ description: "Optional todo item id this update relates to" })),
});

/** Concise prompt snippet exposed to the model. */
export const TODO_PROMPT_SNIPPET =
  "Track high-level stages, just-in-time plans, live subtask progress summaries with production code diffs, and dynamic replanning";

/** Guidance bullets describing planned tasks/subtasks, blockable tickets, runtime steps, and live steering. */
export const TODO_PROMPT_GUIDELINES: string[] = [
  'Distinguish planned **tasks/subtasks** from runtime **steps**: seed high-level planned work up front as tasks (`kind: "ticket"`, `"plan"`, `"research"`, or omitted) and structural subtasks (`kind: "layer"`, `"ruling"`, or omitted). Wire `blockedBy` (for queued task ids) or `blockedReason` (for external blockers) on blocked tickets so the overlay highlights active work in green, next unblocked tasks in yellow, and blocked/done items in gray.',
  'Track actual execution progress during runtime with **steps** (`kind: "step"` or `steps[]`, plus runtime `kind: "review"` and `kind: "fix"` nested under a task/subtask): generate a `plan` as a task/subtask starts (`in_progress` + `activeForm`) and attach runtime steps under it as work unfolds; users can collapse steps separately from tasks/subtasks (`Ctrl+Shift+E` or `[▾ steps]`).',
  "Provide a live progress report by marking each runtime step or subtask `completed` immediately when done with a maximally concise one-paragraph `summary` (why it was done + what was done) and, when production code changed, a granular PR-style before/after `codeExample` (`// path:line` + `- old` / `+ new`). NEVER include test or documentation changes in `codeExample`; omit `codeExample` if no production code changed. When a `layer` or `ticket` opens a PR, record its `url` on that todo item so the overlay shows the clickable PR URL.",
  "Finished tasks should freely influence subsequent todo items: add newly discovered tasks/subtasks/steps, delete unneeded ones, or edit pending items (`subject`, `plan`, `description`, `blockedBy`, `blockedReason`) based on what was learned.",
  'Parallel runtime steps (such as parallel specialist reviewers or scouts) may be `in_progress` concurrently under their shared parent; create an individual `kind: "fix"` or `kind: "step"` todo item for each surviving finding made by a scout, reviewer, or other agent.',
  "Users can click any todo item to inspect its outcome modal or edit a pending item to steer you — follow user-edited plans (`steeredByUser`), unblock the happy path, and add a step to the current layer (or a new layer with a new step) as needed.",
];

/** Guidance bullets for the live `respond` tool available to agents and subagents. */
export const RESPOND_PROMPT_GUIDELINES: string[] = [
  "Use `respond` to send concise live progress updates, findings, or direct replies to the user while you keep working without ending your turn.",
  "Both main agents and background subagents (`reviewer`, `oracle`, `scout`) can call `respond`; pass `taskId` when an update relates to a specific todo item.",
];

function isStaleCtxError(error: unknown): boolean {
  return /stale after session replacement/.test(String(error));
}

function sessionIdOf(ctx: Partial<ExtensionContext> | undefined): string {
  const manager = ctx?.sessionManager as { getSessionId?: () => string; getSessionFile?: () => string } | undefined;
  return manager?.getSessionId?.() ?? manager?.getSessionFile?.() ?? "";
}

function sessionFileOf(ctx: Partial<ExtensionContext> | undefined): string | undefined {
  const manager = ctx?.sessionManager as { getSessionFile?: () => string | undefined } | undefined;
  const file = manager?.getSessionFile?.();
  return typeof file === "string" && file.trim().length > 0 ? file : undefined;
}

function attachDefaultOwnerToCreateItems(items: readonly CreateTaskInput[], owner: string): CreateTaskInput[] {
  return items.map((item) => ({
    ...item,
    ...(item.owner ? {} : { owner }),
    ...(item.subtasks ? { subtasks: attachDefaultOwnerToCreateItems(item.subtasks, owner) } : {}),
    ...(item.steps ? { steps: attachDefaultOwnerToCreateItems(item.steps, owner) } : {}),
  }));
}

function withCallerOwner(action: TaskAction, params: TaskMutationParams, callerLabel?: string): TaskMutationParams {
  if (action !== "create" || !callerLabel) return params;
  if (Array.isArray(params.tasks)) {
    return { ...params, tasks: attachDefaultOwnerToCreateItems(params.tasks, callerLabel) };
  }
  return {
    ...params,
    ...(params.owner ? {} : { owner: callerLabel }),
    ...(params.subtasks ? { subtasks: attachDefaultOwnerToCreateItems(params.subtasks, callerLabel) } : {}),
    ...(params.steps ? { steps: attachDefaultOwnerToCreateItems(params.steps, callerLabel) } : {}),
  };
}

/** Normalizes double-encoded JSON array strings for `tasks`, `subtasks`, or `steps` before schema validation. */
export function prepareTodoArguments(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const copy = { ...(raw as Record<string, unknown>) };
  for (const field of ["tasks", "subtasks", "steps"] as const) {
    if (typeof copy[field] !== "string") continue;
    try {
      const parsed = JSON.parse(copy[field]);
      if (Array.isArray(parsed)) copy[field] = parsed;
    } catch {
      // Leave invalid string for TypeBox validation to report clearly.
    }
  }
  return copy;
}

/** Parses an optional numeric task id from `/todos <id>` command arguments (accepts `#4` or `4`). */
export function parseTodosCommandArg(args: string | undefined): number | undefined {
  if (!args) return undefined;
  const match = /^#?(\d+)$/.exec(args.trim());
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Registers the XState-driven `todo` extension: `todo` & `respond` tools, `/todos` modal app, `aboveEditor` overlay
 * page, parent-child subagent bridge, collapse shortcuts, and session lifecycle hooks.
 */
export default function orchestrateTodo(pi: ExtensionAPI): TodoAppActor {
  const appActor = createTodoAppActor({ collapseSteps: resolveDefaultCollapseSteps() });
  let activeCtx: ExtensionContext | undefined;
  let uiCtx: ExtensionUIContext | undefined;
  let overlay: TodoOverlay | undefined;
  let activeModal: TodoModalApp | undefined;
  let activeBridge: ParentSessionBridge | undefined;

  const getState = (id: string): TaskState => selectSessionTaskState(appActor.getSnapshot(), id);
  const getRenderState = (): TaskState => selectActiveTaskState(appActor.getSnapshot());

  const persistSnapshot = (action: TaskAction, params: Record<string, unknown>, state: TaskState): void => {
    if (typeof pi.appendEntry !== "function") return;
    const snapshot = cloneTaskState(state);
    const details: TaskDetails = {
      action,
      params,
      tasks: snapshot.tasks,
      nextId: snapshot.nextId,
    };
    pi.appendEntry(STATE_ENTRY_TYPE, details);
  };

  const refreshOverlay = (): void => {
    activeModal?.requestRefresh();
    if (!uiCtx) return;
    const snap = appActor.getSnapshot();
    const hasVisible = snap.matches({ lifecycle: { active: "populated" } });
    if (!overlay && !hasVisible) return;
    overlay ??= new TodoOverlay(
      getRenderState,
      (taskId) => {
        if (!activeCtx) return;
        void openTodoModal(activeCtx, taskId);
      },
      { getRepoCwd: () => activeCtx?.cwd ?? process.cwd(), actor: appActor },
    );
    overlay.setUICtx(uiCtx);
    overlay.update();
  };

  const applyLocalMutation = (
    id: string,
    action: TaskAction,
    params: TaskMutationParams,
    options: { callerLabel?: string; foreground?: boolean } = {},
  ): MutationResult => {
    const normalizedParams = withCallerOwner(action, params, options.callerLabel);
    appActor.send({
      type: "MUTATE",
      sessionId: id,
      action,
      params: normalizedParams,
      foreground: options.foreground,
    });
    const snap = appActor.getSnapshot();
    const result = snap.context.lastMutation!.result;
    if (result.changed) {
      persistSnapshot(action, normalizedParams as unknown as Record<string, unknown>, result.state);
      if (id === snap.context.activeSessionId) refreshOverlay();
    }
    return result;
  };

  const registerForegroundBridge = (ctx: ExtensionContext, id: string): void => {
    if (!ctx.hasUI || parentSessionFileOf(ctx)) return;
    const sessionFile = sessionFileOf(ctx);
    if (activeBridge && activeBridge.sessionId === id && activeBridge.sessionFile === sessionFile) return;
    if (activeBridge) unregisterParentBridge(activeBridge);
    activeBridge = {
      sessionId: id,
      sessionFile,
      executeTodo: (action, params, callerLabel) => applyLocalMutation(id, action, params, { callerLabel }),
      emitAgentUpdate: (data) => {
        if (typeof pi.appendEntry === "function") pi.appendEntry(AGENT_UPDATE_ENTRY_TYPE, data);
      },
    };
    registerParentBridge(activeBridge);
  };

  const sendSteeringMessage = async (ctx: ExtensionContext, text: string): Promise<void> => {
    if (typeof pi.sendUserMessage !== "function") return;
    const options = ctx.isIdle() ? undefined : ({ deliverAs: "steer" } as const);
    await pi.sendUserMessage(text, options);
  };

  const editAndSteerTask = async (ctx: ExtensionContext, sessionId: string, taskId: number): Promise<void> => {
    try {
      const before = getState(sessionId).tasks.find((entry) => entry.id === taskId && entry.status !== "deleted");
      if (!before) return;
      const editedRaw = await ctx.ui.editor(
        `Edit todo #${before.id} (${before.status}) — save to steer agent`,
        formatTaskForEditor(before),
      );
      if (editedRaw === undefined) return;

      const parsed = parseTaskFromEditor(editedRaw, before);
      const hasChanges =
        parsed.subject !== before.subject ||
        (parsed.plan ?? undefined) !== (before.plan ?? undefined) ||
        (parsed.description ?? undefined) !== (before.description ?? undefined);
      if (!hasChanges) {
        ctx.ui.notify(`No changes to todo #${before.id}.`, "info");
        return;
      }

      const updateParams: TaskMutationParams = {
        action: "update",
        id: before.id,
        subject: parsed.subject,
        plan: parsed.plan ?? null,
        description: parsed.description ?? "",
        steeredByUser: true,
      };
      const mutated = applyLocalMutation(sessionId, "update", updateParams);
      if (mutated.error) {
        ctx.ui.notify(mutated.error, "error");
        return;
      }
      const after = mutated.state.tasks.find((entry) => entry.id === before.id) ?? before;
      await sendSteeringMessage(ctx, buildSteerMessage(before, after, false));
      ctx.ui.notify(`Updated todo #${before.id} and sent steering update.`, "info");
    } finally {
      appActor.send({ type: "ACTION_COMPLETE" });
    }
  };

  const deleteAndSteerTask = async (ctx: ExtensionContext, sessionId: string, taskId: number): Promise<void> => {
    try {
      const before = getState(sessionId).tasks.find((entry) => entry.id === taskId && entry.status !== "deleted");
      if (!before) return;
      const confirmed = await ctx.ui.confirm(
        `Drop todo #${before.id}?`,
        `Remove "${before.subject}" and steer the agent to skip it?`,
      );
      if (!confirmed) return;

      const deleteParams: TaskMutationParams = { action: "delete", id: before.id };
      const mutated = applyLocalMutation(sessionId, "delete", deleteParams);
      if (mutated.error) {
        ctx.ui.notify(mutated.error, "error");
        return;
      }
      await sendSteeringMessage(ctx, buildSteerMessage(before, before, true));
      ctx.ui.notify(`Dropped todo #${before.id} and steered agent.`, "info");
    } finally {
      appActor.send({ type: "ACTION_COMPLETE" });
    }
  };

  const openTodoModal = async (ctx: ExtensionContext, initialTaskId?: number): Promise<void> => {
    if (selectModalBusy(appActor.getSnapshot()) || !ctx.hasUI) return;
    const sessionId = sessionIdOf(ctx);
    const visible = getState(sessionId).tasks.filter((task) => task.status !== "deleted");
    if (visible.length === 0) {
      ctx.ui.notify("No todos on the current branch.", "info");
      return;
    }
    if (ctx.mode !== "tui" || typeof ctx.ui.custom !== "function") {
      ctx.ui.notify(
        formatTodosCommandOutput(getState(sessionId), { repoWebUrl: resolveRepoWebUrl(ctx.cwd ?? process.cwd()) }),
        "info",
      );
      return;
    }

    appActor.send({ type: "OPEN_MODAL", sessionId, taskId: initialTaskId });
    let result: TodoModalResult = { action: "close" };
    try {
      const repoWebUrl = resolveRepoWebUrl(ctx.cwd ?? process.cwd());
      const initialStepsCollapsed = selectStepsCollapsed(appActor.getSnapshot());
      result = await ctx.ui.custom<TodoModalResult>(
        (tui, theme, keybindings, done) => {
          const modal = new TodoModalApp({
            getState: () => getState(sessionId),
            tui,
            theme,
            keybindings,
            initialTaskId,
            initialStepsCollapsed,
            repoWebUrl,
            done,
          });
          activeModal = modal;
          return {
            render: (width) => modal.render(width),
            invalidate: () => modal.invalidate(),
            handleInput: (data) => modal.handleInput(data),
            handleMouse: (event) => modal.handleMouse(event),
            dispose: () => {
              modal.dispose();
              if (activeModal === modal) activeModal = undefined;
            },
          };
        },
        {
          overlay: true,
          overlayOptions: { anchor: "center", width: "86%", maxHeight: "88%" },
        },
      );
    } finally {
      activeModal = undefined;
    }

    if (result.action === "edit") {
      appActor.send({ type: "MODAL_EDIT", sessionId, taskId: result.taskId });
      await editAndSteerTask(ctx, sessionId, result.taskId);
    } else if (result.action === "delete") {
      appActor.send({ type: "MODAL_DELETE", sessionId, taskId: result.taskId });
      await deleteAndSteerTask(ctx, sessionId, result.taskId);
    } else {
      appActor.send({ type: "MODAL_CLOSE" });
    }
  };

  const replayAndRefresh = (ctx: ExtensionContext): void => {
    let isForeground = false;
    try {
      const id = sessionIdOf(ctx);
      const currentActive = appActor.getSnapshot().context.activeSessionId;
      isForeground = id === currentActive;
      appActor.send({ type: "SESSION_HYDRATE", sessionId: id, state: replayFromBranch(ctx), foreground: isForeground });
      if (isForeground && ctx.hasUI) {
        activeCtx = ctx;
        uiCtx = ctx.ui;
        registerForegroundBridge(ctx, id);
      }
    } catch (error) {
      if (!isStaleCtxError(error)) throw error;
    }
    if (isForeground) refreshOverlay();
  };

  if (typeof pi.registerEntryRenderer === "function") {
    pi.registerEntryRenderer<AgentUpdateData>(AGENT_UPDATE_ENTRY_TYPE, (entry, options, theme) =>
      renderAgentUpdateEntry(entry, options, theme),
    );
  }

  pi.registerTool({
    name: TOOL_NAME,
    label: "Todo",
    description:
      "Manage a hierarchical task list with live progress tracking. Start with high-level stages (tickets, layers, phases), populate `plan` as work starts on each item, complete small subtasks with a maximally concise one-paragraph `summary` (why + what) and granular before/after production `codeExample` when applicable (never tests/docs), and freely add/edit/delete subsequent items as finished tasks inform next steps. Reviewer subagents also add todo items directly onto the parent session's live todo tree.",
    promptSnippet: TODO_PROMPT_SNIPPET,
    promptGuidelines: TODO_PROMPT_GUIDELINES,
    parameters: TodoParamsSchema,
    prepareArguments: prepareTodoArguments,

    async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
      const params = rawParams as TaskMutationParams;
      const id = sessionIdOf(ctx);
      const parentBridge = resolveParentBridge(ctx, id);
      if (parentBridge) {
        const result = parentBridge.executeTodo(params.action as TaskAction, params, sessionLabelOf(ctx, "subagent"));
        const snapshot = cloneTaskState(result.state);
        const details: TaskDetails = {
          action: params.action,
          params: rawParams as Record<string, unknown>,
          tasks: snapshot.tasks,
          nextId: snapshot.nextId,
          ...(result.error ? { error: result.error } : {}),
        };
        return {
          content: [{ type: "text", text: result.text }],
          details,
        };
      }

      const activeId = appActor.getSnapshot().context.activeSessionId;
      const isForeground = Boolean(ctx.hasUI && (activeId === "" || id === activeId));
      if (isForeground) {
        activeCtx = ctx;
        uiCtx = ctx.ui;
        registerForegroundBridge(ctx, id);
      }
      const result = applyLocalMutation(id, params.action as TaskAction, params, { foreground: isForeground });
      const snapshot = cloneTaskState(result.state);
      const details: TaskDetails = {
        action: params.action,
        params: rawParams as Record<string, unknown>,
        tasks: snapshot.tasks,
        nextId: snapshot.nextId,
        ...(result.error ? { error: result.error } : {}),
      };
      return {
        content: [{ type: "text", text: result.text }],
        details,
      };
    },

    renderCall(args, theme) {
      return renderTodoCall(args as Partial<TaskMutationParams>, theme, getRenderState());
    },

    renderResult(result, _opts, theme, context) {
      return renderTodoResult(result, theme, context?.isError);
    },
  });

  pi.registerTool({
    name: RESPOND_TOOL_NAME,
    label: "Respond",
    description:
      "Send a live progress update, finding, or response directly to the user in the chat while continuing to work without ending your turn. Works from both main agents and background subagents (reviewers, oracle, scouts).",
    promptSnippet: "Send a live progress update or response to the user while continuing to work",
    promptGuidelines: RESPOND_PROMPT_GUIDELINES,
    parameters: RespondParamsSchema,

    async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
      const params = rawParams as { message?: string; label?: string; taskId?: number };
      const message = typeof params.message === "string" ? params.message.trim() : "";
      if (!message) {
        return { content: [{ type: "text", text: "Error: message required for respond" }], details: {} };
      }

      const id = sessionIdOf(ctx);
      const parentBridge = resolveParentBridge(ctx, id);
      const defaultSender = parentBridge ? sessionLabelOf(ctx, "subagent") : sessionLabelOf(ctx, "agent");
      const sender =
        typeof params.label === "string" && params.label.trim() ? sanitizeTerminalText(params.label) : defaultSender;
      const taskId = Number.isSafeInteger(params.taskId) && (params.taskId as number) > 0 ? params.taskId : undefined;
      const payload: AgentUpdateData = {
        sender,
        message,
        ...(taskId !== undefined ? { taskId } : {}),
        timestamp: Date.now(),
      };

      if (parentBridge) {
        parentBridge.emitAgentUpdate(payload);
      } else if (typeof pi.appendEntry === "function") {
        pi.appendEntry(AGENT_UPDATE_ENTRY_TYPE, payload);
      }

      return {
        content: [{ type: "text", text: `Delivered live update to user as ${sender}.` }],
        details: payload,
      };
    },

    renderCall(args, theme) {
      return renderRespondCall(args as { message?: string; label?: string; taskId?: number }, theme);
    },

    renderResult(result, _opts, theme, context) {
      return renderRespondResult(result, theme, context?.isError);
    },
  });

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand(COMMAND_NAME, {
      description: "Inspect the hierarchical todo tree, view task outcomes/diffs, or edit pending items to steer",
      handler: async (args, ctx) => {
        if (!ctx.hasUI) return;
        const requestedId = parseTodosCommandArg(args);
        if (ctx.mode === "tui" && typeof ctx.ui.custom === "function") {
          await openTodoModal(ctx, requestedId);
          return;
        }
        ctx.ui.notify(
          formatTodosCommandOutput(getState(sessionIdOf(ctx)), {
            repoWebUrl: resolveRepoWebUrl(ctx.cwd ?? process.cwd()),
          }),
          "info",
        );
      },
    });
  }

  const collapseKey = resolveCollapseKey();
  if (collapseKey !== COLLAPSE_KEY_OFF && typeof pi.registerShortcut === "function") {
    pi.registerShortcut(collapseKey as KeyId, {
      description: "Collapse or expand the todo tree overlay",
      handler: (ctx) => {
        if (!ctx.hasUI || !overlay?.isRegistered()) return;
        overlay.toggleCollapse();
      },
    });
  }

  const collapseStepsKey = resolveCollapseStepsKey();
  if (
    collapseStepsKey !== COLLAPSE_KEY_OFF &&
    collapseStepsKey !== collapseKey &&
    typeof pi.registerShortcut === "function"
  ) {
    pi.registerShortcut(collapseStepsKey as KeyId, {
      description: "Collapse or expand runtime todo steps under tasks and subtasks",
      handler: (ctx) => {
        if (!ctx.hasUI || !overlay?.isRegistered()) return;
        overlay.toggleStepsCollapse();
      },
    });
  }

  pi.on("session_start", async (_event, ctx) => {
    let id: string;
    let replayed: TaskState;
    try {
      id = sessionIdOf(ctx);
      replayed = replayFromBranch(ctx);
    } catch (error) {
      if (isStaleCtxError(error)) return;
      throw error;
    }
    const activeId = appActor.getSnapshot().context.activeSessionId;
    const isChild = Boolean(parentSessionFileOf(ctx));
    const isForeground = Boolean(ctx.hasUI && !isChild && (activeId === "" || id === activeId));
    appActor.send({ type: "SESSION_START", sessionId: id, state: replayed, foreground: isForeground });
    if (isForeground) {
      activeCtx = ctx;
      uiCtx = ctx.ui;
      registerForegroundBridge(ctx, id);
      refreshOverlay();
    }
  });

  pi.on("session_compact", async (_event, ctx) => {
    replayAndRefresh(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    replayAndRefresh(ctx);
  });

  pi.on("tool_execution_end", async (event) => {
    if (event.toolName !== TOOL_NAME || event.isError) return;
    refreshOverlay();
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    let id: string;
    try {
      id = sessionIdOf(ctx);
    } catch (error) {
      if (!isStaleCtxError(error)) throw error;
      id = "";
    }
    const activeId = appActor.getSnapshot().context.activeSessionId;
    const isForeground = id === "" || id === activeId;
    if (isForeground) {
      if (activeBridge) {
        unregisterParentBridge(activeBridge);
        activeBridge = undefined;
      }
      activeCtx = undefined;
      uiCtx = undefined;
      activeModal?.dispose();
      activeModal = undefined;
      try {
        overlay?.dispose();
      } finally {
        overlay = undefined;
      }
    }
    appActor.send({ type: "SESSION_SHUTDOWN", sessionId: id });
  });

  return appActor;
}
