/**
 * `TaskDetailPage` — modal inspection page for a single task/ticket/subtask/step.
 *
 * Composes `ModalFrame`, `StatusBadge`, `CodeDiff`, and `TaskRow` components with distinct `Subtasks` and `Steps`
 * drill-down sections.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { renderCodeDiffBlock } from "../components/code-diff.ts";
import { renderModalFrame, type RenderedModalFrame } from "../components/modal-frame.ts";
import { wrapPlainText, type BodyRow, type FooterActionDef } from "../components/primitives.ts";
import { renderVisualGlyph, visualStatusLabel, visualSubjectColor } from "../components/status-badge.ts";
import { renderChildTaskRow } from "../components/task-row.ts";
import { resolveTaskLifecycle } from "../machine/task-lifecycle.machine.ts";
import {
  deriveBlocks,
  formatTaskUrlLabel,
  formatTerminalHyperlink,
  isStepTask,
  resolveTaskPrUrl,
  sanitizeTerminalText,
  type Task,
  type TaskState,
} from "../state/task-store.ts";

export interface TaskDetailPageProps {
  state: TaskState;
  task: Task;
  scrollOffset: number;
  viewportRows: number;
  width: number;
  repoWebUrl?: string;
  hyperlinks: boolean;
  theme: Theme;
  onEditTask: (taskId: number) => void;
  onDeleteTask: (taskId: number) => void;
  onGoParent: () => void;
  onStepTask: (delta: number) => void;
  onShowList: () => void;
}

export interface RenderedTaskDetailPage {
  frame: RenderedModalFrame;
  bodyRowCount: number;
}

function buildDetailBodyRows(
  state: TaskState,
  task: Task,
  innerWidth: number,
  theme: Theme,
  options: { repoWebUrl?: string; hyperlinks: boolean },
): BodyRow[] {
  const rows: BodyRow[] = [];
  const prUrl = resolveTaskPrUrl(task, options.repoWebUrl);
  const { visualState } = resolveTaskLifecycle(state.tasks, task);

  // Status + metadata bar
  const metaParts: string[] = [theme.fg(visualSubjectColor(visualState), visualStatusLabel(visualState))];
  if (task.kind && !(task.kind === "layer" && prUrl)) {
    metaParts.push(theme.fg("dim", `[${sanitizeTerminalText(task.kind)}]`));
  }
  if (prUrl) {
    metaParts.push(formatTerminalHyperlink(theme.fg("accent", formatTaskUrlLabel(prUrl)), prUrl, options.hyperlinks));
  }
  if (task.owner) metaParts.push(theme.fg("dim", `by ${sanitizeTerminalText(task.owner)}`));
  if (task.steeredByUser) metaParts.push(theme.fg("warning", "✎ user-steered"));
  if (task.status === "in_progress" && task.activeForm) {
    metaParts.push(theme.fg("muted", sanitizeTerminalText(task.activeForm)));
  }
  rows.push({ text: metaParts.join(theme.fg("dim", " · ")) });

  // Parent breadcrumb
  if (task.parentId !== undefined) {
    const parent = state.tasks.find((entry) => entry.id === task.parentId);
    if (parent) {
      rows.push({
        text: `${theme.fg("dim", "Parent:")} ${theme.fg("accent", `#${parent.id} ${sanitizeTerminalText(parent.subject)}`)}`,
        taskId: parent.id,
      });
    }
  }

  // Dependency & blocker banner
  const depParts: string[] = [];
  if (task.blockedBy?.length) depParts.push(`blocked by ${task.blockedBy.map((id) => `#${id}`).join(", ")}`);
  if (task.blockedReason) depParts.push(`blocked: ${sanitizeTerminalText(task.blockedReason)}`);
  const blocks = deriveBlocks(state.tasks, task.id);
  if (blocks.length > 0) depParts.push(`blocks ${blocks.map((id) => `#${id}`).join(", ")}`);
  if (depParts.length > 0) rows.push({ text: theme.fg("muted", depParts.join(" · ")) });

  // Plan section
  if (task.plan || task.status !== "completed") {
    rows.push({ text: "" });
    rows.push({ text: theme.fg("accent", theme.bold("Plan")) });
    if (task.plan) {
      for (const line of wrapPlainText(task.plan, innerWidth - 2)) {
        rows.push({ text: `  ${theme.fg("text", line)}` });
      }
    } else {
      const hint =
        task.status === "pending"
          ? "No plan yet — generated as work starts (press e to write a plan & steer)."
          : "No plan recorded.";
      rows.push({ text: `  ${theme.fg("dim", hint)}` });
    }
  }

  // Notes section
  if (task.description) {
    rows.push({ text: "" });
    rows.push({ text: theme.fg("accent", theme.bold("Notes")) });
    for (const line of wrapPlainText(task.description, innerWidth - 2)) {
      rows.push({ text: `  ${theme.fg("muted", line)}` });
    }
  }

  // Outcome + CodeDiff sections
  if (task.summary || task.codeExample || task.status === "completed") {
    rows.push({ text: "" });
    rows.push({ text: theme.fg("success", theme.bold("Outcome")) });
    if (task.summary) {
      for (const line of wrapPlainText(task.summary, innerWidth - 2)) {
        rows.push({ text: `  ${theme.fg("text", line)}` });
      }
    } else {
      rows.push({ text: `  ${theme.fg("dim", "Completed without a recorded summary.")}` });
    }

    if (task.codeExample) {
      rows.push(...renderCodeDiffBlock(task.codeExample, innerWidth, theme));
    }
  }

  // Separate clickable Subtasks vs runtime Steps sections
  const children = state.tasks.filter((entry) => entry.parentId === task.id && entry.status !== "deleted");
  const childSubtasks = children.filter((child) => !isStepTask(child));
  const childSteps = children.filter((child) => isStepTask(child));
  const appendChildSection = (label: string, entries: readonly Task[]): void => {
    if (entries.length === 0) return;
    const doneCount = entries.filter((child) => child.status === "completed").length;
    rows.push({ text: "" });
    rows.push({
      text: `${theme.fg("accent", theme.bold(`${label} (${doneCount}/${entries.length})`))} ${theme.fg("dim", "· click any row to inspect")}`,
    });
    for (const child of entries) {
      rows.push(renderChildTaskRow(child, state.tasks, theme, options));
    }
  };
  appendChildSection("Subtasks", childSubtasks);
  appendChildSection("Steps", childSteps);

  return rows;
}

/** Renders the framed `TaskDetailPage`. */
export function renderTaskDetailPage(props: TaskDetailPageProps): RenderedTaskDetailPage {
  const { state, task, scrollOffset, viewportRows, width, repoWebUrl, hyperlinks, theme } = props;
  const innerWidth = Math.max(40, width) - 4;
  const { visualState } = resolveTaskLifecycle(state.tasks, task);
  const headerLeft = `${renderVisualGlyph(visualState, theme)} ${theme.fg("dim", `#${task.id}`)} ${theme.fg(visualSubjectColor(visualState), theme.bold(sanitizeTerminalText(task.subject)))}`;
  const bodyRows = buildDetailBodyRows(state, task, innerWidth, theme, { repoWebUrl, hyperlinks });

  const actions: FooterActionDef[] = [
    {
      key: "e",
      label: task.status === "completed" ? "[e] Edit" : "[e] Edit & Steer",
      accent: true,
      onTrigger: () => props.onEditTask(task.id),
    },
  ];
  if (task.status === "pending") {
    actions.push({
      key: "d",
      label: "[d] Drop",
      onTrigger: () => props.onDeleteTask(task.id),
    });
  }
  if (task.parentId !== undefined) {
    actions.push({
      key: "parent",
      label: "[⌫] Parent",
      onTrigger: props.onGoParent,
    });
  }
  actions.push(
    { key: "prev", label: "[←]", onTrigger: () => props.onStepTask(-1) },
    { key: "next", label: "[→]", onTrigger: () => props.onStepTask(1) },
    { key: "all", label: "[t] All", onTrigger: props.onShowList },
  );

  const frame = renderModalFrame({
    width,
    viewportRows,
    scrollOffset,
    headerLeft,
    bodyRows,
    actions,
    theme,
  });

  return { frame, bodyRowCount: bodyRows.length };
}
