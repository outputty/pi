/**
 * `TodoModalApp` (exported also as `TodoModalComponent`) — web-app-style modal router shell.
 *
 * Owns an XState v5 `todoModalMachine` actor, renders the active page (`TaskListPage` or `TaskDetailPage`), and
 * translates terminal keyboard/mouse inputs into typed state-machine events.
 */
import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { FooterActionHit } from "../components/primitives.ts";
import {
  createTodoModalActor,
  selectActiveModalTask,
  type TodoModalActor,
  type TodoModalResult,
  type TodoModalSnapshot,
} from "../machine/modal.machine.ts";
import { supportsTerminalHyperlinks, type TaskState } from "../state/task-store.ts";
import { renderTaskDetailPage } from "./task-detail.page.ts";
import { renderTaskListPage } from "./task-list.page.ts";

export type { TodoModalResult };

const DEFAULT_BODY_VIEWPORT = 20;

export interface TodoModalAppOptions {
  getState: () => TaskState;
  tui: TUI;
  theme: Theme;
  keybindings?: KeybindingsManager;
  initialTaskId?: number;
  initialStepsCollapsed?: boolean;
  repoWebUrl?: string;
  hyperlinks?: boolean;
  done: (result: TodoModalResult) => void;
}

/**
 * Interactive TUI modal application backed by `todoModalMachine` (XState v5).
 */
export class TodoModalApp implements Component {
  readonly actor: TodoModalActor;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager | undefined;
  private readonly done: (result: TodoModalResult) => void;
  private readonly repoWebUrl: string | undefined;
  private readonly hyperlinks: boolean;
  private emittedDone = false;
  private syncingLayout = false;
  private lastViewportRows = DEFAULT_BODY_VIEWPORT;
  private renderedBodyTargets: Array<number | undefined> = [];
  private footerHits: FooterActionHit[] = [];
  private lastFooterRow = -1;
  private lastHeaderCloseStart = -1;

  constructor(options: TodoModalAppOptions) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.keybindings = options.keybindings;
    this.done = options.done;
    this.repoWebUrl = options.repoWebUrl;
    this.hyperlinks = options.hyperlinks ?? supportsTerminalHyperlinks();
    this.actor = createTodoModalActor({
      getState: options.getState,
      initialTaskId: options.initialTaskId,
      initialStepsCollapsed: options.initialStepsCollapsed,
    });
    this.actor.subscribe((snapshot) => this.onSnapshot(snapshot));
  }

  private onSnapshot(snapshot: TodoModalSnapshot): void {
    if (snapshot.matches({ session: "closed" }) && !this.emittedDone) {
      this.emittedDone = true;
      this.done(snapshot.context.result ?? { action: "close" });
      return;
    }
    if (!this.syncingLayout) this.tui.requestRender();
  }

  /** Returns the current XState modal snapshot for inspection or testing. */
  getSnapshot(): TodoModalSnapshot {
    return this.actor.getSnapshot();
  }

  /** Re-renders the active page when live todo state mutates while the modal is open. */
  requestRefresh(): void {
    this.tui.requestRender();
  }

  /** Stops the underlying XState actor when the modal unmounts. */
  dispose(): void {
    this.actor.stop();
  }

  invalidate(): void {}

  render(width: number): string[] {
    const snap = this.actor.getSnapshot();
    const state = snap.context.getState();
    const terminalRows = (this.tui as unknown as { terminal?: { rows?: number } })?.terminal?.rows ?? 32;
    const viewportRows = Math.max(8, Math.min(26, Math.floor(terminalRows * 0.72) - 6));
    this.lastViewportRows = viewportRows;

    const isList = snap.matches({ route: "list" });
    const activeTask = isList ? undefined : selectActiveModalTask(snap);

    const rendered =
      isList || !activeTask
        ? renderTaskListPage({
            state,
            selectedIndex: snap.context.listSelectionIndex,
            stepsCollapsed: snap.matches({ steps: "hidden" }),
            scrollOffset: snap.context.scrollOffset,
            viewportRows,
            width,
            repoWebUrl: this.repoWebUrl,
            hyperlinks: this.hyperlinks,
            theme: this.theme,
            onOpenTask: (taskId) => this.actor.send({ type: "OPEN_TASK", taskId }),
            onEditTask: (taskId) => this.actor.send({ type: "REQUEST_EDIT", taskId }),
            onToggleSteps: () => this.actor.send({ type: "TOGGLE_STEPS" }),
          })
        : renderTaskDetailPage({
            state,
            task: activeTask,
            scrollOffset: snap.context.scrollOffset,
            viewportRows,
            width,
            repoWebUrl: this.repoWebUrl,
            hyperlinks: this.hyperlinks,
            theme: this.theme,
            onEditTask: (taskId) => this.actor.send({ type: "REQUEST_EDIT", taskId }),
            onDeleteTask: (taskId) => this.actor.send({ type: "REQUEST_DELETE", taskId }),
            onGoParent: () => this.actor.send({ type: "GO_PARENT" }),
            onStepTask: (delta) => this.actor.send({ type: "STEP_TASK", delta }),
            onShowList: () => this.actor.send({ type: "SHOW_LIST" }),
          });

    if (snap.context.viewportRows !== viewportRows || snap.context.bodyRowCount !== rendered.bodyRowCount) {
      this.syncingLayout = true;
      try {
        this.actor.send({ type: "SYNC_LAYOUT", viewportRows, bodyRowCount: rendered.bodyRowCount });
      } finally {
        this.syncingLayout = false;
      }
    }

    this.lastHeaderCloseStart = rendered.frame.headerCloseStart;
    this.lastFooterRow = rendered.frame.footerRow;
    this.footerHits = rendered.frame.footerHits;
    this.renderedBodyTargets = rendered.frame.bodyTargets;
    return rendered.frame.lines;
  }

  handleInput(data: string): void {
    const cancel =
      data === "\x1b" || data === "q" || data === "Q" || this.keybindings?.matches(data, "tui.select.cancel");
    if (cancel) {
      this.actor.send({ type: "CLOSE" });
      return;
    }

    const up = data === "\x1b[A" || data === "k" || this.keybindings?.matches(data, "tui.select.up");
    const down = data === "\x1b[B" || data === "j" || this.keybindings?.matches(data, "tui.select.down");
    const confirm = data === "\r" || data === "\n" || this.keybindings?.matches(data, "tui.select.confirm");
    const snap = this.actor.getSnapshot();

    if (snap.matches({ route: "list" })) {
      if (up) this.actor.send({ type: "SELECT_PREV" });
      else if (down) this.actor.send({ type: "SELECT_NEXT" });
      else if (confirm) this.actor.send({ type: "OPEN_SELECTED" });
      else if (data === "e" || data === "E") this.actor.send({ type: "REQUEST_EDIT" });
      else if (data === "s" || data === "S") this.actor.send({ type: "TOGGLE_STEPS" });
      return;
    }

    if (up) this.actor.send({ type: "SCROLL", delta: -1 });
    else if (down) this.actor.send({ type: "SCROLL", delta: 1 });
    else if (data === "\x1b[5~") this.actor.send({ type: "SCROLL", delta: -Math.max(3, this.lastViewportRows - 2) });
    else if (data === "\x1b[6~") this.actor.send({ type: "SCROLL", delta: Math.max(3, this.lastViewportRows - 2) });
    else if (data === "\x1b[D" || data === "h" || data === "[") this.actor.send({ type: "STEP_TASK", delta: -1 });
    else if (data === "\x1b[C" || data === "l" || data === "]") this.actor.send({ type: "STEP_TASK", delta: 1 });
    else if (data === "\x7f" || data === "\b") this.actor.send({ type: "GO_PARENT" });
    else if (data === "e" || data === "E") this.actor.send({ type: "REQUEST_EDIT" });
    else if (data === "d" || data === "D") this.actor.send({ type: "REQUEST_DELETE" });
    else if (data === "t" || data === "T") this.actor.send({ type: "SHOW_LIST" });
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel") {
      this.actor.send({ type: "SCROLL", delta: event.wheelDelta ?? 0 });
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;

    if (event.y === 1 && event.x >= this.lastHeaderCloseStart) {
      this.actor.send({ type: "CLOSE" });
      return { handled: true };
    }

    if (event.y === this.lastFooterRow) {
      const hit = this.footerHits.find((action) => event.x >= action.startCol && event.x <= action.endCol);
      hit?.onTrigger();
      return { handled: true };
    }

    const bodyIndex = event.y - 3;
    if (bodyIndex >= 0 && bodyIndex < this.renderedBodyTargets.length) {
      const targetId = this.renderedBodyTargets[bodyIndex];
      if (targetId !== undefined) {
        this.actor.send({ type: "OPEN_TASK", taskId: targetId });
        return { handled: true };
      }
    }
    return { handled: true };
  }
}

/** Alias preserving clean naming alongside `TodoModalApp`. */
export const TodoModalComponent = TodoModalApp;
