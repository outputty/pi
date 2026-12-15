/**
 * Transcript and slash-command renderers for `todo` tool calls/results, `/todos` plain output, and live `respond` updates.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { AgentUpdateData } from "../state/bridge.ts";
import {
  buildTaskForest,
  firstLinePreview,
  formatBlockerTag,
  formatTaskUrlLabel,
  formatTerminalHyperlink,
  resolveTaskPrUrl,
  sanitizeTerminalText,
  selectTodoCounts,
  type TaskAction,
  type TaskDetails,
  type TaskMutationParams,
  type TaskState,
  type TaskStatus,
} from "../state/task-store.ts";
import { singleLineComponent, truncateLine, wrapPlainText } from "./primitives.ts";
import { STATUS_COLOR, STATUS_GLYPH } from "./status-badge.ts";
import { formatOverlayConnector, type TaskRowRenderOptions } from "./task-row.ts";

const ACTION_GLYPH: Record<TaskAction, string> = {
  create: "+",
  update: "→",
  delete: "×",
  get: "›",
  list: "☰",
  clear: "∅",
};

/** Renders the full tree summary for the `/todos` slash command in non-TUI fallback mode. */
export function formatTodosCommandOutput(state: TaskState, options: TaskRowRenderOptions = {}): string {
  const counts = selectTodoCounts(state);
  if (counts.total === 0) return "No todos on the current branch.";
  const forest = buildTaskForest(state.tasks, { includeDeleted: false, collapseCompletedParents: false });
  const header = `Todos (${counts.completed}/${counts.total} done · ${counts.inProgress} in progress · ${counts.pending} pending)`;
  const hyperlinks = options.hyperlinks ?? false;
  const lines = forest.map((node) => {
    const { task, descendants } = node;
    const connector = formatOverlayConnector(node);
    const prUrl = resolveTaskPrUrl(task, options.repoWebUrl);
    const prLabel = prUrl ? formatTaskUrlLabel(prUrl) : undefined;
    let kindAndUrl = "";
    if (prUrl && prLabel && task.kind === "layer") {
      kindAndUrl = ` ${formatTerminalHyperlink(prLabel, prUrl, hyperlinks)}`;
    } else {
      if (task.kind) kindAndUrl += ` [${sanitizeTerminalText(task.kind)}]`;
      if (prUrl && prLabel) kindAndUrl += ` ${formatTerminalHyperlink(prLabel, prUrl, hyperlinks)}`;
    }
    const progress = descendants.total > 0 ? ` (${descendants.completed}/${descendants.total})` : "";
    const form = task.status === "in_progress" && task.activeForm ? ` (${sanitizeTerminalText(task.activeForm)})` : "";
    const blockerTag = formatBlockerTag(state.tasks, task);
    const blocked = blockerTag ? ` ${blockerTag}` : "";
    const steered = task.steeredByUser ? " ✎" : "";
    const summary = task.summary ? ` · ${firstLinePreview(task.summary, 72)}` : "";
    const diff = task.codeExample ? " ±" : "";
    return `${connector}${STATUS_GLYPH[task.status]} #${task.id} ${sanitizeTerminalText(task.subject)}${kindAndUrl}${progress}${form}${blocked}${steered}${summary}${diff}`;
  });
  return [header, ...lines].join("\n");
}

/** Renders the compact `todo` tool call line in the transcript. */
export function renderTodoCall(
  args: Partial<TaskMutationParams> & { action?: TaskAction },
  theme: Theme,
  state: TaskState,
): Component {
  let text = theme.fg("toolTitle", theme.bold("todo "));
  if (args.action) text += theme.fg("muted", ACTION_GLYPH[args.action] ?? args.action);

  if (args.action === "create" && args.subject) {
    const subCount = Array.isArray(args.subtasks) ? args.subtasks.length : 0;
    const stepCount = Array.isArray(args.steps) ? args.steps.length : 0;
    const parts: string[] = [];
    if (subCount > 0) parts.push(`+${subCount} subtasks`);
    if (stepCount > 0) parts.push(`+${stepCount} steps`);
    const subSuffix = parts.length > 0 ? ` (${parts.join(", ")})` : "";
    text += ` ${theme.fg("dim", `${sanitizeTerminalText(args.subject)}${subSuffix}`)}`;
  } else if (args.action === "create" && Array.isArray(args.tasks)) {
    text += ` ${theme.fg("dim", `${args.tasks.length} tasks`)}`;
  } else if ((args.action === "update" || args.action === "get" || args.action === "delete") && args.id !== undefined) {
    const task = state.tasks.find((entry) => entry.id === args.id);
    text += ` ${theme.fg("accent", task ? sanitizeTerminalText(task.subject) : `#${args.id}`)}`;
  } else if (args.action === "list" && args.status) {
    text += ` ${theme.fg("muted", args.status)}`;
  }
  return singleLineComponent(text);
}

type ToolResultView = { content?: Array<{ type: string; text?: string }>; details?: unknown };

function echoedStatus(details: TaskDetails | undefined): TaskStatus | undefined {
  if (!details) return undefined;
  const params = details.params ?? {};
  if (details.action === "create") return "pending";
  if ((details.action === "update" || details.action === "delete") && typeof params.id === "number") {
    return details.tasks.find((task) => task.id === params.id)?.status;
  }
  return undefined;
}

/** Renders the compact `todo` tool result line in the transcript. */
export function renderTodoResult(result: ToolResultView, theme: Theme, isError = false): Component {
  const details = result.details as TaskDetails | undefined;
  const failure = details?.error ?? (isError ? result.content?.find((item) => item.type === "text")?.text : undefined);
  if (failure !== undefined) {
    const firstLine = failure.split("\n")[0] ?? "";
    return singleLineComponent(theme.fg("error", firstLine ? `✗ ${firstLine}` : "✗"));
  }
  const status = echoedStatus(details);
  if (status) {
    return singleLineComponent(theme.fg(STATUS_COLOR[status], `${STATUS_GLYPH[status]} ${status}`));
  }
  return singleLineComponent(theme.fg("success", "✓"));
}

/** Renders a durable `outputty-agent-update` custom entry inside Pi's live chat transcript. */
export function renderAgentUpdateEntry(
  entry: { data?: unknown },
  options: { expanded?: boolean },
  theme: Theme,
): Component {
  const raw = (entry.data ?? {}) as Partial<AgentUpdateData>;
  const sender = sanitizeTerminalText(typeof raw.sender === "string" && raw.sender ? raw.sender : "agent");
  const message = typeof raw.message === "string" ? raw.message : "";
  const taskId = Number.isSafeInteger(raw.taskId) && (raw.taskId as number) > 0 ? (raw.taskId as number) : undefined;
  const timestamp = typeof raw.timestamp === "number" ? raw.timestamp : undefined;

  return {
    render(width: number): string[] {
      const safeWidth = Math.max(24, width);
      const taskBadge = taskId !== undefined ? ` ${theme.fg("dim", `(#${taskId})`)}` : "";
      const timeBadge =
        options.expanded && timestamp !== undefined
          ? ` ${theme.fg("dim", new Date(timestamp).toLocaleTimeString())}`
          : "";
      const header = truncateLine(
        `${theme.fg("accent", "◆")} ${theme.fg("accent", theme.bold(sender))}${taskBadge}${timeBadge}`,
        safeWidth,
      );
      const bodyLines = wrapPlainText(message, Math.max(12, safeWidth - 2)).map((line) =>
        truncateLine(`${theme.fg("dim", "│")} ${theme.fg("text", line)}`, safeWidth),
      );
      return [header, ...bodyLines];
    },
    invalidate(): void {},
  };
}

/** Renders the compact `respond` tool call line when tool activity is visible. */
export function renderRespondCall(
  args: { message?: string; label?: string; taskId?: number },
  theme: Theme,
): Component {
  const label = args.label ? ` ${theme.fg("accent", sanitizeTerminalText(args.label))}` : "";
  const taskBadge =
    Number.isSafeInteger(args.taskId) && (args.taskId as number) > 0 ? ` ${theme.fg("dim", `(#${args.taskId})`)}` : "";
  const preview = args.message ? ` ${theme.fg("dim", firstLinePreview(args.message, 80))}` : "";
  return singleLineComponent(`${theme.fg("toolTitle", theme.bold("respond"))}${label}${taskBadge}${preview}`);
}

/** Renders the compact `respond` tool result line when tool activity is visible. */
export function renderRespondResult(
  result: { content?: Array<{ type: string; text?: string }> },
  theme: Theme,
  isError = false,
): Component {
  const text = result.content?.find((item) => item.type === "text")?.text ?? "";
  const line =
    isError || text.startsWith("Error:")
      ? theme.fg("error", `✗ ${sanitizeTerminalText(text || "failed")}`)
      : theme.fg("success", "✓ sent");
  return singleLineComponent(line);
}
