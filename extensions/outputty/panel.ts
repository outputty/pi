/**
 * Unified 3-tab widget renderer and click-hit calculator for Questions, Todos, and Steering.
 */
import type { BoardQuestion, V2TodoItem } from "./bridge.ts";
import {
  activeRuleTexts,
  estimateSteeringTokens,
  normalizeRules,
  wrapSteeringText,
  type SteeringRule,
} from "./steering.ts";

const ADDRESSED = /^@(q\d+[a-z]*)(?:\s+([\s\S]*))?$/i;
const STEP_KINDS = new Set(["step", "review", "fix"]);

/** Which panel inside the unified Outputty widget is currently expanded. */
export type OutputtyPanelTab = "questions" | "todos" | "steering";

/** Theme callbacks used to style unified widget lines. */
export interface PanelStyle {
  fg(color: "accent" | "muted" | "dim" | "warning" | "success", text: string): string;
  bold(text: string): string;
}

/** Open and blocking question counts for the current workspace board. */
export interface BoardCounts {
  open: number;
  blocking: number;
}

/** Optional v2 session, active task, and hierarchical todo state. */
export interface V2StatusContext {
  sessionStatus?: "live" | "disconnected" | "readonly";
  activeTaskId?: string;
  activeTaskTitle?: string;
  openTodos?: number;
}

/** Connection state of the local piqado daemon. */
export type DaemonState = "connected" | "connecting" | { missing: string } | { error: string };

/** A line the user addressed to a question: `@Q1a B notes`, `@Q1a = words`, `@Q1a question`, or `@Q1a`. */
export interface AddressedLine {
  code: string;
  rest: string;
}

/** Reads a line that starts with a question's code, in any case: `@Q1A` names `Q1a`. */
export function readAddressed(text: string): AddressedLine | undefined {
  const match = ADDRESSED.exec(text.trim());
  if (!match) return undefined;
  const [, raw, rest = ""] = match;
  return { code: "Q" + raw.slice(1).toLowerCase(), rest: rest.trim() };
}

/**
 * Reads an answer that picks an option: its letter first, then any notes, e.g. `B keep the old CSV too`.
 *
 * @example
 * readOptionAnswer(3, "B keep the old CSV"); // { option: 1, notes: "keep the old CSV" }
 */
export function readOptionAnswer(optionCount: number, rest: string): { option: number; notes: string } | undefined {
  if (!optionCount) return undefined;
  const match = /^([a-z])(?:\s+([\s\S]*))?$/i.exec(rest.trim());
  if (!match) return undefined;
  const option = match[1].toUpperCase().charCodeAt(0) - 65;
  if (option < 0 || option >= optionCount) return undefined;
  return { option, notes: (match[2] ?? "").trim() };
}

function sanitizeInline(text: string): string {
  return text.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
}

function isMachineTodoId(id: string): boolean {
  return /^todo-[0-9a-f]{12,}$/i.test(id) || /^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(id);
}

function formatPrBadge(prUrl: string): string {
  const pullMatch = /\/pull\/(\d+)/.exec(prUrl);
  if (pullMatch) return `PR #${pullMatch[1]}`;
  return sanitizeInline(prUrl);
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

/** Input state used to compute the 3-tab unified Outputty header bar. */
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

/** Plain-text labels and `[start, end)` hit-test column ranges for the 3 header tabs. */
export interface OutputtyHeaderBadges {
  questionsText: string;
  todosText: string;
  steeringText: string;
  questionsRange: [number, number];
  todosRange: [number, number];
  steeringRange: [number, number];
}

function tabPrefix(active: boolean, attention: boolean): string {
  if (attention) return "● ";
  if (active) return "▾ ";
  return "○ ";
}

function styleTab(
  text: string,
  options: { active: boolean; attention: boolean; mutedWhenIdle: boolean },
  style: PanelStyle,
): string {
  if (options.attention) {
    return options.active ? style.bold(style.fg("warning", text)) : style.fg("warning", text);
  }
  if (options.active) {
    return style.bold(style.fg("accent", text));
  }
  return style.fg(options.mutedWhenIdle ? "dim" : "muted", text);
}

/**
 * Computes exact `[start, end)` column ranges for the Questions, Todos, and Steering tabs.
 *
 * @example
 * outputtyTabBadges({ activePanel: null, counts: { open: 2, blocking: 1 }, todos: [], rules: [] });
 */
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

  const sepLen = 3; // " · "
  const qStart = 0;
  const qEnd = questionsText.length;
  const tStart = qEnd + sepLen;
  const tEnd = tStart + todosText.length;
  const sStart = tEnd + sepLen;
  const sEnd = sStart + steeringText.length;

  return {
    questionsText,
    todosText,
    steeringText,
    questionsRange: [qStart, qEnd],
    todosRange: [tStart, tEnd],
    steeringRange: [sStart, sEnd],
  };
}

/**
 * Renders the single unified header line containing clickable Questions, Todos, and Steering tabs.
 *
 * @example
 * renderOutputtyHeader(state, style);
 */
export function renderOutputtyHeader(state: OutputtyHeaderState, style: PanelStyle): string {
  const badges = outputtyTabBadges(state);
  const normalizedRules = normalizeRules(state.rules);

  const qStyled = styleTab(
    badges.questionsText,
    {
      active: state.activePanel === "questions",
      attention: Boolean(state.questionsAttention),
      mutedWhenIdle: state.counts.open === 0,
    },
    style,
  );
  const tStyled = styleTab(
    badges.todosText,
    {
      active: state.activePanel === "todos",
      attention: Boolean(state.todosAttention),
      mutedWhenIdle: state.todos.length === 0,
    },
    style,
  );
  const sStyled = styleTab(
    badges.steeringText,
    {
      active: state.activePanel === "steering",
      attention: Boolean(state.steeringAttention),
      mutedWhenIdle: normalizedRules.length === 0,
    },
    style,
  );

  const sep = style.fg("dim", " · ");
  const extras: string[] = [];
  if (state.v2?.sessionStatus === "readonly") {
    extras.push(style.fg("warning", "READ-ONLY"));
  }
  if (state.daemon && typeof state.daemon === "object") {
    extras.push(style.fg("warning", "missing" in state.daemon ? "piqado: not found" : "piqado: offline"));
  }
  const suffix = extras.length > 0 ? sep + extras.join(sep) : "";
  return `${qStyled}${sep}${tStyled}${sep}${sStyled}${suffix}`;
}

/**
 * Returns a minimal footer status badge only when `piqado` is missing/offline or read-only without a widget.
 * Returns `undefined` during normal connected sessions to avoid duplicating the header bar in the footer.
 *
 * @example
 * footerStatus({ open: 3, blocking: 0 }, "connected", style); // undefined
 */
export function footerStatus(
  _counts: BoardCounts,
  daemon: DaemonState,
  style: PanelStyle,
  v2?: V2StatusContext,
): string | undefined {
  if (typeof daemon === "object") {
    return style.fg("warning", "missing" in daemon ? "piqado: not found" : "piqado: offline");
  }
  if (v2?.sessionStatus === "readonly") {
    return style.fg("warning", "READ-ONLY");
  }
  return undefined;
}

/** Computed lines and hit-test metadata for the Questions panel body. */
export interface QuestionsPanelLayout {
  lines: string[];
  /** Question code per body line index (0-based within `lines`), or `null` for non-question lines. */
  lineQuestionCodes: (string | null)[];
  aboveRow: number | null;
  belowRow: number | null;
  maxScroll: number;
}

/**
 * Renders the open questions panel body so newly asked questions surface immediately in Pi's TUI.
 *
 * @example
 * layoutQuestionsPanel(questions, { open: 1, blocking: 1 }, style);
 */
export function layoutQuestionsPanel(
  questions: readonly BoardQuestion[],
  counts: BoardCounts,
  style: PanelStyle,
  options: { scrollOffset?: number; maxRows?: number } = {},
): QuestionsPanelLayout {
  const openQuestions = questions.filter((question) => question.status === "open");
  const maxRows = options.maxRows ?? 10;

  if (openQuestions.length === 0) {
    const emptyLine =
      counts.open > 0
        ? style.fg("warning", `  ${counts.open} open question(s) in piqado · @Q1 B notes or @Q1 = answer`)
        : style.fg("dim", "  No open questions.");
    return {
      lines: [emptyLine],
      lineQuestionCodes: [null],
      aboveRow: null,
      belowRow: null,
      maxScroll: 0,
    };
  }

  const entries: Array<{ line: string; code: string | null }> = [];
  for (const question of openQuestions) {
    const bullet = question.blocking ? style.fg("warning", "●") : style.fg("warning", "○");
    const code = style.bold(style.fg("warning", question.code));
    const section = question.section?.trim() ? ` ${style.fg("dim", `[${sanitizeInline(question.section)}]`)}` : "";
    const blockingTag = question.blocking ? ` ${style.fg("warning", "[blocking]")}` : "";
    const prompt = sanitizeInline(question.question);
    entries.push({
      line: `  ${bullet} ${code}${section}${blockingTag} ${prompt}`,
      code: question.code,
    });
    if (Array.isArray(question.options) && question.options.length > 0) {
      const opts = question.options
        .map((option, idx) => `${String.fromCharCode(65 + idx)}. ${sanitizeInline(option.label)}`)
        .join("  ");
      entries.push({
        line: `    ${style.fg("muted", opts)}`,
        code: question.code,
      });
    }
  }

  const maxScroll = Math.max(0, entries.length - maxRows);
  const offset = Math.max(0, Math.min(options.scrollOffset ?? 0, maxScroll));
  const lines: string[] = [];
  const lineQuestionCodes: (string | null)[] = [];

  let aboveRow: number | null = null;
  if (offset > 0) {
    aboveRow = lines.length;
    lines.push(style.fg("dim", `  ▲ ${offset} above`));
    lineQuestionCodes.push(null);
  }

  for (const entry of entries.slice(offset, offset + maxRows)) {
    lines.push(entry.line);
    lineQuestionCodes.push(entry.code);
  }

  let belowRow: number | null = null;
  if (offset + maxRows < entries.length) {
    belowRow = lines.length;
    lines.push(style.fg("dim", `  ▼ ${entries.length - offset - maxRows} more`));
    lineQuestionCodes.push(null);
  }

  lines.push(style.fg("dim", "  @Q1 B notes · @Q1 = answer · @Q1 … asks agent · click row to open piqado"));
  lineQuestionCodes.push(null);

  return {
    lines,
    lineQuestionCodes,
    aboveRow,
    belowRow,
    maxScroll,
  };
}

/**
 * Computes `[start, end)` column ranges for `[▾ steps]` and `[▾ done]` in the Todos panel toolbar.
 *
 * @example
 * todoFilterBadges(todos, { collapseSteps: false, hideFinished: false });
 */
export function todoFilterBadges(
  todos: readonly V2TodoItem[],
  options: { collapseSteps?: boolean; hideFinished?: boolean } = {},
): {
  stepsText: string;
  doneText: string;
  stepsRange: [number, number];
  doneRange: [number, number];
} {
  const collapseSteps = options.collapseSteps ?? false;
  const hideFinished = options.hideFinished ?? false;
  const isFinished = (item: V2TodoItem) => item.status === "completed" || item.status === "cancelled";

  let hiddenSteps = 0;
  if (collapseSteps) {
    for (const item of todos) {
      if (hideFinished && isFinished(item)) continue;
      if (STEP_KINDS.has(item.kind)) hiddenSteps++;
    }
  }
  const hiddenDone = hideFinished ? todos.filter(isFinished).length : 0;

  const indent = 2; // "  "
  const stepsText = collapseSteps ? `[▸ ${hiddenSteps} steps]` : "[▾ steps]";
  const doneText = hideFinished ? `[▸ ${hiddenDone} done]` : "[▾ done]";
  const stepsStart = indent;
  const stepsEnd = stepsStart + stepsText.length;
  const doneStart = stepsEnd + 1;
  const doneEnd = doneStart + doneText.length;

  return {
    stepsText,
    doneText,
    stepsRange: [stepsStart, stepsEnd],
    doneRange: [doneStart, doneEnd],
  };
}

/** Computed lines and hit-test metadata for the Todos panel body. */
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

/**
 * Renders the collapsible hierarchical todo tree lines (without duplicating the top widget tab bar).
 *
 * @example
 * layoutTodosPanel(todos, style, { collapseSteps: false, hideFinished: false });
 */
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
  for (const item of todos) {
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
    if (!visited.has(item.id)) {
      if (!(hideFinished && isFinished(item))) ordered.push({ depth: 0, item });
    }
  }

  const visible = collapseSteps ? ordered.filter(({ item }) => !STEP_KINDS.has(item.kind)) : ordered;

  const taskSuffix = options.activeTaskTitle?.trim()
    ? style.fg("dim", ` · ${sanitizeInline(options.activeTaskTitle)}`)
    : "";
  const toolbarLine = `  ${style.fg("dim", badges.stepsText)} ${style.fg("dim", badges.doneText)}${taskSuffix}`;

  const lines: string[] = [toolbarLine];
  const maxScroll = Math.max(0, visible.length - maxRows);
  const offset = Math.max(0, Math.min(options.scrollOffset ?? 0, maxScroll));

  let aboveRow: number | null = null;
  if (offset > 0) {
    aboveRow = lines.length;
    lines.push(style.fg("dim", `  ▲ ${offset} above`));
  }

  const hasNextAtSameDepth = visible.map((entry, idx) => {
    for (let nextIdx = idx + 1; nextIdx < visible.length; nextIdx++) {
      if (visible[nextIdx].depth < entry.depth) return false;
      if (visible[nextIdx].depth === entry.depth) return true;
    }
    return false;
  });

  const ancestorHasNextByIndex: boolean[][] = [];
  const activeDepthContinuation: boolean[] = [];
  for (let idx = 0; idx < visible.length; idx++) {
    const { depth } = visible[idx];
    ancestorHasNextByIndex.push(activeDepthContinuation.slice(1, depth));
    if (depth >= 1) {
      activeDepthContinuation[depth] = hasNextAtSameDepth[idx];
    }
  }

  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  const visibleSliceEnd = Math.min(visible.length, offset + maxRows);

  for (let idx = offset; idx < visibleSliceEnd; idx++) {
    const { depth, item } = visible[idx];
    const children = byParent.get(item.id) ?? [];
    const doneChildren = children.filter((child) => child.status === "completed").length;
    const stepChildren = children.filter(
      (child) => STEP_KINDS.has(child.kind) && (!hideFinished || !isFinished(child)),
    );
    const doneStepChildren = stepChildren.filter((child) => child.status === "completed").length;
    const visibleNonStepChildren = children.filter(
      (child) => (!hideFinished || !isFinished(child)) && !STEP_KINDS.has(child.kind),
    );

    const connector =
      depth === 0
        ? "  "
        : style.fg(
            "dim",
            "  " +
              ancestorHasNextByIndex[idx].map((hasNext) => (hasNext ? "│  " : "   ")).join("") +
              (hasNextAtSameDepth[idx] ? "├─ " : "└─ "),
          );

    const isBlocked =
      item.status === "blocked" ||
      (item.status === "pending" &&
        (Boolean(item.blocked_reason?.trim()) ||
          (item.blocked_by ?? []).some((blockerId) => {
            const dep = byId.get(blockerId);
            return dep && dep.status !== "completed" && dep.status !== "cancelled";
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
      item.status === "completed" || item.status === "cancelled" || isBlocked
        ? style.fg("dim", cleanSubject)
        : item.status === "in_progress"
          ? style.fg("success", style.bold(cleanSubject))
          : style.fg("warning", cleanSubject);

    const kind = style.fg("dim", `[${item.kind}]`);
    const progress =
      collapseSteps && stepChildren.length > 0 && visibleNonStepChildren.length === 0
        ? ` ${style.fg("dim", `(${doneStepChildren}/${stepChildren.length} steps ▸)`)}`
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

    lines.push(`${connector}${icon} ${subject} ${kind}${progress}${prBadge}${active}${blocker}${steered}`);
  }

  let belowRow: number | null = null;
  if (offset + maxRows < visible.length) {
    belowRow = lines.length;
    lines.push(style.fg("dim", `  ▼ ${visible.length - offset - maxRows} more (scroll or see piqado TUI)`));
  }

  return {
    lines,
    toolbarRow: 0,
    stepsRange: badges.stepsRange,
    doneRange: badges.doneRange,
    aboveRow,
    belowRow,
    maxScroll,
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

/** Computed lines and hit-test metadata for the Steering panel body. */
export interface SteeringPanelLayout {
  lines: string[];
  lineRuleIndices: (number | null)[];
  aboveRow: number | null;
  belowRow: number | null;
  maxScroll: number;
}

/**
 * Renders the Steering panel body with clickable `[x]` / `[ ]` toggle checkboxes.
 *
 * @example
 * layoutSteeringPanel(rules, style, { width: 80 });
 */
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
    const plainPrefix = `  ${numPrefix}${box} `;
    const wrapWidth = Math.max(20, width - plainPrefix.length);
    const wrapped = wrapSteeringText(rule.text, wrapWidth);
    const contIndent = " ".repeat(plainPrefix.length);
    for (let lineIdx = 0; lineIdx < wrapped.length; lineIdx++) {
      if (rule.enabled) {
        const rendered =
          lineIdx === 0
            ? `  ${style.fg("accent", numPrefix)}${box} ${wrapped[lineIdx]}`
            : `${contIndent}${wrapped[lineIdx]}`;
        bodyEntries.push({ line: rendered, ruleIndex: idx });
      } else {
        const rendered =
          lineIdx === 0
            ? style.fg("dim", `  ${numPrefix}${box} ${wrapped[lineIdx]}`)
            : style.fg("dim", `${contIndent}${wrapped[lineIdx]}`);
        bodyEntries.push({ line: rendered, ruleIndex: idx });
      }
    }
  }

  const maxScroll = Math.max(0, bodyEntries.length - maxRows);
  const offset = Math.max(0, Math.min(options.scrollOffset ?? 0, maxScroll));
  const lines: string[] = [];
  const lineRuleIndices: (number | null)[] = [];

  let aboveRow: number | null = null;
  if (offset > 0) {
    aboveRow = lines.length;
    lines.push(style.fg("dim", `  ▲ ${offset} above`));
    lineRuleIndices.push(null);
  }

  for (const entry of bodyEntries.slice(offset, offset + maxRows)) {
    lines.push(entry.line);
    lineRuleIndices.push(entry.ruleIndex);
  }

  let belowRow: number | null = null;
  if (offset + maxRows < bodyEntries.length) {
    belowRow = lines.length;
    lines.push(style.fg("dim", `  ▼ ${bodyEntries.length - offset - maxRows} more`));
    lineRuleIndices.push(null);
  }

  return {
    lines,
    lineRuleIndices,
    aboveRow,
    belowRow,
    maxScroll,
  };
}

/** Complete rendered unified Outputty widget plus per-tab and per-body hit-testing metadata. */
export interface OutputtyWidgetLayout {
  lines: string[];
  headerBadges: OutputtyHeaderBadges;
  questionsLayout?: QuestionsPanelLayout;
  todosLayout?: TodosPanelLayout;
  steeringLayout?: SteeringPanelLayout;
}

/**
 * Renders the unified 3-tab Outputty widget (header line + at most one expanded panel body).
 *
 * @example
 * renderOutputtyWidget({ activePanel: "questions", counts, questions, todos, rules, style });
 */
export function renderOutputtyWidget(
  input: OutputtyHeaderState & {
    questions: readonly BoardQuestion[];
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
  const header = renderOutputtyHeader(input, style);
  const lines = [header];

  if (input.activePanel === "questions") {
    const questionsLayout = layoutQuestionsPanel(input.questions, input.counts, style, {
      scrollOffset: input.questionsScrollOffset,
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
