/**
 * Tree-aware TUI overlay widget, `/todos` command formatter, and tool call/result renderers for the `todo` extension.
 *
 * Renders hierarchical subtasks (tickets, layers, planning, parallel reviews) above the editor with box-drawing
 * connectors, descendant progress rollups `(done/total)`, automatic collapsing of finished parent subtrees, and
 * click/hotkey collapse.
 */
import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  buildTaskForest,
  firstLinePreview,
  formatTaskUrlLabel,
  formatTerminalHyperlink,
  parseGitHubRepoWebUrl,
  resolveTaskPrUrl,
  sanitizeTerminalText,
  selectHasActive,
  selectTodoCounts,
  selectVisibleTasks,
  supportsTerminalHyperlinks,
  type TaskAction,
  type TaskDetails,
  type TaskMutationParams,
  type TaskState,
  type TaskStatus,
  type TaskTreeNode,
} from "./todo-state.ts";
import { truncateLine } from "./todo-modal.ts";

const repoWebUrlCache = new Map<string, string | null>();

/**
 * Resolves the GitHub repository web URL for `cwd` once and caches it so `PR #n` badges render as clickable URLs.
 *
 * @example
 * resolveRepoWebUrl(process.cwd()) // "https://github.com/outputty/pi"
 */
export function resolveRepoWebUrl(cwd = process.cwd()): string | undefined {
  if (repoWebUrlCache.has(cwd)) return repoWebUrlCache.get(cwd) ?? undefined;
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd,
      encoding: "utf8",
      timeout: 500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const webUrl = parseGitHubRepoWebUrl(remote) ?? null;
    repoWebUrlCache.set(cwd, webUrl);
    return webUrl ?? undefined;
  } catch {
    repoWebUrlCache.set(cwd, null);
    return undefined;
  }
}

/** Optional rendering controls for PR URL resolution and OSC 8 terminal hyperlinks. */
export interface OverlayRenderOptions {
  repoWebUrl?: string;
  hyperlinks?: boolean;
}

/** Optional configuration passed to `TodoOverlay` for resolving PR URLs and hyperlink support. */
export interface TodoOverlayOptions extends OverlayRenderOptions {
  getRepoCwd?: () => string;
}

/** Creates a minimal single-line Pi TUI `Component` without requiring a runtime `@earendil-works/pi-tui` import. */
function singleLineComponent(text: string): Component {
  return {
    render(width: number): string[] {
      return [truncateLine(text, width)];
    },
    invalidate(): void {},
  };
}

/** Widget key registered in Pi's `aboveEditor` slot. */
export const WIDGET_KEY = "outputty-todos" as const;

/** Default collapse/expand keyboard shortcut matching the prior todo extension. */
export const DEFAULT_COLLAPSE_KEY = "ctrl+shift+t" as const;

/** Config sentinel that disables the collapse keyboard shortcut. */
export const COLLAPSE_KEY_OFF = "off" as const;

/** Default maximum rendered content rows (including heading) before overflow truncation. */
export const DEFAULT_MAX_WIDGET_LINES = 18;

const HEADING_ROW = 0;

/** Glyphs used in `/todos` and tool result echoes. */
export const STATUS_GLYPH: Record<TaskStatus, string> = {
  pending: "○",
  in_progress: "◐",
  completed: "●",
  deleted: "⊘",
};

const STATUS_COLOR: Record<TaskStatus, "dim" | "warning" | "success" | "muted"> = {
  pending: "dim",
  in_progress: "warning",
  completed: "success",
  deleted: "muted",
};

const ACTION_GLYPH: Record<TaskAction, string> = {
  create: "+",
  update: "→",
  delete: "×",
  get: "›",
  list: "☰",
  clear: "∅",
};

interface TodoConfig {
  maxWidgetLines?: number;
  collapseKey?: string;
}

/** Reads optional `~/.pi/agent/todo.json` user preferences, returning `{}` when absent or invalid. */
export function readTodoConfig(
  agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"),
): TodoConfig {
  const path = join(agentDir, "todo.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as TodoConfig) : {};
  } catch {
    return {};
  }
}

/** Returns the maximum widget line budget (`0` turns the overlay off). */
export function getMaxWidgetLines(env: Record<string, string | undefined> = process.env): number {
  const envRaw = env.OUTPUTTY_TODO_MAX_LINES;
  if (envRaw !== undefined) {
    const parsed = Number(envRaw);
    if (parsed === 0) return 0;
    if (Number.isSafeInteger(parsed) && parsed >= 3) return parsed;
  }
  const configured = readTodoConfig().maxWidgetLines;
  if (configured === 0) return 0;
  if (typeof configured === "number" && Number.isSafeInteger(configured) && configured >= 3) return configured;
  return DEFAULT_MAX_WIDGET_LINES;
}

/** Returns the collapse shortcut key spec, or `"off"` when disabled in `~/.pi/agent/todo.json`. */
export function resolveCollapseKey(): string {
  const raw = readTodoConfig().collapseKey;
  if (typeof raw !== "string") return DEFAULT_COLLAPSE_KEY;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return DEFAULT_COLLAPSE_KEY;
  return trimmed;
}

/** Returns whether any visible task carries `blockedBy` or `parentId`, warranting `#id` prefixes. */
export function shouldShowTaskIds(state: TaskState): boolean {
  const visible = selectVisibleTasks(state);
  return visible.some((task) => (task.blockedBy && task.blockedBy.length > 0) || task.parentId !== undefined);
}

/** Formats the box-drawing connector for an overlay node where depth 0 attaches directly under the heading. */
export function formatOverlayConnector(node: TaskTreeNode): string {
  const indent = node.ancestorHasNext.map((hasNext) => (hasNext ? "│  " : "   ")).join("");
  return `${indent}${node.isLastSibling ? "└─ " : "├─ "}`;
}

function overlayStatusGlyph(status: TaskStatus, theme: Theme): string {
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

/** Formats one task node's content (without tree connector) for the overlay widget. */
export function formatOverlayTaskContent(
  node: TaskTreeNode,
  theme: Theme,
  showId: boolean,
  options: OverlayRenderOptions = {},
): string {
  const { task, descendants } = node;
  const glyph = overlayStatusGlyph(task.status, theme);
  const subjectColor =
    task.status === "in_progress"
      ? "accent"
      : task.status === "completed" || task.status === "deleted"
        ? "muted"
        : "text";
  let subject = theme.fg(subjectColor, sanitizeTerminalText(task.subject));
  if (task.status === "completed" || task.status === "deleted") subject = theme.strikethrough(subject);

  let line = glyph;
  if (showId) line += ` ${theme.fg("dim", `#${task.id}`)}`;
  line += ` ${subject}`;
  const prUrl = resolveTaskPrUrl(task, options.repoWebUrl);
  const prLabel = prUrl ? formatTaskUrlLabel(prUrl) : undefined;
  const hyperlinks = options.hyperlinks ?? supportsTerminalHyperlinks();
  if (prUrl && prLabel && task.kind === "layer") {
    line += ` ${formatTerminalHyperlink(theme.fg("accent", prLabel), prUrl, hyperlinks)}`;
  } else {
    if (task.kind) line += ` ${theme.fg("dim", `[${sanitizeTerminalText(task.kind)}]`)}`;
    if (prUrl && prLabel) line += ` ${formatTerminalHyperlink(theme.fg("accent", prLabel), prUrl, hyperlinks)}`;
  }
  if (descendants.total > 0) {
    const progressColor = descendants.completed === descendants.total ? "success" : "muted";
    line += ` ${theme.fg(progressColor, `(${descendants.completed}/${descendants.total})`)}`;
  }
  if (task.status === "in_progress" && task.activeForm) {
    line += ` ${theme.fg("muted", `(${sanitizeTerminalText(task.activeForm)})`)}`;
  }
  if (task.blockedBy && task.blockedBy.length > 0) {
    line += ` ${theme.fg("muted", `⛓ ${task.blockedBy.map((id) => `#${id}`).join(",")}`)}`;
  }
  if (task.steeredByUser) {
    line += ` ${theme.fg("warning", "✎")}`;
  }
  if (task.codeExample) {
    line += ` ${theme.fg("success", "±")}`;
  }
  if (task.status === "completed" && task.summary) {
    line += ` ${theme.fg("muted", `· ${firstLinePreview(task.summary, 68)}`)}`;
  } else if (task.status === "in_progress" && !task.activeForm && task.plan) {
    line += ` ${theme.fg("dim", `· ${firstLinePreview(task.plan, 56)}`)}`;
  }
  return line;
}

/** Result of fitting a task forest into a row budget. */
export interface OverlayTreeLayout {
  nodes: TaskTreeNode[];
  hiddenCompleted: number;
  hiddenPending: number;
}

interface RootSubtree {
  nodes: TaskTreeNode[];
  isActive: boolean;
  isCompletedRoot: boolean;
}

function splitRootSubtrees(nodes: readonly TaskTreeNode[]): RootSubtree[] {
  const subtrees: TaskTreeNode[][] = [];
  for (const node of nodes) {
    if (node.depth === 0 || subtrees.length === 0) subtrees.push([node]);
    else subtrees[subtrees.length - 1].push(node);
  }
  return subtrees.map((subtreeNodes) => {
    const isActive = subtreeNodes.some((node) => node.task.status === "in_progress");
    const isCompletedRoot = !isActive && subtreeNodes[0].task.status === "completed";
    return { nodes: subtreeNodes, isActive, isCompletedRoot };
  });
}

function keepMatchingNodes(
  kept: Set<TaskTreeNode>,
  candidates: readonly TaskTreeNode[],
  budget: number,
  predicate: (node: TaskTreeNode) => boolean,
): void {
  for (const node of candidates) {
    if (kept.size >= budget) return;
    if (predicate(node)) kept.add(node);
  }
}

/**
 * Selects which tree nodes fit inside `bodyBudget`, keeping the entire active (`in_progress`) root subtree—including
 * its completed layers and subtasks—intact before distant queued or completed root tickets.
 *
 * @example
 * selectOverlayTreeLayout(forest, 17)
 */
export function selectOverlayTreeLayout(nodes: readonly TaskTreeNode[], bodyBudget: number): OverlayTreeLayout {
  if (nodes.length <= bodyBudget) {
    return { nodes: [...nodes], hiddenCompleted: 0, hiddenPending: 0 };
  }
  const innerBudget = Math.max(1, bodyBudget - 1);
  const subtrees = splitRootSubtrees(nodes);
  const activeNodes = subtrees.filter((subtree) => subtree.isActive).flatMap((subtree) => subtree.nodes);
  const pendingRootNodes = subtrees
    .filter((subtree) => !subtree.isActive && !subtree.isCompletedRoot)
    .flatMap((subtree) => subtree.nodes);
  const completedRootNodes = subtrees.filter((subtree) => subtree.isCompletedRoot).flatMap((subtree) => subtree.nodes);

  const kept = new Set<TaskTreeNode>();
  keepMatchingNodes(kept, activeNodes, innerBudget, (node) => node.task.status === "in_progress");
  keepMatchingNodes(kept, activeNodes, innerBudget, (node) => node.task.status !== "completed");
  keepMatchingNodes(kept, activeNodes, innerBudget, (node) => node.task.status === "completed");
  keepMatchingNodes(kept, pendingRootNodes, innerBudget, (node) => node.task.status !== "completed");
  keepMatchingNodes(kept, pendingRootNodes, innerBudget, (node) => node.task.status === "completed");
  keepMatchingNodes(kept, completedRootNodes, innerBudget, () => true);

  const visible = nodes.filter((node) => kept.has(node));
  const hidden = nodes.filter((node) => !kept.has(node));
  const hiddenCompleted = hidden.filter((node) => node.task.status === "completed").length;
  return { nodes: visible, hiddenCompleted, hiddenPending: hidden.length - hiddenCompleted };
}

/** Renders the full tree summary for the `/todos` slash command. */
export function formatTodosCommandOutput(state: TaskState, options: OverlayRenderOptions = {}): string {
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
    const blocked = task.blockedBy?.length ? ` ⛓ ${task.blockedBy.map((id) => `#${id}`).join(",")}` : "";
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
    const subSuffix = subCount > 0 ? ` (+${subCount} subtasks)` : "";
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
  if (details.action === "update" && typeof params.id === "number") {
    return details.tasks.find((task) => task.id === params.id)?.status;
  }
  if (details.action === "delete" && typeof params.id === "number") {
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

type RenderedRowTarget =
  { kind: "heading" } | { kind: "expand" } | { kind: "task"; taskId: number } | { kind: "overflow" };

/**
 * Persistent `aboveEditor` tree widget displaying the foreground session's hierarchical todo list and live progress.
 *
 * Clicking the heading collapses/expands the widget; clicking any task row opens the outcome/edit modal for that item.
 */
export class TodoOverlay {
  private uiCtx: ExtensionUIContext | undefined;
  private widgetRegistered = false;
  private tui: TUI | undefined;
  private collapsed = false;
  private renderedRowTargets: RenderedRowTarget[] = [];
  private readonly getState: () => TaskState;
  private readonly onInspectTask: ((taskId: number | undefined) => void) | undefined;
  private readonly options: TodoOverlayOptions;

  constructor(
    getState: () => TaskState,
    onInspectTask?: (taskId: number | undefined) => void,
    options: TodoOverlayOptions = {},
  ) {
    this.getState = getState;
    this.onInspectTask = onInspectTask;
    this.options = options;
  }

  /** Binds the active UI context, forcing re-registration when Pi swaps it on reload. */
  setUICtx(ctx: ExtensionUIContext): void {
    if (ctx !== this.uiCtx) {
      this.uiCtx = ctx;
      this.widgetRegistered = false;
      this.tui = undefined;
    }
  }

  /** Returns whether the widget is currently mounted above the editor. */
  isRegistered(): boolean {
    return this.widgetRegistered;
  }

  /** Toggles between the compact collapsed summary and the expanded subtask tree. */
  toggleCollapse(): void {
    this.collapsed = !this.collapsed;
    this.tui?.requestRender(true);
  }

  /** Refreshes the mounted widget, registering on first visible task and hiding when empty. */
  update(): void {
    if (!this.uiCtx) return;
    const state = this.getState();
    const visible = selectVisibleTasks(state);
    if (visible.length === 0 || getMaxWidgetLines() === 0) {
      if (this.widgetRegistered) {
        this.uiCtx.setWidget(WIDGET_KEY, undefined);
        this.widgetRegistered = false;
        this.tui = undefined;
      }
      this.renderedRowTargets = [];
      return;
    }

    if (!this.widgetRegistered) {
      this.uiCtx.setWidget(
        WIDGET_KEY,
        (tui, factoryTheme) => {
          this.tui = tui;
          return {
            render: (width: number) => this.renderWidget(this.uiCtx?.theme ?? factoryTheme, width),
            invalidate: () => {},
            handleMouse: (event: TuiMouseEvent) => this.handleWidgetClick(event),
          };
        },
        { placement: "aboveEditor" },
      );
      this.widgetRegistered = true;
      return;
    }
    this.tui?.requestRender();
  }

  /** Unmounts the widget and clears bound UI handles on session shutdown. */
  dispose(): void {
    if (this.uiCtx) this.uiCtx.setWidget(WIDGET_KEY, undefined);
    this.widgetRegistered = false;
    this.tui = undefined;
    this.uiCtx = undefined;
    this.collapsed = false;
    this.renderedRowTargets = [];
  }

  private handleWidgetClick(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    if (event.shift || event.alt || event.ctrl) return undefined;
    const target = this.renderedRowTargets[event.y];
    if (!target) {
      if (event.y === HEADING_ROW) {
        this.toggleCollapse();
        return { handled: true };
      }
      return undefined;
    }
    if (target.kind === "heading" || target.kind === "expand") {
      this.toggleCollapse();
      return { handled: true };
    }
    if (!this.onInspectTask) return undefined;
    if (target.kind === "task") {
      this.onInspectTask(target.taskId);
      return { handled: true };
    }
    if (target.kind === "overflow") {
      this.onInspectTask(undefined);
      return { handled: true };
    }
    return undefined;
  }

  /** Renders the widget lines for `width`, updating row click targets in lockstep. */
  renderWidget(theme: Theme, width: number): string[] {
    const maxLines = getMaxWidgetLines();
    if (maxLines === 0) {
      this.renderedRowTargets = [];
      return [];
    }

    const state = this.getState();
    const counts = selectTodoCounts(state);
    if (counts.total === 0) {
      this.renderedRowTargets = [];
      return [];
    }

    const truncate = (line: string): string => truncateLine(line, width);
    const hasActive = selectHasActive(state);
    const headingColor = hasActive ? "accent" : "dim";
    const headingIcon = hasActive ? "●" : "○";
    const interactiveHint =
      this.onInspectTask && !this.collapsed && width >= 54 ? theme.fg("dim", " · click item to inspect / edit") : "";
    const heading = truncate(
      `${theme.fg(headingColor, headingIcon)} ${theme.fg(headingColor, `Todos (${counts.completed}/${counts.total})`)}${interactiveHint}`,
    );

    if (this.collapsed) {
      const key = resolveCollapseKey();
      const hint = key === COLLAPSE_KEY_OFF ? "collapsed" : `${key} to expand`;
      this.renderedRowTargets = [{ kind: "heading" }, { kind: "expand" }];
      return [heading, truncate(`${theme.fg("dim", "└─")} ${theme.fg("dim", hint)}`), ""];
    }

    const forest = buildTaskForest(state.tasks, { includeDeleted: false, collapseCompletedParents: true });
    const layout = selectOverlayTreeLayout(forest, Math.max(1, maxLines - 1));
    const showIds = shouldShowTaskIds(state);
    const hasOverflow = layout.hiddenCompleted > 0 || layout.hiddenPending > 0;
    const renderOptions: OverlayRenderOptions = {
      repoWebUrl: this.options.repoWebUrl ?? resolveRepoWebUrl(this.options.getRepoCwd?.() ?? process.cwd()),
      hyperlinks: this.options.hyperlinks,
    };

    const lines: string[] = [heading];
    const targets: RenderedRowTarget[] = [{ kind: "heading" }];
    layout.nodes.forEach((node, index) => {
      let adjustedNode = node;
      if (hasOverflow) {
        if (node.depth === 0 && node.isLastSibling) adjustedNode = { ...node, isLastSibling: false };
        else if (node.depth > 0 && node.ancestorHasNext[0] === false) {
          adjustedNode = { ...node, ancestorHasNext: [true, ...node.ancestorHasNext.slice(1)] };
        }
      } else if (node.depth === 0 && index === layout.nodes.length - 1) {
        adjustedNode = { ...node, isLastSibling: true };
      }
      const connector = theme.fg("dim", formatOverlayConnector(adjustedNode));
      const content = formatOverlayTaskContent(adjustedNode, theme, showIds, renderOptions);
      lines.push(truncate(`${connector}${content}`));
      targets.push({ kind: "task", taskId: node.task.id });
    });

    if (hasOverflow) {
      const parts: string[] = [];
      if (layout.hiddenCompleted > 0) parts.push(`${layout.hiddenCompleted} completed`);
      if (layout.hiddenPending > 0) parts.push(`${layout.hiddenPending} pending`);
      const totalHidden = layout.hiddenCompleted + layout.hiddenPending;
      const summary = `+${totalHidden} more (${parts.join(", ")})`;
      lines.push(truncate(`${theme.fg("dim", "└─")} ${theme.fg("dim", summary)}`));
      targets.push({ kind: "overflow" });
    }

    this.renderedRowTargets = targets;
    // Trailing blank line gives breathing room above Pi's editor frame.
    lines.push("");
    return lines;
  }
}
