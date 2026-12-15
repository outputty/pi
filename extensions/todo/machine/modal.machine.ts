/**
 * XState v5 page-router state machine for the interactive `/todos` modal TUI application.
 *
 * Models the modal like a web application with distinct pages (`route.list` vs `route.detail`),
 * orthogonal step-collapse visibility (`steps.shown` vs `steps.hidden`), and session status (`session.open` -> `session.closed`).
 */
import { assign, createActor, setup, type ActorRefFrom, type SnapshotFrom } from "xstate";
import { buildTaskForest, hasCollapsibleSteps, type Task, type TaskState } from "../state/task-store.ts";

/** Result emitted when the user closes or invokes an edit/delete action from the todo modal app. */
export type TodoModalResult =
  { action: "close" } | { action: "edit"; taskId: number } | { action: "delete"; taskId: number };

export interface TodoModalMachineInput {
  getState: () => TaskState;
  initialTaskId?: number;
  initialStepsCollapsed?: boolean;
}

export interface TodoModalMachineContext {
  getState: () => TaskState;
  initialRoute: "list" | "detail";
  activeTaskId: number | undefined;
  listSelectionIndex: number;
  stepsCollapsed: boolean;
  scrollOffset: number;
  viewportRows: number;
  bodyRowCount: number;
  result: TodoModalResult | null;
}

export type TodoModalEvent =
  | { type: "SELECT_PREV" }
  | { type: "SELECT_NEXT" }
  | { type: "OPEN_TASK"; taskId: number }
  | { type: "OPEN_SELECTED" }
  | { type: "SHOW_LIST" }
  | { type: "STEP_TASK"; delta: number }
  | { type: "GO_PARENT" }
  | { type: "SCROLL"; delta: number }
  | { type: "TOGGLE_STEPS" }
  | { type: "SYNC_LAYOUT"; viewportRows: number; bodyRowCount: number }
  | { type: "REQUEST_EDIT"; taskId?: number }
  | { type: "REQUEST_DELETE"; taskId?: number }
  | { type: "CLOSE" };

function visibleForestFor(getState: () => TaskState, collapseSteps: boolean) {
  return buildTaskForest(getState().tasks, {
    includeDeleted: false,
    collapseCompletedParents: false,
    collapseSteps,
  });
}

function resolveTask(getState: () => TaskState, activeTaskId: number | undefined): Task | undefined {
  const state = getState();
  if (activeTaskId !== undefined) {
    const found = state.tasks.find((task) => task.id === activeTaskId && task.status !== "deleted");
    if (found) return found;
  }
  const forest = visibleForestFor(getState, false);
  return forest.find((node) => node.task.status === "in_progress")?.task ?? forest[0]?.task;
}

function indexForTask(getState: () => TaskState, taskId: number | undefined, collapseSteps: boolean): number {
  const forest = visibleForestFor(getState, collapseSteps);
  if (forest.length === 0) return 0;
  const idx = forest.findIndex((node) => node.task.id === taskId);
  return idx >= 0 ? idx : 0;
}

/**
 * XState v5 router machine for `TodoModalApp`.
 */
export const todoModalMachine = setup({
  types: {
    input: {} as TodoModalMachineInput,
    context: {} as TodoModalMachineContext,
    events: {} as TodoModalEvent,
  },
  guards: {
    hasInitialTask: ({ context }) => context.initialRoute === "detail",
    startsStepsCollapsed: ({ context }) => context.stepsCollapsed,
    hasCollapsibleSteps: ({ context }) => hasCollapsibleSteps(context.getState().tasks),
    hasParentTask: ({ context }) => {
      const task = resolveTask(context.getState, context.activeTaskId);
      return task?.parentId !== undefined;
    },
    canDeleteActiveTask: ({ context, event }) => {
      const targetId = event.type === "REQUEST_DELETE" ? (event.taskId ?? context.activeTaskId) : context.activeTaskId;
      const task = resolveTask(context.getState, targetId);
      return task?.status === "pending";
    },
  },
  actions: {
    openTaskFromEvent: assign(({ context, event }) => {
      if (event.type !== "OPEN_TASK") return {};
      return {
        activeTaskId: event.taskId,
        scrollOffset: 0,
        listSelectionIndex: indexForTask(context.getState, event.taskId, context.stepsCollapsed),
      };
    }),
    openSelectedTask: assign(({ context }) => {
      const forest = visibleForestFor(context.getState, context.stepsCollapsed);
      const chosen = forest[Math.max(0, Math.min(context.listSelectionIndex, forest.length - 1))]?.task;
      if (!chosen) return {};
      return {
        activeTaskId: chosen.id,
        scrollOffset: 0,
        listSelectionIndex: indexForTask(context.getState, chosen.id, context.stepsCollapsed),
      };
    }),
    moveListSelection: assign(({ context }, params: { delta: number }) => {
      const forest = visibleForestFor(context.getState, context.stepsCollapsed);
      if (forest.length === 0) return { listSelectionIndex: 0 };
      const next = (context.listSelectionIndex + params.delta + forest.length) % forest.length;
      return {
        listSelectionIndex: next,
        activeTaskId: forest[next]?.task.id,
      };
    }),
    syncSelectionOnListReturn: assign(({ context }) => ({
      scrollOffset: 0,
      listSelectionIndex: indexForTask(context.getState, context.activeTaskId, context.stepsCollapsed),
    })),
    stepDetailTask: assign(({ context, event }) => {
      if (event.type !== "STEP_TASK") return {};
      const forest = visibleForestFor(context.getState, false);
      if (forest.length === 0) return {};
      const current = resolveTask(context.getState, context.activeTaskId);
      const currentIndex = Math.max(
        0,
        forest.findIndex((node) => node.task.id === current?.id),
      );
      const nextIndex = (currentIndex + event.delta + forest.length) % forest.length;
      const nextTask = forest[nextIndex].task;
      return {
        activeTaskId: nextTask.id,
        scrollOffset: 0,
        listSelectionIndex: indexForTask(context.getState, nextTask.id, context.stepsCollapsed),
      };
    }),
    navigateToParent: assign(({ context }) => {
      const task = resolveTask(context.getState, context.activeTaskId);
      if (!task || task.parentId === undefined) return {};
      return {
        activeTaskId: task.parentId,
        scrollOffset: 0,
        listSelectionIndex: indexForTask(context.getState, task.parentId, context.stepsCollapsed),
      };
    }),
    scrollBody: assign(({ context, event }) => {
      if (event.type !== "SCROLL") return {};
      const maxOffset = Math.max(0, context.bodyRowCount - context.viewportRows);
      const nextOffset = Math.max(0, Math.min(maxOffset, context.scrollOffset + event.delta));
      return { scrollOffset: nextOffset };
    }),
    syncLayoutBounds: assign(({ context, event }) => {
      if (event.type !== "SYNC_LAYOUT") return {};
      const maxOffset = Math.max(0, event.bodyRowCount - event.viewportRows);
      return {
        viewportRows: event.viewportRows,
        bodyRowCount: event.bodyRowCount,
        scrollOffset: Math.max(0, Math.min(context.scrollOffset, maxOffset)),
      };
    }),
    applyStepsCollapsed: assign(({ context }, params: { stepsCollapsed: boolean }) => {
      const forest = visibleForestFor(context.getState, params.stepsCollapsed);
      if (forest.length === 0) return { stepsCollapsed: params.stepsCollapsed, listSelectionIndex: 0 };
      const idx = forest.findIndex((node) => node.task.id === context.activeTaskId);
      return {
        stepsCollapsed: params.stepsCollapsed,
        listSelectionIndex: idx >= 0 ? idx : Math.min(context.listSelectionIndex, forest.length - 1),
      };
    }),
    setCloseResult: assign({ result: { action: "close" as const } }),
    setEditResult: assign(({ context, event }) => {
      let taskId = event.type === "REQUEST_EDIT" ? event.taskId : undefined;
      if (taskId === undefined) {
        const forest = visibleForestFor(context.getState, context.stepsCollapsed);
        taskId =
          resolveTask(context.getState, context.activeTaskId)?.id ??
          forest[Math.max(0, Math.min(context.listSelectionIndex, forest.length - 1))]?.task.id;
      }
      if (taskId === undefined) return { result: { action: "close" as const } };
      return { result: { action: "edit" as const, taskId } };
    }),
    setDeleteResult: assign(({ context, event }) => {
      const taskId =
        event.type === "REQUEST_DELETE" && event.taskId !== undefined
          ? event.taskId
          : resolveTask(context.getState, context.activeTaskId)?.id;
      if (taskId === undefined) return { result: { action: "close" as const } };
      return { result: { action: "delete" as const, taskId } };
    }),
  },
}).createMachine({
  id: "todoModal",
  type: "parallel",
  context: ({ input }) => {
    const stepsCollapsed = Boolean(input.initialStepsCollapsed);
    const forest = visibleForestFor(input.getState, stepsCollapsed);
    const initialIdx = indexForTask(input.getState, input.initialTaskId, stepsCollapsed);
    return {
      getState: input.getState,
      initialRoute: input.initialTaskId !== undefined ? "detail" : "list",
      activeTaskId: input.initialTaskId ?? forest[initialIdx]?.task.id,
      listSelectionIndex: initialIdx,
      stepsCollapsed,
      scrollOffset: 0,
      viewportRows: 20,
      bodyRowCount: 0,
      result: null,
    };
  },
  on: {
    SYNC_LAYOUT: { actions: "syncLayoutBounds" },
  },
  states: {
    route: {
      initial: "resolving",
      states: {
        resolving: {
          always: [{ guard: "hasInitialTask", target: "detail" }, { target: "list" }],
        },
        list: {
          on: {
            SELECT_PREV: { actions: { type: "moveListSelection", params: { delta: -1 } } },
            SELECT_NEXT: { actions: { type: "moveListSelection", params: { delta: 1 } } },
            OPEN_TASK: { target: "detail", actions: "openTaskFromEvent" },
            OPEN_SELECTED: { target: "detail", actions: "openSelectedTask" },
            SCROLL: { actions: "scrollBody" },
          },
        },
        detail: {
          on: {
            OPEN_TASK: { actions: "openTaskFromEvent" },
            STEP_TASK: { actions: "stepDetailTask" },
            GO_PARENT: { guard: "hasParentTask", actions: "navigateToParent" },
            SCROLL: { actions: "scrollBody" },
            SHOW_LIST: { target: "list", actions: "syncSelectionOnListReturn" },
          },
        },
      },
    },
    steps: {
      initial: "resolving",
      states: {
        resolving: {
          always: [{ guard: "startsStepsCollapsed", target: "hidden" }, { target: "shown" }],
        },
        shown: {
          on: {
            TOGGLE_STEPS: {
              guard: "hasCollapsibleSteps",
              target: "hidden",
              actions: { type: "applyStepsCollapsed", params: { stepsCollapsed: true } },
            },
          },
        },
        hidden: {
          on: {
            TOGGLE_STEPS: {
              guard: "hasCollapsibleSteps",
              target: "shown",
              actions: { type: "applyStepsCollapsed", params: { stepsCollapsed: false } },
            },
          },
        },
      },
    },
    session: {
      initial: "open",
      states: {
        open: {
          on: {
            CLOSE: { target: "closed", actions: "setCloseResult" },
            REQUEST_EDIT: { target: "closed", actions: "setEditResult" },
            REQUEST_DELETE: {
              guard: "canDeleteActiveTask",
              target: "closed",
              actions: "setDeleteResult",
            },
          },
        },
        closed: {
          type: "final",
        },
      },
    },
  },
});

export type TodoModalActor = ActorRefFrom<typeof todoModalMachine>;
export type TodoModalSnapshot = SnapshotFrom<typeof todoModalMachine>;

/** Creates and starts a `todoModalMachine` actor for one modal session. */
export function createTodoModalActor(input: TodoModalMachineInput): TodoModalActor {
  const actor = createActor(todoModalMachine, { input });
  actor.start();
  return actor;
}

/** Resolves the active task for the detail page from the modal machine snapshot. */
export function selectActiveModalTask(snapshot: TodoModalSnapshot): Task | undefined {
  return resolveTask(snapshot.context.getState, snapshot.context.activeTaskId);
}
