/** Shared pure domain types for Questions, Todos, Steering, Panel, and Piqado RPC/SSE adapters. */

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

export interface BoardCounts {
  open: number;
  blocking: number;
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

export interface SteeringRule {
  text: string;
  enabled: boolean;
  source?: "self" | "orchestrator" | "parent";
  sourceFile?: string;
}

export interface RepoSteeringPointer {
  commonDir: string;
  sessionId: string;
  file: string;
  sessionName?: string;
  updatedAt?: string;
}

export type OutputtyPanelTab = "questions" | "todos" | "steering";

export interface PanelStyle {
  fg(color: "accent" | "muted" | "dim" | "warning" | "success", text: string): string;
  bold(text: string): string;
}

export interface V2StatusContext {
  sessionStatus?: V2SessionStatus;
  activeTaskId?: string;
  activeTaskTitle?: string;
  openTodos?: number;
}

export type DaemonState = "connected" | "connecting" | { missing: string } | { error: string };
