import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { basename } from "node:path";
import * as D from "../lib/deps.ts";
import { extractText, isRecord, isSubagentChild } from "../lib/shared.ts";
type R = Record<string, unknown>;
type Q = D.BoardQuestion;
type MRef = { provider: string; id: string };
type BoardAct = { type: "board"; counts: D.BoardCounts; questions?: Q[] };
type MiscAct = { type: "daemon"; status: DaemonStatus } | { type: "todos"; summary: D.TodoSummary };
type CtxBase = { text: string; firstUserMessage?: string; recentReplies: string[] };
type CtxIn = { entries: readonly ContextBranchEntry[]; model?: MRef; availableModels?: readonly MRef[] };
type Live = { ctx?: ExtensionContext; conn?: D.PiqadoConnection; pid?: string; sid?: string; off: Array<() => void> };
const str = (v: unknown, fb = "") => (typeof v === "string" ? v : fb);
const num = (v: unknown) => (typeof v === "number" ? v : 0);
const [empty, Z]: [R, D.BoardCounts] = [{}, { open: 0, blocking: 0 }];
const opt = (o: object): Record<string, string> => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const fq = (q: Q) => `[${q.status ?? "open"}] ${q.code}: ${q.question}${q.answer ? ` -> ${q.answer}` : ""}`;
const MCP_HINT = '## Piqado MCP & Codemode\nUse `mcp__piqado__*` or `tools.read_mcp_resource({ server: "piqado" })`.';
const SUB_S = "status:Show status|open:Focus worktree|archive:Archive board|context:Add board context";
const SUBS = SUB_S.split("|").map((x) => ((a) => ({ value: a[0], label: a[0], description: a[1] }))(x.split(":")));
export type DaemonStatus = "connecting" | "connected" | { missing: string } | { error: string };
export type OutputtyAction = BoardAct | MiscAct | { type: "steering"; count: number } | { type: "reset" };
export type ContextBranchEntry = { type: string; message?: { role: string; content?: unknown } };
export type SessionContextPayload = CtxBase & { activeModel?: string; availableModels: string[] };
const I0 = { daemon: "connecting" as DaemonStatus, counts: Z, questions: [] as Q[] };
export const INITIAL_OUTPUTTY_STATE = { ...I0, todos: { total: 0, open: 0 } as D.TodoSummary, steeringCount: 0 };
export type OutputtyState = typeof INITIAL_OUTPUTTY_STATE;
export function reduceOutputtyState(s: OutputtyState, a: OutputtyAction): OutputtyState {
  if (a.type === "daemon") return { ...s, daemon: a.status };
  if (a.type === "todos") return { ...s, todos: a.summary };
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
  `## Open Board Questions\n${openCount} open question(s) (${codesLabel}) are on the piqado board. You decide how to handle them (inspect, discuss with the user, answer, revise, or drop via piqado) and whether any question affects your next step — open questions never block tools.`;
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
  return `${str(d.message) || `The user undid their answer to ${str(d.code, "Q?")}${str(d.question) && ` (${d.question})`}${str(d.undone) && `; it was: ${d.undone}`}. ${str(d.code, "Q?")} is open again.${Array.isArray(d.dependents) && d.dependents.some((x) => typeof x === "string") ? `\n${d.dependents.filter((x): x is string => typeof x === "string").join(", ")} waited for it and are open again too.` : ""}\nFind every other answer, question, and piece of work that relied on it, reopen any answer that no longer holds, and correct any work built on the undone answer.`}`;
}
const normQ = (raw: unknown): Q[] =>
  (Array.isArray(raw) ? raw.filter(isRecord) : []).map((q) => {
    const o: Q = { code: str(q.code, "Q?"), question: str(q.question) };
    for (const k of ["section", "status", "answer"] as const) if (typeof q[k] === "string") o[k] = q[k];
    for (const k of ["blocking", "multiple"] as const) if (typeof q[k] === "boolean") o[k] = q[k];
    if (Array.isArray(q.options)) o.options = q.options.map((x) => str(isRecord(x) ? x.label : x)).filter(Boolean);
    return o;
  });
export function attachOutputtyStatus(pi: ExtensionAPI, deps: D.OutputtyDeps): void {
  const [bus, EV, NC] = [deps.bus, D.OUTPUTTY_EVENTS, "piqado is not connected"];
  let [st, s]: [OutputtyState, Live] = [INITIAL_OUTPUTTY_STATE, { off: [] }];
  const isChild = (c?: ExtensionContext) => isSubagentChild(c, deps.env);
  const [rpc, v2] = [(m: string, p?: R) => s.conn!.rpc(m, p), (m: string, p?: R) => s.conn!.v2Rpc(m, p)];
  const note = (m: string, l: "info" | "warning" | "error" = "info") => s.ctx?.ui.notify(m, l);
  const wrap = (fn: (e: D.PiqadoEvent) => Promise<void>) => (e: D.PiqadoEvent) => void fn(e).catch(() => {});
  const steer = (customType: string, content: string) =>
    pi.sendMessage({ customType, display: true, content }, { deliverAs: "steer", triggerTurn: true });
  const go = (a: OutputtyAction, ex?: object) => {
    st = reduceOutputtyState(st, a);
    if (s.ctx && !isChild(s.ctx)) s.ctx.ui.setStatus("outputty", formatFooterStatus(st, s.ctx.ui.theme));
    if (a.type === "daemon") bus.emit(EV.PIQADO_STATUS, { status: a.status, ...ex });
  };
  bus.on(EV.STEERING_CHANGED, (d) => go({ type: "steering", count: isRecord(d) ? num(d.activeCount) : 0 }));
  const syncB = async () => {
    const res = s.conn ? await rpc("board.status").catch(() => null) : null;
    if (!res) return;
    const [open, blocking] = [num(res.open), num(res.blocking)];
    const qs = open ? normQ((await rpc("board.get").catch(() => empty)).questions) : [];
    go({ type: "board", counts: { open, blocking }, ...(open === 0 || qs.length ? { questions: qs } : {}) });
    bus.emit(EV.PIQADO_BOARD, { counts: st.counts, questions: st.questions });
  };
  const syncV2 = async () => {
    const snap = s.conn && s.sid ? await v2("session.snapshot", { session_id: s.sid }).catch(() => null) : null;
    if (!snap) return;
    const [sess, task] = [snap.session, snap.active_task].map((x) => (isRecord(x) ? x : empty));
    const tid = str(sess.active_task_id);
    const q = tid ? v2("task.snapshot", { task_id: tid }) : v2("todo.list", { project_id: s.pid, filter: "all" });
    const raw = await q.then((r) => (tid ? r.todos : r)).catch(() => []);
    const ls = Array.isArray(raw) ? raw.filter(isRecord) : [];
    const open = ls.filter((t) => t.status !== "completed" && t.status !== "cancelled").length;
    const meta = opt({ activeTaskId: tid, activeTaskTitle: str(task.title), sessionStatus: str(sess.status) });
    (go({ type: "todos", summary: { total: ls.length, open, ...meta } }), bus.emit(EV.PIQADO_V2, { todos: st.todos }));
  };
  const onB = async (e: D.PiqadoEvent) => {
    const p = isRecord(e.data.data) ? e.data.data : e.data;
    const sk = /^question_(final|changed|undone)$/.exec(e.type)?.[1];
    if (st.daemon !== "connected") go({ type: "daemon", status: "connected" });
    if (e.type === "context_request" && s.conn && s.ctx) {
      const [entries, m] = [(s.ctx.sessionManager?.getBranch?.() ?? []) as ContextBranchEntry[], s.ctx];
      const d = extractSessionContext({ entries, model: m.model, availableModels: m.modelRegistry?.getAvailable?.() });
      await rpc("context.respond", { ...opt({ requestId: str(p.request_id) || str(p.requestId) }), ...d });
    } else if (sk) (steer(e.type.replace("_", "-"), fs(sk, p)), await syncB());
    else if (e.type === "summary_steer" && str(p.text)) steer("summary-steer", str(p.text));
    else if (/^(?:board_(?:updated|archived)|question_(?:asked|reopened|dropped))$/.test(e.type)) await syncB();
    bus.emit(EV.PIQADO_BOARD, { event: e, counts: st.counts, questions: st.questions });
  };
  const onV2 = async (e: D.PiqadoEvent) => {
    const [t, p] = [e.type, isRecord(e.data.event) ? e.data.event : e.data];
    if (t === "session.state" && p.session_id === s.sid && typeof p.status === "string")
      go({ type: "todos", summary: { ...st.todos, sessionStatus: p.status } });
    else if (t === "task.upserted" && p.task_id === st.todos.activeTaskId && typeof p.title === "string")
      go({ type: "todos", summary: { ...st.todos, activeTaskTitle: p.title } });
    else if (/^(todo\.(upserted|deleted)|session\.active_task|resync_required)$/.test(t))
      if ((await syncV2(), t === "todo.upserted" && p.steered_by_user === true)) steer("todo-steered", fs("todo", p));
    bus.emit(EV.PIQADO_V2, { event: e, todos: st.todos });
  };
  const teardown = async (clear: boolean) => {
    const [prev, sid] = [s.conn, s.sid];
    (s.off.splice(0).forEach((fn) => fn()), (s.conn = s.pid = s.sid = undefined));
    ((st = reduceOutputtyState(st, { type: "reset" })), clear && s.ctx?.ui.setStatus("outputty", undefined));
    if (prev && sid) await prev.v2Rpc("session.detach", { session_id: sid }).catch(() => {});
  };
  const start = async (ctx: ExtensionContext) => {
    if ((await teardown(false), isChild((s.ctx = ctx)))) return;
    const res = await deps.piqado.connect(ctx.cwd);
    if (!res.ok) {
      const [m, err] = ["missing" in res ? res.missing : "", ("error" in res ? res.error : "") || "Failed to connect"];
      go({ type: "daemon", status: m ? { missing: m } : { error: err } });
      return note(m || `piqado daemon error: ${err}`, m ? "warning" : "error");
    }
    const [c, pid] = [(s.conn = res.connection), (s.pid = basename(res.connection.workspace) || "default")];
    const [sid, url] = [(s.sid = `pi-${process.pid}-${pid}`), `${c.baseUrl}/mcp`];
    go({ type: "daemon", status: "connected" }, { baseUrl: c.baseUrl });
    const headers = opt({ "X-Piqado-Workspace": c.workspace, Authorization: c.token && `Bearer ${c.token}` });
    pi.registerMcpServer?.("piqado", { url, headers, protocol: "2026-07-28", exposure: "direct", timeout: 86400 });
    s.off.push(c.subscribeBoard(wrap(onB), (e) => go({ type: "daemon", status: { error: e.message } })));
    await (await syncB(), v2("project.upsert", { id: pid, name: pid, repo_root: c.workspace }))
      .then(() => v2("session.attach", { project_id: pid, session_id: sid, name: `pi (${pid})` }))
      .then(() => syncV2().then(() => s.off.push(c.subscribeV2({ project: pid }, wrap(onV2)))))
      .catch(() => {});
  };
  pi.on("session_start", (_e, ctx) => start(ctx));
  pi.on("session_tree", (_e, ctx) => start(ctx));
  pi.on("session_shutdown", () => teardown(true));
  pi.on("before_agent_start", async (ev, ctx) => {
    if (isChild((s.ctx = ctx))) return;
    if (s.conn && st.counts.open > 0) await syncB();
    const [n, cs] = [st.counts.open, st.questions.flatMap((q) => (q.status === "open" ? [q.code] : [])).join(", ")];
    const b = [s.conn && MCP_HINT, n > 0 && formatOpenQuestionsSystemPrompt(n, cs || `${n} open`)].filter(Boolean);
    if (b.length) return { systemPrompt: [ev.systemPrompt, ...b].filter(Boolean).join("\n\n") };
  });
  pi.on("tool_result", async ({ toolName: n }, ctx) => {
    if (isChild(ctx) || !n.startsWith("mcp__piqado__")) return;
    if (((s.ctx = ctx), await syncB(), /(todo_manage|task_activate|session_attach|sync_run)$/.test(n))) await syncV2();
  });
  pi.on("input", async (ev, ctx) => {
    const a = isChild((s.ctx = ctx)) ? undefined : readAddressed(ev.text);
    if (!a) return { action: "continue" };
    try {
      if (!s.conn) throw new Error(`${NC}. Run /piqado status to check daemon state.`);
      const eq = /^=\s*([\s\S]*)$/.exec(a.rest);
      const pick = readOptionAnswer(st.questions.find((i) => i.code === a.code)?.options?.length ?? 26, a.rest);
      const ans = eq ? eq[1].trim() : pick ? String.fromCharCode(65 + pick.option) : "";
      if (eq && !ans) throw new Error("Type your answer after the =, such as @Q1 = JSON lines");
      if (ans) await rpc("board.answer", opt({ code: a.code, answer: ans, notes: pick?.notes })).then(syncB);
      else await rpc("board.add_message", { code: a.code, from: "user", text: a.rest });
      if (ans && !st.counts.open) await rpc("board.send_plan", {}).catch(() => {});
    } catch (err) {
      (note((err as Error).message, "error"), ctx.ui.setEditorText(ev.text));
    }
    return { action: "handled" };
  });
  if (isChild()) return;
  pi.registerCommand?.("piqado", {
    description: "Inspect piqado status or focus, archive, or attach workspace board context",
    getArgumentCompletions: (p: string) => SUBS.filter((x) => x.value.startsWith(p.trim().toLowerCase())),
    handler: async (args, ctx) => {
      const [raw, code] = ((s.ctx = ctx), args.trim().split(/\s+/));
      const [sub, c, d] = [(raw || "status").toLowerCase(), s.conn, st.daemon];
      const dm = typeof d === "string" ? NC : "missing" in d ? d.missing : `piqado error: ${d.error}`;
      if (!c) return note(sub === "status" ? dm : NC, sub === "status" ? "warning" : "error");
      if (sub === "status") {
        const up = await Promise.all([c.health(), c.v2Health(), syncB(), syncV2()]).then((r) => r[0]?.ok || r[1]?.ok);
        const m = `piqado daemon ${up ? "running" : "unreachable"} (${c.baseUrl}) · ${st.counts.open} open, ${st.counts.blocking} blocking${st.todos.total ? ` · ${st.todos.open}/${st.todos.total} open todos` : ""}`;
        return note(m, up ? "info" : "warning");
      }
      if (/^(?:open|focus)$/.test(sub)) return void (await rpc("board.focus", opt({ workspace: c.workspace, code })));
      if (sub === "archive") {
        await rpc("board.archive", {});
        return (go({ type: "board", counts: Z, questions: [] }), note("Archived current piqado workspace board."));
      }
      if (sub === "context") {
        const rec = await rpc("board.get");
        const ls = [str(rec.summary), ...normQ(rec.questions).map(fq)].filter(Boolean).join("\n");
        const msg = { customType: "piqado-context", content: ls || "Board has no questions.", display: true };
        return (pi.sendMessage(msg, { triggerTurn: false }), note("Added piqado board context to this session."));
      }
      note("Usage: /piqado [status | open | archive | context]");
    },
  });
}
