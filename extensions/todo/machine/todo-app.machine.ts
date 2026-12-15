/**
 * Root XState v5 parallel state machine orchestrating the entire `todo` Pi extension:
 * - `lifecycle`: `idle` -> `active` (`empty` | `populated`) -> `shutdown`
 * - `overlay`: parallel `{ panel: expanded | collapsed, steps: shown | hidden }`
 * - `modal`: `closed` -> `open` -> (`editing` | `deleting` | `closed`)
 *
 * All per-session task stores, mutation results, overlay visibility, step collapse state, and modal workflow
 * transitions are modeled explicitly as XState context + state nodes.
 */
import { assign, createActor, setup, type ActorRefFrom, type SnapshotFrom } from "xstate";
import {
  applyTaskMutation,
  cloneTaskState,
  emptyTaskState,
  selectVisibleTasks,
  type MutationResult,
  type TaskAction,
  type TaskMutationParams,
  type TaskState,
} from "../state/task-store.ts";

export interface TodoAppInput {
  collapseSteps?: boolean;
}

export interface LastMutationRecord {
  seq: number;
  sessionId: string;
  action: TaskAction;
  params: TaskMutationParams;
  result: MutationResult;
}

export interface TodoAppContext {
  sessions: Record<string, TaskState>;
  activeSessionId: string;
  mutationSeq: number;
  lastMutation: LastMutationRecord | null;
  modalSessionId: string | null;
  modalInitialTaskId: number | undefined;
  pendingAction: { sessionId: string; taskId: number } | null;
}

export type TodoAppEvent =
  | { type: "SESSION_START"; sessionId: string; state: TaskState; foreground?: boolean }
  | { type: "SESSION_HYDRATE"; sessionId: string; state: TaskState; foreground?: boolean }
  | { type: "SESSION_SHUTDOWN"; sessionId?: string }
  | { type: "MUTATE"; sessionId: string; action: TaskAction; params: TaskMutationParams; foreground?: boolean }
  | { type: "TOGGLE_OVERLAY" }
  | { type: "EXPAND_OVERLAY" }
  | { type: "COLLAPSE_OVERLAY" }
  | { type: "TOGGLE_STEPS" }
  | { type: "SHOW_STEPS" }
  | { type: "HIDE_STEPS" }
  | { type: "OPEN_MODAL"; sessionId: string; taskId?: number }
  | { type: "MODAL_CLOSE" }
  | { type: "MODAL_EDIT"; sessionId: string; taskId: number }
  | { type: "MODAL_DELETE"; sessionId: string; taskId: number }
  | { type: "ACTION_COMPLETE" };

function getSessionState(sessions: Record<string, TaskState>, sessionId: string): TaskState {
  return sessions[sessionId] ?? emptyTaskState();
}

function hasVisibleInActive(context: TodoAppContext): boolean {
  if (!context.activeSessionId) return false;
  return selectVisibleTasks(getSessionState(context.sessions, context.activeSessionId)).length > 0;
}

/**
 * Root XState v5 state machine for the `todo` extension.
 */
export const todoAppMachine = setup({
  types: {
    input: {} as TodoAppInput,
    context: {} as TodoAppContext,
    events: {} as TodoAppEvent,
  },
  guards: {
    hasVisibleTasks: ({ context }) => hasVisibleInActive(context),
    hasNoVisibleTasks: ({ context }) => !hasVisibleInActive(context),
    isForegroundShutdown: ({ context, event }) =>
      event.type === "SESSION_SHUTDOWN" && (!event.sessionId || event.sessionId === context.activeSessionId),
    startsStepsCollapsed: (_args, params: { collapseSteps: boolean }) => params.collapseSteps,
  },
  actions: {
    applySessionStart: assign(({ context, event }) => {
      if (event.type !== "SESSION_START") return {};
      const nextSessions = { ...context.sessions, [event.sessionId]: cloneTaskState(event.state) };
      const shouldSetActive = event.foreground !== false || context.activeSessionId === "";
      return {
        sessions: nextSessions,
        activeSessionId: shouldSetActive ? event.sessionId : context.activeSessionId,
      };
    }),
    applySessionHydrate: assign(({ context, event }) => {
      if (event.type !== "SESSION_HYDRATE") return {};
      const nextSessions = { ...context.sessions, [event.sessionId]: cloneTaskState(event.state) };
      const shouldSetActive = event.foreground === true || context.activeSessionId === "";
      return {
        sessions: nextSessions,
        activeSessionId: shouldSetActive ? event.sessionId : context.activeSessionId,
      };
    }),
    applyMutation: assign(({ context, event }) => {
      if (event.type !== "MUTATE") return {};
      const current = getSessionState(context.sessions, event.sessionId);
      const result = applyTaskMutation(current, event.action, event.params);
      const nextSessions = result.changed ? { ...context.sessions, [event.sessionId]: result.state } : context.sessions;
      const nextActive =
        event.foreground === true || context.activeSessionId === "" ? event.sessionId : context.activeSessionId;
      const nextSeq = context.mutationSeq + 1;
      return {
        sessions: nextSessions,
        activeSessionId: nextActive,
        mutationSeq: nextSeq,
        lastMutation: {
          seq: nextSeq,
          sessionId: event.sessionId,
          action: event.action,
          params: event.params,
          result,
        },
      };
    }),
    removeSessionOnShutdown: assign(({ context, event }) => {
      if (event.type !== "SESSION_SHUTDOWN" || !event.sessionId) return {};
      const nextSessions = { ...context.sessions };
      delete nextSessions[event.sessionId];
      return { sessions: nextSessions };
    }),
    resetSessionsOnShutdown: assign({
      sessions: {},
      activeSessionId: "",
      lastMutation: null,
      modalSessionId: null,
      modalInitialTaskId: undefined,
      pendingAction: null,
    }),
    recordModalOpen: assign(({ event }) => {
      if (event.type !== "OPEN_MODAL") return {};
      return {
        modalSessionId: event.sessionId,
        modalInitialTaskId: event.taskId,
        pendingAction: null,
      };
    }),
    recordPendingAction: assign(({ event }) => {
      if (event.type !== "MODAL_EDIT" && event.type !== "MODAL_DELETE") return {};
      return {
        modalSessionId: null,
        modalInitialTaskId: undefined,
        pendingAction: { sessionId: event.sessionId, taskId: event.taskId },
      };
    }),
    clearModalState: assign({
      modalSessionId: null,
      modalInitialTaskId: undefined,
      pendingAction: null,
    }),
  },
}).createMachine({
  id: "todoApp",
  type: "parallel",
  context: {
    sessions: {},
    activeSessionId: "",
    mutationSeq: 0,
    lastMutation: null,
    modalSessionId: null,
    modalInitialTaskId: undefined,
    pendingAction: null,
  },
  on: {
    MUTATE: { actions: "applyMutation" },
    SESSION_HYDRATE: { actions: "applySessionHydrate" },
  },
  states: {
    lifecycle: {
      initial: "idle",
      states: {
        idle: {
          on: {
            SESSION_START: { target: "active", actions: "applySessionStart" },
            SESSION_HYDRATE: { target: "active", actions: "applySessionHydrate" },
            MUTATE: { target: "active", actions: "applyMutation" },
            SESSION_SHUTDOWN: [
              { guard: "isForegroundShutdown", target: "shutdown", actions: "resetSessionsOnShutdown" },
              { actions: "removeSessionOnShutdown" },
            ],
          },
        },
        active: {
          initial: "evaluating",
          on: {
            SESSION_START: { target: ".evaluating", actions: "applySessionStart" },
            SESSION_HYDRATE: { target: ".evaluating", actions: "applySessionHydrate" },
            MUTATE: { target: ".evaluating", actions: "applyMutation" },
            SESSION_SHUTDOWN: [
              { guard: "isForegroundShutdown", target: "shutdown", actions: "resetSessionsOnShutdown" },
              { actions: "removeSessionOnShutdown" },
            ],
          },
          states: {
            evaluating: {
              always: [{ guard: "hasVisibleTasks", target: "populated" }, { target: "empty" }],
            },
            empty: {},
            populated: {},
          },
        },
        shutdown: {
          on: {
            SESSION_START: { target: "active", actions: "applySessionStart" },
            MUTATE: { target: "active", actions: "applyMutation" },
          },
        },
      },
    },
    overlay: {
      type: "parallel",
      states: {
        panel: {
          initial: "expanded",
          states: {
            expanded: {
              on: {
                TOGGLE_OVERLAY: { target: "collapsed" },
                COLLAPSE_OVERLAY: { target: "collapsed" },
                SESSION_SHUTDOWN: { guard: "isForegroundShutdown", target: "expanded" },
              },
            },
            collapsed: {
              on: {
                TOGGLE_OVERLAY: { target: "expanded" },
                EXPAND_OVERLAY: { target: "expanded" },
                SESSION_SHUTDOWN: { guard: "isForegroundShutdown", target: "expanded" },
              },
            },
          },
        },
        steps: {
          initial: "shown",
          states: {
            shown: {
              on: {
                TOGGLE_STEPS: { target: "hidden" },
                HIDE_STEPS: { target: "hidden" },
              },
            },
            hidden: {
              on: {
                TOGGLE_STEPS: { target: "shown" },
                SHOW_STEPS: { target: "shown" },
              },
            },
          },
        },
      },
    },
    modal: {
      initial: "closed",
      states: {
        closed: {
          on: {
            OPEN_MODAL: { target: "open", actions: "recordModalOpen" },
          },
        },
        open: {
          on: {
            MODAL_CLOSE: { target: "closed", actions: "clearModalState" },
            MODAL_EDIT: { target: "editing", actions: "recordPendingAction" },
            MODAL_DELETE: { target: "deleting", actions: "recordPendingAction" },
            SESSION_SHUTDOWN: { guard: "isForegroundShutdown", target: "closed", actions: "clearModalState" },
          },
        },
        editing: {
          on: {
            ACTION_COMPLETE: { target: "closed", actions: "clearModalState" },
            SESSION_SHUTDOWN: { guard: "isForegroundShutdown", target: "closed", actions: "clearModalState" },
          },
        },
        deleting: {
          on: {
            ACTION_COMPLETE: { target: "closed", actions: "clearModalState" },
            SESSION_SHUTDOWN: { guard: "isForegroundShutdown", target: "closed", actions: "clearModalState" },
          },
        },
      },
    },
  },
});

export type TodoAppActor = ActorRefFrom<typeof todoAppMachine>;
export type TodoAppSnapshot = SnapshotFrom<typeof todoAppMachine>;

/** Creates and starts a `todoAppMachine` actor, honoring an initial `collapseSteps` preference. */
export function createTodoAppActor(input: TodoAppInput = {}): TodoAppActor {
  const actor = createActor(todoAppMachine, { input });
  actor.start();
  if (input.collapseSteps) {
    actor.send({ type: "HIDE_STEPS" });
  }
  return actor;
}

/** Selector: returns the task state for `sessionId` (or an empty task state when unseen). */
export function selectSessionTaskState(snapshot: TodoAppSnapshot, sessionId: string): TaskState {
  return snapshot.context.sessions[sessionId] ?? emptyTaskState();
}

/** Selector: returns the foreground active session's task state for rendering. */
export function selectActiveTaskState(snapshot: TodoAppSnapshot): TaskState {
  return selectSessionTaskState(snapshot, snapshot.context.activeSessionId);
}

/** Selector: returns whether the overlay panel is collapsed. */
export function selectOverlayCollapsed(snapshot: TodoAppSnapshot): boolean {
  return snapshot.matches({ overlay: { panel: "collapsed" } });
}

/** Selector: returns whether runtime steps are currently collapsed under tasks/subtasks. */
export function selectStepsCollapsed(snapshot: TodoAppSnapshot): boolean {
  return snapshot.matches({ overlay: { steps: "hidden" } });
}

/** Selector: returns whether the modal is currently open or executing an edit/delete action. */
export function selectModalBusy(snapshot: TodoAppSnapshot): boolean {
  return !snapshot.matches({ modal: "closed" });
}
