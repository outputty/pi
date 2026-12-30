#!/usr/bin/env node
/** Captures read-only build friction events and validates scoped rule health. */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { validateRuleFiles } from "../lib/rules.ts";
import { commonDir } from "../lib/shell.ts";

export type FrictionAction = "delete" | "simplify" | "add";

export type FrictionEntry = {
  timestamp: string;
  ticket?: string;
  area: string;
  kind: string;
  summary: string;
  paths: string[];
  proof?: string;
  target?: string;
  action?: FrictionAction;
  mechanical?: string;
};

export type FrictionCluster = {
  area: string;
  kind: string;
  summary: string;
  count: number;
  tickets: string[];
  paths: string[];
  entries: FrictionEntry[];
};

/** Returns the shared `<git-common-dir>/outputty-feed/friction.jsonl` path. */
export function frictionLogPath(root: string): string {
  return join(commonDir({ cwd: resolve(root) }), "outputty-feed", "friction.jsonl");
}

/** Appends one friction entry to the shared repo feed without dirtying the worktree. */
export function logFriction(root: string, entry: Omit<FrictionEntry, "timestamp">): FrictionEntry {
  const file = frictionLogPath(root);
  mkdirSync(dirname(file), { recursive: true });
  const record: FrictionEntry = { timestamp: new Date().toISOString(), ...entry };
  appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  return record;
}

/** Reads all valid JSONL friction entries from the shared repo feed. */
export function readFriction(root: string): FrictionEntry[] {
  const file = frictionLogPath(root);
  if (!existsSync(file)) return [];
  const out: FrictionEntry[] = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Partial<FrictionEntry>;
      if (parsed && typeof parsed.summary === "string" && typeof parsed.area === "string")
        out.push({
          timestamp: String(parsed.timestamp ?? ""),
          ...(parsed.ticket ? { ticket: String(parsed.ticket) } : {}),
          area: parsed.area,
          kind: String(parsed.kind ?? "friction"),
          summary: parsed.summary,
          paths: Array.isArray(parsed.paths) ? parsed.paths.map(String) : [],
          ...(parsed.proof ? { proof: String(parsed.proof) } : {}),
          ...(parsed.target ? { target: String(parsed.target) } : {}),
          ...(parsed.action ? { action: parsed.action } : {}),
          ...(parsed.mechanical ? { mechanical: String(parsed.mechanical) } : {}),
        });
    } catch {
      /* ignore malformed line */
    }
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Groups recurring friction entries with `count >= minCount`. */
export function clusterFriction(entries: readonly FrictionEntry[], minCount = 2): FrictionCluster[] {
  const map = new Map<string, FrictionCluster>();
  for (const e of entries) {
    const key = `${norm(e.area)}|${norm(e.kind)}|${norm(e.summary)}`;
    let c = map.get(key);
    if (!c) {
      c = { area: e.area, kind: e.kind, summary: e.summary, count: 0, tickets: [], paths: [], entries: [] };
      map.set(key, c);
    }
    c.count++;
    if (e.ticket && !c.tickets.includes(e.ticket)) c.tickets.push(e.ticket);
    for (const p of e.paths) if (!c.paths.includes(p)) c.paths.push(p);
    c.entries.push(e);
  }
  return [...map.values()].filter((c) => c.count >= minCount).sort((a, b) => b.count - a.count);
}

const splitCsv = (v?: string) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const logCommand = {
  meta: { name: "log", description: "Append a build friction event to shared friction.jsonl" },
  args: {
    cwd: { type: "string", description: "Repo or worktree path" },
    ticket: { type: "string", description: "Ticket number" },
    area: { type: "string", description: "Subsystem or rule area", required: true },
    kind: { type: "string", description: "Friction kind (user-correction, halt-repeat, tool-failure, stale-doc)" },
    summary: { type: "string", description: "Short normalized friction summary", required: true },
    paths: { type: "string", description: "Comma-separated repo-relative paths" },
    proof: { type: "string", description: "Concrete proof or citation" },
    target: { type: "string", description: "Candidate rule file or lint target" },
    action: { type: "string", description: "Candidate action (delete, simplify, add)" },
    mechanical: { type: "string", description: "Mechanical check kind (rg-zero, oxlint, test)" },
  },
  run({ args }: { args: Record<string, string | undefined> }) {
    const root = resolve(args.cwd || process.cwd());
    const entry = logFriction(root, {
      ...(args.ticket ? { ticket: args.ticket } : {}),
      area: args.area!,
      kind: args.kind || "friction",
      summary: args.summary!,
      paths: splitCsv(args.paths),
      ...(args.proof ? { proof: args.proof } : {}),
      ...(args.target ? { target: args.target } : {}),
      ...(args.action ? { action: args.action as FrictionAction } : {}),
      ...(args.mechanical ? { mechanical: args.mechanical } : {}),
    });
    print({ ok: true, file: frictionLogPath(root), entry });
  },
};

const listCommand = {
  meta: { name: "list", description: "List recurring friction clusters and rule validation issues" },
  args: {
    cwd: { type: "string", description: "Repo or worktree path" },
    "min-count": { type: "string", description: "Minimum occurrences to surface (default 2)" },
  },
  run({ args }: { args: Record<string, string | undefined> }) {
    const root = resolve(args.cwd || process.cwd());
    const minCount = Math.max(1, Number(args["min-count"] || 2) || 2);
    const entries = readFriction(root);
    const clusters = clusterFriction(entries, minCount);
    const ruleIssues = validateRuleFiles(root);
    print({ totalEntries: entries.length, minCount, clusters, ruleIssues });
  },
};

const validateCommand = {
  meta: { name: "validate", description: "Validate .pi/rules/**/*.md globs and 3 KB byte caps" },
  args: { cwd: { type: "string", description: "Repo or worktree path" } },
  run({ args }: { args: Record<string, string | undefined> }) {
    const root = resolve(args.cwd || process.cwd());
    const issues = validateRuleFiles(root);
    print({ ok: issues.length === 0, issues });
    if (issues.length) process.exit(1);
  },
};

export const command = {
  meta: { name: "friction", description: "Log and cluster build friction and validate scoped rules" },
  subCommands: { log: logCommand, list: listCommand, validate: validateCommand },
};

if (isMain(import.meta.url)) await runCli(command as any);
