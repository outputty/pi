#!/usr/bin/env node
/** Checks machine/pi config for outputty and with --write adds missing entries. */
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMain, print, runCli } from "../lib/cli.ts";
import { loadRepoSetup, type RepoSetup } from "../lib/setup.ts";
import { run } from "../lib/shell.ts";

type Runner = (command: string, args: readonly string[]) => string | null;
const CONFIG_ENTRIES: Record<string, Record<string, unknown>> = JSON.parse(
  '{"auth.json":{"claude-bridge.type":"api_key","claude-bridge.key":"not-used","claude-bridge.env.CLAUDE_CODE_SAFE_MODE":"1"},"settings.json":{"hideThinkingBlock":false},"subagents.json":{"backgroundByDefault":true,"defaultJoinMode":"smart","workflowsEnabled":false,"schedulingEnabled":false,"maxSubagentDepth":2,"maxConcurrentNested":0,"toolDescriptionMode":"compact","fallbackSubagent":"none","widgetMode":"all"}}',
);
const readCommand: Runner = (cmd, args) => {
  try {
    return run(cmd, args);
  } catch {
    return null;
  }
};

/**
 * Collects unique model identifiers configured in `.pi/setup.json`.
 *
 * @example
 * const models = collectConfiguredModels(loadRepoSetup());
 */
export function collectConfiguredModels(setup: RepoSetup): string[] {
  const a = Object.entries(setup?.models ?? {}).map(([k, v]) => (k === "thinking" ? "" : v));
  const raw = [...a, ...Object.values(setup?.agents ?? {}).map((v: any) => v?.model)];
  return [...new Set(raw.filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim()))];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function hasListedModel(o: string, s: string): boolean {
  const i = s.indexOf("/");
  return i < 0 ? o.includes(s) : new RegExp(`^${esc(s.slice(0, i))}\\s+${esc(s.slice(i + 1))}\\b`, "m").test(o);
}

function readMachineChecks(cwd: string, runner: Runner = readCommand) {
  const out = (c: string, a: string[]) => runner(c, a) ?? "";
  const herdrOk = /^pi: current\b/m.test(out("herdr", ["integration", "status"]));
  const rows: Array<[string, boolean, string]> = [
    ["pi package @outputty/pi", out("pi", ["list"]).includes("npm:@outputty/pi"), "pi install npm:@outputty/pi"],
    ["herdr pi integration", herdrOk, "herdr integration install pi"],
  ];
  const configured = collectConfiguredModels(loadRepoSetup(cwd));
  if (configured.length) {
    const models = out("pi", ["--list-models"]);
    const fix = (m: string) => `configure/login provider for ${m} in pi (or adjust .pi/setup.json)`;
    for (const m of configured) rows.push([`model ${m}`, hasListedModel(models, m), fix(m)]);
  }
  return rows.map(([check, ok, fix]) => ({ check, ok, fix }));
}

const getAt = (o: any, k: string) => k.split(".").reduce((n, p) => (n && typeof n === "object" ? n[p] : undefined), o);
const setAt = (o: Record<string, any>, k: string, v: unknown) => {
  const p = k.split(".");
  p.slice(0, -1).reduce<Record<string, any>>((n, part) => (n[part] ??= {}), o)[p.at(-1)!] = v;
};

function readConfigObject(path: string): Record<string, any> {
  if (!existsSync(path)) return {};
  const raw = readFileSync(path, "utf8").trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Invalid JSON in ${path}: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON object in ${path}: expected top-level object`);
  }
  return parsed as Record<string, any>;
}

function syncConfig(agentDir: string, write: boolean) {
  return Object.entries(CONFIG_ENTRIES).flatMap(([file, entries]) => {
    const path = join(agentDir, file);
    const data = readConfigObject(path);
    const missing = write ? Object.entries(entries).filter(([k]) => getAt(data, k) === undefined) : [];
    if (missing.length) {
      mkdirSync(dirname(path), { recursive: true });
      if (existsSync(path)) copyFileSync(path, `${path}.bak`);
      for (const [k, v] of missing) setAt(data, k, v);
      writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    }
    return Object.entries(entries).map(([key, value]) => {
      const cur = getAt(data, key);
      const state = cur === undefined ? "missing" : isDeepStrictEqual(cur, value) ? "ok" : "differs";
      return { file, key, state, value };
    });
  });
}

const PKG_ROOT = resolve(import.meta.dirname, "../..");
const RULE_LINKS: Record<string, string> = { "AGENTS.md": "system/rules.md", "rules.json": "templates/rules.json" };

function syncRuleLinks(agentDir: string, link: boolean) {
  return Object.entries(RULE_LINKS).map(([file, srcRel]) => {
    const target = join(agentDir, file);
    const source = join(PKG_ROOT, srcRel);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isSymbolicLink()) return { file, source, state: "conflict" as const };
      if (existsSync(target)) {
        const state = realpathSync(target) === realpathSync(source) ? ("ok" as const) : ("differs" as const);
        return { file, source, state };
      }
      if (!link) return { file, source, state: "broken" as const };
      unlinkSync(target);
      symlinkSync(source, target);
      return { file, source, state: "linked" as const };
    }
    if (!link) return { file, source, state: "missing" as const };
    mkdirSync(agentDir, { recursive: true });
    symlinkSync(source, target);
    return { file, source, state: "linked" as const };
  });
}

/**
 * Checks machine/pi config for outputty and optionally writes missing defaults or symlinks.
 *
 * @example
 * const res = orchestrateInitCheck({ write: false, link: true, cwd: process.cwd() });
 */
export function orchestrateInitCheck(
  opts: { write?: boolean; link?: boolean; agentDir?: string; cwd?: string; runner?: Runner } = {},
) {
  const [cwd, dir] = [resolve(opts.cwd ?? process.cwd()), opts.agentDir ?? getAgentDir()];
  return {
    machine: readMachineChecks(cwd, opts.runner),
    config: syncConfig(dir, !!opts.write),
    links: syncRuleLinks(dir, !!opts.link),
  };
}

export const command = {
  meta: { name: "check", description: "Check machine/pi config for outputty" },
  args: {
    write: { type: "boolean" as const, description: "Write missing config entries" },
    link: { type: "boolean" as const, description: "Create missing AGENTS.md and rules.json symlinks" },
    cwd: { type: "string" as const, description: "Repository directory" },
  },
  run({ args }: { args: { write?: boolean; link?: boolean; cwd?: string } }) {
    print(orchestrateInitCheck({ write: Boolean(args.write), link: Boolean(args.link), cwd: args.cwd }));
  },
};

if (isMain(import.meta.url)) await runCli(command);
