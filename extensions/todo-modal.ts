/**
 * Interactive Pi TUI overlay modal for inspecting todo outcomes (plan, concise summary, PR-style before/after
 * production code diff, live subtask progress) and triggering Edit & Steer on pending items.
 *
 * Uses type-only `@earendil-works/pi-tui` imports so every modal rendering, scroll, keyboard, and mouse click path
 * can be exercised directly in Node tests without a live terminal.
 */
import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import {
  buildTaskForest,
  deriveBlocks,
  firstLinePreview,
  formatTaskUrlLabel,
  formatTerminalHyperlink,
  resolveTaskPrUrl,
  sanitizeMultilineTerminalText,
  sanitizeTerminalText,
  selectTodoCounts,
  supportsTerminalHyperlinks,
  type Task,
  type TaskState,
  type TaskStatus,
} from "./todo-state.ts";

const ANSI_ESCAPE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const OSC8_CLOSE = /^\x1b\]8;[^;]*;(?:\x07|\x1b\\)$/;

/** Result emitted when the user closes or invokes an edit/delete action from the todo modal. */
export type TodoModalResult =
  { action: "close" } | { action: "edit"; taskId: number } | { action: "delete"; taskId: number };

/** Returns the visible column count of a string after stripping ANSI escape sequences. */
export function visibleLength(text: string): number {
  return [...text.replace(ANSI_ESCAPE, "")].length;
}

/** Truncates a possibly ANSI-styled line to at most `width` visible columns, appending `…` when clipped. */
export function truncateLine(line: string, width: number): string {
  if (width <= 0) return "";
  if (visibleLength(line) <= width) return line;
  const limit = Math.max(0, width - 1);
  let visible = 0;
  let out = "";
  let index = 0;
  let sawAnsi = false;
  let inHyperlink = false;
  while (index < line.length && visible < limit) {
    if (line[index] === "\x1b") {
      ANSI_ESCAPE.lastIndex = index;
      const match = ANSI_ESCAPE.exec(line);
      if (match && match.index === index) {
        const sequence = match[0];
        out += sequence;
        index += sequence.length;
        if (sequence.startsWith("\x1b]8;")) {
          inHyperlink = !OSC8_CLOSE.test(sequence);
          continue;
        }
        sawAnsi = true;
        continue;
      }
    }
    const codePoint = line.codePointAt(index)!;
    const ch = String.fromCodePoint(codePoint);
    out += ch;
    index += ch.length;
    visible += 1;
  }
  const closeLink = inHyperlink ? "\x1b]8;;\x1b\\" : "";
  const resetStyle = sawAnsi ? "\x1b[0m" : "";
  return `${out}…${closeLink}${resetStyle}`;
}

/** Pads or truncates a possibly ANSI-styled string to exactly `width` visible columns. */
export function padToWidth(line: string, width: number): string {
  if (width <= 0) return "";
  const clipped = truncateLine(line, width);
  const pad = Math.max(0, width - visibleLength(clipped));
  return `${clipped}${" ".repeat(pad)}`;
}

/** Word-wraps plain multi-line text to `maxWidth`, preserving explicit line breaks. */
export function wrapPlainText(text: string, maxWidth: number): string[] {
  const safeWidth = Math.max(8, maxWidth);
  const clean = sanitizeMultilineTerminalText(text);
  if (!clean) return [];
  const wrapped: string[] = [];

  for (const rawLine of clean.split("\n")) {
    if (!rawLine.trim()) {
      wrapped.push("");
      continue;
    }
    const leadingMatch = /^(\s*)/.exec(rawLine);
    const indent = leadingMatch ? leadingMatch[1].slice(0, Math.min(8, Math.floor(safeWidth / 3))) : "";
    const words = rawLine.trim().split(/\s+/);
    let current = indent;
    for (const word of words) {
      const candidate = current === indent ? `${indent}${word}` : `${current} ${word}`;
      if (candidate.length <= safeWidth) {
        current = candidate;
        continue;
      }
      if (current !== indent) wrapped.push(current);
      if (indent.length + word.length <= safeWidth) {
        current = `${indent}${word}`;
        continue;
      }
      let remaining = word;
      while (remaining.length > safeWidth - indent.length) {
        const chunkLen = Math.max(1, safeWidth - indent.length);
        wrapped.push(`${indent}${remaining.slice(0, chunkLen)}`);
        remaining = remaining.slice(chunkLen);
      }
      current = `${indent}${remaining}`;
    }
    if (current.trim().length > 0 || wrapped.length === 0) wrapped.push(current);
  }
  return wrapped;
}

function statusGlyph(status: TaskStatus, theme: Theme): string {
  switch (status) {
    case "pending":
      return theme.fg("dim", "○");
    case "in_progress":
      return theme.fg("warning", "◐");
    case "completed":
      return theme.fg("success", "✓");
    case "deleted":
      return theme.fg("error", "✗");
  }
}

function statusColor(status: TaskStatus): "dim" | "warning" | "success" | "error" {
  switch (status) {
    case "pending":
      return "dim";
    case "in_progress":
      return "warning";
    case "completed":
      return "success";
    case "deleted":
      return "error";
  }
}

function styleCodeLine(rawLine: string, theme: Theme): string {
  if (/^\+(?!\+\+)/.test(rawLine)) return theme.fg("success", rawLine);
  if (/^-(?!--)/.test(rawLine)) return theme.fg("error", rawLine);
  if (/^(?:@@|---|\+\+\+|\/\/|#|diff --git )/.test(rawLine.trim())) return theme.fg("accent", rawLine);
  return theme.fg("text", rawLine);
}

interface BodyRow {
  text: string;
  taskId?: number;
}

interface FooterAction {
  key: string;
  label: string;
  startCol: number;
  endCol: number;
  trigger: () => void;
}

const DEFAULT_BODY_VIEWPORT = 20;

/**
 * Scrollable, mouse- and keyboard-navigable modal showing a todo item's plan, concise outcome summary, granular
 * before/after production code snippet, and live subtask progress — with direct Edit & Steer actions.
 */
export class TodoModalComponent implements Component {
  private readonly getState: () => TaskState;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager | undefined;
  private readonly done: (result: TodoModalResult) => void;
  private readonly repoWebUrl: string | undefined;
  private readonly hyperlinks: boolean;
  private viewMode: "detail" | "list";
  private activeTaskId: number | undefined;
  private listSelectionIndex = 0;
  private scrollOffset = 0;
  private lastViewportRows = DEFAULT_BODY_VIEWPORT;
  private lastBodyRowCount = 0;
  private renderedBodyTargets: Array<number | undefined> = [];
  private footerActions: FooterAction[] = [];
  private lastFooterRow = -1;
  private lastHeaderCloseStart = -1;

  constructor(options: {
    getState: () => TaskState;
    tui: TUI;
    theme: Theme;
    keybindings?: KeybindingsManager;
    initialTaskId?: number;
    repoWebUrl?: string;
    hyperlinks?: boolean;
    done: (result: TodoModalResult) => void;
  }) {
    this.getState = options.getState;
    this.tui = options.tui;
    this.theme = options.theme;
    this.keybindings = options.keybindings;
    this.done = options.done;
    this.repoWebUrl = options.repoWebUrl;
    this.hyperlinks = options.hyperlinks ?? supportsTerminalHyperlinks();
    this.activeTaskId = options.initialTaskId;
    this.viewMode = options.initialTaskId !== undefined ? "detail" : "list";
    this.syncSelectionToActive();
  }

  private formatKindAndUrl(task: Task): string {
    const theme = this.theme;
    const prUrl = resolveTaskPrUrl(task, this.repoWebUrl);
    const prLabel = prUrl ? formatTaskUrlLabel(prUrl) : undefined;
    if (prUrl && prLabel && task.kind === "layer") {
      return ` ${formatTerminalHyperlink(theme.fg("accent", prLabel), prUrl, this.hyperlinks)}`;
    }
    const kindTag = task.kind ? ` ${theme.fg("dim", `[${sanitizeTerminalText(task.kind)}]`)}` : "";
    const urlTag =
      prUrl && prLabel ? ` ${formatTerminalHyperlink(theme.fg("accent", prLabel), prUrl, this.hyperlinks)}` : "";
    return `${kindTag}${urlTag}`;
  }

  /** Re-renders the modal when live todo state updates while the modal is open. */
  requestRefresh(): void {
    this.tui.requestRender();
  }

  invalidate(): void {}

  private visibleForest() {
    return buildTaskForest(this.getState().tasks, { includeDeleted: false, collapseCompletedParents: false });
  }

  private resolveActiveTask(): Task | undefined {
    const state = this.getState();
    if (this.activeTaskId !== undefined) {
      const found = state.tasks.find((task) => task.id === this.activeTaskId && task.status !== "deleted");
      if (found) return found;
    }
    const forest = this.visibleForest();
    const fallback = forest.find((node) => node.task.status === "in_progress")?.task ?? forest[0]?.task;
    this.activeTaskId = fallback?.id;
    return fallback;
  }

  private syncSelectionToActive(): void {
    const forest = this.visibleForest();
    if (forest.length === 0) {
      this.listSelectionIndex = 0;
      return;
    }
    const idx = forest.findIndex((node) => node.task.id === this.activeTaskId);
    this.listSelectionIndex = idx >= 0 ? idx : 0;
  }

  private openTask(taskId: number): void {
    this.activeTaskId = taskId;
    this.viewMode = "detail";
    this.scrollOffset = 0;
    this.syncSelectionToActive();
    this.tui.requestRender();
  }

  private stepTask(delta: number): void {
    const forest = this.visibleForest();
    if (forest.length === 0) return;
    const currentIndex = Math.max(
      0,
      forest.findIndex((node) => node.task.id === this.activeTaskId),
    );
    const nextIndex = (currentIndex + delta + forest.length) % forest.length;
    this.openTask(forest[nextIndex].task.id);
  }

  private scrollBy(delta: number): void {
    const maxOffset = Math.max(0, this.lastBodyRowCount - this.lastViewportRows);
    const nextOffset = Math.max(0, Math.min(maxOffset, this.scrollOffset + delta));
    if (nextOffset === this.scrollOffset) return;
    this.scrollOffset = nextOffset;
    this.tui.requestRender();
  }

  private buildDetailRows(task: Task, innerWidth: number): BodyRow[] {
    const theme = this.theme;
    const state = this.getState();
    const rows: BodyRow[] = [];

    // Status + breadcrumb metadata
    const prUrl = resolveTaskPrUrl(task, this.repoWebUrl);
    const metaParts: string[] = [theme.fg(statusColor(task.status), task.status.replace("_", " "))];
    if (task.kind && !(task.kind === "layer" && prUrl)) {
      metaParts.push(theme.fg("dim", `[${sanitizeTerminalText(task.kind)}]`));
    }
    if (prUrl) {
      const prLabel = formatTaskUrlLabel(prUrl);
      metaParts.push(formatTerminalHyperlink(theme.fg("accent", prLabel), prUrl, this.hyperlinks));
    }
    if (task.owner) metaParts.push(theme.fg("dim", `by ${sanitizeTerminalText(task.owner)}`));
    if (task.steeredByUser) metaParts.push(theme.fg("warning", "✎ user-steered"));
    if (task.status === "in_progress" && task.activeForm) {
      metaParts.push(theme.fg("muted", sanitizeTerminalText(task.activeForm)));
    }
    rows.push({ text: metaParts.join(theme.fg("dim", " · ")) });

    if (task.parentId !== undefined) {
      const parent = state.tasks.find((entry) => entry.id === task.parentId);
      if (parent) {
        rows.push({
          text: `${theme.fg("dim", "Parent:")} ${theme.fg("accent", `#${parent.id} ${sanitizeTerminalText(parent.subject)}`)}`,
          taskId: parent.id,
        });
      }
    }

    const depParts: string[] = [];
    if (task.blockedBy?.length) depParts.push(`blocked by ${task.blockedBy.map((id) => `#${id}`).join(", ")}`);
    const blocks = deriveBlocks(state.tasks, task.id);
    if (blocks.length > 0) depParts.push(`blocks ${blocks.map((id) => `#${id}`).join(", ")}`);
    if (depParts.length > 0) rows.push({ text: theme.fg("muted", depParts.join(" · ")) });

    // Plan section (omit empty placeholder on completed tasks so Outcome and Code Change fit first)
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

    if (task.description) {
      rows.push({ text: "" });
      rows.push({ text: theme.fg("accent", theme.bold("Notes")) });
      for (const line of wrapPlainText(task.description, innerWidth - 2)) {
        rows.push({ text: `  ${theme.fg("muted", line)}` });
      }
    }

    // Outcome section (concise summary + PR-style before/after production code snippet)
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
        rows.push({ text: "" });
        rows.push({ text: theme.fg("accent", theme.bold("Code Change")) });
        const cleanCode = sanitizeMultilineTerminalText(task.codeExample);
        const codeWidth = Math.max(12, innerWidth - 4);
        for (const rawLine of cleanCode.split("\n")) {
          const clipped = truncateLine(rawLine, codeWidth);
          rows.push({ text: `  ${theme.fg("dim", "│")} ${styleCodeLine(clipped, theme)}` });
        }
      }
    }

    // Live progress across child subtasks (clickable to drill in)
    const children = state.tasks.filter((entry) => entry.parentId === task.id && entry.status !== "deleted");
    if (children.length > 0) {
      const doneCount = children.filter((child) => child.status === "completed").length;
      rows.push({ text: "" });
      rows.push({
        text: `${theme.fg("accent", theme.bold(`Subtasks (${doneCount}/${children.length})`))} ${theme.fg("dim", "· click any row to inspect")}`,
      });
      for (const child of children) {
        const glyph = statusGlyph(child.status, theme);
        const kindAndUrl = this.formatKindAndUrl(child);
        const diffMark = child.codeExample ? ` ${theme.fg("success", "±")}` : "";
        const steerMark = child.steeredByUser ? ` ${theme.fg("warning", "✎")}` : "";
        const excerptSource = child.summary ?? (child.status === "in_progress" ? child.activeForm : child.plan);
        const excerpt = excerptSource ? ` ${theme.fg("muted", `· ${firstLinePreview(excerptSource, 56)}`)}` : "";
        rows.push({
          text: `  ${glyph} ${theme.fg("dim", `#${child.id}`)} ${theme.fg("text", sanitizeTerminalText(child.subject))}${kindAndUrl}${steerMark}${diffMark}${excerpt}`,
          taskId: child.id,
        });
      }
    }

    return rows;
  }

  private buildListRows(): BodyRow[] {
    const theme = this.theme;
    const forest = this.visibleForest();
    if (forest.length === 0) return [{ text: theme.fg("dim", "No todos on the current branch.") }];

    this.listSelectionIndex = Math.max(0, Math.min(this.listSelectionIndex, forest.length - 1));
    return forest.map((node, index) => {
      const { task, descendants } = node;
      const selected = index === this.listSelectionIndex;
      const pointer = selected ? theme.fg("accent", "▸ ") : "  ";
      const indent = "  ".repeat(node.depth);
      const glyph = statusGlyph(task.status, theme);
      const subject = selected
        ? theme.fg("accent", theme.bold(sanitizeTerminalText(task.subject)))
        : theme.fg(task.status === "completed" ? "muted" : "text", sanitizeTerminalText(task.subject));
      const kindAndUrl = this.formatKindAndUrl(task);
      const progress =
        descendants.total > 0 ? ` ${theme.fg("muted", `(${descendants.completed}/${descendants.total})`)}` : "";
      const diffMark = task.codeExample ? ` ${theme.fg("success", "±")}` : "";
      const steerMark = task.steeredByUser ? ` ${theme.fg("warning", "✎")}` : "";
      const preview =
        task.status === "completed" && task.summary
          ? ` ${theme.fg("muted", `· ${firstLinePreview(task.summary, 48)}`)}`
          : "";
      return {
        text: `${pointer}${indent}${glyph} ${theme.fg("dim", `#${task.id}`)} ${subject}${kindAndUrl}${progress}${steerMark}${diffMark}${preview}`,
        taskId: task.id,
      };
    });
  }

  render(width: number): string[] {
    const theme = this.theme;
    const boxWidth = Math.max(40, width);
    const innerWidth = boxWidth - 4;
    const state = this.getState();
    const counts = selectTodoCounts(state);
    const task = this.resolveActiveTask();

    const frameLine = (content: string): string =>
      `${theme.fg("dim", "│")} ${padToWidth(content, innerWidth)} ${theme.fg("dim", "│")}`;

    // Header
    const closeTag = "[Esc]";
    const titleLeft =
      this.viewMode === "list" || !task
        ? `${theme.fg("accent", theme.bold(`Todos (${counts.completed}/${counts.total})`))}`
        : `${statusGlyph(task.status, theme)} ${theme.fg("dim", `#${task.id}`)} ${theme.fg("accent", theme.bold(sanitizeTerminalText(task.subject)))}`;
    const maxLeft = Math.max(10, innerWidth - closeTag.length - 1);
    const clippedLeft = truncateLine(titleLeft, maxLeft);
    const gap = Math.max(1, innerWidth - visibleLength(clippedLeft) - closeTag.length);
    this.lastHeaderCloseStart = 2 + visibleLength(clippedLeft) + gap;
    const headerContent = `${clippedLeft}${" ".repeat(gap)}${theme.fg("dim", closeTag)}`;

    // Body
    const bodyRows = this.viewMode === "list" || !task ? this.buildListRows() : this.buildDetailRows(task, innerWidth);
    this.lastBodyRowCount = bodyRows.length;
    const terminalRows = (this.tui as unknown as { terminal?: { rows?: number } })?.terminal?.rows ?? 32;
    const viewportRows = Math.max(8, Math.min(26, Math.floor(terminalRows * 0.72) - 6));
    this.lastViewportRows = viewportRows;

    if (this.viewMode === "list") {
      if (this.listSelectionIndex < this.scrollOffset) this.scrollOffset = this.listSelectionIndex;
      else if (this.listSelectionIndex >= this.scrollOffset + viewportRows) {
        this.scrollOffset = this.listSelectionIndex - viewportRows + 1;
      }
    }
    const maxOffset = Math.max(0, bodyRows.length - viewportRows);
    this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxOffset));

    const visibleSlice = bodyRows.slice(this.scrollOffset, this.scrollOffset + viewportRows);
    this.renderedBodyTargets = visibleSlice.map((row) => row.taskId);

    // Footer actions + click hit regions
    this.footerActions = [];
    const actions: Array<{ key: string; label: string; trigger: () => void }> = [];
    if (this.viewMode === "detail" && task) {
      actions.push({
        key: "e",
        label: task.status === "completed" ? "[e] Edit" : "[e] Edit & Steer",
        trigger: () => this.done({ action: "edit", taskId: task.id }),
      });
      if (task.status === "pending") {
        actions.push({
          key: "d",
          label: "[d] Drop",
          trigger: () => this.done({ action: "delete", taskId: task.id }),
        });
      }
      if (task.parentId !== undefined) {
        const parentId = task.parentId;
        actions.push({
          key: "parent",
          label: "[⌫] Parent",
          trigger: () => this.openTask(parentId),
        });
      }
      actions.push({
        key: "prev",
        label: "[←]",
        trigger: () => this.stepTask(-1),
      });
      actions.push({
        key: "next",
        label: "[→]",
        trigger: () => this.stepTask(1),
      });
      actions.push({
        key: "all",
        label: "[t] All",
        trigger: () => {
          this.viewMode = "list";
          this.scrollOffset = 0;
          this.syncSelectionToActive();
          this.tui.requestRender();
        },
      });
    } else {
      const forest = this.visibleForest();
      const selectedTask = forest[this.listSelectionIndex]?.task;
      if (selectedTask) {
        actions.push({
          key: "open",
          label: "[↵] Open",
          trigger: () => this.openTask(selectedTask.id),
        });
        actions.push({
          key: "e",
          label: selectedTask.status === "completed" ? "[e] Edit" : "[e] Edit & Steer",
          trigger: () => this.done({ action: "edit", taskId: selectedTask.id }),
        });
      }
    }

    let col = 2; // left border + space
    const footerParts: string[] = [];
    for (const action of actions) {
      const startCol = col;
      const endCol = col + action.label.length - 1;
      this.footerActions.push({ ...action, startCol, endCol });
      const styled = action.key === "e" ? theme.fg("accent", action.label) : theme.fg("dim", action.label);
      footerParts.push(styled);
      col = endCol + 3; // two spaces separator
    }

    let footerLeft = footerParts.join("  ");
    if (bodyRows.length > viewportRows) {
      const scrollTag = `${this.scrollOffset + 1}-${Math.min(bodyRows.length, this.scrollOffset + viewportRows)}/${bodyRows.length}`;
      const spaceLeft = innerWidth - visibleLength(footerLeft) - scrollTag.length;
      if (spaceLeft >= 2) {
        footerLeft = `${footerLeft}${" ".repeat(spaceLeft)}${theme.fg("dim", scrollTag)}`;
      }
    }

    const topBorder = theme.fg("dim", `┌${"─".repeat(boxWidth - 2)}┐`);
    const divider = theme.fg("dim", `├${"─".repeat(boxWidth - 2)}┤`);
    const bottomBorder = theme.fg("dim", `└${"─".repeat(boxWidth - 2)}┘`);

    const lines: string[] = [
      topBorder,
      frameLine(headerContent),
      divider,
      ...visibleSlice.map((row) => frameLine(row.text)),
      divider,
      frameLine(footerLeft),
      bottomBorder,
    ];
    this.lastFooterRow = lines.length - 2;
    return lines;
  }

  handleInput(data: string): void {
    const cancel =
      data === "\x1b" || data === "q" || data === "Q" || this.keybindings?.matches(data, "tui.select.cancel");
    if (cancel) {
      this.done({ action: "close" });
      return;
    }

    const up = data === "\x1b[A" || data === "k" || this.keybindings?.matches(data, "tui.select.up");
    const down = data === "\x1b[B" || data === "j" || this.keybindings?.matches(data, "tui.select.down");
    const confirm = data === "\r" || data === "\n" || this.keybindings?.matches(data, "tui.select.confirm");

    if (this.viewMode === "list") {
      const forest = this.visibleForest();
      if (up && forest.length > 0) {
        this.listSelectionIndex = (this.listSelectionIndex - 1 + forest.length) % forest.length;
        this.tui.requestRender();
        return;
      }
      if (down && forest.length > 0) {
        this.listSelectionIndex = (this.listSelectionIndex + 1) % forest.length;
        this.tui.requestRender();
        return;
      }
      if (confirm && forest[this.listSelectionIndex]) {
        this.openTask(forest[this.listSelectionIndex].task.id);
        return;
      }
      if ((data === "e" || data === "E") && forest[this.listSelectionIndex]) {
        this.done({ action: "edit", taskId: forest[this.listSelectionIndex].task.id });
        return;
      }
      return;
    }

    const task = this.resolveActiveTask();
    if (!task) return;

    if (up) {
      this.scrollBy(-1);
      return;
    }
    if (down) {
      this.scrollBy(1);
      return;
    }
    if (data === "\x1b[5~") {
      this.scrollBy(-Math.max(3, this.lastViewportRows - 2));
      return;
    }
    if (data === "\x1b[6~") {
      this.scrollBy(Math.max(3, this.lastViewportRows - 2));
      return;
    }
    if (data === "\x1b[D" || data === "h" || data === "[") {
      this.stepTask(-1);
      return;
    }
    if (data === "\x1b[C" || data === "l" || data === "]") {
      this.stepTask(1);
      return;
    }
    if ((data === "\x7f" || data === "\b") && task.parentId !== undefined) {
      this.openTask(task.parentId);
      return;
    }
    if (data === "e" || data === "E") {
      this.done({ action: "edit", taskId: task.id });
      return;
    }
    if ((data === "d" || data === "D") && task.status === "pending") {
      this.done({ action: "delete", taskId: task.id });
      return;
    }
    if (data === "t" || data === "T") {
      this.viewMode = "list";
      this.scrollOffset = 0;
      this.syncSelectionToActive();
      this.tui.requestRender();
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel") {
      this.scrollBy(event.wheelDelta ?? 0);
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;

    // Header [Esc] click
    if (event.y === 1 && event.x >= this.lastHeaderCloseStart) {
      this.done({ action: "close" });
      return { handled: true };
    }

    // Footer action button click
    if (event.y === this.lastFooterRow) {
      const hit = this.footerActions.find((action) => event.x >= action.startCol && event.x <= action.endCol);
      if (hit) {
        hit.trigger();
        return { handled: true };
      }
      return { handled: true };
    }

    // Body row click (subtask drill-down, parent link, or task selection in All-Tasks view)
    const bodyIndex = event.y - 3;
    if (bodyIndex >= 0 && bodyIndex < this.renderedBodyTargets.length) {
      const targetId = this.renderedBodyTargets[bodyIndex];
      if (targetId !== undefined) {
        this.openTask(targetId);
        return { handled: true };
      }
    }
    return { handled: true };
  }
}
