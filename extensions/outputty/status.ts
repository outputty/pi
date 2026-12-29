import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { basename } from "node:path";
import * as D from "../lib/deps.ts";
import { extractText, isRecord, isSubagentChild } from "../lib/shared.ts";
import { panelMouseIntent, renderOutputtyWidget, type PanelStyle, type PanelTab, type WidgetLayout } from "./panel.ts";

type R = Record<string, unknown>;
type Q = D.BoardQuestion;
type MRef = { provider: string; id: string };
type BoardAct = { type: "board"; counts: D.BoardCounts; questions?: Q[] };
type MiscAct =
  { type: "daemon"; status: DaemonStatus } | { type: "todos"; summary: D.TodoSummary; items?: D.TodoItem[] };
type CtxBase = { text: string; firstUserMessage?: string; recentReplies: string[] };
type CtxIn = { entries: readonly ContextBranchEntry[]; model?: MRef; availableModels?: readonly MRef[] };
type Live = {
  ctx?: ExtensionContext;
  conn?: D.PiqadoConnection;
  pid?: string;
  sid?: string;
  qTaskId?: string;
  off: Array<() => void>;
  tui?: { requestRender(): void };
  layout?: WidgetLayout;
  tab: PanelTab | null;
  qAttn: boolean;
  tAttn: boolean;
  sAttn: boolean;
  qScr: number;
  tScr: number;
  sScr: number;
  collapseSteps: boolean;
  hideDone: boolean;
  sel: Map<string, Set<number>>;
  qSig: string;
  tSig: string;
  sFile: string;
  rules: D.SteeringRule[];
  lastSeq?: string;
  askPending?: boolean;
  askTimers: Array<ReturnType<typeof setTimeout>>;
};
const str = (v: unknown, fb = "") => (typeof v === "string" ? v : fb);
const [empty, Z, WKEY]: [R, D.BoardCounts, string] = [{}, { open: 0, blocking: 0 }, "outputty"];
const LEGACY = ["piqado", "outputty-steering"] as const;
const opt = (o: object): Record<string, string> => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const fq = (q: Q) => `[${q.status ?? "open"}] ${q.code}: ${q.question}${q.answer ? ` -> ${q.answer}` : ""}`;
const MCP_HINT =
  '## Piqado MCP & Codemode\nUse `mcp__piqado__*` directly, or inside `codemode` call `await tools.read_mcp_resource({ server: "piqado", uri })` (never host `read_resource`); `ALL_TOOLS` entries are `{ name, description }`, and `searchTools()`/`api()`/`describeTool()` are `async`. Always keep `mcp__piqado__ask` non-blocking (`blocking: false`) so the user can chat freely while questions are open.';
const SUB_S =
  "status:Show status|open:Focus worktree|task:Manage tasks|todo:Manage todos|archive:Archive task|context:Add board context";
const SUBS = SUB_S.split("|").map((x) => ((a) => ({ value: a[0], label: a[0], description: a[1] }))(x.split(":")));
export type DaemonStatus = "connecting" | "connected" | { missing: string } | { error: string };
export type OutputtyAction = BoardAct | MiscAct | { type: "steering"; count: number } | { type: "reset" };
export type ContextBranchEntry = { type: string; message?: { role: string; content?: unknown } };
export type SessionContextPayload = CtxBase & { activeModel?: string; availableModels: string[] };
const I0 = { daemon: "connecting" as DaemonStatus, counts: Z, questions: [] as Q[], todoItems: [] as D.TodoItem[] };
export const INITIAL_OUTPUTTY_STATE = { ...I0, todos: { total: 0, open: 0 } as D.TodoSummary, steeringCount: 0 };
export type OutputtyState = typeof INITIAL_OUTPUTTY_STATE;
/**
 * Always forces `mcp__piqado__ask` calls to non-blocking (`blocking: false`, even when omitted) so a hanging MCP
 * request never locks the turn and queues the user's chat messages while they discuss or answer open board questions.
 */
export function forceNonBlockingAsk(toolName: string, input: R): boolean {
  if (!/^(mcp__piqado__ask|piqado\/ask)$/i.test(toolName)) return false;
  const changed = input.blocking !== false;
  input.blocking = false;
  return changed;
}
export function reduceOutputtyState(s: OutputtyState, a: OutputtyAction): OutputtyState {
  if (a.type === "daemon") return { ...s, daemon: a.status };
  if (a.type === "todos") return { ...s, todos: a.summary, todoItems: a.items ?? s.todoItems };
  if (a.type === "steering") return { ...s, steeringCount: a.count };
  if (a.type === "reset") return { ...INITIAL_OUTPUTTY_STATE, steeringCount: s.steeringCount };
  return { ...s, counts: a.counts, questions: a.questions ?? (a.counts.open ? s.questions : []) };
}
export function formatFooterStatus(s: OutputtyState, theme?: Pick<Theme, "fg">): string | undefined {
  const fg = (c: "warning" | "dim", t: string) => (theme ? theme.fg(c, t) : t);
  const [sc, o, t] = [s.steeringCount, s.counts.open, s.todos];
  if (typeof s.daemon === "object") return fg("warning", sc ? `piqado: offline · S: ${sc}` : "piqado: offline");
  if (s.daemon === "connecting") return sc ? fg("dim", `S: ${sc}`) : undefined;
  const p = [o && `Q: ${o}`, t.total && `T: ${t.total - t.open}/${t.total}`, sc && `S: ${sc}`].filter(Boolean);
  return fg(o ? "warning" : "dim", p.join(" · ") || "Q: 0");
}
export const readAddressed = (t: string, m = /^@(q\d+[a-z]*)(?:\s+([\s\S]*))?$/i.exec(t.trim())) =>
  m ? { code: `Q${m[1].slice(1).toLowerCase()}`, rest: (m[2] ?? "").trim() } : undefined;
export const readOptionAnswer = (n: number, r: string, m = /^([a-z])(?:\s+([\s\S]*))?$/i.exec(r.trim())) => {
  const option = m ? m[1].toUpperCase().charCodeAt(0) - 65 : -1;
  return m && option >= 0 && option < n ? { option, notes: (m[2] ?? "").trim() } : undefined;
};
export const formatOpenQuestionsSystemPrompt = (openCount: number, codesLabel: string): string =>
  `## Open Board Questions\n${openCount} open question(s) (${codesLabel}) are on the piqado board. Whenever the user answers or settles an open question in chat, immediately call mcp__piqado__answer_question (code, answer, notes?) to record it on the board; whenever a decision or pivot supersedes an open question, immediately call mcp__piqado__drop_question (code, why) to remove it (or mcp__piqado__revise_question if wording/options changed). Open questions never block tools.`;
export function extractSessionContext({ entries: es, model, availableModels }: CtxIn): SessionContextPayload {
  const p = (e: ContextBranchEntry) => extractText(e.message?.content).trim().slice(0, 4000);
  const f = (r: string) => es.flatMap((e) => (e.type === "message" && e.message?.role === r && p(e) ? [p(e)] : []));
  const [u, recentReplies] = [f("user")[0], f("assistant").slice(-3)];
  const text = [...(u ? [`user: ${u}`] : []), ...recentReplies.map((r) => `assistant: ${r}`)].join("\n\n");
  const m = opt({ firstUserMessage: u, activeModel: model && `${model.provider}/${model.id}` });
  return { text, recentReplies, availableModels: (availableModels ?? []).map((x) => `${x.provider}/${x.id}`), ...m };
}
function fs(kind: string, d: R): string {
  if (kind === "todo")
    return `The user updated todo #${str(d.todo_id, "?")} (${str(d.title)}) in piqado -> status=${str(d.status)}.${str(d.plan).trim() ? `\nPlan: ${d.plan}` : ""}\nFollow the updated plan and adjust any affected downstream todos.`;
  const one = (q: R) =>
    `${str(q.message) || `The user ${kind === "final" ? "answered" : "changed their answer to"} ${str(q.code, "Q?")}${str(q.question) && ` (${q.question})`}: ${str(q.answer)}${str(q.notes) && ` — ${q.notes}`}.`}`;
  const qs = kind === "final" && Array.isArray(d.questions) ? d.questions.filter(isRecord) : [];
  if (kind !== "undone") return (qs.length ? qs : [d]).map(one).join("\n");
  return `${str(d.message) || `The user undid their answer to ${str(d.code, "Q?")}${str(d.question) && ` (${d.question})`}${str(d.undone) && `; it was: ${d.undone}`}. ${str(d.code, "Q?")} is open again.`}`;
}
const normQ = (raw: unknown): Q[] =>
  (Array.isArray(raw) ? raw.filter(isRecord) : []).map((q) => {
    const o: Q = { code: str(q.code, "Q?"), question: str(q.question) };
    for (const k of ["section", "status", "answer"] as const) if (typeof q[k] === "string") o[k] = q[k];
    for (const k of ["blocking", "multiple"] as const) if (typeof q[k] === "boolean") o[k] = q[k];
    if (Array.isArray(q.options)) o.options = q.options.map((x) => str(isRecord(x) ? x.label : x)).filter(Boolean);
    return o;
  });
const normT = (raw: unknown): D.TodoItem[] =>
  (Array.isArray(raw) ? raw.filter(isRecord) : []).map((t) => ({
    id: str(t.id, String(t.id ?? "")),
    subject: str(t.subject) || str(t.title, "(untitled)"),
    status: str(t.status, "pending"),
    kind: str(t.kind, "step"),
    parent_id: typeof t.parent_id === "string" ? t.parent_id : t.parent_id === null ? null : undefined,
    blocked_by: Array.isArray(t.blocked_by) ? t.blocked_by.map(String) : undefined,
    blocked_reason: typeof t.blocked_reason === "string" ? t.blocked_reason : undefined,
    pr_url: typeof t.pr_url === "string" ? t.pr_url : undefined,
    active_form: typeof t.active_form === "string" ? t.active_form : undefined,
    steered_by_user: typeof t.steered_by_user === "boolean" ? t.steered_by_user : undefined,
  }));

export function attachOutputtyStatus(pi: ExtensionAPI, deps: D.OutputtyDeps): void {
  const [bus, EV, NC] = [deps.bus, D.OUTPUTTY_EVENTS, "piqado is not connected"];
  let st: OutputtyState = INITIAL_OUTPUTTY_STATE;
  const s: Live = {
    off: [],
    tab: null,
    qAttn: false,
    tAttn: false,
    sAttn: false,
    qScr: 0,
    tScr: 0,
    sScr: 0,
    collapseSteps: false,
    hideDone: false,
    sel: new Map(),
    qSig: "",
    tSig: "",
    sFile: "",
    rules: [],
    askTimers: [],
  };
  const isChild = (c?: ExtensionContext) => isSubagentChild(c, deps.env);
  const v2 = (m: string, p?: R) => s.conn!.v2Rpc(m, p);
  const note = (m: string, l: "info" | "warning" | "error" = "info") => s.ctx?.ui.notify(m, l);
  const wrap = (fn: (e: D.PiqadoEvent) => Promise<void>) => (e: D.PiqadoEvent) => void fn(e).catch(() => {});
  const steer = (customType: string, content: string) =>
    pi.sendMessage({ customType, display: true, content }, { deliverAs: "steer", triggerTurn: true });
  const clearAttn = (tab: PanelTab | null) => {
    if (tab === "questions") s.qAttn = false;
    else if (tab === "todos") s.tAttn = false;
    else if (tab === "steering") s.sAttn = false;
  };
  const computeLayout = (theme?: PanelStyle, width?: number): WidgetLayout => {
    const style = (s.ctx?.ui.theme ??
      theme ?? { fg: (_c: string, t: string) => t, bold: (t: string) => t }) as PanelStyle;
    return renderOutputtyWidget(
      {
        activePanel: s.tab,
        counts: st.counts,
        questions: st.questions,
        selectedOptions: s.sel,
        questionsAttention: s.qAttn,
        questionsScroll: s.qScr,
        todos: st.todoItems,
        todoSummary: st.todos,
        todosAttention: s.tAttn,
        collapseSteps: s.collapseSteps,
        hideFinished: s.hideDone,
        todosScroll: s.tScr,
        rules: s.rules,
        steeringAttention: s.sAttn,
        steeringScroll: s.sScr,
        width,
        daemon: st.daemon,
      },
      style,
    );
  };
  const fmtOption = (q: Q | undefined, idx: number) => {
    const letter = String.fromCharCode(65 + idx);
    const label = q?.options?.[idx];
    return label ? `${letter}. ${label}` : letter;
  };
  const answerQ = async (code: string, answer: string, notes?: string) => {
    const tid = s.qTaskId || st.todos.activeTaskId;
    if (!s.conn || !s.sid || !tid) return note("No active piqado task for this question.", "warning");
    try {
      await v2("question.answer", opt({ session_id: s.sid, task_id: tid, code, answer, notes }));
      s.sel.delete(code);
      await syncV2();
      if (!st.counts.open) await v2("task.send_plan", { session_id: s.sid, task_id: tid }).catch(() => {});
    } catch (e) {
      s.sel.delete(code);
      refreshUi();
      throw e;
    }
  };
  const handleMouse = (ev: TuiMouseEvent) => {
    const layout = s.layout ?? computeLayout();
    const intent = panelMouseIntent(ev, s.tab, layout);
    if (intent.kind === "none") return undefined;
    if (intent.kind === "toggle-tab") {
      s.tab = s.tab === intent.tab ? null : intent.tab;
      clearAttn(s.tab);
      refreshUi();
    } else if (intent.kind === "scroll") {
      const clamp = (v: number) => Math.max(0, Math.min(intent.maxScroll, v));
      if (intent.panel === "questions") s.qScr = clamp(s.qScr + intent.delta);
      else if (intent.panel === "todos") s.tScr = clamp(s.tScr + intent.delta);
      else s.sScr = clamp(s.sScr + intent.delta);
      clearAttn(intent.panel);
      refreshUi();
    } else if (intent.kind === "todos-steps") ((s.collapseSteps = !s.collapseSteps), (s.tScr = 0), refreshUi());
    else if (intent.kind === "todos-done") ((s.hideDone = !s.hideDone), (s.tScr = 0), refreshUi());
    else if (intent.kind === "steering-toggle" && s.sFile && s.rules[intent.index]) {
      const next = s.rules.map((r, i) => (i === intent.index ? { ...r, enabled: !r.enabled } : r));
      deps.steering.write(s.sFile, next);
      s.rules = next;
      bus.emit(EV.STEERING_CHANGED, {
        file: s.sFile,
        rules: next,
        activeCount: next.filter((r) => r.enabled).length,
        totalCount: next.length,
      });
    } else if (intent.kind === "question-option") {
      const q = st.questions.find((x) => x.code === intent.code);
      if (!intent.multiple) {
        s.sel.set(intent.code, new Set([intent.optionIndex]));
        refreshUi();
        void answerQ(intent.code, fmtOption(q, intent.optionIndex)).catch((e) => note((e as Error).message, "error"));
      } else {
        const set = s.sel.get(intent.code) ?? new Set<number>();
        if (set.has(intent.optionIndex)) set.delete(intent.optionIndex);
        else set.add(intent.optionIndex);
        s.sel.set(intent.code, set);
        refreshUi();
      }
    } else if (intent.kind === "question-submit") {
      const q = st.questions.find((x) => x.code === intent.code);
      const picks = [...(s.sel.get(intent.code) ?? [])].sort((a, b) => a - b);
      if (!picks.length) return (note(`Select at least one option for ${intent.code}.`, "warning"), { handled: true });
      const ans = picks.map((i) => fmtOption(q, i)).join("; ");
      void answerQ(intent.code, ans).catch((e) => note((e as Error).message, "error"));
    } else if (intent.kind === "focus") {
      const tid = intent.code ? s.qTaskId || st.todos.activeTaskId : st.todos.activeTaskId || s.qTaskId;
      if (s.conn && s.pid && tid)
        void v2("workspace.focus", opt({ project_id: s.pid, task_id: tid, code: intent.code })).catch(() => {});
    }
    return { handled: true };
  };
  const refreshUi = () => {
    const ctx = s.ctx;
    if (!ctx || isChild(ctx)) return;
    if (typeof ctx.ui.setWidget === "function") {
      // Clear footer badge when widget renders alerts in its own header (avoid duplicate badges).
      ctx.ui.setStatus?.(WKEY, undefined);
      if (s.tui) return s.tui.requestRender();
      ctx.ui.setWidget(
        WKEY,
        (tui, theme) => {
          s.tui = tui;
          return {
            render: (w: number) => {
              const l = (s.layout = computeLayout(theme as PanelStyle, w > 0 ? w : undefined));
              return w > 0 ? l.lines.map((line) => truncateToWidth(line, w, "…")) : l.lines;
            },
            invalidate: () => {},
            handleMouse,
          };
        },
        { placement: "aboveEditor" },
      );
    } else ctx.ui.setStatus?.(WKEY, formatFooterStatus(st, ctx.ui.theme));
  };
  const go = (a: OutputtyAction, ex?: object) => {
    st = reduceOutputtyState(st, a);
    refreshUi();
    if (a.type === "daemon") bus.emit(EV.PIQADO_STATUS, { status: a.status, ...ex });
  };
  bus.on(EV.STEERING_CHANGED, (d) => {
    if (!isRecord(d)) return;
    const prev = JSON.stringify(s.rules);
    if (typeof d.file === "string") s.sFile = d.file;
    if (Array.isArray(d.rules)) s.rules = d.rules as D.SteeringRule[];
    if (s.tab !== "steering" && JSON.stringify(s.rules) !== prev && s.rules.length) s.sAttn = true;
    go({
      type: "steering",
      count: typeof d.activeCount === "number" ? d.activeCount : s.rules.filter((r) => r.enabled).length,
    });
  });
  const syncV2 = async () => {
    const snap = s.conn && s.sid ? await v2("session.snapshot", { session_id: s.sid }).catch(() => null) : null;
    if (!snap) return;
    const [sess, task] = [snap.session, snap.active_task].map((x) => (isRecord(x) ? x : empty));
    const tid = str(sess.active_task_id);
    const taskSnap = tid ? await v2("task.snapshot", { task_id: tid }).catch(() => null) : null;
    const rawTodos = taskSnap
      ? taskSnap.todos
      : await v2("todo.list", { project_id: s.pid, filter: "all" }).catch(() => []);
    const items = normT(rawTodos);
    const openTodos = items.filter((t) => t.status !== "completed" && t.status !== "cancelled").length;
    const meta = opt({ activeTaskId: tid, activeTaskTitle: str(task.title), sessionStatus: str(sess.status) });
    let qs = normQ((isRecord(taskSnap?.task) ? taskSnap.task : task).questions);
    s.qTaskId = tid || undefined;
    if (!qs.some((q) => (q.status ?? "open") === "open") && s.pid) {
      const tasks = await v2("task.list", { project_id: s.pid }).catch(() => []);
      const hit = (Array.isArray(tasks) ? tasks.filter(isRecord) : []).find((x) =>
        normQ(x.questions).some((q) => (q.status ?? "open") === "open"),
      );
      if (hit) ((qs = normQ(hit.questions)), (s.qTaskId = str(hit.id) || undefined));
    }
    const openQs = qs.filter((q) => (q.status ?? "open") === "open");
    const openCodes = new Set(openQs.map((q) => q.code));
    for (const code of [...s.sel.keys()]) if (!openCodes.has(code)) s.sel.delete(code);
    s.askPending = false;
    const counts = { open: openQs.length, blocking: openQs.filter((q) => q.blocking).length };
    const [qSig, tSig] = [
      openQs.map((q) => `${q.code}:${q.status}:${q.options?.length ?? 0}`).join("|"),
      items.map((t) => `${t.id}:${t.status}`).join("|"),
    ];
    if (openQs.length && qSig !== s.qSig) {
      s.qSig = qSig;
      if (s.tab !== "questions") s.qAttn = true;
      if (s.tab === null) ((s.tab = "questions"), (s.qScr = 0), (s.qAttn = false));
    } else if (!openQs.length) ((s.qSig = ""), (s.qAttn = false));
    if (items.length && tSig !== s.tSig) {
      s.tSig = tSig;
      if (s.tab !== "todos") s.tAttn = true;
    }
    go({ type: "board", counts, questions: qs });
    go({ type: "todos", summary: { total: items.length, open: openTodos, ...meta }, items });
    bus.emit(EV.PIQADO_BOARD, { counts: st.counts, questions: st.questions });
    bus.emit(EV.PIQADO_V2, { todos: st.todos });
  };
  const onV2 = async (e: D.PiqadoEvent) => {
    if (e.id) s.lastSeq = e.id;
    const [t, p] = [e.type, isRecord(e.data.event) ? e.data.event : e.data];
    if (st.daemon !== "connected") go({ type: "daemon", status: "connected" });
    if (t === "session.state" && p.session_id === s.sid && typeof p.status === "string")
      go({ type: "todos", summary: { ...st.todos, sessionStatus: p.status } });
    else if (t === "task.upserted" && p.task_id === st.todos.activeTaskId && typeof p.title === "string")
      go({ type: "todos", summary: { ...st.todos, activeTaskTitle: p.title } });
    else if (t === "context.requested" && s.conn && s.ctx) {
      const requestId = str(p.request_id || p.requestId);
      const entries = (s.ctx.sessionManager?.getBranch?.() ?? []) as ContextBranchEntry[];
      const payload = extractSessionContext({
        entries,
        model: s.ctx.model as MRef | undefined,
        availableModels: s.ctx.modelRegistry?.getAvailable?.() as MRef[] | undefined,
      });
      await v2("context.respond", { ...(requestId ? { request_id: requestId, requestId } : {}), ...payload }).catch(
        () => {},
      );
    } else if (t === "plan.sent") (steer("question-final", fs("final", p)), await syncV2());
    else if (
      /^(todo\.(upserted|deleted)|question\.(upserted|answered|dropped)|discussion\.message|session\.active_task|summary\.updated|resync_required)$/.test(
        t,
      )
    )
      if ((await syncV2(), t === "todo.upserted" && p.steered_by_user === true)) steer("todo-steered", fs("todo", p));
    bus.emit(EV.PIQADO_V2, { event: e, todos: st.todos });
  };
  const teardown = async (clear: boolean) => {
    const [prev, sid] = [s.conn, s.sid];
    s.askTimers.splice(0).forEach((tm) => clearTimeout(tm));
    (s.off.splice(0).forEach((fn) => fn()), (s.conn = s.pid = s.sid = s.qTaskId = undefined));
    s.sel.clear();
    Object.assign(s, {
      qScr: 0,
      tScr: 0,
      sScr: 0,
      qSig: "",
      tSig: "",
      qAttn: false,
      tAttn: false,
      sAttn: false,
      askPending: false,
    });
    st = reduceOutputtyState(st, { type: "reset" });
    if (clear && s.ctx) {
      (s.ctx.ui.setStatus?.(WKEY, undefined), s.ctx.ui.setWidget?.(WKEY, undefined));
      for (const k of LEGACY) (s.ctx.ui.setStatus?.(k, undefined), s.ctx.ui.setWidget?.(k, undefined));
      ((s.tui = undefined), (s.layout = undefined));
    }
    if (prev && sid) await prev.v2Rpc("session.detach", { session_id: sid }).catch(() => {});
  };
  const start = async (ctx: ExtensionContext) => {
    if ((await teardown(false), isChild((s.ctx = ctx)))) return;
    for (const k of LEGACY) (ctx.ui.setStatus?.(k, undefined), ctx.ui.setWidget?.(k, undefined));
    ((s.tui = undefined), (s.sFile = deps.steering.resolveFile(ctx.cwd)), (s.rules = deps.steering.read(s.sFile)));
    st = reduceOutputtyState(st, { type: "steering", count: s.rules.filter((r) => r.enabled).length });
    refreshUi();
    const res = await deps.piqado.connect(ctx.cwd);
    if (!res.ok) {
      const [m, err] = ["missing" in res ? res.missing : "", ("error" in res ? res.error : "") || "Failed to connect"];
      go({ type: "daemon", status: m ? { missing: m } : { error: err } });
      return note(m || `piqado daemon error: ${err}`, m ? "warning" : "error");
    }
    const [c, pid] = [(s.conn = res.connection), (s.pid = basename(res.connection.workspace) || "default")];
    const [sid, url] = [(s.sid = `pi-${process.pid}-${pid}`), `${c.baseUrl}/mcp`];
    const headers = opt({ "X-Piqado-Workspace": c.workspace, Authorization: c.token && `Bearer ${c.token}` });
    pi.registerMcpServer?.("piqado", { url, headers, protocol: "2026-07-28", exposure: "direct", timeout: 86400 });
    try {
      await v2("project.upsert", { id: pid, name: pid, repo_root: c.workspace });
      await v2("session.attach", { project_id: pid, session_id: sid, name: `pi (${pid})` });
      go({ type: "daemon", status: "connected" }, { baseUrl: c.baseUrl });
      await syncV2();
      s.off.push(
        c.subscribeV2({ project: pid, ...(s.lastSeq ? { lastEventId: s.lastSeq } : {}) }, wrap(onV2), (e) =>
          go({ type: "daemon", status: { error: e.message } }),
        ),
      );
    } catch (e) {
      const msg = (e as Error).message || "Failed to attach piqado session";
      go({ type: "daemon", status: { error: msg } });
      note(`piqado attach error: ${msg}`, "warning");
    }
  };
  pi.on("session_start", (_e, ctx) => start(ctx));
  pi.on("session_tree", (_e, ctx) => start(ctx));
  pi.on("session_shutdown", () => teardown(true));
  pi.on("before_agent_start", async (ev, ctx) => {
    if (isChild((s.ctx = ctx))) return;
    if (s.conn && (st.counts.open > 0 || s.askPending)) await syncV2();
    const [n, cs] = [st.counts.open, st.questions.flatMap((q) => (q.status === "open" ? [q.code] : [])).join(", ")];
    const b = [s.conn && MCP_HINT, n > 0 && formatOpenQuestionsSystemPrompt(n, cs || `${n} open`)].filter(Boolean);
    if (b.length) return { systemPrompt: [ev.systemPrompt, ...b].filter(Boolean).join("\n\n") };
  });
  pi.on("agent_end", async (_ev, ctx) => {
    if (isChild((s.ctx = ctx)) || !s.conn || !s.sid) return;
    const tid = st.todos.activeTaskId || s.qTaskId;
    if (!tid) return;
    const entries = (ctx.sessionManager?.getBranch?.() ?? []) as ContextBranchEntry[];
    const lastReply = extractSessionContext({ entries }).recentReplies.at(-1);
    if (lastReply)
      await v2("task.update_summary", { session_id: s.sid, task_id: tid, summary: lastReply.slice(0, 2000) }).catch(
        () => {},
      );
  });
  pi.on("tool_call", (ev, ctx) => {
    if (isRecord(ev.input)) forceNonBlockingAsk(ev.toolName, ev.input);
    if (!isChild(ctx) && /^(mcp__piqado__ask|piqado\/ask)$/i.test(ev.toolName) && s.conn) {
      s.askPending = true;
      for (const ms of [120, 500]) {
        const tm = setTimeout(() => void syncV2().catch(() => {}), ms);
        tm.unref?.();
        s.askTimers.push(tm);
      }
    }
  });
  pi.on("tool_result", async ({ toolName: n }, ctx) => {
    if (isChild(ctx) || !n.startsWith("mcp__piqado__")) return;
    ((s.ctx = ctx), await syncV2());
  });
  pi.on("input", async (ev, ctx) => {
    const a = isChild((s.ctx = ctx)) ? undefined : readAddressed(ev.text);
    if (!a) return { action: "continue" };
    try {
      if (!s.conn) throw new Error(`${NC}. Run /piqado status to check daemon state.`);
      const tid = s.qTaskId || st.todos.activeTaskId;
      if (!a.rest) {
        if (!s.pid || !tid) throw new Error("No active piqado task to focus.");
        await v2("workspace.focus", opt({ project_id: s.pid, task_id: tid, code: a.code }));
        return { action: "handled" };
      }
      const eq = /^=\s*([\s\S]*)$/.exec(a.rest);
      const q = st.questions.find((i) => i.code === a.code);
      const pick = readOptionAnswer(q?.options?.length ?? 26, a.rest);
      const ans = eq ? eq[1].trim() : pick ? String.fromCharCode(65 + pick.option) : "";
      if (eq && !ans) throw new Error("Type your answer after the =, such as @Q1 = JSON lines");
      if (ans) await answerQ(a.code, ans, pick?.notes);
      else {
        // Freeform @Q1 <text>: send as a discussion steer to the question's task so user input is never swallowed.
        if (!tid) throw new Error("No active piqado task for this question.");
        await v2("task.steer", { ...(s.sid ? { session_id: s.sid } : {}), task_id: tid, text: `${a.code}: ${a.rest}` });
        note(`Sent note on ${a.code} to piqado.`);
      }
    } catch (err) {
      (note((err as Error).message, "error"), ctx.ui.setEditorText(ev.text));
    }
    return { action: "handled" };
  });
  if (isChild()) return;
  const runPiqado = async (args: string, ctx: ExtensionContext) => {
    const [raw, ...rest] = ((s.ctx = ctx), args.trim().split(/\s+/));
    const [sub, c, d] = [(raw || "status").toLowerCase(), s.conn, st.daemon];
    const dm = typeof d === "string" ? NC : "missing" in d ? d.missing : `piqado error: ${d.error}`;
    if (sub === "todo") {
      const act = (rest[0] ?? "toggle").toLowerCase();
      if (act === "toggle") return ((s.tab = s.tab === "todos" ? null : "todos"), clearAttn(s.tab), refreshUi());
      if (act === "steps") {
        ((s.collapseSteps = !s.collapseSteps), (s.tab = "todos"), (s.tScr = 0), refreshUi());
        return note(s.collapseSteps ? "Collapsed step todos." : "Expanded step todos.");
      }
      if (act === "hide-done" || (act === "done" && !rest[1])) {
        ((s.hideDone = !s.hideDone), (s.tab = "todos"), (s.tScr = 0), refreshUi());
        return note(s.hideDone ? "Hiding finished todos." : "Showing finished todos.");
      }
      if (act === "scroll") {
        const dir = (rest[1] ?? "down").toLowerCase();
        const max = s.layout?.maxScroll ?? Math.max(0, st.todoItems.length - 12);
        s.tScr =
          dir === "top" ? 0 : dir === "bottom" ? max : Math.max(0, Math.min(max, s.tScr + (dir === "up" ? -6 : 6)));
        return ((s.tab = "todos"), refreshUi());
      }
      if (!c) return note(NC, "error");
      const tid = st.todos.activeTaskId || s.qTaskId;
      if (act === "list") {
        const filter = (rest[1] ?? "all").toLowerCase();
        await syncV2();
        const filtered = st.todoItems.filter((it) => {
          if (filter === "active") return it.status !== "completed" && it.status !== "cancelled";
          if (filter === "completed") return it.status === "completed";
          if (filter === "blocked") return it.status === "blocked" || Boolean(it.blocked_reason);
          return true;
        });
        const lines = filtered.slice(0, 12).map((it) => `[${it.status}] ${it.id} (${it.kind}) ${it.subject}`);
        ((s.tab = "todos"), clearAttn("todos"), refreshUi());
        return note(
          lines.length
            ? lines.join("\n")
            : `Todos (${filter}): ${st.todos.total - st.todos.open}/${st.todos.total} done`,
        );
      }
      if (act === "add" && rest.length > 1) {
        const subject = rest.slice(1).join(" ").trim();
        await v2("todo.create", opt({ project_id: s.pid, task_id: tid, session_id: s.sid, subject, kind: "step" }));
        await syncV2();
        return note(`Added todo: ${subject}`);
      }
      if (act === "done" && rest[1]) {
        const id = rest[1].replace(/^#/, "");
        await v2("todo.update", { todo_id: id, status: "completed" });
        await syncV2();
        return note(`Completed todo ${id}.`);
      }
      if (act === "delete" && rest[1]) {
        const id = rest[1].replace(/^#/, "");
        await v2("todo.delete", { todo_id: id });
        await syncV2();
        return note(`Deleted todo ${id}.`);
      }
      if (act === "clear") {
        if (!tid && !s.pid) return note("No active piqado task to clear.", "warning");
        await v2("todo.clear", opt({ task_id: tid, project_id: s.pid }));
        await syncV2();
        return note("Cleared todos.");
      }
      return note(
        "Usage: /todos [toggle | steps | hide-done | list [all|active|blocked|completed] | add <subject> | done <id> | delete <id> | scroll <up|down|top|bottom> | clear]",
      );
    }
    if (!c) return note(sub === "status" ? dm : NC, sub === "status" ? "warning" : "error");
    if (sub === "status") {
      const [h] = await Promise.all([c.v2Health(), syncV2()]);
      const up = Boolean(h?.ok);
      const parts = [
        `piqado daemon ${up ? "running" : "unreachable"} (${c.baseUrl})`,
        h?.version ? `v${h.version}` : "",
        `workspace ${c.workspace}`,
        st.todos.sessionStatus ? `session ${st.todos.sessionStatus}` : "",
        st.todos.activeTaskId
          ? `task ${st.todos.activeTaskId}${st.todos.activeTaskTitle ? ` (${st.todos.activeTaskTitle})` : ""}`
          : "",
        `${st.counts.open} open, ${st.counts.blocking} blocking`,
        st.todos.total ? `${st.todos.open}/${st.todos.total} open todos` : "",
      ].filter(Boolean);
      return note(parts.join(" · "), up ? "info" : "warning");
    }
    if (sub === "task") {
      const tAct = (rest[0] ?? "list").toLowerCase();
      if (tAct === "list") {
        const tasks = (await v2("task.list", { project_id: s.pid }).catch(() => [])) as unknown;
        const rows = (Array.isArray(tasks) ? tasks.filter(isRecord) : []).map(
          (x) => `${str(x.id)} [${str(x.status, "open")}] ${str(x.title, "(untitled)")}`,
        );
        return note(rows.length ? rows.join("\n") : "No tasks in this workspace.");
      }
      if (tAct === "status" && rest[1] && rest[2]) {
        await v2("task.update_status", { session_id: s.sid, task_id: rest[1], status: rest[2] });
        await syncV2();
        return note(`Task ${rest[1]} -> ${rest[2]}.`);
      }
      const taskId = rest[0];
      const title = rest.slice(1).join(" ").trim() || taskId;
      await v2("task.create", { project_id: s.pid, task_id: taskId, title }).catch(() => {});
      if (s.sid) await v2("session.set_active_task", { session_id: s.sid, task_id: taskId });
      await syncV2();
      return note(`Active task: ${taskId} (${title}).`);
    }
    const tid =
      rest[0] && sub === "context"
        ? rest[0]
        : sub === "open" || sub === "focus"
          ? s.qTaskId || st.todos.activeTaskId
          : st.todos.activeTaskId || s.qTaskId;
    if (/^(?:open|focus)$/.test(sub)) {
      if (!s.pid || !tid) return note("No active piqado task to focus.", "warning");
      return void (await v2("workspace.focus", opt({ project_id: s.pid, task_id: tid, code: rest[0] })));
    }
    if (sub === "archive") {
      if (!s.sid || !tid) return note("No active piqado task to archive.", "warning");
      await v2("task.update_status", { session_id: s.sid, task_id: tid, status: "archived" });
      return (go({ type: "board", counts: Z, questions: [] }), note("Archived current piqado task."));
    }
    if (sub === "context") {
      const snap = tid ? await v2("task.snapshot", { task_id: tid }) : empty;
      const task = isRecord(snap.task) ? snap.task : empty;
      const ls = [str(task.summary), ...normQ(task.questions).map(fq)].filter(Boolean).join("\n");
      const msg = { customType: "piqado-context", content: ls || "Board has no questions.", display: true };
      return (pi.sendMessage(msg, { triggerTurn: false }), note("Added piqado board context to this session."));
    }
    note("Usage: /piqado [status | open | task | todo | archive | context]");
  };
  pi.registerCommand?.("piqado", {
    description: "Inspect piqado status or manage tasks, todos, focus, archive, or board context",
    getArgumentCompletions: (p: string) => SUBS.filter((x) => x.value.startsWith(p.trim().toLowerCase())),
    handler: runPiqado,
  });
  pi.registerCommand?.("todos", {
    description: "Toggle or manage piqado Todos (/todos [toggle|steps|hide-done|list|add|done|delete|scroll|clear])",
    handler: (args, ctx) => runPiqado(`todo ${args}`.trim(), ctx),
  });
  pi.registerShortcut?.("ctrl+shift+t", {
    description: "Toggle the Outputty Todos panel",
    handler: (ctx) => {
      s.ctx = ctx;
      s.tab = s.tab === "todos" ? null : "todos";
      clearAttn(s.tab);
      refreshUi();
      note(s.tab === "todos" ? "Opened Todos panel." : "Collapsed Outputty panel.");
    },
  });
  pi.registerShortcut?.("ctrl+shift+e", {
    description: "Collapse or expand step items in the Outputty Todos panel",
    handler: (ctx) => {
      s.ctx = ctx;
      s.tab = "todos";
      s.tScr = 0;
      s.collapseSteps = !s.collapseSteps;
      clearAttn("todos");
      refreshUi();
      note(s.collapseSteps ? "Collapsed step todos." : "Expanded step todos.");
    },
  });
  pi.registerShortcut?.("ctrl+shift+h", {
    description: "Show or hide finished todos in the Outputty Todos panel",
    handler: (ctx) => {
      s.ctx = ctx;
      s.tab = "todos";
      s.tScr = 0;
      s.hideDone = !s.hideDone;
      clearAttn("todos");
      refreshUi();
      note(s.hideDone ? "Hiding finished todos." : "Showing finished todos.");
    },
  });
}
