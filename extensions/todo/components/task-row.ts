/**
 * Reusable task, subtask, and runtime-step row components shared across `OverlayPage`, `TaskListPage`, and `TaskDetailPage`.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { resolveTaskLifecycle } from "../machine/task-lifecycle.machine.ts";
import { firstLinePreview, sanitizeTerminalText, type Task, type TaskTreeNode } from "../state/task-store.ts";
import type { BodyRow } from "./primitives.ts";
import {
  renderBlockerBadge,
  renderKindAndUrlBadge,
  renderProgressBadge,
  renderVisualGlyph,
  visualSubjectColor,
} from "./status-badge.ts";

/** Optional rendering controls for PR URL resolution, OSC 8 terminal hyperlinks, and blocker state lookup. */
export interface TaskRowRenderOptions {
  repoWebUrl?: string;
  hyperlinks?: boolean;
  /** Full session task list used to evaluate unresolved `blockedBy` dependencies and visual states. */
  tasks?: readonly Task[];
}

/** Formats the box-drawing connector for a tree node where depth 0 attaches directly under the heading. */
export function formatOverlayConnector(node: TaskTreeNode): string {
  const indent = node.ancestorHasNext.map((hasNext) => (hasNext ? "│  " : "   ")).join("");
  return `${indent}${node.isLastSibling ? "└─ " : "├─ "}`;
}

/** Renders one task row's content (without tree connector) for the `OverlayPage` widget. */
export function renderOverlayTaskContent(
  node: TaskTreeNode,
  theme: Theme,
  showId: boolean,
  options: TaskRowRenderOptions = {},
): string {
  const { task } = node;
  const allTasks = options.tasks ?? [task];
  const { visualState } = resolveTaskLifecycle(allTasks, task);
  const glyph = renderVisualGlyph(visualState, theme);
  let subject = theme.fg(visualSubjectColor(visualState), sanitizeTerminalText(task.subject));
  if (task.status === "completed" || task.status === "deleted") subject = theme.strikethrough(subject);

  let line = glyph;
  if (showId) line += ` ${theme.fg("dim", `#${task.id}`)}`;
  line += ` ${subject}`;
  line += renderKindAndUrlBadge(task, theme, options);
  line += renderProgressBadge(node, theme);
  if (task.status === "in_progress" && task.activeForm) {
    line += ` ${theme.fg("muted", `(${sanitizeTerminalText(task.activeForm)})`)}`;
  }
  line += renderBlockerBadge(allTasks, task, theme);
  if (task.steeredByUser) line += ` ${theme.fg("warning", "✎")}`;
  if (task.codeExample) line += ` ${theme.fg("dim", "±")}`;
  if (task.status === "completed" && task.summary) {
    line += ` ${theme.fg("muted", `· ${firstLinePreview(task.summary, 68)}`)}`;
  } else if (task.status === "in_progress" && !task.activeForm && task.plan) {
    line += ` ${theme.fg("dim", `· ${firstLinePreview(task.plan, 56)}`)}`;
  }
  return line;
}

/** Renders one selectable tree row for `TaskListPage`. */
export function renderListTaskRow(
  node: TaskTreeNode,
  selected: boolean,
  allTasks: readonly Task[],
  theme: Theme,
  options: { repoWebUrl?: string; hyperlinks?: boolean } = {},
): BodyRow {
  const { task } = node;
  const { visualState } = resolveTaskLifecycle(allTasks, task);
  const pointer = selected ? theme.fg("accent", "▸ ") : "  ";
  const indent = "  ".repeat(node.depth);
  const glyph = renderVisualGlyph(visualState, theme);
  const rawSubject = sanitizeTerminalText(task.subject);
  let subject = selected
    ? theme.fg(visualSubjectColor(visualState), theme.bold(rawSubject))
    : theme.fg(visualSubjectColor(visualState), rawSubject);
  if (task.status === "completed") subject = theme.strikethrough(subject);
  const kindAndUrl = renderKindAndUrlBadge(task, theme, options);
  const progress = renderProgressBadge(node, theme);
  const blocked = renderBlockerBadge(allTasks, task, theme);
  const diffMark = task.codeExample ? ` ${theme.fg("dim", "±")}` : "";
  const steerMark = task.steeredByUser ? ` ${theme.fg("warning", "✎")}` : "";
  const preview =
    task.status === "completed" && task.summary
      ? ` ${theme.fg("muted", `· ${firstLinePreview(task.summary, 48)}`)}`
      : "";

  return {
    text: `${pointer}${indent}${glyph} ${theme.fg("dim", `#${task.id}`)} ${subject}${kindAndUrl}${progress}${blocked}${steerMark}${diffMark}${preview}`,
    taskId: task.id,
  };
}

/** Renders one clickable child subtask or runtime step row inside `TaskDetailPage`. */
export function renderChildTaskRow(
  child: Task,
  allTasks: readonly Task[],
  theme: Theme,
  options: { repoWebUrl?: string; hyperlinks?: boolean } = {},
): BodyRow {
  const { visualState } = resolveTaskLifecycle(allTasks, child);
  const glyph = renderVisualGlyph(visualState, theme);
  const kindAndUrl = renderKindAndUrlBadge(child, theme, options);
  const blocked = renderBlockerBadge(allTasks, child, theme);
  const diffMark = child.codeExample ? ` ${theme.fg("dim", "±")}` : "";
  const steerMark = child.steeredByUser ? ` ${theme.fg("warning", "✎")}` : "";
  const excerptSource = child.summary ?? (child.status === "in_progress" ? child.activeForm : child.plan);
  const excerpt = excerptSource ? ` ${theme.fg("muted", `· ${firstLinePreview(excerptSource, 56)}`)}` : "";
  let subjectText = theme.fg(visualSubjectColor(visualState), sanitizeTerminalText(child.subject));
  if (child.status === "completed") subjectText = theme.strikethrough(subjectText);

  return {
    text: `  ${glyph} ${theme.fg("dim", `#${child.id}`)} ${subjectText}${kindAndUrl}${blocked}${steerMark}${diffMark}${excerpt}`,
    taskId: child.id,
  };
}
