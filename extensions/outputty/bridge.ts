import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PIQADO_URL = "http://127.0.0.1:4191";

export const INSTALL_INSTRUCTIONS =
  "Install piqado (e.g. `cargo install piqado` or download from https://github.com/outputty/piqado) so `piqado` is on your PATH, then run `/piqado status` or restart Pi.";

export interface QuestionSummary {
  code: string;
  optionCount: number;
}

export interface BoardQuestionOption {
  label: string;
  detail?: string;
  context?: string;
}

export type BoardQuestionStatus = "open" | "final" | "dropped";

export interface BoardQuestion {
  code: string;
  parent?: string;
  question: string;
  description?: string;
  example?: string;
  options?: BoardQuestionOption[];
  blocking?: boolean;
  section?: string;
  multiple?: boolean;
  status: BoardQuestionStatus;
  answer?: string;
  notes?: string;
}

export interface BoardRecord {
  workspace_key?: string;
  workspace_dir?: string;
  board_id?: string;
  questions?: BoardQuestion[];
}

export interface BoardStatus {
  total: number;
  open: number;
  blocking: number;
  questions?: Record<string, QuestionSummary>;
}

export interface HealthStatus {
  ok: boolean;
  workspaces?: number;
  open?: number;
  version?: string;
  latest_seq?: number;
}

export type V2SessionStatus = "live" | "disconnected" | "readonly";
export type V2TaskStatus = "open" | "in_progress" | "done" | "archived";
export type TodoKind = "ticket" | "layer" | "plan" | "review" | "fix" | "ruling" | "research" | "step";
export type TodoStatus = "pending" | "in_progress" | "completed" | "blocked" | "cancelled";
export type TodoFilter = "all" | "active" | "unblocked" | "blocked" | "completed";

export interface V2Project {
  id: string;
  name: string;
  repo_root?: string;
}

export interface V2Session {
  id: string;
  project_id: string;
  name?: string;
  status: V2SessionStatus;
  active_task_id?: string | null;
}

export interface V2Task {
  id: string;
  project_id: string;
  title: string;
  status: V2TaskStatus;
}

export interface V2TodoItem {
  id: string;
  project_id: string;
  task_id: string;
  parent_id?: string | null;
  kind: TodoKind;
  subject: string;
  description?: string | null;
  active_form?: string | null;
  owner?: string | null;
  steered_by_user?: boolean;
  status: TodoStatus;
  plan?: string | null;
  summary?: string | null;
  code_example?: string | null;
  blocked_by?: string[];
  blocked_reason?: string | null;
  pr_url?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface CreateTodoInput {
  id?: string;
  task_id?: string;
  parent_id?: string;
  kind?: TodoKind;
  subject: string;
  description?: string;
  active_form?: string;
  owner?: string;
  status?: TodoStatus;
  plan?: string;
  summary?: string;
  code_example?: string;
  blocked_by?: string[];
  blocked_reason?: string;
  pr_url?: string;
  metadata?: Record<string, unknown>;
  subtasks?: CreateTodoInput[];
  steps?: CreateTodoInput[];
}

export interface UpdateTodoInput {
  parent_id?: string | null;
  kind?: TodoKind;
  subject?: string;
  description?: string | null;
  active_form?: string | null;
  owner?: string | null;
  steered_by_user?: boolean;
  status?: TodoStatus;
  plan?: string | null;
  summary?: string | null;
  code_example?: string | null;
  add_blocked_by?: string[];
  remove_blocked_by?: string[];
  blocked_reason?: string | null;
  pr_url?: string | null;
  metadata?: Record<string, unknown> | null;
  complete_children?: boolean;
}

export interface SyncRunReport {
  provider: string;
  project_id: string;
  pulled: number;
  pushed: number;
  conflicts: number;
  cursor?: string | null;
}

export interface V2SessionSnapshot {
  last_seq: number;
  project: V2Project;
  session: V2Session;
  active_task?: V2Task | null;
  tasks: V2Task[];
}

export interface V2TaskSnapshot {
  last_seq: number;
  task: V2Task;
  todos: V2TodoItem[];
}

export interface McpSkillSummary {
  name: string;
  description?: string;
}

export interface McpSkillDetail extends McpSkillSummary {
  uri?: string;
  digest?: string;
  content?: string;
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

export interface V2EventScope {
  project?: string;
  session?: string;
  task?: string;
}

export interface PiqadoEvent {
  type: string;
  id?: string;
  data: Record<string, unknown>;
}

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

/** Returns the canonical realpath of the workspace directory, falling back to `cwd` if resolution fails. */
export function canonicalWorkspace(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

/** Returns the OS-appropriate local data directory for piqado. */
export function defaultDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "piqado");
  }
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "piqado");
  }
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "piqado");
}

/** Reads the piqado bearer token from `PIQADO_TOKEN` or the OS local data directory. */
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
      // Try next candidate path.
    }
  }
  return undefined;
}

/** Resolves the piqado daemon base URL from `PIQADO_URL` or the default loopback address. */
export function resolveBaseUrl(): string {
  return (process.env.PIQADO_URL || DEFAULT_PIQADO_URL).replace(/\/+$/, "");
}

/** Default detached daemon launcher using `piqado daemon` on `PATH`. */
export async function spawnPiqadoDaemon(): Promise<{ ok: true } | { ok: false; missing?: string; error?: string }> {
  return new Promise((resolve) => {
    try {
      const child = spawn("piqado", ["daemon"], {
        detached: true,
        stdio: "ignore",
      });
      let settled = false;
      child.once("error", (err: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        if (err.code === "ENOENT") {
          resolve({ ok: false, missing: INSTALL_INSTRUCTIONS });
        } else {
          resolve({ ok: false, error: err.message });
        }
      });
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve({ ok: true });
      });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === "ENOENT") {
        resolve({ ok: false, missing: INSTALL_INSTRUCTIONS });
      } else {
        resolve({ ok: false, error: e.message });
      }
    }
  });
}

async function checkHealth(baseUrl: string, fetchImpl: FetchLike): Promise<HealthStatus | undefined> {
  try {
    const res = await fetchImpl(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return undefined;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      ok: true,
      ...(typeof data.workspaces === "number" ? { workspaces: data.workspaces } : {}),
      ...(typeof data.open === "number" ? { open: data.open } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Ensures `piqado daemon` is running on loopback, starting it if installed on `PATH`. */
export async function ensureDaemon(options: EnsureDaemonOptions = {}): Promise<EnsureDaemonResult> {
  const baseUrl = (options.baseUrl || resolveBaseUrl()).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const spawnDaemon = options.spawnDaemon ?? spawnPiqadoDaemon;
  const timeoutMs = options.timeoutMs ?? 3000;
  const pollIntervalMs = options.pollIntervalMs ?? 150;

  if (await checkHealth(baseUrl, fetchImpl)) {
    return { ok: true, started: false };
  }

  const launched = await spawnDaemon();
  if (!launched.ok) {
    if (launched.missing) return { ok: false, missing: launched.missing };
    return {
      ok: false,
      error: launched.error ?? "Failed to start piqado daemon",
    };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkHealth(baseUrl, fetchImpl)) {
      return { ok: true, started: true };
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  return {
    ok: false,
    error: `piqado daemon did not become healthy at ${baseUrl} within ${timeoutMs}ms`,
  };
}

/** Parses an SSE chunk stream into `{ type, data }` events. */
export function parseSseChunk(buffer: string, onEvent: (event: PiqadoEvent) => void): string {
  // Normalize CRLF to LF for uniform splitting.
  const normalized = buffer.replace(/\r\n/g, "\n");
  let idx = normalized.indexOf("\n\n");
  let rest = normalized;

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

      if (field === "event") {
        eventType = value || "message";
      } else if (field === "id") {
        eventId = value || undefined;
      } else if (field === "data") {
        dataLines.push(value);
      }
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

export interface PiqadoClientOptions {
  baseUrl: string;
  workspace: string;
  token?: string;
  fetchImpl?: FetchLike;
  reconnectDelayMs?: number;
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

/** HTTP + SSE client for piqado's `/health`, `/rpc`, `/v2/rpc`, `/events`, and `/v2/events` endpoints. */
export class PiqadoClient {
  readonly baseUrl: string;
  readonly workspace: string;
  token?: string;
  private readonly fetchImpl: FetchLike;
  private readonly reconnectDelayMs: number;

  constructor(options: PiqadoClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.workspace = options.workspace;
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1000;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      "X-Piqado-Workspace": this.workspace,
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...extra,
    };
  }

  async health(): Promise<HealthStatus | undefined> {
    return checkHealth(this.baseUrl, this.fetchImpl);
  }

  /** Checks the headless v2 daemon health endpoint (`/v2/health`). */
  async v2Health(): Promise<HealthStatus | undefined> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/v2/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) return undefined;
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return {
        ok: data.ok === true,
        ...(typeof data.version === "string" ? { version: data.version } : {}),
        ...(typeof data.latest_seq === "number" ? { latest_seq: data.latest_seq } : {}),
      };
    } catch {
      return undefined;
    }
  }

  async rpc<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const hasWorkspace = "workspace" in params || "workspace_dir" in params;
    const workspaceParams = hasWorkspace
      ? {}
      : method.startsWith("board.") && method !== "board.status"
        ? { workspace_dir: this.workspace }
        : { workspace: this.workspace };
    const res = await this.fetchImpl(`${this.baseUrl}/rpc`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        method,
        params: {
          ...workspaceParams,
          ...params,
        },
      }),
    });

    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const msg =
        typeof body.error === "string"
          ? body.error
          : typeof (body.error as { message?: string } | undefined)?.message === "string"
            ? (body.error as { message: string }).message
            : `piqado RPC ${method} failed (${res.status})`;
      throw new Error(msg);
    }

    if (body.error) {
      const msg =
        typeof body.error === "string"
          ? body.error
          : ((body.error as { message?: string }).message ?? `piqado RPC ${method} error`);
      throw new Error(msg);
    }

    return ("result" in body ? body.result : body) as T;
  }

  /** Fetches the full board record (including open question text and options) for the current workspace. */
  async getBoard(): Promise<BoardRecord> {
    return this.rpc<BoardRecord>("board.get");
  }

  /** Calls a v2 headless daemon RPC method (`/v2/rpc`). */
  async v2Rpc<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}/v2/rpc`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ method, params }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || body.ok !== true) {
      const msg =
        typeof body.message === "string"
          ? body.message
          : typeof body.error === "string"
            ? body.error
            : `piqado v2 RPC ${method} failed (${res.status})`;
      throw new Error(msg);
    }
    return (body.data ?? {}) as T;
  }

  /** Upserts the project and attaches a live v2 Session for this Pi process. */
  async attachSession(
    projectId: string,
    sessionId: string,
    name?: string,
    repoRoot?: string,
  ): Promise<Record<string, unknown>> {
    await this.v2Rpc("project.upsert", {
      id: projectId,
      name: projectId,
      ...(repoRoot ? { repo_root: repoRoot } : {}),
    });
    return this.v2Rpc("session.attach", {
      project_id: projectId,
      session_id: sessionId,
      ...(name ? { name } : {}),
    });
  }

  /** Detaches the v2 Session, starting the daemon's read-only grace window. */
  async detachSession(sessionId: string): Promise<void> {
    await this.v2Rpc("session.detach", { session_id: sessionId });
  }

  /** Refreshes the v2 Session heartbeat, cancelling any pending read-only grace window. */
  async heartbeatSession(sessionId: string): Promise<V2Session> {
    return this.v2Rpc<V2Session>("session.heartbeat", { session_id: sessionId });
  }

  /** Fetches the bootstrap snapshot for a v2 Session (with `last_seq` cursor). */
  async getSessionSnapshot(sessionId: string): Promise<V2SessionSnapshot> {
    return this.v2Rpc<V2SessionSnapshot>("session.snapshot", { session_id: sessionId });
  }

  /** Lists all v2 Tasks belonging to a project. */
  async listTasks(projectId: string): Promise<V2Task[]> {
    return this.v2Rpc<V2Task[]>("task.list", { project_id: projectId });
  }

  /** Fetches the bootstrap snapshot for a v2 Task (task + hierarchical todos + `last_seq`). */
  async getTaskSnapshot(taskId: string): Promise<V2TaskSnapshot> {
    return this.v2Rpc<V2TaskSnapshot>("task.snapshot", { task_id: taskId });
  }

  /** Updates a v2 Task's lifecycle status (`open` | `in_progress` | `done` | `archived`). */
  async updateTaskStatus(sessionId: string, taskId: string, status: V2TaskStatus): Promise<V2Task> {
    return this.v2Rpc<V2Task>("task.update_status", {
      session_id: sessionId,
      task_id: taskId,
      status,
    });
  }

  /** Creates (if needed) and activates a v2 Task on the attached Session. */
  async activateTask(projectId: string, sessionId: string, taskId: string, title?: string): Promise<V2Session> {
    try {
      await this.v2Rpc("task.create", {
        project_id: projectId,
        task_id: taskId,
        title: title || taskId,
      });
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes("already exists")) {
        throw err;
      }
    }
    return this.v2Rpc<V2Session>("session.set_active_task", {
      session_id: sessionId,
      task_id: taskId,
    });
  }

  /** Lists native hierarchical todos for a task or project. */
  async listTodos(options: {
    taskId?: string;
    projectId?: string;
    filter?: TodoFilter;
    includeSteps?: boolean;
  }): Promise<V2TodoItem[]> {
    return this.v2Rpc<V2TodoItem[]>("todo.list", {
      ...(options.taskId ? { task_id: options.taskId } : {}),
      ...(options.projectId ? { project_id: options.projectId } : {}),
      ...(options.filter ? { filter: options.filter } : {}),
      ...(options.includeSteps !== undefined ? { include_steps: options.includeSteps } : {}),
    });
  }

  /** Creates a native hierarchical todo item under a task. */
  async createTodo(input: CreateTodoInput): Promise<V2TodoItem> {
    return this.v2Rpc<V2TodoItem>("todo.create", input as unknown as Record<string, unknown>);
  }

  /** Creates a batch of root todos (and any nested subtasks/steps) under a task. */
  async createTodoBatch(taskId: string, tasks: CreateTodoInput[]): Promise<V2TodoItem[]> {
    return this.v2Rpc<V2TodoItem[]>("todo.create_batch", {
      task_id: taskId,
      tasks,
    });
  }

  /** Clears all todos belonging to a task. */
  async clearTodos(taskId: string): Promise<{ cleared: number; task_id: string }> {
    return this.v2Rpc<{ cleared: number; task_id: string }>("todo.clear", {
      task_id: taskId,
    });
  }

  /** Updates fields on a native hierarchical todo item. */
  async updateTodo(todoId: string, input: UpdateTodoInput): Promise<V2TodoItem> {
    return this.v2Rpc<V2TodoItem>("todo.update", {
      todo_id: todoId,
      ...input,
    });
  }

  /** Deletes a native hierarchical todo item by ID. */
  async deleteTodo(todoId: string): Promise<{ deleted: boolean; todo_id: string }> {
    return this.v2Rpc<{ deleted: boolean; todo_id: string }>("todo.delete", {
      todo_id: todoId,
    });
  }

  /** Lists registered external SyncProvider names on the daemon. */
  async listSyncProviders(): Promise<string[]> {
    const res = await this.v2Rpc<{ providers?: string[] }>("sync.providers", {});
    return Array.isArray(res.providers) ? res.providers : [];
  }

  /** Runs a bidirectional SyncProvider pass for a project. */
  async runSync(projectId: string, provider: string, defaultTaskId?: string): Promise<SyncRunReport> {
    return this.v2Rpc<SyncRunReport>("sync.run", {
      project_id: projectId,
      provider,
      ...(defaultTaskId ? { default_task_id: defaultTaskId } : {}),
    });
  }

  private async mcpRequest<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T | undefined> {
    const parseMcpPayload = async (res: Response): Promise<Record<string, unknown>> => {
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream")) {
        const text = await res.text();
        for (const line of text.split(/\r?\n/)) {
          if (line.startsWith("data:")) {
            const payload = line.slice(5).trim();
            if (payload) {
              try {
                return JSON.parse(payload) as Record<string, unknown>;
              } catch {
                // continue scanning SSE frames
              }
            }
          }
        }
        return {};
      }
      return (await res.json().catch(() => ({}))) as Record<string, unknown>;
    };

    const initRes = await this.fetchImpl(`${this.baseUrl}/mcp`, {
      method: "POST",
      headers: this.headers({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2026-07-28",
          capabilities: {},
          clientInfo: { name: "pi-piqado", version: "0.2.0" },
        },
      }),
    });
    if (!initRes.ok) return undefined;
    const sessionId = initRes.headers.get("mcp-session-id");
    const sessionHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    };

    await this.fetchImpl(`${this.baseUrl}/mcp`, {
      method: "POST",
      headers: this.headers(sessionHeaders),
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    }).catch(() => {});

    const res = await this.fetchImpl(`${this.baseUrl}/mcp`, {
      method: "POST",
      headers: this.headers(sessionHeaders),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method,
        params,
      }),
    });
    if (!res.ok) return undefined;
    const body = (await parseMcpPayload(res)) as { result?: T };
    return body.result;
  }

  /** Queries bundled skills served over the wire via MCP 2.0 SEP-2640 (`skills/list`). */
  async listMcpSkills(): Promise<McpSkillSummary[]> {
    const result = await this.mcpRequest<{ skills?: RawMcpSkill[] }>("skills/list", {});
    return (result?.skills ?? []).map(normalizeMcpSkill).filter((s): s is McpSkillDetail => s !== undefined);
  }

  /** Fetches a single skill served over the wire via MCP 2.0 SEP-2640 (`skills/get`). */
  async getMcpSkill(nameOrUri: string): Promise<McpSkillDetail | undefined> {
    const uri = nameOrUri.startsWith("skill://") ? nameOrUri : `skill://${nameOrUri}/SKILL.md`;
    const result = await this.mcpRequest<{ skill?: RawMcpSkill } | RawMcpSkill>("skills/get", {
      uri,
    });
    if (!result) return undefined;
    const raw = "skill" in result && result.skill ? result.skill : (result as RawMcpSkill);
    return normalizeMcpSkill(raw);
  }

  /**
   * Connects to the scoped v2 `/v2/events` SSE stream with automatic `Last-Event-ID` replay
   * and `resync_required` handling until the returned close function is called.
   */
  connectV2Events(
    scope: V2EventScope,
    onEvent: (event: PiqadoEvent) => void,
    onError?: (err: Error) => void,
    options?: {
      lastEventId?: string;
      onResyncRequired?: (data: Record<string, unknown>) => void;
    },
  ): () => void {
    const controller = new AbortController();
    let closed = false;
    let lastEventId = options?.lastEventId;

    const params = new URLSearchParams();
    if (scope.project) params.set("project", scope.project);
    if (scope.session) params.set("session", scope.session);
    if (scope.task) params.set("task", scope.task);
    const qs = params.toString();
    const url = `${this.baseUrl}/v2/events${qs ? `?${qs}` : ""}`;

    const run = async () => {
      let attempt = 0;
      while (!closed && !controller.signal.aborted) {
        try {
          const res = await this.fetchImpl(url, {
            method: "GET",
            headers: this.headers({
              Accept: "text/event-stream",
              ...(lastEventId ? { "Last-Event-ID": lastEventId } : {}),
            }),
            signal: controller.signal,
          });

          if (!res.ok || !res.body) {
            throw new Error(`SSE /v2/events failed with status ${res.status}`);
          }

          attempt = 0;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (!closed && !controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            buffer = parseSseChunk(buffer, (ev) => {
              if (ev.id) lastEventId = ev.id;
              if (ev.type === "resync_required") {
                options?.onResyncRequired?.(ev.data);
                return;
              }
              onEvent(ev);
            });
          }
        } catch (err) {
          if (closed || controller.signal.aborted) break;
          onError?.(err instanceof Error ? err : new Error(String(err)));
        }

        if (closed || controller.signal.aborted) break;
        const delay = Math.min(this.reconnectDelayMs * Math.pow(2, attempt), 10000);
        attempt++;
        await abortableSleep(delay, controller.signal);
      }
    };

    void run();

    return () => {
      closed = true;
      controller.abort();
    };
  }

  /** Connects to `/events` SSE stream and reconnects until the returned close function is called. */
  connectEvents(onEvent: (event: PiqadoEvent) => void, onError?: (err: Error) => void): () => void {
    const controller = new AbortController();
    let closed = false;

    const run = async () => {
      let attempt = 0;
      while (!closed && !controller.signal.aborted) {
        try {
          const url = `${this.baseUrl}/events?workspace=${encodeURIComponent(this.workspace)}`;
          const res = await this.fetchImpl(url, {
            method: "GET",
            headers: this.headers({ Accept: "text/event-stream" }),
            signal: controller.signal,
          });

          if (!res.ok || !res.body) {
            throw new Error(`SSE /events failed with status ${res.status}`);
          }

          attempt = 0;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (!closed && !controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            buffer = parseSseChunk(buffer, onEvent);
          }
        } catch (err) {
          if (closed || controller.signal.aborted) break;
          onError?.(err instanceof Error ? err : new Error(String(err)));
        }

        if (closed || controller.signal.aborted) break;
        const delay = Math.min(this.reconnectDelayMs * Math.pow(2, attempt), 10000);
        attempt++;
        await abortableSleep(delay, controller.signal);
      }
    };

    void run();

    return () => {
      closed = true;
      controller.abort();
    };
  }
}
