#!/usr/bin/env node
/** Stateful orchestrator for depth-N branching Mega Fan-Out research and review. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { cli, isMain, print } from "../../build/scripts/lib/shell.ts";

export type FanOutMode = "research" | "review";
export type FanOutAgentType = "scout" | "reviewer" | "reviewer-neon";
export type FanOutTraversal = "import-graph" | "horizontal";

export interface Finding {
  summary: string;
  source: string;
  check?: string;
  severity?: "high" | "medium" | "low";
  fix?: string;
}

export interface SurfacedTarget {
  key: string;
  title: string;
  question: string;
  scope?: string;
  paths?: string[];
  evidence?: string;
}

export interface AgentSpec {
  subagent_type: FanOutAgentType;
  model: string;
  thinking: string;
  name: string;
  description: string;
  allowedPaths: string[];
  prompt: string;
}

export interface FanOutNode {
  id: string;
  level: number;
  parentId?: string;
  key: string;
  title: string;
  allowedPaths: string[];
  status: "pending" | "completed";
  agent: AgentSpec;
  findings: Finding[];
}

export interface FanOutState {
  mode: FanOutMode;
  agentType: FanOutAgentType;
  traversal: FanOutTraversal;
  cwd: string;
  base?: string;
  repoStructure: string[];
  topic: string;
  depth: number;
  model: string;
  thinking: string;
  level: number;
  done: boolean;
  reason?: "converged" | "depth_reached";
  seenKeys: string[];
  nodes: FanOutNode[];
}

export interface AdvanceItem {
  nodeId: string;
  findings: Finding[];
  surfaced?: SurfacedTarget[];
}

const DEFAULT_DEPTH = 2;
const DEFAULT_MODEL = "hydrogen";
const DEFAULT_THINKING = "medium";
const CODE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SKIP_DIRS = new Set(["node_modules", ".git", ".worktrees", "dist", "build", "coverage", "tmp"]);

const normKey = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export function summarizeRepoStructure(cwd: string): string[] {
  const root = resolve(cwd);
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith("."))
      .map((e) => `${e.name}/`)
      .sort();
  } catch {
    return [];
  }
}

function listCodeFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (CODE_EXTS.some((ext) => e.name.endsWith(ext))) out.push(relative(root, full).replace(/\\/g, "/"));
    }
  };
  walk(root);
  return out;
}

function resolveImport(root: string, fromRel: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(root, dirname(fromRel), spec);
  const candidates = [
    base,
    ...CODE_EXTS.map((ext) => `${base}${ext}`),
    ...CODE_EXTS.map((ext) => join(base, `index${ext}`)),
  ];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return relative(root, c).replace(/\\/g, "/");
  }
  return null;
}

/** Builds bidirectional import adjacency (imports + importedBy) for relative module imports. */
export function buildImportGraph(cwd: string): {
  imports: Map<string, Set<string>>;
  importedBy: Map<string, Set<string>>;
} {
  const root = resolve(cwd);
  const files = listCodeFiles(root);
  const imports = new Map<string, Set<string>>();
  const importedBy = new Map<string, Set<string>>();
  const re =
    /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;

  for (const f of files) {
    let text = "";
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      continue;
    }
    for (const m of text.matchAll(re)) {
      const spec = m[1] || m[2] || m[3];
      if (!spec) continue;
      const target = resolveImport(root, f, spec);
      if (!target) continue;
      if (!imports.has(f)) imports.set(f, new Set());
      if (!importedBy.has(target)) importedBy.set(target, new Set());
      imports.get(f)!.add(target);
      importedBy.get(target)!.add(f);
    }
  }
  return { imports, importedBy };
}

export function expandBidirectionalDeps(
  cwd: string,
  seeds: readonly string[],
  graph = buildImportGraph(cwd),
): { imports: string[]; importedBy: string[]; combined: string[] } {
  const imp = new Set<string>();
  const by = new Set<string>();
  const combined = new Set<string>();
  for (const raw of seeds) {
    const s = raw.replace(/:\d+.*$/, "").replace(/^\.\//, "");
    if (!s) continue;
    combined.add(s);
    for (const t of graph.imports.get(s) ?? []) {
      imp.add(t);
      combined.add(t);
    }
    for (const t of graph.importedBy.get(s) ?? []) {
      by.add(t);
      combined.add(t);
    }
  }
  return { imports: [...imp].sort(), importedBy: [...by].sort(), combined: [...combined].sort() };
}

function gitDiffFiles(cwd: string, base: string): string[] {
  try {
    const out = execFileSync("git", ["diff", "--name-only", `origin/${base}...HEAD`], {
      cwd: resolve(cwd),
      encoding: "utf8",
      stdio: "pipe",
    });
    return out
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function buildPrompt(
  mode: FanOutMode,
  traversal: FanOutTraversal,
  repoStructure: string[],
  level: number,
  topic: string,
  title: string,
  question: string,
  allowedPaths: string[],
  scope?: string,
): string {
  const repoLine = repoStructure.length ? `Repo structure: ${repoStructure.join(", ")}\n` : "";
  const pathRule = allowedPaths.length
    ? `Allowed paths/globs (STRICT — inspect ONLY these paths, never read unrelated files): ${allowedPaths.join(", ")}`
    : scope
      ? `Allowed scope (STRICT — inspect ONLY this scope): ${scope}`
      : "Allowed scope: git diff / target axis only.";
  const sweepRule =
    traversal === "horizontal"
      ? "Horizontal sweep (opt-in): you may inspect sibling modules across the repo to find parallel patterns."
      : level === 1
        ? "Import-graph mode (Level 1): audit ONLY the diff/target paths listed above; do NOT look at code outside them."
        : "Import-graph mode (1 hop): audit ONLY the bidirectional dependency paths (imports + importedBy) listed above; do NOT look at unrelated code.";
  const extraRules =
    mode === "review"
      ? [
          "- Edit nothing, create no mcp__piqado__todo_manage items, and spawn no subagents.",
          "- Include `severity` and `fix` for each finding, plus a runnable `check`.",
        ]
      : ["- Spawn no subagents of your own."];
  return [
    `Mega Fan-Out (${mode}, ${traversal}) Level ${level} — Topic: ${topic}`,
    repoLine + `Target: ${title}`,
    `Question: ${question}`,
    pathRule,
    sweepRule,
    "",
    "Rules:",
    ...extraRules,
    "- Cite file:line or a runnable command for EVERY finding (unverified claims are discarded).",
    '- End with a JSON block under `FAN_OUT_JSON`: `{"findings":[{"summary":"...","source":"path:line","check":"..."}],"surfaced":[{"key":"kebab-id","title":"...","question":"...","paths":["path/to/file.ts"],"evidence":"path:line"}]}`.',
  ].join("\n");
}

function makeNode(
  mode: FanOutMode,
  agentType: FanOutAgentType,
  traversal: FanOutTraversal,
  repoStructure: string[],
  level: number,
  index: number,
  topic: string,
  model: string,
  thinking: string,
  target: { key: string; title: string; question: string; allowedPaths: string[]; scope?: string; parentId?: string },
): FanOutNode {
  const id = `L${level}-${index}`;
  const slug = normKey(target.key || target.title).slice(0, 28) || id.toLowerCase();
  return {
    id,
    level,
    ...(target.parentId ? { parentId: target.parentId } : {}),
    key: normKey(target.key || target.title),
    title: target.title,
    allowedPaths: target.allowedPaths,
    status: "pending",
    agent: {
      subagent_type: agentType,
      model,
      thinking,
      name: `${id.toLowerCase()}-${slug}`,
      description: `${id}: ${target.title}`.slice(0, 48),
      allowedPaths: target.allowedPaths,
      prompt: buildPrompt(
        mode,
        traversal,
        repoStructure,
        level,
        topic,
        target.title,
        target.question,
        target.allowedPaths,
        target.scope,
      ),
    },
    findings: [],
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
  return n;
}

function readState(statePath: string): FanOutState {
  return JSON.parse(readFileSync(statePath, "utf8")) as FanOutState;
}

function writeState(statePath: string, state: FanOutState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileAtomic.sync(statePath, JSON.stringify(state, null, 2) + "\n");
}

export function initFanOut(opts: {
  statePath: string;
  cwd?: string;
  base?: string;
  topic: string;
  axes: string[];
  scopes?: string[];
  mode?: FanOutMode;
  agentType?: FanOutAgentType;
  horizontal?: boolean;
  depth?: number;
  model?: string;
  thinking?: string;
}) {
  if (!opts.topic.trim()) throw new Error("--topic is required");
  const cwd = resolve(opts.cwd || process.cwd());
  const diffFiles = opts.base ? gitDiffFiles(cwd, opts.base) : [];
  const axes = opts.axes.length ? opts.axes : diffFiles.length ? diffFiles : [];
  if (axes.length === 0) throw new Error("at least one --axis/--axes item or --base with git diff files is required");

  const mode: FanOutMode = opts.mode ?? "research";
  const agentType: FanOutAgentType = opts.agentType ?? (mode === "review" ? "reviewer" : "scout");
  const traversal: FanOutTraversal = opts.horizontal ? "horizontal" : "import-graph";
  const repoStructure = summarizeRepoStructure(cwd);
  const depth = opts.depth ?? DEFAULT_DEPTH;
  const model = opts.model || DEFAULT_MODEL;
  const thinking = opts.thinking || DEFAULT_THINKING;
  const defaultPaths = opts.scopes?.length ? opts.scopes : diffFiles;

  const nodes = axes.map((ax, i) => {
    const allowedPaths = existsSync(resolve(cwd, ax)) ? [ax] : defaultPaths;
    return makeNode(mode, agentType, traversal, repoStructure, 1, i + 1, opts.topic, model, thinking, {
      key: ax,
      title: ax,
      question: ax,
      allowedPaths,
    });
  });

  const state: FanOutState = {
    mode,
    agentType,
    traversal,
    cwd,
    ...(opts.base ? { base: opts.base } : {}),
    repoStructure,
    topic: opts.topic,
    depth,
    model,
    thinking,
    level: 1,
    done: false,
    seenKeys: nodes.map((n) => n.key),
    nodes,
  };
  writeState(opts.statePath, state);
  return {
    statePath: opts.statePath,
    mode,
    agentType,
    traversal,
    repoStructure,
    level: 1,
    depth,
    model,
    thinking,
    agents: nodes.map((n) => n.agent),
  };
}

export function configFanOut(
  statePath: string,
  updates: { depth?: number; model?: string; thinking?: string; horizontal?: boolean },
) {
  const state = readState(statePath);
  if (updates.depth !== undefined) state.depth = updates.depth;
  if (updates.model) state.model = updates.model;
  if (updates.thinking) state.thinking = updates.thinking;
  if (updates.horizontal !== undefined) state.traversal = updates.horizontal ? "horizontal" : "import-graph";
  let updatedPending = 0;
  for (const n of state.nodes) {
    if (n.status === "pending") {
      n.agent.model = state.model;
      n.agent.thinking = state.thinking;
      updatedPending++;
    }
  }
  writeState(statePath, state);
  return {
    level: state.level,
    depth: state.depth,
    traversal: state.traversal,
    model: state.model,
    thinking: state.thinking,
    updatedPending,
  };
}

export function advanceFanOut(statePath: string, items: AdvanceItem[]) {
  const state = readState(statePath);
  const seen = new Set(state.seenKeys);
  const rejectedFindings: Array<{ nodeId: string; summary: string }> = [];
  const nextTargets: Array<SurfacedTarget & { parentId: string; allowedPaths: string[] }> = [];
  const skippedDuplicates: string[] = [];
  const traversal = state.traversal ?? "import-graph";
  const graph = traversal === "import-graph" ? buildImportGraph(state.cwd || process.cwd()) : undefined;

  for (const item of items) {
    const node = state.nodes.find((n) => n.id === item.nodeId);
    if (!node) throw new Error(`unknown nodeId: ${item.nodeId}`);
    node.status = "completed";
    for (const f of item.findings ?? []) {
      if (!f.source?.trim()) rejectedFindings.push({ nodeId: node.id, summary: f.summary });
      else node.findings.push(f);
    }
    for (const s of item.surfaced ?? []) {
      const k = normKey(s.key || s.title);
      if (!k || seen.has(k)) {
        if (k) skippedDuplicates.push(k);
        continue;
      }
      seen.add(k);
      const seeds = [...(s.paths ?? []), ...(s.evidence ? [s.evidence] : []), ...node.allowedPaths];
      const allowedPaths =
        traversal === "import-graph" && seeds.length > 0
          ? expandBidirectionalDeps(state.cwd || process.cwd(), seeds, graph).combined
          : (s.paths ?? node.allowedPaths);
      nextTargets.push({ ...s, key: k, parentId: node.id, allowedPaths });
    }
  }
  state.seenKeys = [...seen];

  if (state.level >= state.depth || nextTargets.length === 0) {
    state.done = true;
    state.reason = nextTargets.length === 0 ? "converged" : "depth_reached";
    writeState(statePath, state);
    const validatedFindings = state.nodes.flatMap((n) =>
      n.findings.map((f) => ({ level: n.level, nodeId: n.id, target: n.title, ...f })),
    );
    return {
      done: true,
      reason: state.reason,
      level: state.level,
      depth: state.depth,
      skippedDuplicates,
      rejectedFindings,
      totalFindings: validatedFindings.length,
      validatedFindings,
    };
  }

  const nextLevel = state.level + 1;
  const mode = state.mode ?? "research";
  const agentType = state.agentType ?? (mode === "review" ? "reviewer" : "scout");
  const newNodes = nextTargets.map((t, i) =>
    makeNode(
      mode,
      agentType,
      traversal,
      state.repoStructure ?? [],
      nextLevel,
      i + 1,
      state.topic,
      state.model,
      state.thinking,
      t,
    ),
  );
  state.level = nextLevel;
  state.nodes.push(...newNodes);
  writeState(statePath, state);
  return {
    done: false,
    level: nextLevel,
    depth: state.depth,
    traversal,
    model: state.model,
    thinking: state.thinking,
    skippedDuplicates,
    rejectedFindings,
    agents: newNodes.map((n) => n.agent),
  };
}

function usage(): void {
  console.log(`Usage: fan-out.ts <init|config|advance|deps|status> [options]
  init     --state <file> --topic <text> [--cwd <dir>] [--base <branch>] [--mode research|review] [--agent scout|reviewer|reviewer-neon] [--horizontal] [--depth 2] [--model hydrogen] [--thinking medium] [--axis <text>...] [--scope <glob/path>...]
  config   --state <file> [--depth <n>] [--model <m>] [--thinking <t>] [--horizontal]
  advance  --state <file> [--input <json-file>]   (reads stdin if --input omitted)
  deps     [--cwd <dir>] --file <path>...
  status   --state <file>`);
}

if (isMain(import.meta.url)) {
  const { positionals, values } = cli(
    "state cwd base topic mode agent depth model thinking axes input",
    "horizontal",
    "axis scope file",
  );
  const cmd = positionals[0];
  if (values.help || !cmd) {
    usage();
    process.exit(values.help ? 0 : 2);
  }
  if (cmd === "deps") {
    const files = ((values.file as string[] | undefined) ?? []).filter(Boolean);
    if (files.length === 0) throw new Error("at least one --file <path> is required");
    print(expandBidirectionalDeps(values.cwd || process.cwd(), files));
    process.exit(0);
  }
  const statePath = values.state;
  if (!statePath) throw new Error("--state <file> is required");

  if (cmd === "init") {
    const axes = [
      ...((values.axis as string[] | undefined) ?? []),
      ...(values.axes ? String(values.axes).split(",") : []),
    ]
      .map((s) => s.trim())
      .filter(Boolean);
    print(
      initFanOut({
        statePath,
        cwd: values.cwd,
        base: values.base,
        topic: values.topic ?? "",
        axes,
        scopes: (values.scope as string[] | undefined) ?? [],
        mode: (values.mode as FanOutMode | undefined) ?? "research",
        agentType: values.agent as FanOutAgentType | undefined,
        horizontal: Boolean(values.horizontal),
        depth: parsePositiveInt(values.depth, DEFAULT_DEPTH, "--depth"),
        model: values.model,
        thinking: values.thinking,
      }),
    );
  } else if (cmd === "config") {
    print(
      configFanOut(statePath, {
        depth: values.depth !== undefined ? parsePositiveInt(values.depth, DEFAULT_DEPTH, "--depth") : undefined,
        model: values.model,
        thinking: values.thinking,
        ...(values.horizontal ? { horizontal: true } : {}),
      }),
    );
  } else if (cmd === "advance") {
    const raw = values.input ? readFileSync(values.input, "utf8") : readFileSync(0, "utf8");
    print(advanceFanOut(statePath, JSON.parse(raw) as AdvanceItem[]));
  } else if (cmd === "status") {
    const s = readState(statePath);
    print({
      mode: s.mode,
      traversal: s.traversal,
      level: s.level,
      depth: s.depth,
      model: s.model,
      thinking: s.thinking,
      done: s.done,
      reason: s.reason,
      seenKeys: s.seenKeys.length,
      pending: s.nodes.filter((n) => n.status === "pending").length,
      completed: s.nodes.filter((n) => n.status === "completed").length,
    });
  } else {
    throw new Error(`unknown subcommand: ${cmd}`);
  }
}
