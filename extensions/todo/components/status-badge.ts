/**
 * Reusable status glyph, traffic-light color, kind/PR link, progress rollup, and blocker badge components.
 *
 * Visual color policy:
 * - Active (`in_progress`) -> green (`success`)
 * - Next pending / unblocked (`pending.ready`) -> yellow (`warning`)
 * - Everything else (`pending.blocked`, `completed`, `deleted`) -> gray (`muted` / `dim`)
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  formatBlockerTag,
  formatTaskUrlLabel,
  formatTerminalHyperlink,
  resolveTaskPrUrl,
  sanitizeTerminalText,
  supportsTerminalHyperlinks,
  type Task,
  type TaskStatus,
  type TaskTreeNode,
  type TaskVisualState,
} from "../state/task-store.ts";

/** Glyphs used in `/todos` command output and tool result echoes. */
export const STATUS_GLYPH: Record<TaskStatus, string> = {
  pending: "○",
  in_progress: "◐",
  completed: "●",
  deleted: "⊘",
};

/** Status colors used in compact tool result echoes. */
export const STATUS_COLOR: Record<TaskStatus, "warning" | "success" | "muted"> = {
  pending: "warning",
  in_progress: "success",
  completed: "muted",
  deleted: "muted",
};

/** Returns the colored status glyph for a semantic visual state. */
export function renderVisualGlyph(visual: TaskVisualState, theme: Theme): string {
  switch (visual) {
    case "active":
      return theme.fg("success", "◐");
    case "ready":
      return theme.fg("warning", "○");
    case "blocked":
      return theme.fg("dim", "○");
    case "completed":
      return theme.fg("muted", "✓");
    case "deleted":
      return theme.fg("muted", "✗");
  }
}

/** Returns the theme foreground color token for a semantic visual state. */
export function visualSubjectColor(visual: TaskVisualState): "success" | "warning" | "muted" {
  switch (visual) {
    case "active":
      return "success";
    case "ready":
      return "warning";
    case "blocked":
    case "completed":
    case "deleted":
      return "muted";
  }
}

/** Returns the human-readable status pill label for the detail page metadata bar. */
export function visualStatusLabel(visual: TaskVisualState): string {
  switch (visual) {
    case "active":
      return "in progress";
    case "ready":
      return "pending";
    case "blocked":
      return "blocked";
    case "completed":
      return "completed";
    case "deleted":
      return "deleted";
  }
}

/** Renders a task's `[kind]` badge and/or clickable `PR #n` OSC 8 hyperlink. */
export function renderKindAndUrlBadge(
  task: Task,
  theme: Theme,
  options: { repoWebUrl?: string; hyperlinks?: boolean } = {},
): string {
  const prUrl = resolveTaskPrUrl(task, options.repoWebUrl);
  const prLabel = prUrl ? formatTaskUrlLabel(prUrl) : undefined;
  const hyperlinks = options.hyperlinks ?? supportsTerminalHyperlinks();
  if (prUrl && prLabel && task.kind === "layer") {
    return ` ${formatTerminalHyperlink(theme.fg("accent", prLabel), prUrl, hyperlinks)}`;
  }
  const kindTag = task.kind ? ` ${theme.fg("dim", `[${sanitizeTerminalText(task.kind)}]`)}` : "";
  const urlTag = prUrl && prLabel ? ` ${formatTerminalHyperlink(theme.fg("accent", prLabel), prUrl, hyperlinks)}` : "";
  return `${kindTag}${urlTag}`;
}

/** Renders descendant completion count `(done/total)` and collapsed runtime step indicator `(done/total steps ▸)`. */
export function renderProgressBadge(node: TaskTreeNode, theme: Theme): string {
  const { descendants, hiddenSteps } = node;
  if (hiddenSteps.total > 0 && hiddenSteps.total === descendants.total) {
    return ` ${theme.fg("muted", `(${hiddenSteps.completed}/${hiddenSteps.total} steps ▸)`)}`;
  }
  let out = "";
  if (descendants.total > 0) {
    out += ` ${theme.fg("muted", `(${descendants.completed}/${descendants.total})`)}`;
  }
  if (hiddenSteps.total > 0) {
    out += ` ${theme.fg("dim", `▸ ${hiddenSteps.total} step${hiddenSteps.total === 1 ? "" : "s"}`)}`;
  }
  return out;
}

/** Renders the inline `⛓ ...` blocker tag when a task has unresolved blockers or an external `blockedReason`. */
export function renderBlockerBadge(allTasks: readonly Task[], task: Task, theme: Theme): string {
  const tag = formatBlockerTag(allTasks, task);
  return tag ? ` ${theme.fg("dim", tag)}` : "";
}
