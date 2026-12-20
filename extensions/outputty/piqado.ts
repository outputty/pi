import { EventSource, type EventSourceConstructor, type FetchLikeResponse } from "eventsource";
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PiqadoConnection, PiqadoEvent, PiqadoPort } from "../lib/deps.ts";
import { isRecord } from "../lib/shared.ts";
export const DEFAULT_PIQADO_URL = "http://127.0.0.1:4191";
export const INSTALL_INSTRUCTIONS =
  "Install piqado (e.g. `cargo install piqado` or download from https://github.com/outputty/piqado) so `piqado` is on your PATH, then run `/piqado status` or restart Pi.";
type Env = Record<string, string | undefined>;
type Net = { fetchImpl?: FetchLike; eventSourceImpl?: EventSourceConstructor };
type PBase = Net & { baseUrl?: string; dataDir?: string; env?: Env; timeoutMs?: number; pollIntervalMs?: number };
type PHooks = { spawnDaemon?: (p?: string) => Promise<SpawnResult>; readToken?: (d?: string) => string | undefined };
export type FetchLike = typeof fetch;
export type SpawnResult = { ok: true } | { ok: false; missing?: string; error?: string };
export type PiqadoConnectionOptions = Net & { baseUrl: string; workspace: string; token?: string };
export type PiqadoPortOptions = PBase & PHooks;
const BOARD_EVS =
  "message board_updated board_archived question_asked question_final question_changed question_undone question_reopened question_dropped summary_steer context_request";
const V2_EVS = "message session.state session.active_task task.upserted todo.upserted todo.deleted resync_required";
const tryOr = <T>(fn: () => T, fb: T): T => {
  try {
    return fn();
  } catch {
    return fb;
  }
};
const errMsg = (b: Record<string, unknown>, fb: string) =>
  [b.message, b.error, isRecord(b.error) && b.error.message].find((v): v is string => typeof v === "string") ?? fb;
const healthGet = (url: string, f: FetchLike): Promise<Record<string, unknown> | null> =>
  f(url, { signal: AbortSignal.timeout(1500) })
    .then((r) => (r.ok ? r.json().catch(() => ({})) : null))
    .then((b) => (b && isRecord(b) ? b : b ? {} : null))
    .catch(() => null);
export const canonicalWorkspace = (cwd: string): string => tryOr(() => realpathSync(cwd), cwd);
export const resolveBaseUrl = (env: Env = process.env) => (env.PIQADO_URL || DEFAULT_PIQADO_URL).replace(/\/+$/, "");
export const defaultDataDir = (p: NodeJS.Platform = process.platform, e: Env = process.env, h = homedir()) => {
  const sub = p === "win32" ? e.LOCALAPPDATA || join(h, "AppData/Local") : e.XDG_DATA_HOME || join(h, ".local/share");
  return join(p === "darwin" ? join(h, "Library/Application Support") : sub, "piqado");
};
export const readBearerToken = (dir = defaultDataDir(), env: Env = process.env): string | undefined =>
  env.PIQADO_TOKEN?.trim() ||
  ["token", "daemon.token"].map((n) => tryOr(() => readFileSync(join(dir, n), "utf8").trim(), "")).find(Boolean);
export const spawnPiqadoDaemon = (port?: string): Promise<SpawnResult> =>
  new Promise((res) => {
    let done = false;
    const end = (r: SpawnResult) => !done && ((done = true), res(r));
    const fail = (e: NodeJS.ErrnoException) =>
      end(e.code === "ENOENT" ? { ok: false, missing: INSTALL_INSTRUCTIONS } : { ok: false, error: e.message });
    try {
      const c = spawn("piqado", port ? ["daemon", "--port", port] : ["daemon"], { detached: true, stdio: "ignore" });
      c.once("error", fail).once("spawn", () => (c.unref(), end({ ok: true })));
    } catch (e) {
      fail(e as NodeJS.ErrnoException);
    }
  });
export function createPiqadoConnection(opts: PiqadoConnectionOptions): PiqadoConnection {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const { workspace, token, fetchImpl: f = fetch, eventSourceImpl: ES = EventSource } = opts;
  const hdrs: Record<string, string> = { "X-Piqado-Workspace": workspace };
  if (token) hdrs.Authorization = `Bearer ${token}`;
  const call = async <T>(path: string, method: string, params: Record<string, unknown>, v2?: boolean): Promise<T> => {
    const headers = { ...hdrs, "Content-Type": "application/json" };
    const res = await f(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify({ method, params }) });
    const body = ((r: unknown) => (isRecord(r) ? r : {}))(await res.json().catch(() => ({})));
    if (!res.ok || (v2 ? body.ok !== true : Boolean(body.error)))
      throw new Error(errMsg(body, `piqado${v2 ? " v2" : ""} RPC ${method} failed (${res.status})`));
    return (v2 ? (body.data ?? {}) : "result" in body ? body.result : body) as T;
  };
  const openSse = (url: string, evs: string, onEv: (e: PiqadoEvent) => void, onErr?: (e: Error) => void) => {
    const es = new ES(url, {
      fetch: (u, i) => f(String(u), { ...i, headers: { ...i.headers, ...hdrs } }) as Promise<FetchLikeResponse>,
    });
    for (const n of evs.split(" "))
      es.addEventListener(n, (r) => {
        const { data: d, lastEventId: id } = r as MessageEvent;
        const p = tryOr<unknown>(() => JSON.parse(String(d ?? "")), undefined);
        const data = p === undefined ? { raw: String(d ?? "") } : isRecord(p) ? p : { value: p };
        onEv({ type: n === "message" && typeof data.type === "string" ? data.type : n, ...(id ? { id } : {}), data });
      });
    return ((es.onerror = (ev) => onErr?.(new Error(ev.message || `SSE error (${url})`))), () => es.close());
  };
  return {
    baseUrl,
    workspace,
    ...(token ? { token } : {}),
    rpc<T = Record<string, unknown>>(m: string, p: Record<string, unknown> = {}) {
      const k = m.startsWith("board.") && m !== "board.status" ? "workspace_dir" : "workspace";
      return call<T>("/rpc", m, { ...("workspace" in p || "workspace_dir" in p ? {} : { [k]: workspace }), ...p });
    },
    v2Rpc: <T = Record<string, unknown>>(m: string, p: Record<string, unknown> = {}) => call<T>("/v2/rpc", m, p, true),
    health: async () => ((await healthGet(`${baseUrl}/health`, f)) ? { ok: true } : null),
    async v2Health() {
      const d = await healthGet(`${baseUrl}/v2/health`, f);
      if (!d) return null;
      const v = typeof d.version === "string" ? { version: d.version } : {};
      return { ok: d.ok === true, ...v, ...(typeof d.latest_seq === "number" ? { latest_seq: d.latest_seq } : {}) };
    },
    subscribeBoard: (a, b) => openSse(`${baseUrl}/events?workspace=${encodeURIComponent(workspace)}`, BOARD_EVS, a, b),
    subscribeV2(sc, a, b) {
      const q = new URLSearchParams(Object.entries(sc).filter((e): e is [string, string] => Boolean(e[1])));
      return openSse(`${baseUrl}/v2/events${q.size ? `?${q}` : ""}`, V2_EVS, a, b);
    },
  };
}
export const createPiqadoPort = (opts: PiqadoPortOptions = {}): PiqadoPort => ({
  async connect(rawWs) {
    const { env = process.env, fetchImpl = fetch, timeoutMs = 3000, pollIntervalMs = 150, eventSourceImpl } = opts;
    const baseUrl = (opts.baseUrl || resolveBaseUrl(env)).replace(/\/+$/, "");
    const ok = () => healthGet(`${baseUrl}/health`, fetchImpl);
    if (!(await ok())) {
      const port = URL.canParse(baseUrl) ? new URL(baseUrl).port || undefined : undefined;
      const r = await (opts.spawnDaemon ?? spawnPiqadoDaemon)(port);
      if (!r.ok) {
        const err = ("error" in r ? r.error : undefined) || "Failed to start piqado daemon";
        return "missing" in r && r.missing ? { ok: false, missing: r.missing } : { ok: false, error: err };
      }
      for (const end = Date.now() + timeoutMs; !(await ok());) {
        const msg = `piqado daemon did not become healthy at ${baseUrl} within ${timeoutMs}ms`;
        if (Date.now() >= end) return { ok: false, error: msg };
        await new Promise((res) => setTimeout(res, pollIntervalMs));
      }
    }
    const dir = opts.dataDir || defaultDataDir(process.platform, env);
    const [token, workspace] = [(opts.readToken ?? ((d) => readBearerToken(d, env)))(dir), canonicalWorkspace(rawWs)];
    return { ok: true, connection: createPiqadoConnection({ baseUrl, workspace, token, fetchImpl, eventSourceImpl }) };
  },
});
