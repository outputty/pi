/**
 * Pure hierarchical task state, dependency graph validation, tree traversal, formatting, and session-branch replay
 * for the `todo` extension.
 *
 * Kept free of Pi TUI dependencies so every mutation, subtask nesting invariant, cycle check, and replay path can be
 * tested directly in Node without a terminal.
 */

/** Lifecycle status of a task. */
export type TaskStatus = "pending" | "in_progress" | "completed" | "deleted";

/** Visual attention state for rendering: active (green), ready/unblocked (yellow), or blocked/completed/deleted (gray). */
export type TaskVisualState = "active" | "ready" | "blocked" | "completed" | "deleted";

/** `kind` values that represent runtime execution steps rather than planned tasks or subtasks. */
export const STEP_KINDS: ReadonlySet<string> = new Set(["step", "review", "fix"]);

/** Supported actions for the `todo` tool. */
export type TaskAction = "create" | "update" | "list" | "get" | "delete" | "clear";

/** Custom session-entry type used to persist todo snapshots across compaction, reload, and codemode calls. */
export const STATE_ENTRY_TYPE = "outputty-todo-state" as const;

const LEGACY_STATE_ENTRY_TYPE = "rpiv-todo-state" as const;

/** Tool name registered with Pi. */
export const TOOL_NAME = "todo" as const;

const TASK_STATUSES: ReadonlySet<unknown> = new Set<TaskStatus>(["pending", "in_progress", "completed", "deleted"]);
const MAX_NESTING_DEPTH = 8;

/** A single task or subtask in the hierarchical todo tree. */
export interface Task {
  id: number;
  subject: string;
  description?: string;
  /** Plan of what will be done for this item, populated as work starts or edited by the user. */
  plan?: string;
  /** Concise one-paragraph outcome explaining why and what was done upon completion. */
  summary?: string;
  /** Granular PR-style before/after production code snippet illustrating the change (never tests or docs). */
  codeExample?: string;
  /** True when the user edited this item through the interactive modal to steer the agent. */
  steeredByUser?: boolean;
  activeForm?: string;
  kind?: string;
  /** Optional HTTP(S) URL associated with this item (such as a layer or ticket PR URL). */
  url?: string;
  status: TaskStatus;
  parentId?: number;
  blockedBy?: number[];
  /** Optional external blocker reason when a ticket/task is blocked by something outside the todo tree. */
  blockedReason?: string;
  owner?: string;
  metadata?: Record<string, unknown>;
}

/** Input item accepted by `create` (single, batch `tasks[]`, nested `subtasks[]`, or runtime `steps[]`). */
export interface CreateTaskInput {
  subject: string;
  description?: string;
  plan?: string;
  summary?: string;
  codeExample?: string;
  activeForm?: string;
  kind?: string;
  url?: string;
  parentId?: number;
  blockedBy?: number[];
  blockedReason?: string;
  owner?: string;
  metadata?: Record<string, unknown>;
  subtasks?: CreateTaskInput[];
  /** Runtime progress steps attached under this task/subtask (default `kind: "step"`). */
  steps?: CreateTaskInput[];
}

/** Arguments accepted by `applyTaskMutation`. */
export interface TaskMutationParams {
  action: TaskAction;
  subject?: string;
  description?: string;
  plan?: string | null;
  summary?: string | null;
  codeExample?: string | null;
  steeredByUser?: boolean;
  activeForm?: string;
  kind?: string | null;
  url?: string | null;
  parentId?: number | null;
  blockedBy?: number[];
  addBlockedBy?: number[];
  removeBlockedBy?: number[];
  blockedReason?: string | null;
  owner?: string;
  metadata?: Record<string, unknown>;
  tasks?: CreateTaskInput[];
  subtasks?: CreateTaskInput[];
  steps?: CreateTaskInput[];
  id?: number;
  status?: TaskStatus;
  completeChildren?: boolean;
  includeDeleted?: boolean;
  includeSteps?: boolean;
}

/** Canonical state stored per session. */
export interface TaskState {
  tasks: Task[];
  nextId: number;
}

/** Snapshot envelope stored in tool `details` and session custom entries. */
export interface TaskDetails {
  action: TaskAction;
  params: Record<string, unknown>;
  tasks: Task[];
  nextId: number;
  error?: string;
}

/** Result of applying one `todo` action to a `TaskState`. */
export interface MutationResult {
  state: TaskState;
  changed: boolean;
  text: string;
  error?: string;
}

/** Aggregate counts for a task's non-deleted descendants or the full list. */
export interface TodoCounts {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
}

/** Flattened tree node carrying indentation, descendant rollup counts, and collapsed-step counts for rendering. */
export interface TaskTreeNode {
  task: Task;
  depth: number;
  isLastSibling: boolean;
  /** For each ancestor level `0..depth-1`, true when that ancestor still has more siblings below (`│ ` vs `  `). */
  ancestorHasNext: boolean[];
  descendants: TodoCounts;
  /** Counts of runtime steps hidden under this node when `collapseSteps` is active. */
  hiddenSteps: TodoCounts;
}

/** Returns a fresh empty task state. */
export function emptyTaskState(): TaskState {
  return { tasks: [], nextId: 1 };
}

/** Strips ANSI escapes and control characters so task labels cannot corrupt terminal rendering. */
export function sanitizeTerminalText(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const MAX_HYPERLINK_URL_LENGTH = 8192;
const PR_URL_IN_TEXT = /https?:\/\/[^\s)\]>]+?\/pull\/\d+(?:\/[^\s)\]>]*)?/i;
const PR_REF_IN_TEXT = /\bPR\s*#(\d+)\b|\bPR\s+(\d+)\b/i;
const PR_NUMBER_IN_URL = /^https?:\/\/[^/?#]+\/[^\s?#]*\/(?:pull|pull-requests|merge_requests)\/(\d+)(?:\/|[?#]|$)/i;

/**
 * Formats a compact display label for a task URL so PR links render as `PR #<number>` instead of the full URL.
 *
 * @example
 * formatTaskUrlLabel("https://github.com/outputty/laygo/pull/2416") // "PR #2416"
 */
export function formatTaskUrlLabel(url: string): string {
  const match = PR_NUMBER_IN_URL.exec(url);
  if (match) return `PR #${match[1]}`;
  return url;
}

/**
 * Normalizes an optional `http(s)://` URL so stored task links cannot inject terminal escapes or invalid schemes.
 *
 * @example
 * normalizeOptionalUrl(" https://github.com/outputty/pi/pull/99 ") // "https://github.com/outputty/pi/pull/99"
 */
export function normalizeOptionalUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

/**
 * Converts a GitHub git remote URL into its browser base URL so `PR #n` references resolve to clickable PR links.
 *
 * @example
 * parseGitHubRepoWebUrl("git@github.com:outputty/laygo.git") // "https://github.com/outputty/laygo"
 */
export function parseGitHubRepoWebUrl(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  const sshScp = /^(?:ssh:\/\/)?git@([^/:]+)[:/](.+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshScp) return `https://${sshScp[1]}/${sshScp[2]}`;
  const httpMatch = /^(https?):\/\/(?:[^/@]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (httpMatch) return `${httpMatch[1].toLowerCase()}://${httpMatch[2]}/${httpMatch[3]}`;
  return undefined;
}

/**
 * Resolves the clickable PR or task URL from explicit fields (`url`, `metadata.prUrl`) or `PR #n` references.
 *
 * @example
 * resolveTaskPrUrl({ id: 2, subject: "L1 (PR #2410)", kind: "layer", status: "completed" }, "https://github.com/outputty/laygo")
 */
export function resolveTaskPrUrl(task: Task, repoWebUrl?: string): string | undefined {
  const explicit = normalizeOptionalUrl(task.url);
  if (explicit) return explicit;
  const metaPr = normalizeOptionalUrl(task.metadata?.prUrl);
  if (metaPr) return metaPr;
  const metaUrl = normalizeOptionalUrl(task.metadata?.url);
  if (metaUrl) return metaUrl;

  const subjectUrl = PR_URL_IN_TEXT.exec(task.subject)?.[0];
  if (subjectUrl) return normalizeOptionalUrl(subjectUrl);
  const summaryUrl = task.summary ? PR_URL_IN_TEXT.exec(task.summary)?.[0] : undefined;
  if (summaryUrl) return normalizeOptionalUrl(summaryUrl);

  if (!repoWebUrl) return undefined;
  const refMatch = PR_REF_IN_TEXT.exec(task.subject) ?? (task.summary ? PR_REF_IN_TEXT.exec(task.summary) : null);
  const prNumber = refMatch?.[1] ?? refMatch?.[2];
  if (!prNumber) return undefined;
  return normalizeOptionalUrl(`${repoWebUrl.replace(/\/+$/, "")}/pull/${prNumber}`);
}

const HYPERLINK_TERM_PROGRAMS = new Set([
  "herdr",
  "rex",
  "ghostty",
  "wezterm",
  "warpterminal",
  "iterm.app",
  "vscode",
  "zed",
  "kitty",
  "alacritty",
]);

/**
 * Detects whether the active terminal supports OSC 8 clickable hyperlinks so fallback terminals keep plain URLs.
 *
 * @example
 * supportsTerminalHyperlinks({ HERDR_ENV: "1" }) // true
 */
export function supportsTerminalHyperlinks(env: Record<string, string | undefined> = process.env): boolean {
  if (env.PI_HYPERLINKS === "1") return true;
  if (env.PI_HYPERLINKS === "0") return false;
  const termProgram = env.TERM_PROGRAM?.toLowerCase() ?? "";
  const term = env.TERM?.toLowerCase() ?? "";
  if (env.HERDR_ENV === "1" || termProgram === "herdr") return true;
  if (env.TMUX || term.startsWith("tmux") || term.startsWith("screen")) return false;
  if (HYPERLINK_TERM_PROGRAMS.has(termProgram)) return true;
  if (
    env.KITTY_WINDOW_ID ||
    env.GHOSTTY_RESOURCES_DIR ||
    env.WEZTERM_PANE ||
    env.ITERM_SESSION_ID ||
    env.WT_SESSION ||
    env.ALACRITTY_WINDOW_ID ||
    env.WARP_SESSION_ID ||
    env.WARP_TERMINAL_SESSION_UUID
  ) {
    return true;
  }
  return term.includes("ghostty") || term.startsWith("alacritty");
}

/**
 * Wraps visible link text in an OSC 8 terminal hyperlink escape sequence when supported.
 *
 * @example
 * formatTerminalHyperlink("https://github.com/outputty/pi/pull/99", "https://github.com/outputty/pi/pull/99", true)
 */
export function formatTerminalHyperlink(label: string, url: string, hyperlinks = supportsTerminalHyperlinks()): string {
  if (!hyperlinks || url.length > MAX_HYPERLINK_URL_LENGTH) return label;
  return `\x1b]8;;${url}\x1b\\${label}\x1b]8;;\x1b\\`;
}

/** Strips ANSI escapes and non-newline control characters while preserving newlines and indentation for modals. */
export function sanitizeMultilineTerminalText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ")
    .trim();
}

/** Collapses a multi-line summary or plan into a concise single-line preview for live overlay rows. */
export function firstLinePreview(text: string, maxChars = 72): string {
  const clean = sanitizeTerminalText(text);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

const CODE_HEADER_PATH =
  /^(?:(?:\/\/|#|--|\/\*)\s*|---\s+(?:a\/)?|\+\+\+\s+(?:b\/)?|diff --git a\/\S+ b\/)?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)(?::\d+(?:-\d+)?)?\s*(?:\*\/)?$/;
const TEST_OR_DOC_PATH =
  /(?:^|\/)(?:__tests__|tests?|docs?)\/|(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|\.(?:md|mdx|rst|txt)$/i;

/**
 * Rejects `codeExample` snippets whose explicit file headers only target tests or documentation.
 *
 * Raw diff snippets without file headers pass through so legitimate code examples are never false-positived.
 */
export function validateCodeExample(codeExample: string | undefined): string | null {
  if (!codeExample) return null;
  const headerPaths: string[] = [];
  for (const rawLine of codeExample.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = CODE_HEADER_PATH.exec(trimmed);
    if (!match) continue;
    const candidate = match[1];
    if (candidate.includes("/") || TEST_OR_DOC_PATH.test(candidate)) headerPaths.push(candidate);
  }
  if (headerPaths.length === 0) return null;
  if (headerPaths.every((filePath) => TEST_OR_DOC_PATH.test(filePath))) {
    return "codeExample must show production code, not test or documentation changes; omit codeExample when no production code changed";
  }
  return null;
}

/** Formats a task into a readable multi-line document for the user's Edit & Steer editor dialog. */
export function formatTaskForEditor(task: Task): string {
  const lines = [
    `# Editing todo #${task.id} (${task.status}) — save to update and steer the agent, Esc to cancel`,
    `Subject: ${task.subject}`,
    "",
    "Plan:",
    task.plan ?? "",
  ];
  if (task.description) {
    lines.push("", "Notes:", task.description);
  }
  return lines.join("\n");
}

/** Parsed fields produced from the Edit & Steer editor text. */
export interface ParsedTaskEdit {
  subject: string;
  plan?: string;
  description?: string;
}

/**
 * Parses edited text from `formatTaskForEditor` back into task fields.
 *
 * Gracefully accepts freeform text (if section headers are removed) as the updated `plan` so human edits never fail.
 */
export function parseTaskFromEditor(rawText: string, original: Task): ParsedTaskEdit {
  const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
  const contentLines = lines.filter((line, index) => !(index === 0 && line.trim().startsWith("#")));
  const hasMarkers = contentLines.some((line) => /^(?:Subject|Plan|Notes)\s*:/i.test(line.trim()));
  if (!hasMarkers) {
    const plan = normalizeOptionalMultiline(contentLines.join("\n"));
    return {
      subject: original.subject,
      ...(plan !== undefined ? { plan } : {}),
      ...(original.description !== undefined ? { description: original.description } : {}),
    };
  }

  let subject = original.subject;
  let section: "none" | "plan" | "notes" = "none";
  const planLines: string[] = [];
  const notesLines: string[] = [];
  let sawNotes = false;

  for (const line of contentLines) {
    const subjectMatch = /^Subject\s*:\s*(.*)$/i.exec(line);
    if (subjectMatch) {
      const nextSubject = subjectMatch[1].trim();
      if (nextSubject) subject = nextSubject;
      section = "none";
      continue;
    }
    const planMatch = /^Plan\s*:\s*(.*)$/i.exec(line);
    if (planMatch) {
      section = "plan";
      if (planMatch[1].trim()) planLines.push(planMatch[1]);
      continue;
    }
    const notesMatch = /^Notes\s*:\s*(.*)$/i.exec(line);
    if (notesMatch) {
      section = "notes";
      sawNotes = true;
      if (notesMatch[1].trim()) notesLines.push(notesMatch[1]);
      continue;
    }
    if (section === "plan") planLines.push(line);
    else if (section === "notes") notesLines.push(line);
  }

  const plan = normalizeOptionalMultiline(planLines.join("\n"));
  const description = sawNotes ? normalizeOptionalMultiline(notesLines.join("\n")) : original.description;
  return {
    subject,
    ...(plan !== undefined ? { plan } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

/** Builds a concise user steering message injected into the session after a modal edit or deletion. */
export function buildSteerMessage(before: Task, after: Task, deleted = false): string {
  if (deleted) {
    return `I removed pending todo #${before.id} ("${before.subject}") from the todo list. Skip it and update any affected downstream todo items.`;
  }
  const lines: string[] = [`I updated ${after.status} todo #${after.id} ("${after.subject}"):`];
  if (after.subject !== before.subject) lines.push(`Subject: ${before.subject} -> ${after.subject}`);
  if (after.plan !== before.plan) {
    lines.push(after.plan ? `Plan:\n${after.plan}` : "Plan: (cleared)");
  }
  if (after.description !== before.description) {
    lines.push(after.description ? `Notes:\n${after.description}` : "Notes: (cleared)");
  }
  lines.push("", "Follow this updated direction and adjust any subsequent todo items as needed.");
  return lines.join("\n");
}

/** Deep-clones a `TaskState` so callers and snapshots never alias mutable arrays or metadata. */
export function cloneTaskState(state: TaskState): TaskState {
  return {
    nextId: state.nextId,
    tasks: state.tasks.map((task) => ({
      ...task,
      ...(task.blockedBy ? { blockedBy: [...task.blockedBy] } : {}),
      ...(task.metadata ? { metadata: { ...task.metadata } } : {}),
    })),
  };
}

/** Returns whether a status transition is allowed (`deleted` is terminal). */
export function isTransitionValid(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return true;
  if (from === "deleted") return false;
  return true;
}

/** Returns all task ids that list `taskId` in their `blockedBy` array (excluding deleted tasks). */
export function deriveBlocks(tasks: readonly Task[], taskId: number): number[] {
  return tasks.filter((task) => task.status !== "deleted" && task.blockedBy?.includes(taskId)).map((task) => task.id);
}

/** Returns whether adding `addBlockedBy` edges to `taskId` would create a dependency cycle. */
export function detectCycle(tasks: readonly Task[], taskId: number, addBlockedBy: readonly number[]): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const stack = [...addBlockedBy];
  const visited = new Set<number>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === taskId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const node = byId.get(current);
    if (!node?.blockedBy) continue;
    for (const dep of node.blockedBy) stack.push(dep);
  }
  return false;
}

/** Returns whether reparenting `taskId` under `newParentId` would create a parent-child cycle. */
export function hasAncestorCycle(tasks: readonly Task[], taskId: number, newParentId: number): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  let cursor: number | undefined = newParentId;
  const visited = new Set<number>();
  while (cursor !== undefined) {
    if (cursor === taskId) return true;
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = byId.get(cursor)?.parentId;
  }
  return false;
}

/** Returns whether `task` is a runtime execution step rather than a planned task or subtask. */
export function isStepTask(task: Pick<Task, "kind" | "parentId">): boolean {
  if (!task.kind) return false;
  if (task.kind === "step") return true;
  return task.parentId !== undefined && STEP_KINDS.has(task.kind);
}

/** Returns whether any non-deleted runtime step exists under a parent task/subtask and can be collapsed. */
export function hasCollapsibleSteps(tasks: readonly Task[]): boolean {
  const visibleIds = new Set(tasks.filter((task) => task.status !== "deleted").map((task) => task.id));
  return tasks.some(
    (task) =>
      task.status !== "deleted" &&
      task.parentId !== undefined &&
      visibleIds.has(task.parentId) &&
      task.parentId !== task.id &&
      isStepTask(task),
  );
}

/** Returns the unresolved (neither completed nor deleted) dependency task ids blocking `task`. */
export function getUnresolvedBlockers(tasks: readonly Task[], task: Task): number[] {
  if (!task.blockedBy?.length) return [];
  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  return task.blockedBy.filter((depId) => {
    const dep = byId.get(depId);
    return dep !== undefined && dep.status !== "completed" && dep.status !== "deleted";
  });
}

/** Returns whether a pending `task` is currently blocked by unresolved `blockedBy` deps, `blockedReason`, or a blocked ancestor. */
export function isTaskBlocked(tasks: readonly Task[], task: Task): boolean {
  if (task.status !== "pending") return false;
  if (task.blockedReason) return true;
  if (getUnresolvedBlockers(tasks, task).length > 0) return true;
  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  const visited = new Set<number>([task.id]);
  let cursor = task.parentId;
  while (cursor !== undefined && !visited.has(cursor)) {
    visited.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    if (
      parent.status === "pending" &&
      (Boolean(parent.blockedReason) || getUnresolvedBlockers(tasks, parent).length > 0)
    ) {
      return true;
    }
    cursor = parent.parentId;
  }
  return false;
}

/** Maps a task to its traffic-light visual state: `active` (green), `ready` (yellow), or `blocked`/`completed`/`deleted` (gray). */
export function getTaskVisualState(tasks: readonly Task[], task: Task): TaskVisualState {
  if (task.status === "in_progress") return "active";
  if (task.status === "completed") return "completed";
  if (task.status === "deleted") return "deleted";
  return isTaskBlocked(tasks, task) ? "blocked" : "ready";
}

/** Formats unresolved blockers and/or external `blockedReason` as a compact badge (omitted once blockers resolve). */
export function formatBlockerTag(tasks: readonly Task[], task: Task): string | undefined {
  if (task.status === "completed" || task.status === "deleted") return undefined;
  const unresolved = getUnresolvedBlockers(tasks, task);
  const parts: string[] = [];
  if (unresolved.length > 0) parts.push(unresolved.map((id) => `#${id}`).join(","));
  if (task.blockedReason) parts.push(sanitizeTerminalText(task.blockedReason));
  return parts.length > 0 ? `⛓ ${parts.join(" · ")}` : undefined;
}

/** Returns all non-deleted tasks in `state`. */
export function selectVisibleTasks(state: TaskState): Task[] {
  return state.tasks.filter((task) => task.status !== "deleted");
}

/** Returns status counts across all non-deleted tasks in `state`. */
export function selectTodoCounts(state: TaskState): TodoCounts {
  return countTasks(selectVisibleTasks(state));
}

/** Returns whether any non-deleted task is pending or in progress. */
export function selectHasActive(state: TaskState): boolean {
  return state.tasks.some((task) => task.status === "in_progress" || task.status === "pending");
}

function countTasks(tasks: readonly Task[]): TodoCounts {
  let pending = 0;
  let inProgress = 0;
  let completed = 0;
  for (const task of tasks) {
    if (task.status === "pending") pending += 1;
    else if (task.status === "in_progress") inProgress += 1;
    else if (task.status === "completed") completed += 1;
  }
  return { total: pending + inProgress + completed, pending, inProgress, completed };
}

function collectDescendants(tasks: readonly Task[], rootId: number, includeDeleted = false): Task[] {
  const childrenByParent = new Map<number, Task[]>();
  for (const task of tasks) {
    if (!includeDeleted && task.status === "deleted") continue;
    if (task.parentId === undefined) continue;
    const list = childrenByParent.get(task.parentId) ?? [];
    list.push(task);
    childrenByParent.set(task.parentId, list);
  }
  const result: Task[] = [];
  const queue = [...(childrenByParent.get(rootId) ?? [])];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (seen.has(next.id)) continue;
    seen.add(next.id);
    result.push(next);
    const children = childrenByParent.get(next.id);
    if (children) queue.push(...children);
  }
  return result;
}

/**
 * Builds an ordered depth-first forest of tasks with tree connectors and descendant rollup counts.
 *
 * Tasks whose `parentId` is missing from the visible slice are promoted to roots so filtered views still render
 * cleanly without dropping matching subtasks.
 */
export function buildTaskForest(
  tasks: readonly Task[],
  options: {
    includeDeleted?: boolean;
    rootParentId?: number;
    collapseCompletedParents?: boolean;
    collapseSteps?: boolean;
  } = {},
): TaskTreeNode[] {
  const { includeDeleted = false, rootParentId, collapseCompletedParents = false, collapseSteps = false } = options;
  const visible = includeDeleted ? [...tasks] : tasks.filter((task) => task.status !== "deleted");
  const visibleIds = new Set(visible.map((task) => task.id));

  const childrenByParent = new Map<number | undefined, Task[]>();
  for (const task of visible) {
    const key =
      task.parentId !== undefined && visibleIds.has(task.parentId) && task.parentId !== task.id
        ? task.parentId
        : rootParentId;
    const siblings = childrenByParent.get(key) ?? [];
    siblings.push(task);
    childrenByParent.set(key, siblings);
  }

  const descendantMap = new Map<number, TodoCounts>();
  const computeDescendants = (id: number, visiting: Set<number>): TodoCounts => {
    const cached = descendantMap.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return { total: 0, pending: 0, inProgress: 0, completed: 0 };
    visiting.add(id);
    const direct = childrenByParent.get(id) ?? [];
    const totals: TodoCounts = { total: 0, pending: 0, inProgress: 0, completed: 0 };
    for (const child of direct) {
      if (child.status !== "deleted") {
        totals.total += 1;
        if (child.status === "pending") totals.pending += 1;
        else if (child.status === "in_progress") totals.inProgress += 1;
        else if (child.status === "completed") totals.completed += 1;
      }
      const sub = computeDescendants(child.id, visiting);
      totals.total += sub.total;
      totals.pending += sub.pending;
      totals.inProgress += sub.inProgress;
      totals.completed += sub.completed;
    }
    visiting.delete(id);
    descendantMap.set(id, totals);
    return totals;
  };

  for (const task of visible) computeDescendants(task.id, new Set());

  const addTaskAndDescendants = (counts: TodoCounts, child: Task): void => {
    if (child.status !== "deleted") {
      counts.total += 1;
      if (child.status === "pending") counts.pending += 1;
      else if (child.status === "in_progress") counts.inProgress += 1;
      else if (child.status === "completed") counts.completed += 1;
    }
    const sub = descendantMap.get(child.id);
    if (!sub) return;
    counts.total += sub.total;
    counts.pending += sub.pending;
    counts.inProgress += sub.inProgress;
    counts.completed += sub.completed;
  };

  const nodes: TaskTreeNode[] = [];
  const visited = new Set<number>();

  const walk = (parentKey: number | undefined, depth: number, ancestorHasNext: boolean[]): void => {
    const rawSiblings = childrenByParent.get(parentKey) ?? [];
    const siblings =
      collapseSteps && parentKey !== undefined ? rawSiblings.filter((child) => !isStepTask(child)) : rawSiblings;
    siblings.forEach((task, index) => {
      if (visited.has(task.id)) return;
      visited.add(task.id);
      const isLastSibling = index === siblings.length - 1;
      const descendants = descendantMap.get(task.id) ?? { total: 0, pending: 0, inProgress: 0, completed: 0 };
      const allDescendantsDone = descendants.total > 0 && descendants.completed === descendants.total;
      const collapseAsDone = collapseCompletedParents && task.status === "completed" && allDescendantsDone;

      const hiddenSteps: TodoCounts = { total: 0, pending: 0, inProgress: 0, completed: 0 };
      if (collapseSteps && !collapseAsDone) {
        for (const child of childrenByParent.get(task.id) ?? []) {
          if (isStepTask(child)) addTaskAndDescendants(hiddenSteps, child);
        }
      }

      nodes.push({ task, depth, isLastSibling, ancestorHasNext: [...ancestorHasNext], descendants, hiddenSteps });
      if (collapseAsDone) return;
      walk(task.id, depth + 1, [...ancestorHasNext, !isLastSibling]);
    });
  };

  walk(rootParentId, 0, []);
  return nodes;
}

/** Formats tree connector prefix (`├─`, `└─`, `│ `) for a node at `depth`. */
export function formatTreePrefix(node: TaskTreeNode): string {
  if (node.depth === 0) return "";
  const indent = node.ancestorHasNext
    .slice(1)
    .map((hasNext) => (hasNext ? "│  " : "   "))
    .join("");
  return `${indent}${node.isLastSibling ? "└─ " : "├─ "}`;
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalMultiline(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeIdArray(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const unique = [...new Set(value.filter((id): id is number => Number.isSafeInteger(id) && id > 0))];
  return unique.length > 0 ? unique : undefined;
}

function errorResult(state: TaskState, message: string): MutationResult {
  return { state, changed: false, text: `Error: ${message}`, error: message };
}

function validateParentId(tasks: readonly Task[], parentId: number | undefined, label: string): string | null {
  if (parentId === undefined) return null;
  if (!Number.isSafeInteger(parentId) || parentId <= 0) return `${label}: invalid parentId ${String(parentId)}`;
  const parent = tasks.find((task) => task.id === parentId);
  if (!parent) return `${label}: parent #${parentId} not found`;
  if (parent.status === "deleted") return `${label}: parent #${parentId} is deleted`;
  return null;
}

function validateBlockedBy(
  existingTasks: readonly Task[],
  existingNextId: number,
  blockedBy: readonly number[] | undefined,
  label: string,
): string | null {
  if (!blockedBy || blockedBy.length === 0) return null;
  for (const depId of blockedBy) {
    if (!Number.isSafeInteger(depId) || depId <= 0) return `${label}: invalid blockedBy id ${String(depId)}`;
    const existing = existingTasks.find((task) => task.id === depId);
    if (existing) {
      if (existing.status === "deleted") return `${label}: #${depId} is deleted`;
      continue;
    }
    if (depId >= existingNextId) {
      return `${label}: #${depId} is another item in this batch; create the prerequisite first, then the dependent with blockedBy`;
    }
    return `${label}: #${depId} not found`;
  }
  return null;
}

function validateTaskUrl(url: unknown, label: string): string | null {
  if (url === undefined || url === null) return null;
  if (typeof url !== "string") return `${label}: url must be a string`;
  if (!url.trim()) return null;
  if (!normalizeOptionalUrl(url)) return `${label}: url must be an http:// or https:// URL`;
  return null;
}

function validateCreateTree(
  item: CreateTaskInput,
  existingTasks: readonly Task[],
  existingNextId: number,
  pathLabel: string,
  depth: number,
  requireNoParentId: boolean,
): string | null {
  if (depth > MAX_NESTING_DEPTH) return `${pathLabel}: subtask nesting exceeds max depth ${MAX_NESTING_DEPTH}`;
  if (!item || typeof item !== "object") return `${pathLabel}: task item must be an object`;
  const subject = normalizeOptionalString(item.subject);
  if (!subject) return `${pathLabel}: subject required for create`;
  if (requireNoParentId && item.parentId !== undefined) {
    return `${pathLabel}: nested subtask cannot specify parentId (its parent is the enclosing task)`;
  }
  const parentErr = validateParentId(existingTasks, item.parentId, pathLabel);
  if (parentErr) return parentErr;
  const blockedErr = validateBlockedBy(existingTasks, existingNextId, item.blockedBy, `${pathLabel} blockedBy`);
  if (blockedErr) return blockedErr;
  const codeErr = validateCodeExample(normalizeOptionalMultiline(item.codeExample));
  if (codeErr) return `${pathLabel}: ${codeErr}`;
  const urlErr = validateTaskUrl(item.url, pathLabel);
  if (urlErr) return urlErr;
  if (item.subtasks !== undefined) {
    if (!Array.isArray(item.subtasks)) return `${pathLabel}: subtasks must be an array`;
    for (let index = 0; index < item.subtasks.length; index += 1) {
      const childErr = validateCreateTree(
        item.subtasks[index],
        existingTasks,
        existingNextId,
        `${pathLabel}.subtasks[${index}]`,
        depth + 1,
        true,
      );
      if (childErr) return childErr;
    }
  }
  if (item.steps !== undefined) {
    if (!Array.isArray(item.steps)) return `${pathLabel}: steps must be an array`;
    for (let index = 0; index < item.steps.length; index += 1) {
      const stepErr = validateCreateTree(
        item.steps[index],
        existingTasks,
        existingNextId,
        `${pathLabel}.steps[${index}]`,
        depth + 1,
        true,
      );
      if (stepErr) return stepErr;
    }
  }
  return null;
}

function appendCreateTree(
  item: CreateTaskInput,
  state: TaskState,
  created: Task[],
  inheritedParentId: number | undefined,
  defaultKind?: string,
): void {
  const id = state.nextId;
  state.nextId += 1;
  const parentId = item.parentId ?? inheritedParentId;
  const description = normalizeOptionalMultiline(item.description);
  const plan = normalizeOptionalMultiline(item.plan);
  const summary = normalizeOptionalMultiline(item.summary);
  const codeExample = normalizeOptionalMultiline(item.codeExample);
  const url = normalizeOptionalUrl(item.url);
  const blockedReason = normalizeOptionalString(item.blockedReason);
  const resolvedKind = normalizeOptionalString(item.kind)?.toLowerCase() ?? defaultKind;
  const task: Task = {
    id,
    subject: item.subject.trim(),
    status: "pending",
    ...(description ? { description } : {}),
    ...(plan ? { plan } : {}),
    ...(summary ? { summary } : {}),
    ...(codeExample ? { codeExample } : {}),
    ...(normalizeOptionalString(item.activeForm) ? { activeForm: item.activeForm!.trim() } : {}),
    ...(resolvedKind ? { kind: resolvedKind } : {}),
    ...(url ? { url } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(normalizeIdArray(item.blockedBy) ? { blockedBy: normalizeIdArray(item.blockedBy) } : {}),
    ...(blockedReason ? { blockedReason } : {}),
    ...(normalizeOptionalString(item.owner) ? { owner: item.owner!.trim() } : {}),
    ...(item.metadata && Object.keys(item.metadata).length > 0 ? { metadata: { ...item.metadata } } : {}),
  };
  state.tasks.push(task);
  created.push(task);
  if (item.subtasks) {
    for (const child of item.subtasks) appendCreateTree(child, state, created, id);
  }
  if (item.steps) {
    for (const step of item.steps) appendCreateTree(step, state, created, id, "step");
  }
}

function handleCreate(state: TaskState, params: TaskMutationParams): MutationResult {
  const hasSubject = params.subject !== undefined;
  const hasTasks = params.tasks !== undefined;
  if (hasSubject && hasTasks) return errorResult(state, "create requires subject or tasks[], not both");
  if (!hasSubject && !hasTasks) return errorResult(state, "subject required for create");

  const next = cloneTaskState(state);
  const created: Task[] = [];

  if (hasTasks) {
    if (!Array.isArray(params.tasks) || params.tasks.length === 0) {
      return errorResult(state, "tasks[] must be non-empty");
    }
    const disallowedTopLevel = (
      [
        "description",
        "plan",
        "summary",
        "codeExample",
        "activeForm",
        "url",
        "blockedBy",
        "blockedReason",
        "owner",
        "metadata",
        "subtasks",
        "steps",
      ] as const
    ).filter((key) => params[key] !== undefined);
    if (disallowedTopLevel.length > 0) {
      return errorResult(
        state,
        `create with tasks[] takes ${disallowedTopLevel.join(", ")} on each item, not at the top level`,
      );
    }
    const batchParentId = params.parentId === null ? undefined : params.parentId;
    const parentErr = validateParentId(state.tasks, batchParentId, "parentId");
    if (parentErr) return errorResult(state, parentErr);

    for (let index = 0; index < params.tasks.length; index += 1) {
      const err = validateCreateTree(params.tasks[index], next.tasks, next.nextId, `tasks[${index}]`, 0, false);
      if (err) return errorResult(state, err);
      appendCreateTree(params.tasks[index], next, created, batchParentId);
    }
  } else {
    const singleItem: CreateTaskInput = {
      subject: params.subject ?? "",
      description: params.description,
      plan: params.plan ?? undefined,
      summary: params.summary ?? undefined,
      codeExample: params.codeExample ?? undefined,
      activeForm: params.activeForm,
      kind: params.kind ?? undefined,
      url: params.url ?? undefined,
      parentId: params.parentId ?? undefined,
      blockedBy: params.blockedBy,
      blockedReason: params.blockedReason ?? undefined,
      owner: params.owner,
      metadata: params.metadata,
      subtasks: params.subtasks,
      steps: params.steps,
    };
    const err = validateCreateTree(singleItem, state.tasks, state.nextId, "create", 0, false);
    if (err) return errorResult(state, err);
    appendCreateTree(singleItem, next, created, undefined);
  }

  const lines = created.map((task) => {
    const kind = task.kind ? ` [${task.kind}]` : "";
    const parent = task.parentId !== undefined ? ` under #${task.parentId}` : "";
    return `Created #${task.id}: ${task.subject}${kind}${parent} (${task.status})`;
  });
  return { state: next, changed: true, text: lines.join("\n") };
}

function handleUpdate(state: TaskState, params: TaskMutationParams): MutationResult {
  if (!Number.isSafeInteger(params.id)) return errorResult(state, "id required for update");
  const existing = state.tasks.find((task) => task.id === params.id);
  if (!existing) return errorResult(state, `#${params.id} not found`);

  const hasMutable =
    params.subject !== undefined ||
    params.description !== undefined ||
    params.plan !== undefined ||
    params.summary !== undefined ||
    params.codeExample !== undefined ||
    params.steeredByUser !== undefined ||
    params.activeForm !== undefined ||
    params.kind !== undefined ||
    params.url !== undefined ||
    params.parentId !== undefined ||
    params.status !== undefined ||
    params.owner !== undefined ||
    params.metadata !== undefined ||
    params.addBlockedBy !== undefined ||
    params.removeBlockedBy !== undefined ||
    params.blockedReason !== undefined ||
    params.completeChildren === true;
  if (!hasMutable) {
    return errorResult(
      state,
      "update requires at least one mutable field: subject, description, plan, summary, codeExample, activeForm, kind, parentId, status, owner, metadata, addBlockedBy, removeBlockedBy, or blockedReason",
    );
  }

  if (params.status !== undefined) {
    if (!TASK_STATUSES.has(params.status)) return errorResult(state, `invalid status "${String(params.status)}"`);
    if (!isTransitionValid(existing.status, params.status)) {
      return errorResult(state, `illegal transition ${existing.status} → ${params.status}`);
    }
  }

  if (params.codeExample !== undefined && params.codeExample !== null) {
    const codeErr = validateCodeExample(normalizeOptionalMultiline(params.codeExample));
    if (codeErr) return errorResult(state, codeErr);
  }
  const urlErr = validateTaskUrl(params.url, "update");
  if (urlErr) return errorResult(state, urlErr);

  if (params.parentId !== undefined && params.parentId !== null && params.parentId !== 0) {
    if (params.parentId === existing.id) return errorResult(state, `cannot set #${existing.id} as its own parent`);
    const parentErr = validateParentId(state.tasks, params.parentId, "parentId");
    if (parentErr) return errorResult(state, parentErr);
    if (hasAncestorCycle(state.tasks, existing.id, params.parentId)) {
      return errorResult(state, `parentId #${params.parentId} would create a parent cycle`);
    }
  }

  if (params.addBlockedBy !== undefined) {
    if (params.addBlockedBy.includes(existing.id)) return errorResult(state, `cannot block #${existing.id} on itself`);
    const blockedErr = validateBlockedBy(state.tasks, state.nextId, params.addBlockedBy, "addBlockedBy");
    if (blockedErr) return errorResult(state, blockedErr);
    if (detectCycle(state.tasks, existing.id, params.addBlockedBy)) {
      return errorResult(state, "addBlockedBy would create a cycle in the blockedBy graph");
    }
  }

  const next = cloneTaskState(state);
  const target = next.tasks.find((task) => task.id === params.id)!;
  const previousStatus = target.status;
  let changed = false;

  if (params.subject !== undefined) {
    const trimmed = params.subject.trim();
    if (!trimmed) return errorResult(state, "subject cannot be blank");
    if (trimmed !== target.subject) {
      target.subject = trimmed;
      changed = true;
    }
  }
  if (params.description !== undefined) {
    const normalized = normalizeOptionalMultiline(params.description);
    if (normalized !== target.description) {
      if (normalized === undefined) delete target.description;
      else target.description = normalized;
      changed = true;
    }
  }
  if (params.plan !== undefined) {
    const normalized = params.plan === null ? undefined : normalizeOptionalMultiline(params.plan);
    if (normalized !== target.plan) {
      if (normalized === undefined) delete target.plan;
      else target.plan = normalized;
      changed = true;
    }
  }
  if (params.summary !== undefined) {
    const normalized = params.summary === null ? undefined : normalizeOptionalMultiline(params.summary);
    if (normalized !== target.summary) {
      if (normalized === undefined) delete target.summary;
      else target.summary = normalized;
      changed = true;
    }
  }
  if (params.codeExample !== undefined) {
    const normalized = params.codeExample === null ? undefined : normalizeOptionalMultiline(params.codeExample);
    if (normalized !== target.codeExample) {
      if (normalized === undefined) delete target.codeExample;
      else target.codeExample = normalized;
      changed = true;
    }
  }
  if (params.steeredByUser !== undefined) {
    const normalized = params.steeredByUser ? true : undefined;
    if (normalized !== target.steeredByUser) {
      if (normalized === undefined) delete target.steeredByUser;
      else target.steeredByUser = true;
      changed = true;
    }
  }
  if (params.activeForm !== undefined) {
    const normalized = normalizeOptionalString(params.activeForm);
    if (normalized !== target.activeForm) {
      if (normalized === undefined) delete target.activeForm;
      else target.activeForm = normalized;
      changed = true;
    }
  }
  if (params.kind !== undefined) {
    const normalized = params.kind === null ? undefined : normalizeOptionalString(params.kind)?.toLowerCase();
    if (normalized !== target.kind) {
      if (normalized === undefined) delete target.kind;
      else target.kind = normalized;
      changed = true;
    }
  }
  if (params.url !== undefined) {
    const normalized = params.url === null ? undefined : normalizeOptionalUrl(params.url);
    if (normalized !== target.url) {
      if (normalized === undefined) delete target.url;
      else target.url = normalized;
      changed = true;
    }
  }
  if (params.parentId !== undefined) {
    const normalized = params.parentId === null || params.parentId === 0 ? undefined : params.parentId;
    if (normalized !== target.parentId) {
      if (normalized === undefined) delete target.parentId;
      else target.parentId = normalized;
      changed = true;
    }
  }
  if (params.owner !== undefined) {
    const normalized = normalizeOptionalString(params.owner);
    if (normalized !== target.owner) {
      if (normalized === undefined) delete target.owner;
      else target.owner = normalized;
      changed = true;
    }
  }
  if (params.metadata !== undefined) {
    const merged: Record<string, unknown> = { ...(target.metadata ?? {}) };
    for (const [key, value] of Object.entries(params.metadata)) {
      if (value === null) delete merged[key];
      else merged[key] = value;
    }
    const nextMeta = Object.keys(merged).length > 0 ? merged : undefined;
    if (JSON.stringify(nextMeta) !== JSON.stringify(target.metadata)) {
      if (nextMeta === undefined) delete target.metadata;
      else target.metadata = nextMeta;
      changed = true;
    }
  }
  if (params.addBlockedBy !== undefined || params.removeBlockedBy !== undefined) {
    const set = new Set(target.blockedBy ?? []);
    for (const dep of params.addBlockedBy ?? []) set.add(dep);
    for (const dep of params.removeBlockedBy ?? []) set.delete(dep);
    const updated = [...set].sort((leftId, rightId) => leftId - rightId);
    const nextBlocked = updated.length > 0 ? updated : undefined;
    if (JSON.stringify(nextBlocked) !== JSON.stringify(target.blockedBy)) {
      if (nextBlocked === undefined) delete target.blockedBy;
      else target.blockedBy = nextBlocked;
      changed = true;
    }
  }
  if (params.blockedReason !== undefined) {
    const normalized = params.blockedReason === null ? undefined : normalizeOptionalString(params.blockedReason);
    if (normalized !== target.blockedReason) {
      if (normalized === undefined) delete target.blockedReason;
      else target.blockedReason = normalized;
      changed = true;
    }
  }

  const promotedAncestors: number[] = [];
  if (params.status !== undefined && params.status !== target.status) {
    target.status = params.status;
    changed = true;
    // Moving a subtask to in_progress automatically activates any pending parent chain so the tree path lights up.
    if (params.status === "in_progress") {
      let ancestorId = target.parentId;
      const visited = new Set<number>();
      while (ancestorId !== undefined && !visited.has(ancestorId)) {
        visited.add(ancestorId);
        const ancestor = next.tasks.find((task) => task.id === ancestorId);
        if (!ancestor) break;
        if (ancestor.status === "pending") {
          ancestor.status = "in_progress";
          promotedAncestors.push(ancestor.id);
        }
        ancestorId = ancestor.parentId;
      }
    }
  }

  let completedChildren = 0;
  if (params.completeChildren && target.status === "completed") {
    for (const child of collectDescendants(next.tasks, target.id)) {
      if (child.status !== "completed" && child.status !== "deleted") {
        child.status = "completed";
        completedChildren += 1;
        changed = true;
      }
    }
  }

  if (!changed) {
    return {
      state,
      changed: false,
      text: `No change: #${target.id} already matches the requested values (status: ${target.status})`,
    };
  }

  const statusNote = previousStatus !== target.status ? ` (${previousStatus} → ${target.status})` : "";
  const extraParts: string[] = [];
  if (promotedAncestors.length > 0)
    extraParts.push(`activated parent ${promotedAncestors.map((id) => `#${id}`).join(", ")}`);
  if (completedChildren > 0) extraParts.push(`completed ${completedChildren} subtask(s)`);
  if (previousStatus !== "in_progress" && target.status === "in_progress" && !target.plan) {
    extraParts.push("note: set plan on what will be done as work starts");
  }
  if (previousStatus !== "completed" && target.status === "completed" && !target.summary) {
    extraParts.push(
      "note: add a concise one-paragraph summary (why + what) and a granular before/after production codeExample if applicable",
    );
  }
  const suffix = extraParts.length > 0 ? ` — ${extraParts.join("; ")}` : "";
  return { state: next, changed: true, text: `Updated #${target.id}${statusNote}${suffix}` };
}

function handleDelete(state: TaskState, params: TaskMutationParams): MutationResult {
  if (!Number.isSafeInteger(params.id)) return errorResult(state, "id required for delete");
  const existing = state.tasks.find((task) => task.id === params.id);
  if (!existing) return errorResult(state, `#${params.id} not found`);
  if (existing.status === "deleted") return errorResult(state, `#${params.id} is already deleted`);

  const next = cloneTaskState(state);
  const target = next.tasks.find((task) => task.id === params.id)!;
  target.status = "deleted";
  const descendants = collectDescendants(next.tasks, target.id);
  for (const child of descendants) child.status = "deleted";
  const subNote = descendants.length > 0 ? ` (+ ${descendants.length} subtask(s))` : "";
  return { state: next, changed: true, text: `Deleted #${target.id}: ${target.subject}${subNote}` };
}

function handleClear(state: TaskState): MutationResult {
  const count = state.tasks.length;
  return { state: emptyTaskState(), changed: count > 0, text: `Cleared ${count} task${count === 1 ? "" : "s"}` };
}

function handleList(state: TaskState, params: TaskMutationParams): MutationResult {
  const includeDeleted = params.includeDeleted === true;
  let tasks = includeDeleted ? [...state.tasks] : selectVisibleTasks(state);
  if (params.parentId !== undefined && params.parentId !== null) {
    const parent = state.tasks.find((task) => task.id === params.parentId);
    if (!parent) return errorResult(state, `parent #${params.parentId} not found`);
    tasks = collectDescendants(tasks, params.parentId, includeDeleted);
  }
  if (params.status !== undefined) tasks = tasks.filter((task) => task.status === params.status);
  if (typeof params.kind === "string" && params.kind.trim()) {
    const needle = params.kind.trim().toLowerCase();
    tasks = tasks.filter((task) => task.kind === needle);
  }
  if (tasks.length === 0) return { state, changed: false, text: "No tasks" };

  const forest = buildTaskForest(tasks, {
    includeDeleted,
    rootParentId: params.parentId ?? undefined,
    collapseSteps: params.includeSteps === false,
  });
  const lines = forest.map((node) => {
    const { task, descendants, hiddenSteps } = node;
    const prefix = formatTreePrefix(node);
    const visual = getTaskVisualState(state.tasks, task);
    const statusLabel = visual === "blocked" ? "blocked" : task.status;
    const kind = task.kind ? ` [${task.kind}]` : "";
    const progress =
      hiddenSteps.total > 0 && hiddenSteps.total === descendants.total
        ? ` (${hiddenSteps.completed}/${hiddenSteps.total} steps ▸)`
        : descendants.total > 0
          ? ` (${descendants.completed}/${descendants.total})${hiddenSteps.total > 0 ? ` ▸ ${hiddenSteps.total} steps` : ""}`
          : "";
    const form = task.status === "in_progress" && task.activeForm ? ` (${task.activeForm})` : "";
    const blockerTag = formatBlockerTag(state.tasks, task);
    const blocked = blockerTag ? ` ${blockerTag}` : "";
    const steered = task.steeredByUser ? " ✎" : "";
    const excerpt =
      task.status === "completed" && task.summary
        ? ` · ${firstLinePreview(task.summary, 80)}${task.codeExample ? " ±" : ""}`
        : "";
    return `${prefix}[${statusLabel}] #${task.id} ${task.subject}${kind}${progress}${form}${blocked}${steered}${excerpt}`;
  });
  return { state, changed: false, text: lines.join("\n") };
}

function handleGet(state: TaskState, params: TaskMutationParams): MutationResult {
  if (!Number.isSafeInteger(params.id)) return errorResult(state, "id required for get");
  const task = state.tasks.find((entry) => entry.id === params.id);
  if (!task) return errorResult(state, `#${params.id} not found`);

  const visual = getTaskVisualState(state.tasks, task);
  const statusTag = visual === "blocked" ? "pending, blocked" : task.status;
  const lines: string[] = [`#${task.id} ${task.subject} [${statusTag}]`];
  lines.push(`role: ${isStepTask(task) ? "step" : task.parentId !== undefined ? "subtask" : "task"}`);
  if (task.kind) lines.push(`kind: ${task.kind}`);
  if (task.url) lines.push(`url: ${task.url}`);
  if (task.steeredByUser) lines.push("steeredByUser: true");
  if (task.parentId !== undefined) {
    const parent = state.tasks.find((entry) => entry.id === task.parentId);
    lines.push(`parent: #${task.parentId}${parent ? ` ${parent.subject}` : ""}`);
  }
  if (task.activeForm) lines.push(`activeForm: ${task.activeForm}`);
  if (task.owner) lines.push(`owner: ${task.owner}`);
  if (task.plan) lines.push(`plan:\n${task.plan}`);
  if (task.description) lines.push(`description: ${task.description}`);
  if (task.summary) lines.push(`summary:\n${task.summary}`);
  if (task.codeExample) lines.push(`codeExample:\n${task.codeExample}`);
  if (task.blockedBy?.length) lines.push(`blockedBy: ${task.blockedBy.map((id) => `#${id}`).join(", ")}`);
  if (task.blockedReason) lines.push(`blockedReason: ${task.blockedReason}`);
  const blocks = deriveBlocks(state.tasks, task.id);
  if (blocks.length > 0) lines.push(`blocks: ${blocks.map((id) => `#${id}`).join(", ")}`);
  const children = state.tasks.filter((entry) => entry.parentId === task.id && entry.status !== "deleted");
  const subtasks = children.filter((child) => !isStepTask(child));
  const steps = children.filter((child) => isStepTask(child));
  const pushChildren = (heading: string, entries: readonly Task[]): void => {
    if (entries.length === 0) return;
    const done = entries.filter((child) => child.status === "completed").length;
    lines.push(`${heading} (${done}/${entries.length}):`);
    for (const child of entries) {
      const kind = child.kind ? ` [${child.kind}]` : "";
      const summary = child.summary ? ` · ${firstLinePreview(child.summary, 80)}` : "";
      lines.push(`  [${child.status}] #${child.id} ${child.subject}${kind}${summary}`);
    }
  };
  pushChildren("subtasks", subtasks);
  pushChildren("steps", steps);
  if (task.metadata && Object.keys(task.metadata).length > 0) {
    lines.push(`metadata: ${JSON.stringify(task.metadata)}`);
  }
  return { state, changed: false, text: lines.join("\n") };
}

/**
 * Pure reducer for all `todo` tool actions.
 *
 * Never mutates `state` in place: invalid calls return the original state and an `error` string.
 *
 * @example
 * applyTaskMutation(emptyTaskState(), "create", { action: "create", subject: "#42 Feature", subtasks: [{ subject: "L1" }] })
 */
export function applyTaskMutation(state: TaskState, action: TaskAction, params: TaskMutationParams): MutationResult {
  switch (action) {
    case "create":
      return handleCreate(state, params);
    case "update":
      return handleUpdate(state, params);
    case "delete":
      return handleDelete(state, params);
    case "clear":
      return handleClear(state);
    case "list":
      return handleList(state, params);
    case "get":
      return handleGet(state, params);
    default:
      return errorResult(state, `unknown action "${String(action)}"`);
  }
}

const optional = (value: unknown, valid: (item: unknown) => boolean): boolean => value === undefined || valid(value);
const isString = (value: unknown): boolean => typeof value === "string";
const isBoolean = (value: unknown): boolean => typeof value === "boolean";

function isTask(value: unknown): value is Task {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(record.id) &&
    typeof record.subject === "string" &&
    TASK_STATUSES.has(record.status) &&
    optional(record.description, isString) &&
    optional(record.plan, isString) &&
    optional(record.summary, isString) &&
    optional(record.codeExample, isString) &&
    optional(record.steeredByUser, isBoolean) &&
    optional(record.activeForm, isString) &&
    optional(record.kind, isString) &&
    optional(record.url, isString) &&
    optional(record.parentId, (id) => Number.isSafeInteger(id)) &&
    optional(record.owner, isString) &&
    optional(record.blockedBy, (list) => Array.isArray(list) && list.every((id) => Number.isSafeInteger(id))) &&
    optional(record.metadata, (meta) => typeof meta === "object" && meta !== null)
  );
}

/** Validates a persisted `TaskDetails` snapshot before replaying it from a session branch. */
export function isTaskDetails(value: unknown): value is TaskDetails {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return Array.isArray(record.tasks) && record.tasks.every(isTask) && Number.isSafeInteger(record.nextId);
}

/**
 * Walks the current session branch chronologically and returns the latest persisted `TaskState`.
 *
 * Reads `outputty-todo-state` custom entries first (with legacy `rpiv-todo-state` compatibility), falling back to
 * `todo` tool result details so tasks survive `/reload`, `/resume`, `/tree`, `codemode`, and session compaction.
 */
export function replayFromBranch(ctx: { sessionManager: { getBranch(): Iterable<unknown> } }): TaskState {
  let fromEntries: TaskState | undefined;
  let fromToolResults: TaskState | undefined;
  for (const rawEntry of ctx.sessionManager.getBranch()) {
    const entry = rawEntry as {
      type?: string;
      customType?: string;
      data?: unknown;
      message?: { role?: string; toolName?: string; details?: unknown };
    };
    if (entry.type === "custom") {
      if (
        (entry.customType === STATE_ENTRY_TYPE || entry.customType === LEGACY_STATE_ENTRY_TYPE) &&
        isTaskDetails(entry.data)
      ) {
        fromEntries = cloneTaskState({ tasks: entry.data.tasks, nextId: entry.data.nextId });
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message?.role !== "toolResult" || message.toolName !== TOOL_NAME) continue;
    if (!isTaskDetails(message.details)) continue;
    fromToolResults = cloneTaskState({ tasks: message.details.tasks, nextId: message.details.nextId });
  }
  return fromEntries ?? fromToolResults ?? emptyTaskState();
}
