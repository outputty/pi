/**
 * Above-editor `OverlayPage` widget for the `todo` extension.
 *
 * Composes `TaskRow` and `StatusBadge` components and reads its `panel` (`expanded` | `collapsed`) and `steps`
 * (`shown` | `hidden`) states directly from the XState `todoAppMachine` actor.
 */
import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { visibleLength, truncateLine } from "../components/primitives.ts";
import { formatOverlayConnector, renderOverlayTaskContent, type TaskRowRenderOptions } from "../components/task-row.ts";
import { resolveTaskLifecycle } from "../machine/task-lifecycle.machine.ts";
import {
  createTodoAppActor,
  selectOverlayCollapsed,
  selectStepsCollapsed,
  type TodoAppActor,
} from "../machine/todo-app.machine.ts";
import {
  buildTaskForest,
  hasCollapsibleSteps,
  isTaskBlocked,
  parseGitHubRepoWebUrl,
  selectTodoCounts,
  selectVisibleTasks,
  type Task,
  type TaskState,
  type TaskTreeNode,
} from "../state/task-store.ts";

const repoWebUrlCache = new Map<string, string | null>();

/** Resolves the GitHub repository web URL for `cwd` once and caches it so `PR #n` badges render as clickable links. */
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

/** Widget key registered in Pi's `aboveEditor` slot. */
export const WIDGET_KEY = "outputty-todos" as const;

/** Default collapse/expand keyboard shortcut matching the prior todo extension. */
export const DEFAULT_COLLAPSE_KEY = "ctrl+shift+t" as const;

/** Default keyboard shortcut toggling runtime step visibility separately from planned tasks/subtasks. */
export const DEFAULT_COLLAPSE_STEPS_KEY = "ctrl+shift+e" as const;

/** Config sentinel that disables a collapse keyboard shortcut. */
export const COLLAPSE_KEY_OFF = "off" as const;

/** Default maximum rendered content rows (including heading) before overflow truncation. */
export const DEFAULT_MAX_WIDGET_LINES = 18;

const HEADING_ROW = 0;

interface TodoConfig {
  maxWidgetLines?: number;
  collapseKey?: string;
  collapseStepsKey?: string;
  collapseSteps?: boolean;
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
  return trimmed || DEFAULT_COLLAPSE_KEY;
}

/** Returns the shortcut key spec for collapsing runtime steps, or `"off"` when disabled in `~/.pi/agent/todo.json`. */
export function resolveCollapseStepsKey(): string {
  const raw = readTodoConfig().collapseStepsKey;
  if (typeof raw !== "string") return DEFAULT_COLLAPSE_STEPS_KEY;
  const trimmed = raw.trim().toLowerCase();
  return trimmed || DEFAULT_COLLAPSE_STEPS_KEY;
}

/** Returns whether runtime steps start collapsed according to `~/.pi/agent/todo.json`. */
export function resolveDefaultCollapseSteps(): boolean {
  return readTodoConfig().collapseSteps === true;
}

/** Returns whether any visible task carries `blockedBy`, `blockedReason`, or `parentId`, warranting `#id` prefixes. */
export function shouldShowTaskIds(state: TaskState): boolean {
  const visible = selectVisibleTasks(state);
  return visible.some(
    (task) =>
      (task.blockedBy && task.blockedBy.length > 0) || Boolean(task.blockedReason) || task.parentId !== undefined,
  );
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
 * Selects which tree nodes fit inside `bodyBudget`, prioritizing active subtrees first, then unblocked (yellow)
 * pending tickets before blocked (gray) pending tickets, and finally completed roots.
 */
export function selectOverlayTreeLayout(
  nodes: readonly TaskTreeNode[],
  bodyBudget: number,
  allTasks?: readonly Task[],
): OverlayTreeLayout {
  if (nodes.length <= bodyBudget) {
    return { nodes: [...nodes], hiddenCompleted: 0, hiddenPending: 0 };
  }
  const innerBudget = Math.max(1, bodyBudget - 1);
  const tasks = allTasks ?? nodes.map((node) => node.task);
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
  keepMatchingNodes(
    kept,
    pendingRootNodes,
    innerBudget,
    (node) => node.task.status === "pending" && !isTaskBlocked(tasks, node.task),
  );
  keepMatchingNodes(kept, pendingRootNodes, innerBudget, (node) => node.task.status !== "completed");
  keepMatchingNodes(kept, pendingRootNodes, innerBudget, (node) => node.task.status === "completed");
  keepMatchingNodes(kept, completedRootNodes, innerBudget, () => true);

  const visible = nodes.filter((node) => kept.has(node));
  const hidden = nodes.filter((node) => !kept.has(node));
  const hiddenCompleted = hidden.filter((node) => node.task.status === "completed").length;
  return { nodes: visible, hiddenCompleted, hiddenPending: hidden.length - hiddenCompleted };
}

export type OverlayRowTarget =
  { kind: "heading" } | { kind: "expand" } | { kind: "task"; taskId: number } | { kind: "overflow" };

export interface OverlayPageProps {
  state: TaskState;
  collapsed: boolean;
  stepsCollapsed: boolean;
  width: number;
  maxLines: number;
  canInspect: boolean;
  repoWebUrl?: string;
  hyperlinks?: boolean;
  theme: Theme;
}

export interface RenderedOverlayPage {
  lines: string[];
  rowTargets: OverlayRowTarget[];
  stepsToggleRange?: { start: number; end: number };
}

/** Pure page renderer for the `aboveEditor` todo tree overlay. */
export function renderOverlayPage(props: OverlayPageProps): RenderedOverlayPage {
  const { state, collapsed, stepsCollapsed, width, maxLines, canInspect, theme } = props;
  if (maxLines === 0) return { lines: [], rowTargets: [] };

  const counts = selectTodoCounts(state);
  if (counts.total === 0) return { lines: [], rowTargets: [] };

  const truncate = (line: string): string => truncateLine(line, width);
  const hasInProgress = counts.inProgress > 0;
  const hasReady = state.tasks.some((task) => resolveTaskLifecycle(state.tasks, task).visualState === "ready");
  const headingColor = hasInProgress ? "success" : hasReady ? "warning" : "dim";
  const headingIcon = hasInProgress || hasReady ? "●" : "○";
  const headingBase = `${theme.fg(headingColor, headingIcon)} ${theme.fg(headingColor, `Todos (${counts.completed}/${counts.total})`)}`;

  const showStepsToggle = !collapsed && hasCollapsibleSteps(state.tasks);
  let headingContent = headingBase;
  let stepsToggleRange: { start: number; end: number } | undefined;
  if (showStepsToggle) {
    const stepsLabel = stepsCollapsed ? "[▸ steps]" : "[▾ steps]";
    const sep = " · ";
    const start = visibleLength(headingContent) + sep.length;
    const end = start + stepsLabel.length - 1;
    if (end < width) {
      headingContent += `${theme.fg("dim", sep)}${theme.fg("dim", stepsLabel)}`;
      stepsToggleRange = { start, end };
    }
  }
  const hintMinWidth = showStepsToggle ? 66 : 54;
  if (canInspect && !collapsed && width >= hintMinWidth) {
    headingContent += theme.fg("dim", " · click item to inspect / edit");
  }
  const heading = truncate(headingContent);

  if (collapsed) {
    const key = resolveCollapseKey();
    const hint = key === COLLAPSE_KEY_OFF ? "collapsed" : `${key} to expand`;
    return {
      lines: [heading, truncate(`${theme.fg("dim", "└─")} ${theme.fg("dim", hint)}`), ""],
      rowTargets: [{ kind: "heading" }, { kind: "expand" }],
    };
  }

  const forest = buildTaskForest(state.tasks, {
    includeDeleted: false,
    collapseCompletedParents: true,
    collapseSteps: stepsCollapsed,
  });
  const layout = selectOverlayTreeLayout(forest, Math.max(1, maxLines - 1), state.tasks);
  const showIds = shouldShowTaskIds(state);
  const hasOverflow = layout.hiddenCompleted > 0 || layout.hiddenPending > 0;
  const renderOptions: TaskRowRenderOptions = {
    repoWebUrl: props.repoWebUrl,
    hyperlinks: props.hyperlinks,
    tasks: state.tasks,
  };

  const lines: string[] = [heading];
  const rowTargets: OverlayRowTarget[] = [{ kind: "heading" }];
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
    const content = renderOverlayTaskContent(adjustedNode, theme, showIds, renderOptions);
    lines.push(truncate(`${connector}${content}`));
    rowTargets.push({ kind: "task", taskId: node.task.id });
  });

  if (hasOverflow) {
    const parts: string[] = [];
    if (layout.hiddenCompleted > 0) parts.push(`${layout.hiddenCompleted} completed`);
    if (layout.hiddenPending > 0) parts.push(`${layout.hiddenPending} pending`);
    const totalHidden = layout.hiddenCompleted + layout.hiddenPending;
    const summary = `+${totalHidden} more (${parts.join(", ")})`;
    lines.push(truncate(`${theme.fg("dim", "└─")} ${theme.fg("dim", summary)}`));
    rowTargets.push({ kind: "overflow" });
  }

  lines.push("");
  return { lines, rowTargets, stepsToggleRange };
}

/** Optional configuration passed to `TodoOverlay`. */
export interface TodoOverlayOptions extends TaskRowRenderOptions {
  getRepoCwd?: () => string;
  collapseSteps?: boolean;
  /** Shared XState `todoAppMachine` actor; when omitted, `TodoOverlay` manages its own local actor instance. */
  actor?: TodoAppActor;
}

/**
 * Stateful `aboveEditor` widget shell backed by `todoAppMachine` (XState v5) that renders `OverlayPage`.
 */
export class TodoOverlay {
  private uiCtx: ExtensionUIContext | undefined;
  private widgetRegistered = false;
  private tui: TUI | undefined;
  private readonly actor: TodoAppActor;
  private readonly ownsActor: boolean;
  private stepsToggleRange: { start: number; end: number } | undefined;
  private renderedRowTargets: OverlayRowTarget[] = [];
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
    if (options.actor) {
      this.actor = options.actor;
      this.ownsActor = false;
    } else {
      this.actor = createTodoAppActor({ collapseSteps: options.collapseSteps ?? resolveDefaultCollapseSteps() });
      this.ownsActor = true;
    }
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

  /** Returns whether the overlay panel is collapsed in the XState machine. */
  isCollapsed(): boolean {
    return selectOverlayCollapsed(this.actor.getSnapshot());
  }

  /** Returns whether runtime steps are collapsed in the XState machine. */
  isStepsCollapsed(): boolean {
    return selectStepsCollapsed(this.actor.getSnapshot());
  }

  /** Sends `TOGGLE_OVERLAY` to the XState actor and re-renders. */
  toggleCollapse(): void {
    this.actor.send({ type: "TOGGLE_OVERLAY" });
    this.tui?.requestRender(true);
  }

  /** Sends `TOGGLE_STEPS` to the XState actor and re-renders. */
  toggleStepsCollapse(): void {
    this.actor.send({ type: "TOGGLE_STEPS" });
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
    this.stepsToggleRange = undefined;
    this.renderedRowTargets = [];
    if (this.ownsActor) this.actor.stop();
  }

  private handleWidgetClick(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    if (event.shift || event.alt || event.ctrl) return undefined;
    if (
      event.y === HEADING_ROW &&
      this.stepsToggleRange &&
      typeof event.x === "number" &&
      event.x >= this.stepsToggleRange.start &&
      event.x <= this.stepsToggleRange.end
    ) {
      this.toggleStepsCollapse();
      return { handled: true };
    }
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

  /** Renders `OverlayPage` for `width`, updating hit targets in lockstep. */
  renderWidget(theme: Theme, width: number): string[] {
    const snap = this.actor.getSnapshot();
    const rendered = renderOverlayPage({
      state: this.getState(),
      collapsed: selectOverlayCollapsed(snap),
      stepsCollapsed: selectStepsCollapsed(snap),
      width,
      maxLines: getMaxWidgetLines(),
      canInspect: Boolean(this.onInspectTask),
      repoWebUrl: this.options.repoWebUrl ?? resolveRepoWebUrl(this.options.getRepoCwd?.() ?? process.cwd()),
      hyperlinks: this.options.hyperlinks,
      theme,
    });
    this.renderedRowTargets = rendered.rowTargets;
    this.stepsToggleRange = rendered.stepsToggleRange;
    return rendered.lines;
  }
}
