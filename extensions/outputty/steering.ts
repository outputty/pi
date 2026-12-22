import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, watch as fsWatch, type FSWatcher } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Type } from "typebox";
import writeFileAtomic from "write-file-atomic";
import { OUTPUTTY_EVENTS as EV, type OutputtyDeps, type SteeringPort, type SteeringRule } from "../lib/deps.ts";
import { isRecord, isSubagentChild } from "../lib/shared.ts";
export const STEERING_TOOL_NAME = "steer_session" as const;
type Act = { action: "list" | "add" | "toggle" | "remove" | "clear"; rule?: string; index?: number; enabled?: boolean };
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const tryOr = <T>(fn: () => T, fb: T): T => {
  try {
    return fn();
  } catch {
    return fb;
  }
};
export const resolveGitCommonDir = (cwd?: string): string | null => {
  const r = cwd && spawnSync("git", ["-C", resolve(cwd), "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r && r.status === 0 ? r.stdout.toString("utf8").trim() || null : null;
};
export function normalizeRules(raw: unknown): SteeringRule[] {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.rules) ? raw.rules : []).flatMap((e) => {
    const text = clean(isRecord(e) ? e.text : e);
    return !text || seen.has(text) ? [] : (seen.add(text), [{ text, enabled: !isRecord(e) || e.enabled !== false }]);
  });
}
export const formatSteeringPromptBlock = (rules: readonly SteeringRule[], a = rules.filter((r) => r.enabled)) =>
  a.length
    ? `## Persistent User Steering Rules (Session-Wide)\nFollow these user-confirmed steering rules in addition to repository instructions:\n${a.map((r, i) => `${i + 1}. ${r.text}`).join("\n")}`
    : "";
function parseLegacyMarkdownRules(md: string): SteeringRule[] {
  const out: SteeringRule[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (m) out.push({ text: clean(m[2]), enabled: m[1].toLowerCase() === "x" });
  }
  return normalizeRules(out);
}
function migrateLegacyRepoRules(steeringDir: string, gitDir: string | null): SteeringRule[] {
  if (!gitDir) return [];
  const legacyHash = createHash("sha1").update(resolve(gitDir)).digest("hex").slice(0, 16);
  const ptr = join(steeringDir, "repos", `${legacyHash}.json`);
  if (!existsSync(ptr)) return [];
  const data = tryOr<Record<string, unknown> | null>(() => JSON.parse(readFileSync(ptr, "utf8")), null);
  const target = typeof data?.file === "string" ? data.file : typeof data?.path === "string" ? data.path : "";
  if (!target || !existsSync(target)) return [];
  return parseLegacyMarkdownRules(tryOr(() => readFileSync(target, "utf8"), ""));
}
export const createSteeringPort = (dir: () => string, env?: Record<string, string | undefined>): SteeringPort => {
  const baseDir = () => env?.OUTPUTTY_STEERING_DIR?.trim() || join(dir(), "steering");
  const gitByFile = new Map<string, string | null>();
  return {
    resolveFile(cwd) {
      const d = resolveGitCommonDir(cwd);
      const name = d
        ? `${createHash("sha256").update(resolve(d)).digest("hex").slice(0, 16)}.json`
        : cwd
          ? `cwd-${createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 16)}.json`
          : "default.json";
      const file = join(baseDir(), name);
      gitByFile.set(file, d);
      return file;
    },
    read(file) {
      if (existsSync(file)) return tryOr(() => normalizeRules(JSON.parse(readFileSync(file, "utf8"))), []);
      const migrated = migrateLegacyRepoRules(dirname(file), gitByFile.get(file) ?? null);
      if (migrated.length) {
        tryOr(() => {
          mkdirSync(dirname(file), { recursive: true });
          writeFileAtomic.sync(file, `${JSON.stringify(migrated, null, 2)}\n`, "utf8");
        }, undefined);
      }
      return migrated;
    },
    write(file, rules) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileAtomic.sync(file, `${JSON.stringify(normalizeRules(rules), null, 2)}\n`, "utf8");
    },
    watch(file, onChange) {
      let t: ReturnType<typeof setTimeout> | undefined;
      const w = tryOr<FSWatcher | undefined>(() => {
        mkdirSync(dirname(file), { recursive: true });
        return fsWatch(dirname(file), (_, f) => {
          if (!f || String(f) === basename(file)) (clearTimeout(t), (t = setTimeout(onChange, 50)).unref?.());
        }).on("error", () => {});
      }, undefined);
      return (w?.unref?.(), () => (clearTimeout(t), tryOr(() => w?.close(), undefined)));
    },
  };
};
export function attachSteering(pi: ExtensionAPI, deps: OutputtyDeps): void {
  const [b, st, CH] = [deps.bus, deps.steering, EV.STEERING_CHANGED];
  let [file, rules, stop]: [string, SteeringRule[], (() => void)?] = ["", [], undefined];
  const isChild = (c?: ExtensionContext) => isSubagentChild(c, deps.env);
  const emit = (l = rules.map((x) => ({ ...x }))) =>
    b.emit(CH, { file, rules: l, activeCount: l.filter((x) => x.enabled).length, totalCount: l.length });
  const sync = (n = file ? st.read(file) : []) => JSON.stringify(n) !== JSON.stringify(rules) && ((rules = n), emit());
  const bind = (ctx?: ExtensionContext, f = st.resolveFile(ctx?.cwd ?? process.cwd())) =>
    f === file && stop ? sync() : (stop?.(), (rules = st.read((file = f))), (stop = st.watch(file, sync)), emit());
  const save = (next: SteeringRule[]) => (st.write(file, (rules = normalizeRules(next))), emit());
  const offBus = b.on(CH, (raw) => {
    const p = isRecord(raw) ? raw : undefined;
    if (p && p.file === file && Array.isArray(p.rules)) rules = normalizeRules(p.rules);
  });
  const run = (p: Act): [string, Record<string, unknown>?, boolean?] => {
    if (p.action === "list") {
      const ls = rules.map((r, i) => `${i + 1}. [${r.enabled ? "x" : " "}] ${r.text}`).join("\n");
      const tok = Math.ceil(formatSteeringPromptBlock(rules).length / 4);
      return [
        ls ? `Persisted steering rules (${file}, ~${tok} tok):\n${ls}` : `No persisted steering rules (file: ${file}).`,
      ];
    }
    if (p.action === "clear") return (save([]), [`Cleared all steering rules in ${file}.`]);
    if (p.action === "add") {
      const c = clean(p.rule);
      if (!c || rules.some((r) => r.text === c && r.enabled))
        return [c ? `Steering rule already saved: "${c}"` : "Cannot add an empty steering rule.", { added: false }, !c];
      save([...rules.map((r) => (r.text === c ? { ...r, enabled: true } : r)), { text: c, enabled: true }]);
      return [`Saved steering rule: "${c}"`, { added: true }];
    }
    const i = Number.isInteger(p.index) ? p.index! - 1 : -1;
    if (!rules[i]) return [`No steering rule at index ${p.index}.`, undefined, true];
    const [{ text: old, enabled: was }, isTog] = [rules[i], p.action === "toggle"];
    const on = typeof p.enabled === "boolean" ? p.enabled : !was;
    save(isTog ? rules.map((r, k) => (k === i ? { ...r, enabled: on } : r)) : rules.filter((_, k) => k !== i));
    const toggled = { index: p.index, enabled: on };
    return isTog
      ? [`Steering rule #${p.index} is now ${on ? "enabled" : "disabled"}.`, { toggled }]
      : [`Removed steering rule #${p.index} from ${file}: "${old}"`, { removed: old }];
  };
  pi.on("session_start", (_e, c) => !isChild(c) && bind(c));
  pi.on("session_tree", (_e, c) => !isChild(c) && bind(c));
  pi.on("session_shutdown", () => ((offBus?.(), stop?.(), (stop = undefined)), undefined));
  pi.on("before_agent_start", (ev, c) => {
    const blk = formatSteeringPromptBlock(isChild(c) ? st.read(st.resolveFile(c.cwd)) : (bind(c), rules));
    if (blk) return { systemPrompt: ev.systemPrompt ? `${ev.systemPrompt}\n\n${blk}` : blk };
  });
  pi.on("session_before_compact", (ev, c) => {
    if (isChild(c)) return;
    bind(c);
    const blk = formatSteeringPromptBlock(rules);
    if (!blk) return;
    const cur = typeof ev.customInstructions === "string" ? ev.customInstructions : "";
    if (!cur.includes(blk)) ev.customInstructions = cur ? `${cur}\n\n${blk}` : blk;
  });
  if (isChild()) return;
  const txt = (text: string, details: object) => ({ content: [{ type: "text" as const, text }], details });
  pi.registerTool?.({
    name: STEERING_TOOL_NAME,
    label: "Session Steering",
    description: "Manage repo-scoped steering rules outside the codebase (list, add, toggle, remove, clear).",
    promptSnippet: "Persist confirmed steering rules outside the codebase across compactions",
    promptGuidelines: [
      "When the user gives a standing preference ('always ...', 'never ...', 'from now on ...'), confirm before calling `steer_session({ action: 'add', rule })`; in build sessions, log spotted traps directly.",
    ],
    parameters: Type.Object({
      action: Type.Union(["list", "add", "toggle", "remove", "clear"].map((v) => Type.Literal(v))),
      rule: Type.Optional(Type.String({ description: "Rule text for action='add'" })),
      index: Type.Optional(Type.Integer({ minimum: 1, description: "1-based index for toggle/remove" })),
      enabled: Type.Optional(Type.Boolean({ description: "Explicit state for toggle (omit to flip)" })),
    }),
    async execute(_id, rawParams, _sig, _upd, ctx) {
      if (isChild(ctx)) return txt("Subagents cannot manage steering rules.", { error: "subagent_disallowed" });
      const [text, extra] = (bind(ctx), run(rawParams as Act));
      return txt(text, { ...extra, file, rules: rules.map((r) => ({ ...r })), states: rules.map((r) => ({ ...r })) });
    },
  });
  pi.registerCommand?.("steer", {
    description: "Manage repo steering rules (/steer [add] <rule> | list | toggle <n> | remove <n> | clear)",
    handler: async (args, ctx) => {
      bind(ctx);
      const t = args.trim();
      const lower = t.toLowerCase();
      const m = /^(toggle|remove)\s+(.+)$/i.exec(t);
      const addM = /^add\s+([\s\S]+)$/i.exec(t);
      const a: Act = m
        ? { action: m[1].toLowerCase() as "toggle" | "remove", index: Number(m[2]) }
        : { action: "add", rule: addM ? addM[1].trim() : t };
      const [msg, , warn] = run(
        !t || lower === "list" ? { action: "list" } : lower === "clear" ? { action: "clear" } : a,
      );
      ctx.ui.notify(msg, warn ? "warning" : "info");
    },
  });
}
