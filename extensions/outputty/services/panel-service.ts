/**
 * UI panel CQRS service split strictly into read-only `queries` (`computeLayout`, `mouseIntent`) and
 * void-returning `commands` (`toggleTab`, `applyScroll`, `refresh`, `remove`).
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { footerStatus, renderOutputtyWidget, type OutputtyWidgetLayout } from "../domain/panel.ts";
import type { DaemonState, OutputtyPanelTab, PanelStyle } from "../domain/types.ts";
import type { QuestionsService } from "./questions-service.ts";
import type { SteeringService } from "./steering-service.ts";
import type { TodosService } from "./todos-service.ts";

const WIDGET_KEY = "outputty";
const LEGACY_WIDGET_KEYS = ["piqado", "outputty-steering"] as const;

export type PanelMouseIntent =
  | { kind: "none" }
  | { kind: "wheel"; panel: OutputtyPanelTab; delta: number; maxScroll: number }
  | { kind: "toggle-tab"; tab: OutputtyPanelTab }
  | { kind: "scroll"; panel: OutputtyPanelTab; delta: number; maxScroll: number }
  | { kind: "question-option"; code: string; optionIndex: number; multiple: boolean }
  | { kind: "question-submit"; code: string }
  | { kind: "todos-steps" }
  | { kind: "todos-done" }
  | { kind: "steering-toggle"; indexOneBased: number }
  | { kind: "focus"; code?: string };

export interface PanelService {
  readonly queries: {
    activePanel(): OutputtyPanelTab | null;
    layout(theme?: PanelStyle, width?: number): OutputtyWidgetLayout;
    mouseIntent(event: TuiMouseEvent, layout: OutputtyWidgetLayout): PanelMouseIntent;
  };
  readonly commands: {
    setActivePanel(tab: OutputtyPanelTab | null): void;
    toggleTab(tab: OutputtyPanelTab): void;
    surfaceQuestions(): void;
    resetTuiHandle(): void;
    scrollTodos(direction: "up" | "down" | "top" | "bottom"): void;
    resetTodosScroll(): void;
    scrollPanel(panel: OutputtyPanelTab, delta: number, maxScroll: number): void;
    refresh(ctx: ExtensionContext | undefined, daemonState: DaemonState, skipRender?: boolean): void;
    remove(ctx: ExtensionContext | undefined): void;
    executeMouseIntent(intent: PanelMouseIntent): void;
  };
}

export function createPanelService(deps: {
  questions: QuestionsService;
  todos: TodosService;
  steering: SteeringService;
  getCtx: () => ExtensionContext | undefined;
  getDaemonState: () => DaemonState;
  focusWorkspace: (code?: string) => Promise<void>;
  notify: (message: string, level: "info" | "warning" | "error") => void;
}): PanelService {
  let activePanel: OutputtyPanelTab | null = null;
  let questionsScrollOffset = 0;
  let todosScrollOffset = 0;
  let steeringScrollOffset = 0;
  let panelTui: { requestRender(): void } | undefined;
  let cachedLayout: OutputtyWidgetLayout | undefined;

  const computeLayout = (theme?: PanelStyle, width?: number): OutputtyWidgetLayout => {
    const ctx = deps.getCtx();
    const style = (ctx?.ui.theme ?? theme ?? { fg: (_c, text) => text, bold: (text) => text }) as PanelStyle;
    return renderOutputtyWidget(
      {
        activePanel,
        counts: deps.questions.queries.counts(),
        questions: deps.questions.queries.all(),
        selectedOptions: deps.questions.queries.selectedOptions(),
        questionsAttention: deps.questions.queries.hasAttention(),
        questionsScrollOffset,
        todos: deps.todos.queries.items(),
        todosAttention: deps.todos.queries.hasAttention(),
        collapseSteps: deps.todos.queries.isCollapseSteps(),
        hideFinished: deps.todos.queries.isHideFinished(),
        todosScrollOffset,
        rules: deps.steering.queries.rules(),
        steeringAttention: deps.steering.queries.hasAttention(),
        steeringScrollOffset,
        daemon: deps.getDaemonState(),
        v2: deps.todos.queries.statusContext(),
        width,
      },
      style,
    );
  };

  const clearAttentionFor = (tab: OutputtyPanelTab | null) => {
    if (tab === "questions") deps.questions.commands.clearAttention();
    if (tab === "todos") deps.todos.commands.clearAttention();
    if (tab === "steering") deps.steering.commands.clearAttention();
  };

  const scrollPanel = (panel: OutputtyPanelTab, delta: number, maxScroll: number) => {
    const clamp = (value: number) => Math.max(0, Math.min(maxScroll, value));
    if (panel === "questions") {
      questionsScrollOffset = clamp(questionsScrollOffset + delta);
      deps.questions.commands.clearAttention();
    } else if (panel === "todos") {
      todosScrollOffset = clamp(todosScrollOffset + delta);
      deps.todos.commands.clearAttention();
    } else {
      steeringScrollOffset = clamp(steeringScrollOffset + delta);
      deps.steering.commands.clearAttention();
    }
  };

  const mouseIntent = (event: TuiMouseEvent, layout: OutputtyWidgetLayout): PanelMouseIntent => {
    if (event.type === "wheel") {
      const delta = event.wheelDelta ?? 0;
      if (delta === 0 || !activePanel) return { kind: "none" };
      const maxScroll =
        activePanel === "questions"
          ? (layout.questionsLayout?.maxScroll ?? 0)
          : activePanel === "todos"
            ? (layout.todosLayout?.maxScroll ?? 0)
            : (layout.steeringLayout?.maxScroll ?? 0);
      return maxScroll > 0 ? { kind: "wheel", panel: activePanel, delta, maxScroll } : { kind: "none" };
    }

    if (event.type !== "click" || event.button !== "left" || event.shift || event.alt || event.ctrl) {
      return { kind: "none" };
    }

    if (event.y === 0) {
      const { questionsRange, todosRange, steeringRange } = layout.headerBadges;
      if (event.x >= questionsRange[0] && event.x < questionsRange[1]) return { kind: "toggle-tab", tab: "questions" };
      if (event.x >= todosRange[0] && event.x < todosRange[1]) return { kind: "toggle-tab", tab: "todos" };
      if (event.x >= steeringRange[0] && event.x < steeringRange[1]) return { kind: "toggle-tab", tab: "steering" };
      return { kind: "none" };
    }

    const bodyIndex = event.y - 1;
    if (bodyIndex < 0) return { kind: "none" };

    if (activePanel === "questions" && layout.questionsLayout) {
      const qLayout = layout.questionsLayout;
      if (qLayout.aboveRow !== null && bodyIndex === qLayout.aboveRow) {
        return { kind: "scroll", panel: "questions", delta: -4, maxScroll: qLayout.maxScroll };
      }
      if (qLayout.belowRow !== null && bodyIndex === qLayout.belowRow) {
        return { kind: "scroll", panel: "questions", delta: 4, maxScroll: qLayout.maxScroll };
      }
      const action = qLayout.lineActions[bodyIndex] ?? null;
      if (action?.kind === "option") {
        return {
          kind: "question-option",
          code: action.code,
          optionIndex: action.optionIndex,
          multiple: action.multiple,
        };
      }
      if (action?.kind === "submit") return { kind: "question-submit", code: action.code };
      return { kind: "focus", code: qLayout.lineQuestionCodes[bodyIndex] ?? undefined };
    }

    if (activePanel === "todos" && layout.todosLayout) {
      const tLayout = layout.todosLayout;
      if (tLayout.toolbarRow !== null && bodyIndex === tLayout.toolbarRow) {
        if (event.x >= tLayout.stepsRange[0] && event.x < tLayout.stepsRange[1]) return { kind: "todos-steps" };
        if (event.x >= tLayout.doneRange[0] && event.x < tLayout.doneRange[1]) return { kind: "todos-done" };
      }
      if (tLayout.aboveRow !== null && bodyIndex === tLayout.aboveRow) {
        return { kind: "scroll", panel: "todos", delta: -6, maxScroll: tLayout.maxScroll };
      }
      if (tLayout.belowRow !== null && bodyIndex === tLayout.belowRow) {
        return { kind: "scroll", panel: "todos", delta: 6, maxScroll: tLayout.maxScroll };
      }
      return { kind: "focus" };
    }

    if (activePanel === "steering" && layout.steeringLayout) {
      const sLayout = layout.steeringLayout;
      if (sLayout.aboveRow !== null && bodyIndex === sLayout.aboveRow) {
        return { kind: "scroll", panel: "steering", delta: -4, maxScroll: sLayout.maxScroll };
      }
      if (sLayout.belowRow !== null && bodyIndex === sLayout.belowRow) {
        return { kind: "scroll", panel: "steering", delta: 4, maxScroll: sLayout.maxScroll };
      }
      const ruleIndex = sLayout.lineRuleIndices[bodyIndex];
      if (typeof ruleIndex === "number" && ruleIndex >= 0) {
        return { kind: "steering-toggle", indexOneBased: ruleIndex + 1 };
      }
    }

    return { kind: "none" };
  };

  const refresh = (ctx: ExtensionContext | undefined, daemonState: DaemonState, skipRender = false): void => {
    if (!ctx || skipRender) return;
    for (const legacyKey of LEGACY_WIDGET_KEYS) {
      ctx.ui.setStatus?.(legacyKey, undefined);
      ctx.ui.setWidget?.(legacyKey, undefined);
    }

    const hasWidgetApi = typeof ctx.ui.setWidget === "function";
    ctx.ui.setStatus?.(
      WIDGET_KEY,
      hasWidgetApi
        ? undefined
        : footerStatus(deps.questions.queries.counts(), daemonState, ctx.ui.theme, deps.todos.queries.statusContext()),
    );
    if (!hasWidgetApi) return;
    if (panelTui) {
      panelTui.requestRender();
      return;
    }
    ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => {
      panelTui = tui;
      return {
        render: (width?: number) => {
          const layout = computeLayout(theme as PanelStyle, width);
          cachedLayout = layout;
          return typeof width === "number" && width > 0
            ? layout.lines.map((l) => truncateToWidth(l, width, "…"))
            : layout.lines;
        },
        invalidate: () => {},
        handleMouse: (event: TuiMouseEvent): TuiMouseEventResult | undefined => {
          const layout = cachedLayout ?? computeLayout();
          const intent = mouseIntent(event, layout);
          if (intent.kind === "none") return undefined;
          commands.executeMouseIntent(intent);
          return { handled: true };
        },
      };
    });
  };

  const commands: PanelService["commands"] = {
    setActivePanel(tab) {
      activePanel = tab;
      clearAttentionFor(tab);
    },
    toggleTab(tab) {
      activePanel = activePanel === tab ? null : tab;
      clearAttentionFor(tab);
      refresh(deps.getCtx(), deps.getDaemonState());
    },
    surfaceQuestions() {
      if (activePanel === null) {
        activePanel = "questions";
        questionsScrollOffset = 0;
      }
    },
    resetTuiHandle() {
      panelTui = undefined;
    },
    scrollTodos(direction) {
      const maxScroll = (cachedLayout?.todosLayout ?? computeLayout().todosLayout)?.maxScroll ?? 0;
      if (direction === "up") todosScrollOffset = Math.max(0, todosScrollOffset - 4);
      else if (direction === "down") todosScrollOffset = Math.min(maxScroll, todosScrollOffset + 4);
      else if (direction === "top") todosScrollOffset = 0;
      else todosScrollOffset = maxScroll;
      activePanel = "todos";
      deps.todos.commands.clearAttention();
      refresh(deps.getCtx(), deps.getDaemonState());
    },
    resetTodosScroll() {
      todosScrollOffset = 0;
    },
    scrollPanel,
    refresh,
    remove(ctx) {
      ctx?.ui.setStatus?.(WIDGET_KEY, undefined);
      for (const legacyKey of LEGACY_WIDGET_KEYS) {
        ctx?.ui.setStatus?.(legacyKey, undefined);
        ctx?.ui.setWidget?.(legacyKey, undefined);
      }
      if (!panelTui) return;
      ctx?.ui.setWidget?.(WIDGET_KEY, undefined);
      panelTui = undefined;
      cachedLayout = undefined;
    },
    executeMouseIntent(intent) {
      switch (intent.kind) {
        case "none":
          return;
        case "wheel":
        case "scroll":
          scrollPanel(intent.panel, intent.delta, intent.maxScroll);
          refresh(deps.getCtx(), deps.getDaemonState());
          return;
        case "toggle-tab":
          commands.toggleTab(intent.tab);
          return;
        case "question-option":
          deps.questions.commands.toggleDraftOption(intent.code, intent.optionIndex);
          if (!intent.multiple) {
            void deps.questions.commands.submitOptions(intent.code, [intent.optionIndex]);
          }
          return;
        case "question-submit": {
          const picked = deps.questions.queries.draftSelection(intent.code);
          if (picked.length === 0) {
            deps.notify(`Select at least one option for ${intent.code} first.`, "warning");
            return;
          }
          void deps.questions.commands.submitOptions(intent.code, picked);
          return;
        }
        case "todos-steps":
          todosScrollOffset = 0;
          deps.todos.commands.toggleCollapseSteps();
          return;
        case "todos-done":
          todosScrollOffset = 0;
          deps.todos.commands.toggleHideFinished();
          return;
        case "steering-toggle":
          deps.steering.commands.toggleRule(intent.indexOneBased);
          deps.steering.commands.clearAttention();
          refresh(deps.getCtx(), deps.getDaemonState());
          return;
        case "focus":
          void deps.focusWorkspace(intent.code);
          return;
      }
    },
  };

  return {
    queries: {
      activePanel: () => activePanel,
      layout: computeLayout,
      mouseIntent,
    },
    commands,
  };
}
