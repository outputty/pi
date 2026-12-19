/**
 * Unified Outputty extension composition root (Onion + CQRS):
 * connects read-only `queries` and void-returning `commands` across Questions, Todos, Steering, and Panel.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { basename } from "node:path";
import { Type } from "typebox";
import { isSubagentChild } from "../lib/shared.ts";
import {
  canonicalWorkspace,
  createPiqadoClient,
  defaultDataDir,
  ensureDaemon,
  readBearerToken,
  resolveBaseUrl,
  type EnsureDaemonOptions,
  type FetchLike,
  type PiqadoClient,
} from "./adapters/piqado-client.ts";
import { createSteeringStore } from "./adapters/steering-store.ts";
import {
  formatBlockingSystemPrompt,
  formatBlockingToolReason,
  isGatedToolCall,
  isMutatingCodemode,
} from "./domain/guard.ts";
import { STEERING_TOOL_NAME } from "./domain/steering.ts";
import { normalizeTodoStatus } from "./domain/todos.ts";
import type { DaemonState } from "./domain/types.ts";
import { createPiqadoCommandHandler } from "./services/commands.ts";
import { createPanelService, type PanelService } from "./services/panel-service.ts";
import { createQuestionsService } from "./services/questions-service.ts";
import { createSteeringService } from "./services/steering-service.ts";
import { createTodosService } from "./services/todos-service.ts";

export { isMutatingCodemode, normalizeTodoStatus };

const PIQADO_MCP_TIMEOUT_SECONDS = 86400;

export interface OutputtyExtensionOptions {
  baseUrl?: string;
  dataDir?: string;
  fetchImpl?: FetchLike;
  ensureDaemon?: (options?: EnsureDaemonOptions) => ReturnType<typeof ensureDaemon>;
  readToken?: (dataDir?: string) => string | undefined;
  reconnectDelayMs?: number;
  env?: Record<string, string | undefined>;
}

const SteeringParamsSchema = Type.Object({
  action: Type.Union([
    Type.Literal("list"),
    Type.Literal("add"),
    Type.Literal("toggle"),
    Type.Literal("remove"),
    Type.Literal("clear"),
  ]),
  rule: Type.Optional(Type.String({ description: "Confirmed persistent rule text for action='add'" })),
  index: Type.Optional(Type.Integer({ minimum: 1, description: "1-based rule index for action='toggle' or 'remove'" })),
  enabled: Type.Optional(Type.Boolean({ description: "Explicit enabled state for action='toggle' (omit to flip)" })),
});

export default function outputtyExtension(pi: ExtensionAPI, options: OutputtyExtensionOptions = {}): void {
  const env = options.env ?? process.env;
  let currentCtx: ExtensionContext | undefined;
  let client: PiqadoClient | undefined;
  let daemonState: DaemonState = "connecting";
  let closeEvents: (() => void) | undefined;
  let closeV2Events: (() => void) | undefined;

  const isChild = () => isSubagentChild(currentCtx, env);
  const steer = (customType: string, content: string) => {
    pi.sendMessage({ customType, display: true, content }, { deliverAs: "steer", triggerTurn: true });
  };
  const notify = (message: string, level: "info" | "warning" | "error") => currentCtx?.ui.notify(message, level);
  const focusWorkspace = async (code?: string) => {
    if (!client) {
      notify("piqado is not connected. Run /piqado status to check daemon state.", "warning");
      return;
    }
    try {
      await client.commands.focusBoard(code);
    } catch (err) {
      notify(`Failed to open worktree in piqado: ${(err as Error).message}`, "error");
    }
  };

  let panelRef: PanelService;
  const refresh = () => panelRef?.commands.refresh(currentCtx, daemonState, isChild());

  const steering = createSteeringService({
    store: createSteeringStore(env),
    appendEntry: (customType, data) => pi.appendEntry?.(customType, data),
    onAttention: () => {
      if (panelRef?.queries.activePanel() === "steering") steering.commands.clearAttention();
      refresh();
    },
  });

  const questions = createQuestionsService({
    getClient: () => client,
    getCwd: () => currentCtx?.cwd,
    onSurfacePanel: () => panelRef?.commands.surfaceQuestions(),
    onChanged: refresh,
    onSteer: steer,
    onNotify: notify,
  });

  const todos = createTodosService({
    getClient: () => client,
    isTodosPanelActive: () => panelRef?.queries.activePanel() === "todos",
    onSteer: steer,
    onChanged: refresh,
  });

  panelRef = createPanelService({
    questions,
    todos,
    steering,
    getCtx: () => currentCtx,
    getDaemonState: () => daemonState,
    focusWorkspace,
    notify,
  });

  const shutdown = async (preserveWidget = false) => {
    closeEvents?.();
    closeEvents = undefined;
    closeV2Events?.();
    closeV2Events = undefined;
    if (!preserveWidget) panelRef.commands.remove(currentCtx);
    questions.commands.reset(currentCtx?.cwd);
    const prevClient = client;
    const prevSessionId = todos.queries.sessionId();
    todos.commands.reset();
    client = undefined;
    if (prevClient && prevSessionId) await prevClient.commands.detachSession(prevSessionId).catch(() => {});
  };

  const start = async (ctx: ExtensionContext) => {
    await shutdown(true);
    currentCtx = ctx;
    if (isSubagentChild(ctx, env)) return;

    const workspace = canonicalWorkspace(ctx.cwd);
    const baseUrl = (options.baseUrl || resolveBaseUrl()).replace(/\/+$/, "");
    const dataDir = options.dataDir || defaultDataDir();
    const daemonResult = await (options.ensureDaemon ?? ensureDaemon)({ baseUrl, fetchImpl: options.fetchImpl });
    if (!daemonResult.ok) {
      if ("missing" in daemonResult && daemonResult.missing) {
        daemonState = { missing: daemonResult.missing };
        ctx.ui.notify(daemonResult.missing, "warning");
      } else {
        const msg = "error" in daemonResult ? daemonResult.error : "Failed to start piqado daemon";
        daemonState = { error: msg };
        ctx.ui.notify(`piqado daemon error: ${msg}`, "error");
      }
      refresh();
      return;
    }

    daemonState = "connected";
    const token = (options.readToken ?? readBearerToken)(dataDir);
    pi.registerMcpServer("piqado", {
      url: `${baseUrl}/mcp`,
      headers: {
        "X-Piqado-Workspace": workspace,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      protocol: "2026-07-28",
      exposure: "direct",
      timeout: PIQADO_MCP_TIMEOUT_SECONDS,
    });

    client = createPiqadoClient({
      baseUrl,
      workspace,
      token,
      fetchImpl: options.fetchImpl,
      reconnectDelayMs: options.reconnectDelayMs,
    });

    closeEvents = client.events.connectBoard(
      (event) => {
        if (daemonState !== "connected") daemonState = "connected";
        void questions.commands.handleEvent(event);
      },
      (err) => {
        daemonState = { error: err.message };
        refresh();
      },
    );

    await questions.commands.sync({ surfaceNewQuestions: true });

    const projectId = basename(workspace) || "default";
    const sessionId = `pi-${process.pid}-${projectId}`;
    await todos.commands.attach(projectId, sessionId, workspace);
    if (todos.queries.sessionAttached()) {
      closeV2Events = client.events.connectV2(
        { project: projectId },
        (event) => void todos.commands.handleEvent(event),
        undefined,
        { onResyncRequired: () => void todos.commands.sync() },
      );
    }
    refresh();
  };

  const onStartOrTree = async (_event: unknown, ctx: ExtensionContext) => {
    panelRef.commands.resetTuiHandle();
    steering.commands.loadSession(ctx);
    await start(ctx);
  };
  pi.on("session_start", onStartOrTree);
  pi.on("session_tree", onStartOrTree);
  pi.on("session_shutdown", async () => shutdown());

  pi.on("before_agent_start", async (event, ctx) => {
    currentCtx = ctx;
    steering.commands.syncDisk();
    if (panelRef.queries.activePanel() === "steering") steering.commands.clearAttention();
    if (!isSubagentChild(ctx, env)) {
      if (questions.queries.counts().open > 0 || questions.queries.isAskPendingSync()) {
        await questions.commands.sync({ surfaceNewQuestions: true });
      }
      refresh();
    }
    const blocks: string[] = [];
    const steeringBlock = steering.queries.promptBlock();
    if (steeringBlock) blocks.push(steeringBlock);
    const blocking = questions.queries.counts().blocking;
    if (blocking > 0) blocks.push(formatBlockingSystemPrompt(blocking, questions.queries.blockingCodesLabel()));
    if (blocks.length === 0) return;
    const joined = blocks.join("\n\n");
    return { systemPrompt: event.systemPrompt ? `${event.systemPrompt}\n\n${joined}` : joined };
  });

  pi.on("session_before_compact", (event) => {
    const block = steering.queries.promptBlock();
    if (!block) return;
    const existing = event.customInstructions?.trim();
    event.customInstructions = existing ? `${existing}\n\n${block}` : block;
  });

  pi.on("tool_call", async (event, ctx) => {
    currentCtx = ctx;
    if (isSubagentChild(ctx, env)) return;
    if (event.toolName === "mcp__piqado__ask") {
      questions.commands.markAskPending();
      return;
    }
    const input = (event.input ?? {}) as Record<string, unknown>;
    if (!isGatedToolCall(event.toolName, input)) return;

    if (questions.queries.counts().blocking > 0 || questions.queries.isAskPendingSync()) {
      await questions.commands.sync({ surfaceNewQuestions: true });
    }
    const blocking = questions.queries.counts().blocking;
    if (blocking > 0) {
      return {
        block: true,
        reason: formatBlockingToolReason(blocking, questions.queries.blockingCodesLabel(), event.toolName),
      };
    }
  });

  pi.on("tool_result", async (event, ctx) => {
    if (isSubagentChild(ctx, env) || !event.toolName.startsWith("mcp__piqado__")) return;
    currentCtx = ctx;
    questions.commands.clearAskPending();
    await questions.commands.sync({ surfaceNewQuestions: true });
    if (
      event.toolName === "mcp__piqado__session_attach" ||
      event.toolName === "mcp__piqado__task_activate" ||
      event.toolName === "mcp__piqado__todo_manage" ||
      event.toolName === "mcp__piqado__sync_run"
    ) {
      await todos.commands.sync();
    }
  });

  pi.on("input", async (event, ctx) => {
    currentCtx = ctx;
    const addressed = questions.queries.parseAddressed(event.text);
    if (!addressed) return { action: "continue" };
    try {
      await questions.commands.submitAddressed(addressed);
    } catch (err) {
      ctx.ui.notify((err as Error).message, "error");
      ctx.ui.setEditorText(event.text);
    }
    return { action: "handled" };
  });

  if (env.PI_SUBAGENT_CHILD === "1") return;

  pi.registerTool?.({
    name: STEERING_TOOL_NAME,
    label: "Session Steering",
    description:
      "Persist or manage session-wide user steering rules stored outside the codebase. Ask user confirmation before adding a new persistent rule.",
    promptSnippet: "Persist confirmed user steering rules outside the codebase across compactions",
    promptGuidelines: [
      "When the user gives a general workflow, process, or style correction/steering instruction (e.g. 'always ...', 'never ...', 'from now on ...'), ask for confirmation before calling `steer_session({ action: 'add', rule })` to persist it outside the codebase.",
    ],
    parameters: SteeringParamsSchema,
    async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
      currentCtx = ctx;
      const params = rawParams as {
        action?: "list" | "add" | "toggle" | "remove" | "clear";
        rule?: string;
        index?: number;
        enabled?: boolean;
      };
      const file = steering.queries.file();
      const snapshot = () => ({ file, rules: steering.queries.activeTexts(), states: steering.queries.rules() });
      if (params.action === "list") {
        const list = steering.queries.rules();
        const text =
          list.length === 0
            ? `No persisted steering rules (file: ${file}).`
            : `Persisted steering rules (${file}):\n${list.map((r, i) => `${i + 1}. [${r.enabled ? "x" : " "}] ${r.text}`).join("\n")}`;
        return { content: [{ type: "text", text }], details: snapshot() };
      }
      if (params.action === "add") {
        const rawRule = typeof params.rule === "string" ? params.rule.replace(/\s+/g, " ").trim() : "";
        const alreadyEnabled = rawRule ? steering.queries.isEnabledRule(rawRule) : false;
        if (rawRule) steering.commands.addRule(rawRule);
        const text = !rawRule
          ? "Cannot add an empty steering rule."
          : !alreadyEnabled
            ? `Saved steering rule to ${file}: "${rawRule}"`
            : `Steering rule already saved in ${file}: "${rawRule}"`;
        return {
          content: [{ type: "text", text }],
          details: { added: Boolean(rawRule && !alreadyEnabled), ...snapshot() },
        };
      }
      if (params.action === "toggle" || params.action === "remove") {
        const before = typeof params.index === "number" ? steering.queries.ruleAt(params.index) : undefined;
        if (before && typeof params.index === "number") {
          if (params.action === "toggle") steering.commands.toggleRule(params.index, params.enabled);
          else steering.commands.removeRule(params.index);
        }
        const after = typeof params.index === "number" ? steering.queries.ruleAt(params.index) : undefined;
        const text =
          params.action === "toggle"
            ? before && after
              ? `Steering rule #${params.index} is now ${after.enabled ? "enabled" : "disabled"}.`
              : `No steering rule at index ${params.index}.`
            : before
              ? `Removed steering rule #${params.index} from ${file}: "${before.text}"`
              : `No steering rule at index ${params.index}.`;
        return {
          content: [{ type: "text", text }],
          details: {
            ...(params.action === "toggle"
              ? { toggled: before && after ? { index: params.index!, enabled: after.enabled } : null }
              : { removed: before?.text ?? null }),
            ...snapshot(),
          },
        };
      }
      steering.commands.clearRules();
      return { content: [{ type: "text", text: `Cleared all steering rules in ${file}.` }], details: snapshot() };
    },
  });

  pi.registerCommand?.("steer", {
    description:
      "Manage persistent session steering rules outside the codebase (/steer <rule> | list | toggle <n> | remove <n> | clear)",
    handler: async (args, ctx) => {
      currentCtx = ctx;
      const trimmed = args.trim();
      const file = steering.queries.file();
      if (!trimmed || trimmed === "list") {
        const list = steering.queries.rules();
        ctx.ui.notify(
          list.length === 0
            ? `No steering rules saved (${file}). Usage: /steer <rule>`
            : `Steering rules (${file}, ~${steering.queries.tokenEstimate()} tok):\n${list.map((r, i) => `${i + 1}. [${r.enabled ? "x" : " "}] ${r.text}`).join("\n")}`,
          "info",
        );
        return;
      }
      if (trimmed === "clear") {
        steering.commands.clearRules();
        ctx.ui.notify(`Cleared steering rules (${file}).`, "info");
        return;
      }
      if (trimmed.startsWith("toggle ") || trimmed.startsWith("remove ")) {
        const isRemove = trimmed.startsWith("remove ");
        const idx = Number(trimmed.slice(7).trim());
        const before = steering.queries.ruleAt(idx);
        if (before) {
          if (isRemove) steering.commands.removeRule(idx);
          else steering.commands.toggleRule(idx);
        }
        const after = isRemove ? undefined : steering.queries.ruleAt(idx);
        ctx.ui.notify(
          before
            ? isRemove
              ? `Removed rule #${idx}: ${before.text}`
              : `Rule #${idx} ${after?.enabled ? "enabled" : "disabled"} (~${steering.queries.tokenEstimate()} tok active).`
            : `Invalid rule index: ${idx}`,
          before ? "info" : "warning",
        );
        return;
      }
      const clean = trimmed.replace(/\s+/g, " ").trim();
      const alreadyEnabled = steering.queries.isEnabledRule(clean);
      steering.commands.addRule(clean);
      ctx.ui.notify(
        `${!alreadyEnabled ? "Saved steering rule" : "Rule already saved"} (~${steering.queries.tokenEstimate()} tok total): ${clean}`,
        "info",
      );
    },
  });

  const handleCommand = createPiqadoCommandHandler({
    getClient: () => client,
    getDaemonState: () => daemonState,
    questions,
    todos,
    panel: panelRef,
    focusWorkspace,
    sendContextMessage: (content) =>
      pi.sendMessage({ customType: "piqado-context", content, display: true }, { triggerTurn: false }),
  });

  pi.registerCommand("piqado", {
    description: "Inspect piqado status or manage v2 tasks, todos, sync, MCP skills, and board archive/context",
    getArgumentCompletions: (prefix: string) =>
      [
        { value: "open", label: "open", description: "Open and focus this worktree in piqado" },
        { value: "status", label: "status", description: "Show daemon, v2 session/task, question, and todo status" },
        { value: "task", label: "task", description: "List, activate, or update v2 tasks on this session" },
        { value: "todo", label: "todo", description: "List, add, complete, or delete v2 hierarchical todos" },
        { value: "sync", label: "sync", description: "List SyncProviders or run a bidirectional sync pass" },
        { value: "skills", label: "skills", description: "List or inspect skills served over MCP 2.0 SEP-2640" },
        { value: "archive", label: "archive", description: "Archive the current workspace board" },
        { value: "context", label: "context", description: "Add board context to this session" },
      ].filter((item) => item.value.startsWith(prefix.trim().toLowerCase())),
    handler: async (args, ctx) => {
      currentCtx = ctx;
      await handleCommand(args, ctx);
    },
  });

  pi.registerCommand("todos", {
    description: "Inspect or toggle piqado hierarchical todos (alias for /piqado todo)",
    handler: async (args, ctx) => {
      currentCtx = ctx;
      await handleCommand(`todo ${args}`.trim(), ctx);
    },
  });

  pi.registerShortcut?.("ctrl+shift+e", {
    description: "Show or collapse runtime steps in Todos panel",
    handler: (ctx) => {
      currentCtx = ctx;
      panelRef.commands.setActivePanel("todos");
      panelRef.commands.resetTodosScroll();
      todos.commands.toggleCollapseSteps();
      const collapsed = todos.queries.isCollapseSteps();
      ctx.ui.notify(
        collapsed ? "Collapsed runtime steps in Todos panel." : "Expanded runtime steps in Todos panel.",
        "info",
      );
    },
  });

  pi.registerShortcut?.("ctrl+shift+h", {
    description: "Show or hide finished todos in Todos panel",
    handler: (ctx) => {
      currentCtx = ctx;
      panelRef.commands.setActivePanel("todos");
      panelRef.commands.resetTodosScroll();
      todos.commands.toggleHideFinished();
      const hidden = todos.queries.isHideFinished();
      ctx.ui.notify(
        hidden ? "Hiding finished todos in Todos panel." : "Showing finished todos in Todos panel.",
        "info",
      );
    },
  });
}
