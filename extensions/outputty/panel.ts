import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { BoardCounts, BoardQuestion, SteeringRule, TodoItem, TodoSummary } from "../lib/deps.ts";
import { formatSteeringPromptBlock } from "./steering.ts";

export type PanelTab = "questions" | "todos" | "steering";
export type PanelStyle = {
  fg(color: "accent" | "warning" | "success" | "dim" | "muted", text: string): string;
  bold(text: string): string;
};
export type QAction =
  | { kind: "question"; code: string }
  | { kind: "option"; code: string; optionIndex: number; multiple: boolean }
  | { kind: "submit"; code: string };
export type PanelIntent =
  | { kind: "none" }
  | { kind: "toggle-tab"; tab: PanelTab }
  | { kind: "scroll"; panel: PanelTab; delta: number; maxScroll: number }
  | { kind: "question-option"; code: string; optionIndex: number; multiple: boolean }
  | { kind: "question-submit"; code: string }
  | { kind: "focus"; code?: string }
  | { kind: "todos-steps" }
  | { kind: "todos-done" }
  | { kind: "steering-toggle"; index: number };
export interface PanelStateInput {
  activePanel: PanelTab | null;
  counts: BoardCounts;
  questions: readonly BoardQuestion[];
  selectedOptions: ReadonlyMap<string, ReadonlySet<number>>;
  questionsAttention: boolean;
  questionsScroll: number;
  todos: readonly TodoItem[];
  todoSummary: TodoSummary;
  todosAttention: boolean;
  collapseSteps: boolean;
  hideFinished: boolean;
  todosScroll: number;
  rules: readonly SteeringRule[];
  steeringAttention: boolean;
  steeringScroll: number;
  width?: number;
  daemon: "connecting" | "connected" | { missing: string } | { error: string };
}
export interface WidgetLayout {
  lines: string[];
  tabs: Record<PanelTab, [number, number]>;
  aboveRow: number | null;
  belowRow: number | null;
  maxScroll: number;
  toolbarRow?: number | null;
  stepsRange?: [number, number];
  doneRange?: [number, number];
  qActions?: (QAction | null)[];
  qCodes?: (string | null)[];
  sRows?: (number | null)[];
}

// Keep milestone items (ruling, replan) visible even when atomic steps are collapsed.
const STEP_KINDS = new Set(["step", "fix", "review"]);
const clean = (s: string | undefined) =>
  String(s ?? "")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .trim();
const isDone = (t: TodoItem) => t.status === "completed" || t.status === "cancelled";
const estTok = (rs: readonly SteeringRule[]) => {
  const block = formatSteeringPromptBlock(rs);
  return block ? Math.max(1, Math.ceil(block.length / 4)) : 0;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function wrapText(text: string, maxCols: number): string[] {
  const w = Math.max(24, maxCols);
  if (text.length <= w) return [text];
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (!line) line = word;
    else if (line.length + 1 + word.length <= w) line += ` ${word}`;
    else (out.push(line), (line = word));
  }
  if (line) out.push(line);
  return out;
}
function paginate<T>(items: readonly T[], offset: number, maxRows: number, prefixRows: number, st: PanelStyle) {
  const maxScroll = Math.max(0, items.length - maxRows);
  const off = Math.max(0, Math.min(offset, maxScroll));
  const aboveLine = off > 0 ? st.fg("dim", `  ▲ ${off} above`) : undefined;
  const sliced = items.slice(off, off + maxRows);
  const rem = items.length - off - maxRows;
  const belowLine = rem > 0 ? st.fg("dim", `  ▼ ${rem} more`) : undefined;
  const aboveRow = aboveLine ? prefixRows : null;
  const belowRow = belowLine ? prefixRows + (aboveLine ? 1 : 0) + sliced.length : null;
  return { sliced, aboveLine, belowLine, aboveRow, belowRow, maxScroll };
}

export function renderOutputtyWidget(s: PanelStateInput, st: PanelStyle): WidgetLayout {
  const activeRules = s.rules.filter((r) => r.enabled).length;
  const qCnt = s.counts.blocking > 0 ? `${s.counts.open}, ${s.counts.blocking} blocking` : `${s.counts.open}`;
  const doneT = s.todos.filter((t) => t.status === "completed").length;
  const tCnt = s.todos.length
    ? `${doneT}/${s.todos.length}`
    : s.todoSummary.total
      ? `${s.todoSummary.total - s.todoSummary.open}/${s.todoSummary.total}`
      : "0";
  const sCnt = !s.rules.length
    ? "0"
    : `${activeRules === s.rules.length ? s.rules.length : `${activeRules}/${s.rules.length}`} · ${estTok(s.rules)} tok`;
  const pfx = (tab: PanelTab, attn: boolean) => (attn ? "● " : s.activePanel === tab ? "▾ " : "○ ");
  const [qt, tt, stt] = [
    `${pfx("questions", s.questionsAttention)}Questions (${qCnt})`,
    `${pfx("todos", s.todosAttention)}Todos (${tCnt})`,
    `${pfx("steering", s.steeringAttention)}Steering (${sCnt})`,
  ];
  const tabs: Record<PanelTab, [number, number]> = {
    questions: [0, qt.length],
    todos: [qt.length + 3, qt.length + 3 + tt.length],
    steering: [qt.length + 6 + tt.length, qt.length + 6 + tt.length + stt.length],
  };
  const paint = (txt: string, tab: PanelTab, attn: boolean, idle: boolean) =>
    attn
      ? s.activePanel === tab
        ? st.bold(st.fg("warning", txt))
        : st.fg("warning", txt)
      : s.activePanel === tab
        ? st.bold(st.fg("accent", txt))
        : st.fg(idle ? "dim" : "muted", txt);
  const sep = st.fg("dim", " · ");
  const extras = [
    s.todoSummary.sessionStatus === "readonly" && st.fg("warning", "READ-ONLY"),
    typeof s.daemon === "object" && st.fg("warning", "missing" in s.daemon ? "piqado: not found" : "piqado: offline"),
  ].filter(Boolean) as string[];
  const header = [
    paint(qt, "questions", s.questionsAttention, s.counts.open === 0),
    paint(tt, "todos", s.todosAttention, s.todos.length === 0 && s.todoSummary.total === 0),
    paint(stt, "steering", s.steeringAttention, s.rules.length === 0),
    ...extras,
  ].join(sep);

  if (!s.activePanel) return { lines: [header], tabs, aboveRow: null, belowRow: null, maxScroll: 0 };

  if (s.activePanel === "questions") {
    const openQs = s.questions.filter((q) => (q.status ?? "open") === "open");
    if (!openQs.length) {
      const empty =
        s.counts.open > 0
          ? st.fg("warning", `  ${s.counts.open} open question(s) · @Q1 B or @Q1 = answer`)
          : st.fg("dim", "  No open questions.");
      return {
        lines: [header, empty],
        tabs,
        aboveRow: null,
        belowRow: null,
        maxScroll: 0,
        qActions: [null],
        qCodes: [null],
      };
    }
    const rows: Array<{ line: string; code: string | null; action: QAction | null }> = [];
    for (const q of openQs) {
      const multi = Boolean(q.multiple);
      const sel = s.selectedOptions.get(q.code);
      const sec = q.section?.trim() ? ` ${st.fg("dim", `[${clean(q.section)}]`)}` : "";
      const tags = `${multi ? ` ${st.fg("dim", "[multi]")}` : ""}${q.blocking ? ` ${st.fg("warning", "[blocking]")}` : ""}`;
      rows.push({
        line: `  ${st.fg("warning", q.blocking ? "●" : "○")} ${st.bold(st.fg("warning", q.code))}${sec}${tags} ${clean(q.question)}`,
        code: q.code,
        action: { kind: "question", code: q.code },
      });
      (q.options ?? []).forEach((label, idx) => {
        const [letter, on] = [String.fromCharCode(65 + idx), Boolean(sel?.has(idx))];
        const box = on ? "[x]" : "[ ]";
        rows.push({
          line: on
            ? `    ${st.bold(st.fg("accent", `${box} ${letter}.`))} ${st.fg("accent", clean(label))}`
            : `    ${st.fg("muted", `${box} ${letter}. ${clean(label)}`)}`,
          code: q.code,
          action: { kind: "option", code: q.code, optionIndex: idx, multiple: multi },
        });
      });
      if (multi && q.options?.length) {
        const n = sel?.size ?? 0;
        const lbl = n ? `[Submit ${q.code} (${n} selected)]` : `[Submit ${q.code}]`;
        rows.push({
          line: `      ${n ? st.bold(st.fg("accent", lbl)) : st.fg("dim", lbl)}`,
          code: q.code,
          action: { kind: "submit", code: q.code },
        });
      }
    }
    const pg = paginate(rows, s.questionsScroll, 18, 0, st);
    const body: string[] = [];
    const [qCodes, qActions]: [(string | null)[], (QAction | null)[]] = [[], []];
    const push = (l: string, c: string | null, a: QAction | null) => (body.push(l), qCodes.push(c), qActions.push(a));
    if (pg.aboveLine) push(pg.aboveLine, null, null);
    pg.sliced.forEach((r) => push(r.line, r.code, r.action));
    if (pg.belowLine) push(pg.belowLine, null, null);
    push(st.fg("dim", "  click [ ] option to answer · @Q1 = custom answer"), null, null);
    return {
      lines: [header, ...body],
      tabs,
      aboveRow: pg.aboveRow,
      belowRow: pg.belowRow,
      maxScroll: pg.maxScroll,
      qCodes,
      qActions,
    };
  }

  if (s.activePanel === "todos") {
    if (!s.todos.length)
      return {
        lines: [header, st.fg("dim", "  No todos yet.")],
        tabs,
        aboveRow: null,
        belowRow: null,
        maxScroll: 0,
        toolbarRow: null,
      };
    const [ids, byP, byId] = [
      new Set(s.todos.map((t) => t.id)),
      new Map<string | null, TodoItem[]>(),
      new Map<string, TodoItem>(),
    ];
    for (const t of s.todos) {
      byId.set(t.id, t);
      const k = t.parent_id && ids.has(t.parent_id) ? t.parent_id : null;
      byP.set(k, [...(byP.get(k) ?? []), t]);
    }
    const ordered: Array<{ depth: number; item: TodoItem }> = [];
    const seen = new Set<string>();
    const walk = (pid: string | null, depth: number) => {
      for (const item of byP.get(pid) ?? []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const hide = s.hideFinished && isDone(item);
        if (!hide) ordered.push({ depth, item });
        walk(item.id, hide ? depth : depth + 1);
      }
    };
    walk(null, 0);
    for (const item of s.todos)
      if (!seen.has(item.id) && !(s.hideFinished && isDone(item))) ordered.push({ depth: 0, item });
    const vis = s.collapseSteps ? ordered.filter(({ item }) => !STEP_KINDS.has(item.kind)) : ordered;
    const hSteps = s.collapseSteps
      ? s.todos.filter((t) => (!s.hideFinished || !isDone(t)) && STEP_KINDS.has(t.kind)).length
      : 0;
    const hDone = s.hideFinished ? s.todos.filter(isDone).length : 0;
    const [sTxt, dTxt] = [
      s.collapseSteps ? `[▸ ${hSteps} steps]` : "[▾ steps]",
      s.hideFinished ? `[▸ ${hDone} done]` : "[▾ done]",
    ];
    const stepsRange: [number, number] = [2, 2 + sTxt.length];
    const doneRange: [number, number] = [stepsRange[1] + 1, stepsRange[1] + 1 + dTxt.length];
    const toolbar = `  ${st.fg("dim", sTxt)} ${st.fg("dim", dTxt)}${s.todoSummary.activeTaskTitle ? ` ${st.fg("dim", `· ${clean(s.todoSummary.activeTaskTitle)}`)}` : ""}`;
    const cont: boolean[] = [];
    const rows = vis.map(({ depth, item }, i) => {
      let hasNext = false;
      for (let j = i + 1; j < vis.length && vis[j].depth >= depth; j++)
        if (vis[j].depth === depth) {
          hasNext = true;
          break;
        }
      const anc = cont.slice(1, depth);
      if (depth >= 1) cont[depth] = hasNext;
      const conn =
        depth === 0
          ? "  "
          : st.fg("dim", `  ${anc.map((c) => (c ? "│  " : "   ")).join("")}${hasNext ? "├─ " : "└─ "}`);
      const blocked =
        item.status === "blocked" ||
        (item.status === "pending" &&
          (Boolean(item.blocked_reason?.trim()) ||
            (item.blocked_by ?? []).some((id) => {
              const d = byId.get(id);
              return d && !isDone(d);
            })));
      const icon =
        item.status === "completed"
          ? st.fg("dim", "✓")
          : item.status === "in_progress"
            ? st.fg("success", "▸")
            : item.status === "cancelled"
              ? st.fg("dim", "×")
              : blocked
                ? st.fg("dim", "⊘")
                : st.fg("warning", "○");
      const subj =
        isDone(item) || blocked
          ? st.fg("dim", clean(item.subject))
          : item.status === "in_progress"
            ? st.fg("success", st.bold(clean(item.subject)))
            : st.fg("warning", clean(item.subject));
      const kids = byP.get(item.id) ?? [];
      const hiddenKids = s.collapseSteps ? kids.filter((k) => STEP_KINDS.has(k.kind)) : [];
      const doneKids = (hiddenKids.length ? hiddenKids : kids).filter((k) => k.status === "completed").length;
      const prog = hiddenKids.length
        ? ` ${st.fg("muted", `(${doneKids}/${hiddenKids.length} steps ▸)`)}`
        : kids.length
          ? ` ${st.fg("muted", `(${doneKids}/${kids.length})`)}`
          : "";
      const kindTag = item.kind ? ` ${st.fg("muted", `[${clean(item.kind)}]`)}` : "";
      const activeForm =
        item.status === "in_progress" && item.active_form?.trim()
          ? ` ${st.fg("success", `(${clean(item.active_form)})`)}`
          : "";
      const steered = item.steered_by_user ? ` ${st.fg("warning", "✎")}` : "";
      const blockerLabel = (() => {
        if (!blocked) return "";
        if (item.blocked_reason?.trim()) return ` ${st.fg("dim", `(blocked: ${clean(item.blocked_reason)})`)}`;
        const deps = (item.blocked_by ?? [])
          .map((id) => byId.get(id))
          .filter((d): d is TodoItem => Boolean(d && !isDone(d)))
          .map((d) => clean(d.subject))
          .concat((item.blocked_by ?? []).filter((id) => !byId.has(id) && !UUID_RE.test(id)));
        return deps.length ? ` ${st.fg("dim", `⛓ ${deps.slice(0, 2).join(", ")}`)}` : "";
      })();
      const prM = item.pr_url ? /\/pull\/(\d+)/.exec(item.pr_url) : null;
      const pr = item.pr_url?.trim() ? ` ${st.fg("accent", prM ? `PR #${prM[1]}` : clean(item.pr_url))}` : "";
      return `${conn}${icon}${steered} ${subj}${kindTag}${activeForm}${prog}${blockerLabel}${pr}`;
    });
    const pg = paginate(rows, s.todosScroll, 12, 1, st);
    const body = [
      toolbar,
      ...(pg.aboveLine ? [pg.aboveLine] : []),
      ...(pg.sliced.length ? pg.sliced : [st.fg("dim", "  (all todos filtered)")]),
      ...(pg.belowLine ? [pg.belowLine] : []),
    ];
    return {
      lines: [header, ...body],
      tabs,
      toolbarRow: 0,
      stepsRange,
      doneRange,
      aboveRow: pg.aboveRow,
      belowRow: pg.belowRow,
      maxScroll: pg.maxScroll,
    };
  }

  if (!s.rules.length)
    return {
      lines: [header, st.fg("dim", "  No steering rules yet. Use /steer <rule> to add one.")],
      tabs,
      aboveRow: null,
      belowRow: null,
      maxScroll: 0,
      sRows: [null],
    };
  const wrapWidth = (s.width ?? 100) - 10;
  const rows = s.rules.flatMap((r, i) => {
    const pfx = `${i + 1}. `;
    const box = r.enabled ? st.fg("accent", "[x]") : st.fg("dim", "[ ]");
    const wrapped = wrapText(clean(r.text), Math.max(24, wrapWidth - pfx.length));
    return wrapped.map((part, wi) => ({
      idx: i,
      line:
        wi === 0
          ? r.enabled
            ? `  ${st.fg("dim", pfx)}${box} ${part}`
            : `  ${st.fg("dim", `${pfx}[ ] ${part}`)}`
          : `  ${" ".repeat(pfx.length + 4)}${r.enabled ? part : st.fg("dim", part)}`,
    }));
  });
  const pg = paginate(rows, s.steeringScroll, 12, 0, st);
  const body: string[] = [];
  const sRows: (number | null)[] = [];
  if (pg.aboveLine) (body.push(pg.aboveLine), sRows.push(null));
  pg.sliced.forEach((r) => (body.push(r.line), sRows.push(r.idx)));
  if (pg.belowLine) (body.push(pg.belowLine), sRows.push(null));
  body.push(st.fg("dim", "  click rule to toggle · /steer <rule> | toggle <n> | remove <n> | clear"));
  sRows.push(null);
  return {
    lines: [header, ...body],
    tabs,
    aboveRow: pg.aboveRow,
    belowRow: pg.belowRow,
    maxScroll: pg.maxScroll,
    sRows,
  };
}

export function panelMouseIntent(ev: TuiMouseEvent, active: PanelTab | null, l: WidgetLayout): PanelIntent {
  if (ev.type === "wheel") {
    const d = ev.wheelDelta ?? 0;
    return d && active && l.maxScroll > 0
      ? { kind: "scroll", panel: active, delta: d, maxScroll: l.maxScroll }
      : { kind: "none" };
  }
  if (ev.type !== "click" || ev.button !== "left" || ev.shift || ev.alt || ev.ctrl) return { kind: "none" };
  if (ev.y === 0) {
    for (const tab of ["questions", "todos", "steering"] as const)
      if (ev.x >= l.tabs[tab][0] && ev.x < l.tabs[tab][1]) return { kind: "toggle-tab", tab };
    return { kind: "none" };
  }
  const row = ev.y - 1;
  if (!active || row < 0) return { kind: "none" };
  const step = active === "todos" ? 6 : 4;
  if (l.aboveRow !== null && row === l.aboveRow)
    return { kind: "scroll", panel: active, delta: -step, maxScroll: l.maxScroll };
  if (l.belowRow !== null && row === l.belowRow)
    return { kind: "scroll", panel: active, delta: step, maxScroll: l.maxScroll };
  if (active === "questions") {
    const a = l.qActions?.[row];
    if (a?.kind === "option")
      return { kind: "question-option", code: a.code, optionIndex: a.optionIndex, multiple: a.multiple };
    if (a?.kind === "submit") return { kind: "question-submit", code: a.code };
    return { kind: "focus", code: l.qCodes?.[row] ?? undefined };
  }
  if (active === "todos") {
    if (l.toolbarRow === row) {
      if (l.stepsRange && ev.x >= l.stepsRange[0] && ev.x < l.stepsRange[1]) return { kind: "todos-steps" };
      if (l.doneRange && ev.x >= l.doneRange[0] && ev.x < l.doneRange[1]) return { kind: "todos-done" };
      return { kind: "none" };
    }
    return { kind: "focus" };
  }
  if (active === "steering") {
    const idx = l.sRows?.[row];
    if (typeof idx === "number") return { kind: "steering-toggle", index: idx };
  }
  return { kind: "none" };
}
