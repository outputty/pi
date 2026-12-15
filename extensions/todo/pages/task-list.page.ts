/**
 * `TaskListPage` — modal page displaying the full hierarchical todo tree with traffic-light highlighting,
 * keyboard/mouse selection, and collapsible runtime steps.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { renderModalFrame, type RenderedModalFrame } from "../components/modal-frame.ts";
import type { BodyRow, FooterActionDef } from "../components/primitives.ts";
import { renderListTaskRow } from "../components/task-row.ts";
import { buildTaskForest, hasCollapsibleSteps, selectTodoCounts, type TaskState } from "../state/task-store.ts";

export interface TaskListPageProps {
  state: TaskState;
  selectedIndex: number;
  stepsCollapsed: boolean;
  scrollOffset: number;
  viewportRows: number;
  width: number;
  repoWebUrl?: string;
  hyperlinks: boolean;
  theme: Theme;
  onOpenTask: (taskId: number) => void;
  onEditTask: (taskId: number) => void;
  onToggleSteps: () => void;
}

export interface RenderedTaskListPage {
  frame: RenderedModalFrame;
  bodyRowCount: number;
  effectiveScrollOffset: number;
}

/** Renders the framed `TaskListPage`. */
export function renderTaskListPage(props: TaskListPageProps): RenderedTaskListPage {
  const { state, stepsCollapsed, viewportRows, width, repoWebUrl, hyperlinks, theme } = props;
  const counts = selectTodoCounts(state);
  const forest = buildTaskForest(state.tasks, {
    includeDeleted: false,
    collapseCompletedParents: false,
    collapseSteps: stepsCollapsed,
  });

  const clampedIndex = forest.length === 0 ? 0 : Math.max(0, Math.min(props.selectedIndex, forest.length - 1));
  const bodyRows: BodyRow[] =
    forest.length === 0
      ? [{ text: theme.fg("dim", "No todos on the current branch.") }]
      : forest.map((node, index) =>
          renderListTaskRow(node, index === clampedIndex, state.tasks, theme, { repoWebUrl, hyperlinks }),
        );

  let effectiveScrollOffset = props.scrollOffset;
  if (clampedIndex < effectiveScrollOffset) effectiveScrollOffset = clampedIndex;
  else if (clampedIndex >= effectiveScrollOffset + viewportRows) {
    effectiveScrollOffset = clampedIndex - viewportRows + 1;
  }

  const actions: FooterActionDef[] = [];
  const selectedTask = forest[clampedIndex]?.task;
  if (selectedTask) {
    actions.push({
      key: "open",
      label: "[↵] Open",
      onTrigger: () => props.onOpenTask(selectedTask.id),
    });
    actions.push({
      key: "e",
      label: selectedTask.status === "completed" ? "[e] Edit" : "[e] Edit & Steer",
      accent: true,
      onTrigger: () => props.onEditTask(selectedTask.id),
    });
  }
  if (hasCollapsibleSteps(state.tasks)) {
    actions.push({
      key: "s",
      label: stepsCollapsed ? "[s] Show steps" : "[s] Hide steps",
      onTrigger: props.onToggleSteps,
    });
  }

  const headerLeft = theme.fg("accent", theme.bold(`Todos (${counts.completed}/${counts.total})`));
  const frame = renderModalFrame({
    width,
    viewportRows,
    scrollOffset: effectiveScrollOffset,
    headerLeft,
    bodyRows,
    actions,
    theme,
  });

  return {
    frame,
    bodyRowCount: bodyRows.length,
    effectiveScrollOffset: frame.clampedScrollOffset,
  };
}
