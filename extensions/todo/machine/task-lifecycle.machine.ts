/**
 * XState v5 statechart modeling a single task/ticket/subtask/step lifecycle and visual attention state:
 * - `in_progress` -> visual `"active"` (green)
 * - `pending.ready` -> visual `"ready"` (yellow: next pending & unblocked)
 * - `pending.blocked` -> visual `"blocked"` (gray: blocked by dependency, external reason, or blocked parent)
 * - `completed` -> visual `"completed"` (gray)
 * - `deleted` -> visual `"deleted"` (gray)
 */
import { assign, createActor, setup, type SnapshotFrom } from "xstate";
import { isTaskBlocked, type Task, type TaskStatus, type TaskVisualState } from "../state/task-store.ts";

export interface TaskLifecycleInput {
  status?: TaskStatus;
  blocked?: boolean;
}

export interface TaskLifecycleContext {
  status: TaskStatus;
  blocked: boolean;
}

export type TaskLifecycleEvent =
  | { type: "START" }
  | { type: "COMPLETE" }
  | { type: "REOPEN"; blocked?: boolean }
  | { type: "BLOCK" }
  | { type: "UNBLOCK" }
  | { type: "DELETE" };

/**
 * Formal XState v5 statechart for a single task's lifecycle transitions and blocking state.
 */
export const taskLifecycleMachine = setup({
  types: {
    input: {} as TaskLifecycleInput,
    context: {} as TaskLifecycleContext,
    events: {} as TaskLifecycleEvent,
  },
  guards: {
    isBlocked: ({ context }) => context.blocked,
    isUnblocked: ({ context }) => !context.blocked,
    isInProgress: ({ context }) => context.status === "in_progress",
    isCompleted: ({ context }) => context.status === "completed",
    isDeleted: ({ context }) => context.status === "deleted",
  },
  actions: {
    markInProgress: assign({ status: "in_progress" }),
    markCompleted: assign({ status: "completed", blocked: false }),
    markDeleted: assign({ status: "deleted" }),
    markPending: assign({
      status: "pending",
      blocked: ({ context, event }) =>
        event.type === "REOPEN" && event.blocked !== undefined ? event.blocked : context.blocked,
    }),
    setBlocked: assign({ blocked: true }),
    setUnblocked: assign({ blocked: false }),
  },
}).createMachine({
  id: "taskLifecycle",
  context: ({ input }) => ({
    status: input?.status ?? "pending",
    blocked: Boolean(input?.blocked),
  }),
  initial: "resolving",
  states: {
    resolving: {
      always: [
        { guard: "isDeleted", target: "deleted" },
        { guard: "isCompleted", target: "completed" },
        { guard: "isInProgress", target: "in_progress" },
        { guard: "isBlocked", target: "pending.blocked" },
        { target: "pending.ready" },
      ],
    },
    pending: {
      initial: "ready",
      on: {
        START: { target: "in_progress", actions: "markInProgress" },
        COMPLETE: { target: "completed", actions: "markCompleted" },
        DELETE: { target: "deleted", actions: "markDeleted" },
      },
      states: {
        ready: {
          on: {
            BLOCK: { target: "blocked", actions: "setBlocked" },
          },
        },
        blocked: {
          on: {
            UNBLOCK: { target: "ready", actions: "setUnblocked" },
          },
        },
      },
    },
    in_progress: {
      on: {
        COMPLETE: { target: "completed", actions: "markCompleted" },
        REOPEN: { target: "resolving", actions: "markPending" },
        DELETE: { target: "deleted", actions: "markDeleted" },
      },
    },
    completed: {
      on: {
        REOPEN: { target: "resolving", actions: "markPending" },
        DELETE: { target: "deleted", actions: "markDeleted" },
      },
    },
    deleted: {
      type: "final",
    },
  },
});

export type TaskLifecycleSnapshot = SnapshotFrom<typeof taskLifecycleMachine>;

/** Maps a `taskLifecycleMachine` snapshot to its semantic traffic-light visual state. */
export function visualStateFromLifecycleSnapshot(snapshot: TaskLifecycleSnapshot): TaskVisualState {
  if (snapshot.matches("in_progress")) return "active";
  if (snapshot.matches({ pending: "ready" })) return "ready";
  if (snapshot.matches({ pending: "blocked" })) return "blocked";
  if (snapshot.matches("completed")) return "completed";
  return "deleted";
}

/** Evaluates a task against `taskLifecycleMachine` and returns both its XState snapshot and visual state. */
export function resolveTaskLifecycle(
  tasks: readonly Task[],
  task: Task,
): { snapshot: TaskLifecycleSnapshot; visualState: TaskVisualState } {
  const actor = createActor(taskLifecycleMachine, {
    input: {
      status: task.status,
      blocked: task.status === "pending" && isTaskBlocked(tasks, task),
    },
  });
  actor.start();
  const snapshot = actor.getSnapshot();
  actor.stop();
  return {
    snapshot,
    visualState: visualStateFromLifecycleSnapshot(snapshot),
  };
}
