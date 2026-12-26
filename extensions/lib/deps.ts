import type { EventBus } from "@earendil-works/pi-coding-agent";
import type { RepoSetup } from "../../skills/lib/setup.ts";
import type { GithubContext, GithubPort } from "../github/client.ts";
export type { GithubContext, GithubPort };

export interface RepoConfigPort {
  load(cwd?: string): RepoSetup;
  invalidate(cwd?: string): void;
}
export const OUTPUTTY_EVENTS = {
  COMPACT_SCHEDULED: "outputty:compact:scheduled",
  COMPACT_DONE: "outputty:compact:done",
  PIQADO_BOARD: "outputty:piqado:board",
  PIQADO_V2: "outputty:piqado:v2",
  PIQADO_STATUS: "outputty:piqado:status",
  STEERING_CHANGED: "outputty:steering:changed",
  RESPOND: "outputty:respond",
  GITHUB_ACTION: "outputty:github:action",
  GITHUB_TICKET_CREATED: "outputty:github:ticket:created",
  GITHUB_TICKET_EDITED: "outputty:github:ticket:edited",
  GITHUB_TICKET_CLOSED: "outputty:github:ticket:closed",
  GITHUB_TICKET_REOPENED: "outputty:github:ticket:reopened",
  GITHUB_TICKET_HALTED: "outputty:github:ticket:halted",
  GITHUB_TICKET_UNHALTED: "outputty:github:ticket:unhalted",
  GITHUB_TICKET_READY: "outputty:github:ticket:ready",
  GITHUB_TICKET_BLOCKED: "outputty:github:ticket:blocked",
  GITHUB_PR_STACK_PUBLISHED: "outputty:github:pr-stack:published",
  GITHUB_PR_STACK_CHAINED: "outputty:github:pr-stack:chained",
  GITHUB_PR_STACK_MERGED: "outputty:github:pr-stack:merged",
} as const;

export interface SubagentTracker {
  hasActive(): boolean;
  count(): number;
  clear(): void;
  dispose(): void;
}
export interface BoardCounts {
  open: number;
  blocking: number;
}
export interface SteeringRule {
  text: string;
  enabled: boolean;
}
export interface PiqadoEvent {
  type: string;
  id?: string;
  data: Record<string, unknown>;
}
export interface BoardQuestion {
  code: string;
  question: string;
  section?: string;
  status?: string;
  blocking?: boolean;
  options?: string[];
  multiple?: boolean;
  answer?: string;
}
export interface TodoItem {
  id: string;
  subject: string;
  status: string;
  kind: string;
  parent_id?: string | null;
  blocked_by?: string[];
  blocked_reason?: string;
  pr_url?: string;
  active_form?: string;
  steered_by_user?: boolean;
}
export interface TodoSummary {
  total: number;
  open: number;
  activeTaskId?: string;
  activeTaskTitle?: string;
  sessionStatus?: string;
}
export interface PiqadoConnection {
  readonly baseUrl: string;
  readonly workspace: string;
  readonly token?: string;
  v2Rpc<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  v2Health(): Promise<{ ok?: boolean; version?: string; latest_seq?: number } | null>;
  subscribeV2(
    scope: { project?: string; session?: string; task?: string; lastEventId?: string },
    onEvent: (ev: PiqadoEvent) => void,
    onError?: (err: Error) => void,
  ): () => void;
}
export interface PiqadoPort {
  connect(
    workspace: string,
  ): Promise<{ ok: true; connection: PiqadoConnection } | { ok: false; missing?: string; error?: string }>;
}
export interface SteeringPort {
  resolveFile(cwd?: string): string;
  read(file: string): SteeringRule[];
  write(file: string, rules: readonly SteeringRule[]): void;
  watch(file: string, onChange: () => void): () => void;
}
export interface LspDiagnostic {
  range: { start: { line: number; character: number } };
  code?: number | string;
  severity?: number;
  message: string;
}
export interface LspConnection {
  readonly repo: string;
  uriOf(file: string): string;
  syncDocument(file: string): void;
  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T>;
  diagnostics(file: string): Promise<LspDiagnostic[]>;
  stop(): void;
}
export interface LspPort {
  start(repo: string, options?: { command?: string[]; languageIds?: Record<string, string> }): Promise<LspConnection>;
}
export interface RespondPayload {
  sender: string;
  message: string;
  taskId?: string | number;
  timestamp: number;
  parentSession?: string;
  sourceSessionId: string;
}
export interface OutputtyDeps {
  readonly bus: EventBus;
  readonly respondBus: EventBus;
  readonly subagents: SubagentTracker;
  readonly config: RepoConfigPort;
  readonly piqado: PiqadoPort;
  readonly steering: SteeringPort;
  readonly lsp: LspPort;
  readonly github?: GithubPort;
  readonly env: Record<string, string | undefined>;
  readonly getAgentDir: () => string;
  readonly now: () => number;
}

export function createSubagentTracker(bus: EventBus): SubagentTracker {
  const active = new Set<string>();
  const idOf = (d: unknown) =>
    d && typeof d === "object" && typeof (d as Record<string, unknown>).id === "string"
      ? (d as Record<string, string>).id
      : "";
  const unsubs = [
    ...["subagents:created", "subagents:started"].map((ev) =>
      bus.on(ev, (d) => {
        const id = idOf(d);
        if (id) active.add(id);
      }),
    ),
    ...["subagents:completed", "subagents:failed"].map((ev) =>
      bus.on(ev, (d) => {
        const id = idOf(d);
        if (id) active.delete(id);
      }),
    ),
    bus.on("subagents:disposed", () => active.clear()),
  ];
  return {
    hasActive: () => active.size > 0,
    count: () => active.size,
    clear: () => active.clear(),
    dispose: () => {
      unsubs.forEach((u) => u());
      active.clear();
    },
  };
}
