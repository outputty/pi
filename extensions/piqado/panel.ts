import type { V2TodoItem } from "./bridge.ts";

const ADDRESSED = /^@(q\d+[a-z]*)(?:\s+([\s\S]*))?$/i;
const STEP_KINDS = new Set(["step", "review", "fix"]);

/** The theme calls the status line draws with. */
export interface PanelStyle {
  fg(color: "accent" | "muted" | "dim" | "warning" | "success", text: string): string;
  bold(text: string): string;
}

/** Open and blocking question counts for the current workspace board. */
export interface BoardCounts {
  open: number;
  blocking: number;
}

/** Optional v2 session, active task, and hierarchical todo state for the status bar. */
export interface V2StatusContext {
  sessionStatus?: "live" | "disconnected" | "readonly";
  activeTaskId?: string;
  activeTaskTitle?: string;
  openTodos?: number;
}

/** Connection state of the local piqado daemon. */
export type DaemonState = "connected" | "connecting" | { missing: string } | { error: string };

/** A line the user addressed to a question: `@Q1a B notes`, `@Q1a = words`, `@Q1a question` or `@Q1a`. */
export interface AddressedLine {
  code: string;
  rest: string;
}

/** Reads a line that starts with a question's code, in any case: `@Q1A` names `Q1a`. */
export function readAddressed(text: string): AddressedLine | undefined {
  const match = ADDRESSED.exec(text.trim());
  // Only a line that starts with a code is addressed to a question.
  if (!match) return undefined;
  const [, raw, rest = ""] = match;
  return { code: "Q" + raw.slice(1).toLowerCase(), rest: rest.trim() };
}

/**
 * Reads an answer that picks an option: its letter first, then any notes, `B keep the old CSV too`.
 *
 * Returns:
 *   The option's index and the notes, or undefined when the words do not start with one of the question's letters.
 */
export function readOptionAnswer(optionCount: number, rest: string): { option: number; notes: string } | undefined {
  const match = /^([a-z])(?:\s+([\s\S]*))?$/i.exec(rest);
  // An answer by option starts with a lone letter.
  if (!match) return undefined;
  const option = match[1].toLowerCase().charCodeAt(0) - 97;
  // A letter past the last option starts ordinary words.
  if (option < 0 || option >= optionCount) return undefined;
  return { option, notes: (match[2] ?? "").trim() };
}

/**
 * Computes the plain-text `[▸ show]` / `[▾ hide]` badge range on the Questions header line.
 */
export function questionsHeaderBadge(
  counts: BoardCounts,
  expanded: boolean,
): { toggleText: string; toggleRange: [number, number] } {
  const countText = `${counts.open} open${counts.blocking ? `, ${counts.blocking} blocking` : ""}`;
  const prefix = `○ Questions (${countText})`;
  const toggleText = expanded ? " [▾ hide]" : " [▸ show]";
  return {
    toggleText,
    toggleRange: [prefix.length + 1, prefix.length + toggleText.length],
  };
}

/**
 * Draws the one line above the editor that stands for piqado's board: open/blocking counts,
 * optional `[▸ show]` / `[▾ hide]` toggle, v2 active task / read-only / todos state, daemon status, and the `@Q1` shortcut hint.
 */
export function statusLine(
  counts: BoardCounts,
  daemon: DaemonState,
  style: PanelStyle,
  v2?: V2StatusContext,
  options: { expanded?: boolean } = {},
): string {
  const expanded = options.expanded ?? true;
  const countText = `${counts.open} open${counts.blocking ? `, ${counts.blocking} blocking` : ""}`;
  const { toggleText } = questionsHeaderBadge(counts, expanded);
  const head =
    style.fg(counts.open ? "accent" : "dim", counts.open ? "● " : "○ ") +
    style.bold("Questions") +
    style.fg("muted", ` (${countText})`) +
    style.fg("dim", toggleText);

  if (!expanded) {
    return head;
  }

  const v2Parts: string[] = [];
  if (v2?.sessionStatus === "readonly") {
    v2Parts.push(style.fg("warning", "READ-ONLY"));
  }
  if (v2?.activeTaskId) {
    const label =
      v2.activeTaskTitle && v2.activeTaskTitle !== v2.activeTaskId
        ? `${v2.activeTaskId} (${v2.activeTaskTitle})`
        : v2.activeTaskId;
    v2Parts.push(style.fg("accent", `task ${label}`));
  }
  if (v2?.openTodos && v2.openTodos > 0) {
    v2Parts.push(style.fg("muted", `${v2.openTodos} ${v2.openTodos === 1 ? "todo" : "todos"}`));
  }
  const v2Segment = v2Parts.length > 0 ? v2Parts.join(style.fg("dim", " · ")) + style.fg("dim", " · ") : "";
  const action =
    daemon === "connected"
      ? style.fg("dim", "piqado connected")
      : daemon === "connecting"
        ? style.fg("dim", "connecting to piqado")
        : "missing" in daemon
          ? style.fg("warning", `piqado not found: ${daemon.missing}`)
          : style.fg("warning", `piqado error: ${daemon.error}`);

  return (
    head +
    style.fg("muted", " · ") +
    v2Segment +
    action +
    style.fg("dim", " · @Q1 … asks its agent · @Q1 B notes or @Q1 = … answers")
  );
}

/**
 * Draws the compact status bar badge for Pi's footer (`ctx.ui.setStatus`).
 * Returns undefined when the daemon is connected and there are no open questions, todos, or read-only warning.
 */
export function footerStatus(
  counts: BoardCounts,
  daemon: DaemonState,
  style: PanelStyle,
  v2?: V2StatusContext,
): string | undefined {
  if (typeof daemon === "object") {
    return style.fg("warning", "missing" in daemon ? "piqado: not found" : "piqado: offline");
  }
  const parts: string[] = [];
  if (v2?.sessionStatus === "readonly") {
    parts.push(style.fg("warning", "READ-ONLY"));
  }
  if (counts.open > 0) {
    const countText = `${counts.open} open${counts.blocking ? `, ${counts.blocking} blocking` : ""}`;
    parts.push(
      style.fg(
        counts.blocking ? "warning" : "accent",
        `● ${countText} ${counts.open === 1 ? "question" : "questions"}`,
      ),
    );
  }
  if (v2?.openTodos && v2.openTodos > 0) {
    parts.push(style.fg("muted", `${v2.openTodos} ${v2.openTodos === 1 ? "todo" : "todos"}`));
  }
  if (parts.length === 0) return undefined;
  return parts.join(style.fg("dim", " · "));
}

/**
 * Renders a compact, collapsible hierarchical todo tree for Pi's `aboveEditor` widget,
 * mirroring `piqado`'s live v2 todos with `[▾ steps]` / `[▸ N steps]` collapse state.
 */
/**
 * Computes the plain-text header segments and 0-based `[start, end)` column ranges
 * for the `[▾ hide]`/`[▸ show]`, `[▾ steps]`, and `[▾ done]` toggle badges in the todo widget header.
 */
export function todoHeaderBadges(
  todos: readonly V2TodoItem[],
  options: { expanded?: boolean; collapseSteps?: boolean; hideFinished?: boolean } = {},
): {
  prefixText: string;
  showText: string;
  stepsText: string;
  doneText: string;
  showRange: [number, number];
  stepsRange: [number, number];
  doneRange: [number, number];
} {
  const expanded = options.expanded ?? true;
  const collapseSteps = options.collapseSteps ?? false;
  const hideFinished = options.hideFinished ?? false;
  const isFinished = (item: V2TodoItem) => item.status === "completed" || item.status === "cancelled";

  let hiddenSteps = 0;
  if (collapseSteps) {
    for (const item of todos) {
      if (hideFinished && isFinished(item)) continue;
      if (STEP_KINDS.has(item.kind)) hiddenSteps++;
    }
  }

  const done = todos.filter((t) => t.status === "completed").length;
  const hiddenDone = hideFinished ? todos.filter(isFinished).length : 0;
  const prefixText = `○ Todos (${done}/${todos.length})`;
  const showText = expanded ? " [▾ hide]" : " [▸ show]";
  const stepsText = collapseSteps ? ` [▸ ${hiddenSteps} steps]` : " [▾ steps]";
  const doneText = hideFinished ? ` [▸ ${hiddenDone} done]` : " [▾ done]";

  const showStart = prefixText.length + 1;
  const showEnd = prefixText.length + showText.length;
  const stepsStart = showEnd + 1;
  const stepsEnd = showEnd + stepsText.length;
  const doneStart = stepsEnd + 1;
  const doneEnd = stepsEnd + doneText.length;

  return {
    prefixText,
    showText,
    stepsText,
    doneText,
    showRange: [showStart, showEnd],
    stepsRange: [stepsStart, stepsEnd],
    doneRange: [doneStart, doneEnd],
  };
}

export function renderTodoTreeLines(
  todos: readonly V2TodoItem[],
  style: PanelStyle,
  options: {
    expanded?: boolean;
    needsAttention?: boolean;
    collapseSteps?: boolean;
    hideFinished?: boolean;
    scrollOffset?: number;
    maxRows?: number;
  } = {},
): string[] {
  if (todos.length === 0) return [];
  const expanded = options.expanded ?? true;
  const needsAttention = options.needsAttention ?? false;
  const collapseSteps = options.collapseSteps ?? false;
  const hideFinished = options.hideFinished ?? false;
  const maxRows = options.maxRows ?? 12;

  const isFinished = (item: V2TodoItem) => item.status === "completed" || item.status === "cancelled";

  const done = todos.filter((t) => t.status === "completed").length;
  const badges = todoHeaderBadges(todos, { expanded, collapseSteps, hideFinished });
  const indicator = style.fg(needsAttention ? "accent" : "dim", needsAttention ? "● " : "○ ");
  const headerHead = indicator + style.bold("Todos") + style.fg("muted", ` (${done}/${todos.length})`);

  if (!expanded) {
    return [headerHead + style.fg("dim", badges.showText)];
  }

  const ids = new Set(todos.map((t) => t.id));
  const byParent = new Map<string | null, V2TodoItem[]>();
  for (const item of todos) {
    const key = item.parent_id && ids.has(item.parent_id) ? item.parent_id : null;
    const list = byParent.get(key) ?? [];
    list.push(item);
    byParent.set(key, list);
  }

  const ordered: Array<{ depth: number; item: V2TodoItem }> = [];
  const visited = new Set<string>();
  const visit = (parentId: string | null, depth: number) => {
    for (const item of byParent.get(parentId) ?? []) {
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      const hidden = hideFinished && isFinished(item);
      if (!hidden) ordered.push({ depth, item });
      visit(item.id, hidden ? depth : depth + 1);
    }
  };
  visit(null, 0);
  for (const item of todos) {
    if (!visited.has(item.id)) {
      if (!(hideFinished && isFinished(item))) ordered.push({ depth: 0, item });
    }
  }

  const visible = collapseSteps ? ordered.filter(({ item }) => !STEP_KINDS.has(item.kind)) : ordered;

  const lines: string[] = [
    headerHead +
      style.fg("dim", badges.showText) +
      style.fg("dim", badges.stepsText) +
      style.fg("dim", badges.doneText),
  ];

  const maxScroll = Math.max(0, visible.length - maxRows);
  const offset = Math.max(0, Math.min(options.scrollOffset ?? 0, maxScroll));
  if (offset > 0) {
    lines.push(style.fg("dim", `  ▲ ${offset} above`));
  }

  const byId = new Map(todos.map((t) => [t.id, t]));
  for (const { depth, item } of visible.slice(offset, offset + maxRows)) {
    const indent = "  ".repeat(depth + 1);
    const isBlocked =
      item.status === "blocked" ||
      (item.status === "pending" &&
        (Boolean(item.blocked_reason?.trim()) ||
          (item.blocked_by ?? []).some((b) => {
            const dep = byId.get(b);
            return dep && dep.status !== "completed" && dep.status !== "cancelled";
          })));
    const icon =
      item.status === "completed"
        ? style.fg("dim", "✓")
        : item.status === "in_progress"
          ? style.fg("success", "▸")
          : item.status === "cancelled"
            ? style.fg("dim", "×")
            : isBlocked
              ? style.fg("dim", "⊘")
              : style.fg("warning", "○");
    const kind = style.fg("dim", `[${item.kind}]`);
    const subject =
      item.status === "completed" || item.status === "cancelled" || isBlocked
        ? style.fg("dim", item.subject)
        : item.status === "in_progress"
          ? style.fg("success", style.bold(item.subject))
          : style.fg("warning", item.subject);
    const active =
      item.status === "in_progress" && item.active_form ? style.fg("success", ` (${item.active_form})`) : "";
    const steered = item.steered_by_user ? style.fg("warning", " ✎") : "";
    lines.push(`${indent}${icon} #${item.id} ${kind} ${subject}${active}${steered}`);
  }

  if (offset + maxRows < visible.length) {
    lines.push(style.fg("dim", `  ▼ ${visible.length - offset - maxRows} more (scroll or see piqado TUI)`));
  }
  return lines;
}
