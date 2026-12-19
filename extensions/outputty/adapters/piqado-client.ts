/**
 * HTTP + SSE + MCP adapter for piqado split strictly into read-only `queries`, void-returning `commands`,
 * and `events` streams (zero classes, zero mixed command/query methods).
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  BoardRecord,
  BoardStatus,
  CreateTodoInput,
  HealthStatus,
  McpSkillDetail,
  McpSkillSummary,
  PiqadoEvent,
  SyncRunReport,
  TodoFilter,
  UpdateTodoInput,
  V2EventScope,
  V2Session,
  V2SessionSnapshot,
  V2Task,
  V2TaskSnapshot,
  V2TaskStatus,
  V2TodoItem,
} from "../domain/types.ts";

export const DEFAULT_PIQADO_URL = "http://127.0.0.1:4191";

export const INSTALL_INSTRUCTIONS =
  "Install piqado (e.g. `cargo install piqado` or download from https://github.com/outputty/piqado) so `piqado` is on your PATH, then run `/piqado status` or restart Pi.";

export type FetchLike = typeof fetch;
export type SpawnDaemonFn = () => Promise<{ ok: true } | { ok: false; missing?: string; error?: string }>;

export interface EnsureDaemonOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  spawnDaemon?: SpawnDaemonFn;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export type EnsureDaemonResult =
  { ok: true; started: boolean } | { ok: false; missing: string } | { ok: false; error: string };

export interface PiqadoClientOptions {
  baseUrl: string;
  workspace: string;
  token?: string;
  fetchImpl?: FetchLike;
  reconnectDelayMs?: number;
}

interface RawMcpSkill {
  name?: string;
  description?: string;
  uri?: string;
  digest?: string;
  frontmatter?: { name?: string; description?: string };
  resources?: Array<{ uri?: string; digest?: string; size?: number }>;
}

function normalizeMcpSkill(raw: RawMcpSkill): McpSkillDetail | undefined {
  const name = raw.frontmatter?.name ?? raw.name;
  if (!name) return undefined;
  const description = raw.frontmatter?.description ?? raw.description;
  const digest = raw.digest ?? raw.resources?.[0]?.digest;
  return {
    name,
    ...(description ? { description } : {}),
    ...(raw.uri ? { uri: raw.uri } : {}),
    ...(digest ? { digest } : {}),
  };
}

/** Pure path query resolving canonical workspace realpath, falling back to `cwd`. */
export function canonicalWorkspace(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

/** Pure OS local data directory query for piqado. */
export function defaultDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", "piqado");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "piqado");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "piqado");
}

/** Pure credential query reading the piqado bearer token from env or dataDir. */
export function readBearerToken(dataDir: string = defaultDataDir()): string | undefined {
  const envToken = process.env.PIQADO_TOKEN?.trim();
  if (envToken) return envToken;
  for (const name of ["daemon.token", "token"]) {
    const tokenPath = join(dataDir, name);
    if (!existsSync(tokenPath)) continue;
    try {
      const token = readFileSync(tokenPath, "utf8").trim();
      if (token) return token;
    } catch {
      // Try next candidate.
    }
  }
  return undefined;
}

/** Pure base URL query from `PIQADO_URL` or default loopback address. */
export function resolveBaseUrl(): string {
  return (process.env.PIQADO_URL || DEFAULT_PIQADO_URL).replace(/\/+$/, "");
}

export async function spawnPiqadoDaemon(): Promise<{ ok: true } | { ok: false; missing?: string; error?: string }> {
  return new Promise((resolve) => {
    try {
      const child = spawn("piqado", ["daemon"], { detached: true, stdio: "ignore" });
      let settled = false;
      const settle = (result: { ok: true } | { ok: false; missing?: string; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      child.once("error", (err: NodeJS.ErrnoException) =>
        settle(
          err.code === "ENOENT" ? { ok: false, missing: INSTALL_INSTRUCTIONS } : { ok: false, error: err.message },
        ),
      );
      child.once("spawn", () => {
        child.unref();
        settle({ ok: true });
      });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      resolve(e.code === "ENOENT" ? { ok: false, missing: INSTALL_INSTRUCTIONS } : { ok: false, error: e.message });
    }
  });
}

async function healthGet(
  baseUrl: string,
  path: string,
  fetchImpl: FetchLike,
): Promise<Record<string, unknown> | undefined> {
  try {
    const res = await fetchImpl(`${baseUrl}${path}`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return undefined;
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export async function ensureDaemon(options: EnsureDaemonOptions = {}): Promise<EnsureDaemonResult> {
  const baseUrl = (options.baseUrl || resolveBaseUrl()).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const spawnDaemon = options.spawnDaemon ?? spawnPiqadoDaemon;
  const timeoutMs = options.timeoutMs ?? 3000;
  const pollIntervalMs = options.pollIntervalMs ?? 150;

  if (await healthGet(baseUrl, "/health", fetchImpl)) return { ok: true, started: false };

  const launched = await spawnDaemon();
  if (!launched.ok) {
    if ("missing" in launched && launched.missing) return { ok: false, missing: launched.missing };
    return {
      ok: false,
      error: "error" in launched && launched.error ? launched.error : "Failed to start piqado daemon",
    };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await healthGet(baseUrl, "/health", fetchImpl)) return { ok: true, started: true };
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  return { ok: false, error: `piqado daemon did not become healthy at ${baseUrl} within ${timeoutMs}ms` };
}

/** Pure SSE frame parser invoking `onEvent` per complete frame and returning remaining unparsed buffer. */
export function parseSseChunk(buffer: string, onEvent: (event: PiqadoEvent) => void): string {
  const normalized = buffer.replace(/\r\n/g, "\n");
  let rest = normalized;
  let idx = rest.indexOf("\n\n");

  while (idx !== -1) {
    const block = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    idx = rest.indexOf("\n\n");

    let eventType = "message";
    let eventId: string | undefined;
    const dataLines: string[] = [];

    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventType = value || "message";
      else if (field === "id") eventId = value || undefined;
      else if (field === "data") dataLines.push(value);
    }

    if (dataLines.length === 0) continue;
    const rawData = dataLines.join("\n");
    try {
      const parsed = JSON.parse(rawData) as Record<string, unknown>;
      const type = typeof parsed.type === "string" && eventType === "message" ? parsed.type : eventType;
      onEvent({ type, ...(eventId ? { id: eventId } : {}), data: parsed });
    } catch {
      onEvent({ type: eventType, ...(eventId ? { id: eventId } : {}), data: { raw: rawData } });
    }
  }
  return rest;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function errorMessageFrom(body: Record<string, unknown>, fallback: string): string {
  if (typeof body.message === "string") return body.message;
  if (typeof body.error === "string") return body.error;
  if (typeof (body.error as { message?: string } | undefined)?.message === "string") {
    return (body.error as { message: string }).message;
  }
  return fallback;
}

export interface PiqadoQueries {
  health(): Promise<HealthStatus | undefined>;
  v2Health(): Promise<HealthStatus | undefined>;
  board(): Promise<BoardRecord>;
  boardStatus(): Promise<BoardStatus>;
  boardContext(boardId?: string): Promise<{ content?: string; summary?: string }>;
  sessionSnapshot(sessionId: string): Promise<V2SessionSnapshot>;
  taskSnapshot(taskId: string): Promise<V2TaskSnapshot>;
  tasks(projectId: string): Promise<V2Task[]>;
  todos(options: {
    taskId?: string;
    projectId?: string;
    filter?: TodoFilter;
    includeSteps?: boolean;
  }): Promise<V2TodoItem[]>;
  syncProviders(): Promise<string[]>;
  mcpSkills(): Promise<McpSkillSummary[]>;
  mcpSkill(nameOrUri: string): Promise<McpSkillDetail | undefined>;
  lastAttachedSession(): V2Session | undefined;
  lastUpdatedTask(): V2Task | undefined;
  lastCreatedTodo(): V2TodoItem | undefined;
  lastUpdatedTodo(): V2TodoItem | undefined;
  lastDeletedTodo(): { deleted: boolean; todo_id: string } | undefined;
  lastClearedTodos(): { cleared: number; task_id: string } | undefined;
  lastSyncReport(): SyncRunReport | undefined;
}

export interface PiqadoCommands {
  attachSession(projectId: string, sessionId: string, name?: string, repoRoot?: string): Promise<void>;
  detachSession(sessionId: string): Promise<void>;
  heartbeatSession(sessionId: string): Promise<void>;
  updateTaskStatus(sessionId: string, taskId: string, status: V2TaskStatus): Promise<void>;
  activateTask(projectId: string, sessionId: string, taskId: string, title?: string): Promise<void>;
  createTodo(input: CreateTodoInput): Promise<void>;
  createTodoBatch(taskId: string, tasks: CreateTodoInput[]): Promise<void>;
  clearTodos(taskId: string): Promise<void>;
  updateTodo(todoId: string, input: UpdateTodoInput): Promise<void>;
  deleteTodo(todoId: string): Promise<void>;
  runSync(projectId: string, provider: string, defaultTaskId?: string): Promise<void>;
  answerQuestion(code: string, answer: string, notes?: string): Promise<void>;
  askQuestion(code: string, text: string): Promise<void>;
  focusBoard(code?: string): Promise<void>;
  archiveBoard(): Promise<void>;
}

export interface PiqadoEvents {
  connectV2(
    scope: V2EventScope,
    onEvent: (event: PiqadoEvent) => void,
    onError?: (err: Error) => void,
    options?: { lastEventId?: string; onResyncRequired?: (data: Record<string, unknown>) => void },
  ): () => void;
  connectBoard(onEvent: (event: PiqadoEvent) => void, onError?: (err: Error) => void): () => void;
}

export interface PiqadoClient {
  readonly baseUrl: string;
  readonly workspace: string;
  readonly token?: string;
  readonly queries: PiqadoQueries;
  readonly commands: PiqadoCommands;
  readonly events: PiqadoEvents;
}

/** Creates an HTTP + SSE + MCP client split strictly into read-only `queries`, void `commands`, and `events`. */
export function createPiqadoClient(options: PiqadoClientOptions): PiqadoClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const workspace = options.workspace;
  const token = options.token;
  const fetchImpl = options.fetchImpl ?? fetch;
  const reconnectDelayMs = options.reconnectDelayMs ?? 1000;
  let mcpSessionId: string | null | undefined;

  let latestAttachedSession: V2Session | undefined;
  let latestUpdatedTask: V2Task | undefined;
  let latestCreatedTodo: V2TodoItem | undefined;
  let latestUpdatedTodo: V2TodoItem | undefined;
  let latestDeletedTodo: { deleted: boolean; todo_id: string } | undefined;
  let latestClearedTodos: { cleared: number; task_id: string } | undefined;
  let latestSyncReport: SyncRunReport | undefined;

  const headers = (extra?: Record<string, string>): Record<string, string> => ({
    "X-Piqado-Workspace": workspace,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  });

  const postJson = async (
    path: string,
    payload: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ res: Response; body: Record<string, unknown> }> => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: "POST",
      headers: headers({ "Content-Type": "application/json", ...extraHeaders }),
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { res, body };
  };

  const rpc = async <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    const hasWorkspace = "workspace" in params || "workspace_dir" in params;
    const workspaceParams = hasWorkspace
      ? {}
      : method.startsWith("board.") && method !== "board.status"
        ? { workspace_dir: workspace }
        : { workspace };
    const { res, body } = await postJson("/rpc", { method, params: { ...workspaceParams, ...params } });
    if (!res.ok || body.error) {
      throw new Error(errorMessageFrom(body, `piqado RPC ${method} failed (${res.status})`));
    }
    return ("result" in body ? body.result : body) as T;
  };

  const v2Rpc = async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> => {
    const { res, body } = await postJson("/v2/rpc", { method, params });
    if (!res.ok || body.ok !== true) {
      throw new Error(errorMessageFrom(body, `piqado v2 RPC ${method} failed (${res.status})`));
    }
    return (body.data ?? {}) as T;
  };

  const ensureMcpSession = async (): Promise<Record<string, string> | undefined> => {
    const baseHeaders = { Accept: "application/json, text/event-stream" };
    if (mcpSessionId !== undefined) {
      return { ...baseHeaders, ...(mcpSessionId ? { "Mcp-Session-Id": mcpSessionId } : {}) };
    }
    const { res } = await postJson(
      "/mcp",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2026-07-28",
          capabilities: {},
          clientInfo: { name: "pi-piqado", version: "0.2.0" },
        },
      },
      baseHeaders,
    );
    if (!res.ok) return undefined;
    mcpSessionId = res.headers.get("mcp-session-id");
    const sessionHeaders: Record<string, string> = {
      ...baseHeaders,
      ...(mcpSessionId ? { "Mcp-Session-Id": mcpSessionId } : {}),
    };
    await postJson("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeaders).catch(() => {});
    return sessionHeaders;
  };

  const mcpQuery = async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T | undefined> => {
    const mcpHeaders = await ensureMcpSession();
    if (!mcpHeaders) return undefined;
    const res = await fetchImpl(`${baseUrl}/mcp`, {
      method: "POST",
      headers: headers({ "Content-Type": "application/json", ...mcpHeaders }),
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
    });
    if (!res.ok) {
      mcpSessionId = undefined;
      return undefined;
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      let body: Record<string, unknown> = {};
      parseSseChunk(`${await res.text()}\n\n`, (ev) => {
        if (!("result" in body) && typeof ev.data === "object" && ev.data) body = ev.data;
      });
      return (body as { result?: T }).result;
    }
    const body = (await res.json().catch(() => ({}))) as { result?: T };
    return body.result;
  };

  const streamSse = (
    url: string,
    getExtraHeaders: () => Record<string, string>,
    onEvent: (event: PiqadoEvent) => void,
    onError?: (err: Error) => void,
  ): (() => void) => {
    const controller = new AbortController();
    let closed = false;

    const loop = async () => {
      let attempt = 0;
      while (!closed && !controller.signal.aborted) {
        try {
          const res = await fetchImpl(url, {
            method: "GET",
            headers: headers({ Accept: "text/event-stream", ...getExtraHeaders() }),
            signal: controller.signal,
          });
          if (!res.ok || !res.body) throw new Error(`SSE ${url} failed with status ${res.status}`);

          attempt = 0;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (!closed && !controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer = parseSseChunk(buffer + decoder.decode(value, { stream: true }), onEvent);
          }
        } catch (err) {
          if (closed || controller.signal.aborted) break;
          onError?.(err instanceof Error ? err : new Error(String(err)));
        }
        if (closed || controller.signal.aborted) break;
        const delay = Math.min(reconnectDelayMs * Math.pow(2, attempt), 10000);
        attempt++;
        await abortableSleep(delay, controller.signal);
      }
    };

    void loop();
    return () => {
      closed = true;
      controller.abort();
    };
  };

  const queries: PiqadoQueries = {
    async health() {
      const data = await healthGet(baseUrl, "/health", fetchImpl);
      if (!data) return undefined;
      return {
        ok: true,
        ...(typeof data.workspaces === "number" ? { workspaces: data.workspaces } : {}),
        ...(typeof data.open === "number" ? { open: data.open } : {}),
      };
    },
    async v2Health() {
      const data = await healthGet(baseUrl, "/v2/health", fetchImpl);
      if (!data) return undefined;
      return {
        ok: data.ok === true,
        ...(typeof data.version === "string" ? { version: data.version } : {}),
        ...(typeof data.latest_seq === "number" ? { latest_seq: data.latest_seq } : {}),
      };
    },
    board: () => rpc<BoardRecord>("board.get"),
    boardStatus: () => rpc<BoardStatus>("board.status"),
    boardContext: (boardId) => rpc<{ content?: string; summary?: string }>("board.context", boardId ? { boardId } : {}),
    sessionSnapshot: (sessionId) => v2Rpc<V2SessionSnapshot>("session.snapshot", { session_id: sessionId }),
    taskSnapshot: (taskId) => v2Rpc<V2TaskSnapshot>("task.snapshot", { task_id: taskId }),
    tasks: (projectId) => v2Rpc<V2Task[]>("task.list", { project_id: projectId }),
    todos: (opts) =>
      v2Rpc<V2TodoItem[]>("todo.list", {
        ...(opts.taskId ? { task_id: opts.taskId } : {}),
        ...(opts.projectId ? { project_id: opts.projectId } : {}),
        ...(opts.filter ? { filter: opts.filter } : {}),
        ...(opts.includeSteps !== undefined ? { include_steps: opts.includeSteps } : {}),
      }),
    async syncProviders() {
      const res = await v2Rpc<{ providers?: string[] }>("sync.providers", {});
      return Array.isArray(res.providers) ? res.providers : [];
    },
    async mcpSkills() {
      const result = await mcpQuery<{ skills?: RawMcpSkill[] }>("skills/list", {});
      return (result?.skills ?? []).map(normalizeMcpSkill).filter((s): s is McpSkillDetail => s !== undefined);
    },
    async mcpSkill(nameOrUri) {
      const uri = nameOrUri.startsWith("skill://") ? nameOrUri : `skill://${nameOrUri}/SKILL.md`;
      const result = await mcpQuery<{ skill?: RawMcpSkill } | RawMcpSkill>("skills/get", { uri });
      if (!result) return undefined;
      const raw = "skill" in result && result.skill ? result.skill : (result as RawMcpSkill);
      return normalizeMcpSkill(raw);
    },
    lastAttachedSession: () => latestAttachedSession,
    lastUpdatedTask: () => latestUpdatedTask,
    lastCreatedTodo: () => latestCreatedTodo,
    lastUpdatedTodo: () => latestUpdatedTodo,
    lastDeletedTodo: () => latestDeletedTodo,
    lastClearedTodos: () => latestClearedTodos,
    lastSyncReport: () => latestSyncReport,
  };

  const commands: PiqadoCommands = {
    async attachSession(projectId, sessionId, name, repoRoot) {
      await v2Rpc("project.upsert", { id: projectId, name: projectId, ...(repoRoot ? { repo_root: repoRoot } : {}) });
      latestAttachedSession = await v2Rpc<V2Session>("session.attach", {
        project_id: projectId,
        session_id: sessionId,
        ...(name ? { name } : {}),
      });
    },
    async detachSession(sessionId) {
      await v2Rpc("session.detach", { session_id: sessionId });
    },
    async heartbeatSession(sessionId) {
      latestAttachedSession = await v2Rpc<V2Session>("session.heartbeat", { session_id: sessionId });
    },
    async updateTaskStatus(sessionId, taskId, status) {
      latestUpdatedTask = await v2Rpc<V2Task>("task.update_status", {
        session_id: sessionId,
        task_id: taskId,
        status,
      });
    },
    async activateTask(projectId, sessionId, taskId, title) {
      try {
        await v2Rpc("task.create", { project_id: projectId, task_id: taskId, title: title || taskId });
      } catch (err) {
        if (!(err instanceof Error) || !err.message.includes("already exists")) throw err;
      }
      latestAttachedSession = await v2Rpc<V2Session>("session.set_active_task", {
        session_id: sessionId,
        task_id: taskId,
      });
    },
    async createTodo(input) {
      latestCreatedTodo = await v2Rpc<V2TodoItem>("todo.create", input as unknown as Record<string, unknown>);
    },
    async createTodoBatch(taskId, tasks) {
      await v2Rpc<V2TodoItem[]>("todo.create_batch", { task_id: taskId, tasks });
    },
    async clearTodos(taskId) {
      latestClearedTodos = await v2Rpc<{ cleared: number; task_id: string }>("todo.clear", { task_id: taskId });
    },
    async updateTodo(todoId, input) {
      latestUpdatedTodo = await v2Rpc<V2TodoItem>("todo.update", { todo_id: todoId, ...input });
    },
    async deleteTodo(todoId) {
      latestDeletedTodo = await v2Rpc<{ deleted: boolean; todo_id: string }>("todo.delete", { todo_id: todoId });
    },
    async runSync(projectId, provider, defaultTaskId) {
      latestSyncReport = await v2Rpc<SyncRunReport>("sync.run", {
        project_id: projectId,
        provider,
        ...(defaultTaskId ? { default_task_id: defaultTaskId } : {}),
      });
    },
    async answerQuestion(code, answer, notes) {
      await rpc("board.answer", { code, answer, ...(notes ? { notes } : {}) });
    },
    async askQuestion(code, text) {
      await rpc("question.ask", { code, text });
    },
    async focusBoard(code) {
      await rpc("board.focus", { workspace, ...(code ? { code } : {}) });
    },
    async archiveBoard() {
      await rpc("board.archive", {});
    },
  };

  const events: PiqadoEvents = {
    connectV2(scope, onEvent, onError, opts) {
      let lastEventId = opts?.lastEventId;
      const params = new URLSearchParams();
      if (scope.project) params.set("project", scope.project);
      if (scope.session) params.set("session", scope.session);
      if (scope.task) params.set("task", scope.task);
      const qs = params.toString();
      const url = `${baseUrl}/v2/events${qs ? `?${qs}` : ""}`;
      return streamSse(
        url,
        () => (lastEventId ? { "Last-Event-ID": lastEventId } : ({} as Record<string, string>)),
        (ev) => {
          if (ev.id) lastEventId = ev.id;
          if (ev.type === "resync_required") opts?.onResyncRequired?.(ev.data);
          else onEvent(ev);
        },
        onError,
      );
    },
    connectBoard: (onEvent, onError) =>
      streamSse(`${baseUrl}/events?workspace=${encodeURIComponent(workspace)}`, () => ({}), onEvent, onError),
  };

  return { baseUrl, workspace, token, queries, commands, events };
}
