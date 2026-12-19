/** Pure 3-tab widget renderer and click-hit calculator for Questions, Todos, and Steering. */
import { activeRuleTexts, estimateSteeringTokens, normalizeRules, wrapSteeringText } from "./steering.ts";
import { STEP_KINDS } from "./todos.ts";
import type {
  BoardCounts,
  BoardQuestion,
  DaemonState,
  OutputtyPanelTab,
  PanelStyle,
  SteeringRule,
  V2StatusContext,
  V2TodoItem,
} from "./types.ts";

function sanitizeInline(text: string): string {
  return text.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
}

function isMachineTodoId(id: string): boolean {
  return /^todo-[0-9a-f]{12,}$/i.test(id) || /^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(id);
}

function formatPrBadge(prUrl: string): string {
  const pullMatch = /\/pull\/(\d+)/.exec(prUrl);
  return pullMatch ? `PR #${pullMatch[1]}` : sanitizeInline(prUrl);
}

function formatBlockerTag(item: V2TodoItem, byId: ReadonlyMap<string, V2TodoItem>): string | undefined {
  const unresolved: string[] = [];
  for (const blockerId of item.blocked_by ?? []) {
    const dep = byId.get(blockerId);
    if (dep && (dep.status === "completed" || dep.status === "cancelled")) continue;
    if (dep) {
      const label = sanitizeInline(dep.subject);
      unresolved.push(label.length > 28 ? `${label.slice(0, 27)}…` : label);
    } else if (!isMachineTodoId(blockerId)) {
      unresolved.push(`#${blockerId}`);
    }
  }
  if (unresolved.length > 0) return `⛓ ${unresolved.join(", ")}`;
  if (item.blocked_reason?.trim()) return `(blocked: ${sanitizeInline(item.blocked_reason)})`;
  return undefined;
}

function paginateEntries<T>(
  entries: readonly T[],
  options: { scrollOffset?: number; maxRows: number; headerCount?: number; moreSuffix?: string },
  style: PanelStyle,
) {
  const maxScroll = Math.max(0, entries.length - options.maxRows);
  const offset = Math.max(0, Math.min(options.scrollOffset ?? 0, maxScroll));
  const prefixCount = options.headerCount ?? 0;
  let aboveRow: number | null = null;
  let aboveLine: string | undefined;
  if (offset > 0) {
    aboveRow = prefixCount;
    aboveLine = style.fg("dim", `  ▲ ${offset} above`);
  }
  const sliced = entries.slice(offset, offset + options.maxRows);
  let belowRow: number | null = null;
  let belowLine: string | undefined;
  if (offset + options.maxRows < entries.length) {
    belowRow = prefixCount + (aboveLine ? 1 : 0) + sliced.length;
    belowLine = style.fg("dim", `  ▼ ${entries.length - offset - options.maxRows} more${options.moreSuffix ?? ""}`);
  }
  return { sliced, aboveLine, belowLine, aboveRow, belowRow, maxScroll };
}

export interface OutputtyHeaderState {
  activePanel: OutputtyPanelTab | null;
  counts: BoardCounts;
  questionsAttention?: boolean;
  todos: readonly V2TodoItem[];
  todosAttention?: boolean;
  rules: readonly (string | SteeringRule)[];
  steeringAttention?: boolean;
  daemon?: DaemonState;
  v2?: V2StatusContext;
}

export interface OutputtyHeaderBadges {
  questionsText: string;
  todosText: string;
  steeringText: string;
  questionsRange: [number, number];
  todosRange: [number, number];
  steeringRange: [number, number];
}

function tabPrefix(active: boolean, attention: boolean): string {
  return attention ? "● " : active ? "▾ " : "○ ";
}

function styleTab(
  text: string,
  options: { active: boolean; attention: boolean; mutedWhenIdle: boolean },
  style: PanelStyle,
): string {
  if (options.attention) return options.active ? style.bold(style.fg("warning", text)) : style.fg("warning", text);
  if (options.active) return style.bold(style.fg("accent", text));
  return style.fg(options.mutedWhenIdle ? "dim" : "muted", text);
}

/** Computes exact `[start, end)` column ranges for the Questions, Todos, and Steering tabs. */
export function outputtyTabBadges(state: OutputtyHeaderState): OutputtyHeaderBadges {
  const normalizedRules = normalizeRules(state.rules);
  const activeCount = activeRuleTexts(normalizedRules).length;
  const tokens = estimateSteeringTokens(normalizedRules);

  const qCountText =
    state.counts.blocking > 0 ? `${state.counts.open}, ${state.counts.blocking} blocking` : `${state.counts.open}`;
  const questionsText = `${tabPrefix(state.activePanel === "questions", Boolean(state.questionsAttention))}Questions (${qCountText})`;

  const doneTodos = state.todos.filter((todo) => todo.status === "completed").length;
  const todoCountText = state.todos.length > 0 ? `${doneTodos}/${state.todos.length}` : "0";
  const todosText = `${tabPrefix(state.activePanel === "todos", Boolean(state.todosAttention))}Todos (${todoCountText})`;

  const steeringCountText =
    normalizedRules.length === 0
      ? "0"
      : activeCount === normalizedRules.length
        ? `${normalizedRules.length} · ${tokens} tok`
        : `${activeCount}/${normalizedRules.length} · ${tokens} tok`;
  const steeringText = `${tabPrefix(state.activePanel === "steering", Boolean(state.steeringAttention))}Steering (${steeringCountText})`;

  const sepLen = 3;
  const qEnd = questionsText.length;
  const tStart = qEnd + sepLen;
  const tEnd = tStart + todosText.length;
  const sStart = tEnd + sepLen;
  return {
    questionsText,
    todosText,
    steeringText,
    questionsRange: [0, qEnd],
    todosRange: [tStart, tEnd],
    steeringRange: [sStart, sStart + steeringText.length],
  };
}

/** Renders the single unified header line containing clickable Questions, Todos, and Steering tabs. */
export function renderOutputtyHeader(state: OutputtyHeaderState, style: PanelStyle): string {
  const badges = outputtyTabBadges(state);
  const normalizedRules = normalizeRules(state.rules);
  const sep = style.fg("dim", " · ");
  const extras: string[] = [];
  if (state.v2?.sessionStatus === "readonly") extras.push(style.fg("warning", "READ-ONLY"));
  if (state.daemon && typeof state.daemon === "object") {
    extras.push(style.fg("warning", "missing" in state.daemon ? "piqado: not found" : "piqado: offline"));
  }
  return (
    [
      styleTab(
        badges.questionsText,
        {
          active: state.activePanel === "questions",
          attention: Boolean(state.questionsAttention),
          mutedWhenIdle: state.counts.open === 0,
        },
        style,
      ),
      styleTab(
        badges.todosText,
        {
          active: state.activePanel === "todos",
          attention: Boolean(state.todosAttention),
          mutedWhenIdle: state.todos.length === 0,
        },
        style,
      ),
      styleTab(
        badges.steeringText,
        {
          active: state.activePanel === "steering",
          attention: Boolean(state.steeringAttention),
          mutedWhenIdle: normalizedRules.length === 0,
        },
        style,
      ),
    ].join(sep) + (extras.length > 0 ? sep + extras.join(sep) : "")
  );
}

/** Minimal footer badge when `piqado` is missing/offline or read-only without a widget. */
export function footerStatus(
  _counts: BoardCounts,
  daemon: DaemonState,
  style: PanelStyle,
  v2?: V2StatusContext,
): string | undefined {
  if (typeof daemon === "object")
    return style.fg("warning", "missing" in daemon ? "piqado: not found" : "piqado: offline");
  if (v2?.sessionStatus === "readonly") return style.fg("warning", "READ-ONLY");
  return undefined;
}

export type QuestionLineAction =
  | { kind: "question"; code: string }
  | { kind: "option"; code: string; optionIndex: number; multiple: boolean }
  | { kind: "submit"; code: string };

export interface QuestionsPanelLayout {
  lines: string[];
  lineQuestionCodes: (string | null)[];
  lineActions: (QuestionLineAction | null)[];
  aboveRow: number | null;
  belowRow: number | null;
  maxScroll: number;
}

/** Renders the open questions panel body so each option sits on its own clickable checkbox line. */
export function layoutQuestionsPanel(
  questions: readonly BoardQuestion[],
  counts: BoardCounts,
  style: PanelStyle,
  options: { scrollOffset?: number; maxRows?: number; selectedOptions?: ReadonlyMap<string, ReadonlySet<number>> } = {},
): QuestionsPanelLayout {
  const openQuestions = questions.filter((question) => question.status === "open");
  const maxRows = options.maxRows ?? 18;

  if (openQuestions.length === 0) {
    const emptyLine =
      counts.open > 0
        ? style.fg("warning", `  ${counts.open} open question(s) in piqado · @Q1 B notes or @Q1 = answer`)
        : style.fg("dim", "  No open questions.");
    return {
      lines: [emptyLine],
      lineQuestionCodes: [null],
      lineActions: [null],
      aboveRow: null,
      belowRow: null,
      maxScroll: 0,
    };
  }

  const entries: Array<{ line: string; code: string | null; action: QuestionLineAction | null }> = [];
  for (const question of openQuestions) {
    const isMulti = Boolean(question.multiple);
    const selectedSet = options.selectedOptions?.get(question.code);
    const bullet = question.blocking ? style.fg("warning", "●") : style.fg("warning", "○");
    const code = style.bold(style.fg("warning", question.code));
    const section = question.section?.trim() ? ` ${style.fg("dim", `[${sanitizeInline(question.section)}]`)}` : "";
    const multiTag = isMulti ? ` ${style.fg("dim", "[multi]")}` : "";
    const blockingTag = question.blocking ? ` ${style.fg("warning", "[blocking]")}` : "";
    entries.push({
      line: `  ${bullet} ${code}${section}${multiTag}${blockingTag} ${sanitizeInline(question.question)}`,
      code: question.code,
      action: { kind: "question", code: question.code },
    });
    if (Array.isArray(question.options) && question.options.length > 0) {
      for (let idx = 0; idx < question.options.length; idx++) {
        const option = question.options[idx];
        const letter = String.fromCharCode(65 + idx);
        const checked = Boolean(selectedSet?.has(idx));
        const box = checked ? "[x]" : "[ ]";
        const label = sanitizeInline(option.label);
        entries.push({
          line: checked
            ? `    ${style.bold(style.fg("accent", `${box} ${letter}.`))} ${style.fg("accent", label)}`
            : `    ${style.fg("muted", `${box} ${letter}. ${label}`)}`,
          code: question.code,
          action: { kind: "option", code: question.code, optionIndex: idx, multiple: isMulti },
        });
      }
      if (isMulti) {
        const pickedCount = selectedSet?.size ?? 0;
        const submitLabel =
          pickedCount > 0 ? `[Submit ${question.code} (${pickedCount} selected)]` : `[Submit ${question.code}]`;
        entries.push({
          line: `      ${pickedCount > 0 ? style.bold(style.fg("accent", submitLabel)) : style.fg("dim", submitLabel)}`,
          code: question.code,
          action: { kind: "submit", code: question.code },
        });
      }
    }
  }

  const page = paginateEntries(entries, { scrollOffset: options.scrollOffset, maxRows }, style);
  const lines: string[] = [];
  const lineQuestionCodes: (string | null)[] = [];
  const lineActions: (QuestionLineAction | null)[] = [];
  const pushRow = (line: string, code: string | null, action: QuestionLineAction | null) => {
    lines.push(line);
    lineQuestionCodes.push(code);
    lineActions.push(action);
  };

  if (page.aboveLine) pushRow(page.aboveLine, null, null);
  for (const entry of page.sliced) pushRow(entry.line, entry.code, entry.action);
  if (page.belowLine) pushRow(page.belowLine, null, null);
  pushRow(style.fg("dim", "  click [ ] option to answer · @Q1 = custom answer · @Q1 … asks agent"), null, null);

  return {
    lines,
    lineQuestionCodes,
    lineActions,
    aboveRow: page.aboveRow,
    belowRow: page.belowRow,
    maxScroll: page.maxScroll,
  };
}

/** Computes `[start, end)` column ranges for `[▾ steps]` and `[▾ done]` in the Todos panel toolbar. */
export function todoFilterBadges(
  todos: readonly V2TodoItem[],
  options: { collapseSteps?: boolean; hideFinished?: boolean } = {},
): { stepsText: string; doneText: string; stepsRange: [number, number]; doneRange: [number, number] } {
  const collapseSteps = options.collapseSteps ?? false;
  const hideFinished = options.hideFinished ?? false;
  const isFinished = (item: V2TodoItem) => item.status === "completed" || item.status === "cancelled";

  const hiddenSteps = collapseSteps
    ? todos.filter((item) => (!hideFinished || !isFinished(item)) && STEP_KINDS.has(item.kind)).length
    : 0;
  const hiddenDone = hideFinished ? todos.filter(isFinished).length : 0;

  const stepsText = collapseSteps ? `[▸ ${hiddenSteps} steps]` : "[▾ steps]";
  const doneText = hideFinished ? `[▸ ${hiddenDone} done]` : "[▾ done]";
  const stepsStart = 2;
  const stepsEnd = stepsStart + stepsText.length;
  const doneStart = stepsEnd + 1;
  return {
    stepsText,
    doneText,
    stepsRange: [stepsStart, stepsEnd],
    doneRange: [doneStart, doneStart + doneText.length],
  };
}

export interface TodosPanelLayout {
  lines: string[];
  toolbarRow: number | null;
  stepsRange: [number, number];
  doneRange: [number, number];
  aboveRow: number | null;
  belowRow: number | null;
  maxScroll: number;
  visibleCount: number;
}

/** Renders the collapsible hierarchical todo tree lines. */
export function layoutTodosPanel(
  todos: readonly V2TodoItem[],
  style: PanelStyle,
  options: {
    collapseSteps?: boolean;
    hideFinished?: boolean;
    scrollOffset?: number;
    maxRows?: number;
    activeTaskTitle?: string;
  } = {},
): TodosPanelLayout {
  const collapseSteps = options.collapseSteps ?? false;
  const hideFinished = options.hideFinished ?? false;
  const maxRows = options.maxRows ?? 12;
  const badges = todoFilterBadges(todos, { collapseSteps, hideFinished });

  if (todos.length === 0) {
    return {
      lines: [style.fg("dim", "  No todos yet.")],
      toolbarRow: null,
      stepsRange: badges.stepsRange,
      doneRange: badges.doneRange,
      aboveRow: null,
      belowRow: null,
      maxScroll: 0,
      visibleCount: 0,
    };
  }

  const isFinished = (item: V2TodoItem) => item.status === "completed" || item.status === "cancelled";
  const ids = new Set(todos.map((todo) => todo.id));
  const byParent = new Map<string | null, V2TodoItem[]>();
  const byId = new Map<string, V2TodoItem>();
  for (const item of todos) {
    byId.set(item.id, item);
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
    if (!visited.has(item.id) && !(hideFinished && isFinished(item))) ordered.push({ depth: 0, item });
  }

  const visible = collapseSteps ? ordered.filter(({ item }) => !STEP_KINDS.has(item.kind)) : ordered;
  const activeDepthContinuation: boolean[] = [];
  const rows = visible.map((entry, idx) => {
    let hasNext = false;
    for (let next = idx + 1; next < visible.length; next++) {
      if (visible[next].depth < entry.depth) break;
      if (visible[next].depth === entry.depth) {
        hasNext = true;
        break;
      }
    }
    const ancestorContinuations = activeDepthContinuation.slice(1, entry.depth);
    if (entry.depth >= 1) activeDepthContinuation[entry.depth] = hasNext;

    const { depth, item } = entry;
    const children = byParent.get(item.id) ?? [];
    const doneChildren = children.filter((c) => c.status === "completed").length;
    const stepChildren = children.filter((c) => STEP_KINDS.has(c.kind) && (!hideFinished || !isFinished(c)));
    const nonStepVisible = children.filter((c) => (!hideFinished || !isFinished(c)) && !STEP_KINDS.has(c.kind));

    const connector =
      depth === 0
        ? "  "
        : style.fg(
            "dim",
            "  " + ancestorContinuations.map((c) => (c ? "│  " : "   ")).join("") + (hasNext ? "├─ " : "└─ "),
          );

    const isBlocked =
      item.status === "blocked" ||
      (item.status === "pending" &&
        (Boolean(item.blocked_reason?.trim()) ||
          (item.blocked_by ?? []).some((id) => {
            const dep = byId.get(id);
            return dep && !isFinished(dep);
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

    const cleanSubject = sanitizeInline(item.subject);
    const subject =
      isFinished(item) || isBlocked
        ? style.fg("dim", cleanSubject)
        : item.status === "in_progress"
          ? style.fg("success", style.bold(cleanSubject))
          : style.fg("warning", cleanSubject);

    const progress =
      collapseSteps && stepChildren.length > 0 && nonStepVisible.length === 0
        ? ` ${style.fg("dim", `(${stepChildren.filter((c) => c.status === "completed").length}/${stepChildren.length} steps ▸)`)}`
        : children.length > 0
          ? ` ${style.fg("muted", `(${doneChildren}/${children.length})`)}`
          : "";
    const prBadge = item.pr_url?.trim() ? ` ${style.fg("accent", formatPrBadge(item.pr_url))}` : "";
    const active =
      item.status === "in_progress" && item.active_form?.trim()
        ? ` ${style.fg("success", `(${sanitizeInline(item.active_form)})`)}`
        : "";
    const blockerText = isBlocked ? formatBlockerTag(item, byId) : undefined;
    const blocker = blockerText ? ` ${style.fg("dim", blockerText)}` : "";
    const steered = item.steered_by_user ? ` ${style.fg("warning", "✎")}` : "";

    return `${connector}${icon} ${subject} ${style.fg("dim", `[${item.kind}]`)}${progress}${prBadge}${active}${blocker}${steered}`;
  });

  const taskSuffix = options.activeTaskTitle?.trim()
    ? style.fg("dim", ` · ${sanitizeInline(options.activeTaskTitle)}`)
    : "";
  const lines: string[] = [`  ${style.fg("dim", badges.stepsText)} ${style.fg("dim", badges.doneText)}${taskSuffix}`];
  const page = paginateEntries(
    rows,
    { scrollOffset: options.scrollOffset, maxRows, headerCount: 1, moreSuffix: " (scroll or see piqado TUI)" },
    style,
  );
  if (page.aboveLine) lines.push(page.aboveLine);
  lines.push(...page.sliced);
  if (page.belowLine) lines.push(page.belowLine);

  return {
    lines,
    toolbarRow: 0,
    stepsRange: badges.stepsRange,
    doneRange: badges.doneRange,
    aboveRow: page.aboveRow,
    belowRow: page.belowRow,
    maxScroll: page.maxScroll,
    visibleCount: visible.length,
  };
}

/** Convenience wrapper returning rendered todo panel lines. */
export function renderTodoTreeLines(
  todos: readonly V2TodoItem[],
  style: PanelStyle,
  options: {
    collapseSteps?: boolean;
    hideFinished?: boolean;
    scrollOffset?: number;
    maxRows?: number;
    activeTaskTitle?: string;
  } = {},
): string[] {
  return layoutTodosPanel(todos, style, options).lines;
}

export interface SteeringPanelLayout {
  lines: string[];
  lineRuleIndices: (number | null)[];
  aboveRow: number | null;
  belowRow: number | null;
  maxScroll: number;
}

/** Renders the Steering panel body with clickable `[x]` / `[ ]` toggle checkboxes. */
export function layoutSteeringPanel(
  rules: readonly (string | SteeringRule)[],
  style: PanelStyle,
  options: { scrollOffset?: number; maxRows?: number; width?: number } = {},
): SteeringPanelLayout {
  const normalized = normalizeRules(rules);
  if (normalized.length === 0) {
    return {
      lines: [style.fg("dim", "  No steering rules yet. Use /steer <rule> to add one.")],
      lineRuleIndices: [null],
      aboveRow: null,
      belowRow: null,
      maxScroll: 0,
    };
  }

  const maxRows = options.maxRows ?? 8;
  const width = options.width ?? 100;
  const bodyEntries: Array<{ line: string; ruleIndex: number }> = [];

  for (let idx = 0; idx < normalized.length; idx++) {
    const rule = normalized[idx];
    const numPrefix = `${idx + 1}. `;
    const box = rule.enabled ? "[x]" : "[ ]";
    const sourceBadge = rule.source === "orchestrator" ? " (orch)" : rule.source === "parent" ? " (parent)" : "";
    const plainPrefix = `  ${numPrefix}${box} `;
    const wrapped = wrapSteeringText(`${rule.text}${sourceBadge}`, Math.max(20, width - plainPrefix.length));
    const contIndent = " ".repeat(plainPrefix.length);
    for (let lineIdx = 0; lineIdx < wrapped.length; lineIdx++) {
      const rendered = rule.enabled
        ? lineIdx === 0
          ? `  ${style.fg("accent", numPrefix)}${box} ${wrapped[lineIdx]}`
          : `${contIndent}${wrapped[lineIdx]}`
        : style.fg(
            "dim",
            lineIdx === 0 ? `  ${numPrefix}${box} ${wrapped[lineIdx]}` : `${contIndent}${wrapped[lineIdx]}`,
          );
      bodyEntries.push({ line: rendered, ruleIndex: idx });
    }
  }

  const page = paginateEntries(bodyEntries, { scrollOffset: options.scrollOffset, maxRows }, style);
  const lines: string[] = [];
  const lineRuleIndices: (number | null)[] = [];
  if (page.aboveLine) {
    lines.push(page.aboveLine);
    lineRuleIndices.push(null);
  }
  for (const entry of page.sliced) {
    lines.push(entry.line);
    lineRuleIndices.push(entry.ruleIndex);
  }
  if (page.belowLine) {
    lines.push(page.belowLine);
    lineRuleIndices.push(null);
  }
  return { lines, lineRuleIndices, aboveRow: page.aboveRow, belowRow: page.belowRow, maxScroll: page.maxScroll };
}

export interface OutputtyWidgetLayout {
  lines: string[];
  headerBadges: OutputtyHeaderBadges;
  questionsLayout?: QuestionsPanelLayout;
  todosLayout?: TodosPanelLayout;
  steeringLayout?: SteeringPanelLayout;
}

/** Renders the unified 3-tab Outputty widget (header line + at most one expanded panel body). */
export function renderOutputtyWidget(
  input: OutputtyHeaderState & {
    questions: readonly BoardQuestion[];
    selectedOptions?: ReadonlyMap<string, ReadonlySet<number>>;
    questionsScrollOffset?: number;
    collapseSteps?: boolean;
    hideFinished?: boolean;
    todosScrollOffset?: number;
    steeringScrollOffset?: number;
    width?: number;
  },
  style: PanelStyle,
): OutputtyWidgetLayout {
  const headerBadges = outputtyTabBadges(input);
  const lines = [renderOutputtyHeader(input, style)];

  if (input.activePanel === "questions") {
    const questionsLayout = layoutQuestionsPanel(input.questions, input.counts, style, {
      scrollOffset: input.questionsScrollOffset,
      selectedOptions: input.selectedOptions,
    });
    lines.push(...questionsLayout.lines);
    return { lines, headerBadges, questionsLayout };
  }
  if (input.activePanel === "todos") {
    const todosLayout = layoutTodosPanel(input.todos, style, {
      collapseSteps: input.collapseSteps,
      hideFinished: input.hideFinished,
      scrollOffset: input.todosScrollOffset,
      activeTaskTitle: input.v2?.activeTaskTitle,
    });
    lines.push(...todosLayout.lines);
    return { lines, headerBadges, todosLayout };
  }
  if (input.activePanel === "steering") {
    const steeringLayout = layoutSteeringPanel(input.rules, style, {
      scrollOffset: input.steeringScrollOffset,
      width: input.width,
    });
    lines.push(...steeringLayout.lines);
    return { lines, headerBadges, steeringLayout };
  }
  return { lines, headerBadges };
}
