#!/usr/bin/env node
/** Stateful orchestrator for depth-N branching Mega Fan-Out research and review. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { init as initLexer, parse as parseImports } from "es-module-lexer";
import picomatch from "picomatch";
import { globSync } from "tinyglobby";
import { isMain, print, runCli } from "../lib/cli.ts";
import { writeJsonAtomic } from "../lib/fs.ts";
import { loadRepoSetup, resolveAgentConfig } from "../lib/setup.ts";
import { analyzeComplexity, attachLspCallers, type ComplexityReport } from "../build/complexity.ts";

await initLexer;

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
  model?: string;
  thinking?: string;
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
  complexity?: { ok: boolean; summary: ComplexityReport["summary"]; text: string };
}

export interface AdvanceItem {
  nodeId: string;
  findings: Finding[];
  surfaced?: SurfacedTarget[];
}

const DEFAULT_DEPTH = 2;
const CODE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const SKIP_DIRS = ["node_modules", ".git", ".worktrees", "dist", "build", "coverage", "tmp"];
const IGNORE_GLOBS = SKIP_DIRS.map((d) => `${d}/**`);

const normKey = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** Summarizes top-level non-hidden directories in `cwd` using `tinyglobby`. */
export function summarizeRepoStructure(cwd: string): string[] {
  const root = resolve(cwd);
  try {
    return globSync("*", {
      cwd: root,
      onlyDirectories: true,
      expandDirectories: false,
      ignore: [...SKIP_DIRS, ".*"],
    })
      .map((d) => `${d.replace(/\/+$/, "")}/`)
      .sort();
  } catch {
    return [];
  }
}

function listCodeFiles(root: string): string[] {
  try {
    return globSync("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", {
      cwd: root,
      onlyFiles: true,
      ignore: IGNORE_GLOBS,
    }).sort();
  } catch {
    return [];
  }
}

function expandAllowedPaths(cwd: string, patterns: readonly string[], codeFiles: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of patterns) {
    const p = raw.trim();
    if (!p) continue;
    if (existsSync(resolve(cwd, p))) {
      out.add(p);
      continue;
    }
    const isMatch = picomatch(p, { dot: false });
    const matched = codeFiles.filter((f) => isMatch(f));
    if (matched.length > 0) {
      for (const m of matched) out.add(m);
      continue;
    }
    const globbed = globSync(p, { cwd, onlyFiles: true, ignore: IGNORE_GLOBS });
    for (const g of globbed) out.add(g);
  }
  return [...out].sort();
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

/** Builds bidirectional import adjacency (imports + importedBy) using `es-module-lexer` and `stripTypeScriptTypes`. */
export function buildImportGraph(cwd: string): {
  imports: Map<string, Set<string>>;
  importedBy: Map<string, Set<string>>;
} {
  const root = resolve(cwd);
  const files = listCodeFiles(root);
  const imports = new Map<string, Set<string>>();
  const importedBy = new Map<string, Set<string>>();

  for (const f of files) {
    let text = "";
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      continue;
    }
    const isTs = TS_EXTS.has(f.slice(f.lastIndexOf(".")));
    let jsSource = text;
    if (isTs) {
      try {
        jsSource = stripTypeScriptTypes(text, { mode: "strip" });
      } catch {
        continue;
      }
    }
    let parsed: ReturnType<typeof parseImports>[0] = [];
    try {
      [parsed] = parseImports(jsSource);
    } catch {
      continue;
    }
    for (const imp of parsed) {
      const spec = imp.specifier;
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

/** Expands seed file paths by 1 hop along both `imports` and `importedBy`. */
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

/** Builds the scoped prompt for a fan-out research or review subagent node. */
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
  complexityText?: string,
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
  const complexitySection = complexityText ? `\n\nDeterministic complexity & docstring report:\n${complexityText}` : "";
  return [
    `Mega Fan-Out (${mode}, ${traversal}) Level ${level} — Topic: ${topic}`,
    repoLine + `Target: ${title}`,
    `Question: ${question}`,
    pathRule,
    sweepRule,
    complexitySection,
    "",
    "Rules:",
    ...extraRules,
    "- Cite file:line or a runnable command for EVERY finding (unverified claims are discarded).",
    '- End with a JSON block under `FAN_OUT_JSON`: `{"findings":[{"summary":"...","source":"path:line","check":"..."}],"surfaced":[{"key":"kebab-id","title":"...","question":"...","paths":["path/to/file.ts"],"evidence":"path:line"}]}`.',
  ].join("\n");
}

/** Creates a fan-out node with its configured agent specification. */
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
  target: {
    key: string;
    title: string;
    question: string;
    allowedPaths: string[];
    scope?: string;
    parentId?: string;
    complexityText?: string;
  },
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
      ...(model ? { model } : {}),
      ...(thinking ? { thinking } : {}),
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
        target.complexityText,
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
  writeJsonAtomic(statePath, state);
}

/** Computes complexity summary for review-mode fan-out when `base` is provided. */
function computeReviewComplexity(mode: FanOutMode, base: string | undefined, cwd: string) {
  if (mode !== "review" || !base) return { text: undefined, patch: {} as { complexity?: FanOutState["complexity"] } };
  const result = analyzeComplexity({ base, cwd });
  const complexity = { ok: result.ok, summary: result.summary, text: result.text };
  return { text: result.text, patch: { complexity } as { complexity?: FanOutState["complexity"] } };
}

/** Initializes a branching Mega Fan-Out state file and returns Level 1 agent specs. */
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
  const setup = loadRepoSetup(cwd);
  const agentCfg = resolveAgentConfig(setup, agentType);
  const roleCfg = resolveAgentConfig(setup, mode === "review" ? "reviewer" : "researcher");
  const researcherCfg = resolveAgentConfig(setup, "researcher");
  const depth = opts.depth ?? DEFAULT_DEPTH;
  const model = opts.model ?? (agentCfg.model || roleCfg.model || researcherCfg.model || "");
  const thinking = opts.thinking ?? (agentCfg.thinking || roleCfg.thinking || researcherCfg.thinking || "");
  const codeFiles = listCodeFiles(cwd);
  const defaultPaths = opts.scopes?.length ? expandAllowedPaths(cwd, opts.scopes, codeFiles) : diffFiles;
  const complexity = computeReviewComplexity(mode, opts.base, cwd);

  const nodes = axes.map((ax, i) => {
    const expanded = expandAllowedPaths(cwd, [ax], codeFiles);
    const allowedPaths = expanded.length > 0 ? expanded : defaultPaths;
    return makeNode(mode, agentType, traversal, repoStructure, 1, i + 1, opts.topic, model, thinking, {
      key: ax,
      title: ax,
      question: ax,
      allowedPaths,
      complexityText: complexity.text,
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
    ...complexity.patch,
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
    ...complexity.patch,
    agents: nodes.map((n) => n.agent),
  };
}

/** Updates depth/model/thinking/traversal on pending fan-out nodes. */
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
      if (state.model) n.agent.model = state.model;
      else delete n.agent.model;
      if (state.thinking) n.agent.thinking = state.thinking;
      else delete n.agent.thinking;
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

/** Advances fan-out state with completed node findings and generates next-level agent specs. */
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

const stateArg = { state: { type: "string" as const, required: true, description: "State JSON file path" } };
const cwdArg = { cwd: { type: "string" as const, description: "Repository directory" } };

export const command = {
  meta: { name: "fan-out", description: "Depth-N branching Mega Fan-Out orchestrator" },
  subCommands: {
    init: {
      meta: { name: "init", description: "Initialize fan-out state and Level 1 agent specs" },
      args: {
        ...stateArg,
        ...cwdArg,
        base: { type: "string" as const, description: "Base branch for git diff" },
        topic: { type: "string" as const, required: true, description: "Research or review topic" },
        mode: { type: "string" as const, description: "research | review" },
        agent: { type: "string" as const, description: "scout | reviewer | reviewer-neon" },
        depth: { type: "string" as const, description: "Maximum fan-out depth" },
        model: { type: "string" as const, description: "Model override" },
        thinking: { type: "string" as const, description: "Thinking level" },
        axes: { type: "string" as const, description: "Comma-separated axes" },
        axis: { type: "string" as const, multiple: true, description: "Axis or path/glob (repeatable)" },
        scope: { type: "string" as const, multiple: true, description: "Allowed scope path/glob (repeatable)" },
        horizontal: { type: "boolean" as const, description: "Enable horizontal sweep mode" },
      },
      async run({ args }: { args: Record<string, any> }) {
        const axes = [
          ...((args.axis as string[] | undefined) ?? []),
          ...(args.axes ? String(args.axes).split(",") : []),
        ]
          .map((s) => s.trim())
          .filter(Boolean);
        const res = initFanOut({
          statePath: String(args.state),
          cwd: args.cwd,
          base: args.base,
          topic: String(args.topic ?? ""),
          axes,
          scopes: (args.scope as string[] | undefined) ?? [],
          mode: (args.mode as FanOutMode | undefined) ?? "research",
          agentType: args.agent as FanOutAgentType | undefined,
          horizontal: Boolean(args.horizontal),
          depth: parsePositiveInt(args.depth, DEFAULT_DEPTH, "--depth"),
          model: args.model,
          thinking: args.thinking,
        });
        if (res.mode === "review" && args.base && res.complexity) {
          const cwd = resolve(args.cwd || process.cwd());
          const enriched = await attachLspCallers(cwd, analyzeComplexity({ base: String(args.base), cwd }));
          res.complexity = { ok: enriched.ok, summary: enriched.summary, text: enriched.text };
        }
        print(res);
      },
    },
    config: {
      meta: { name: "config", description: "Update depth, model, thinking, or traversal on pending nodes" },
      args: {
        ...stateArg,
        depth: { type: "string" as const, description: "Maximum fan-out depth" },
        model: { type: "string" as const, description: "Model override" },
        thinking: { type: "string" as const, description: "Thinking level" },
        horizontal: { type: "boolean" as const, description: "Enable horizontal sweep mode" },
      },
      run({ args }: { args: Record<string, any> }) {
        print(
          configFanOut(String(args.state), {
            depth: args.depth !== undefined ? parsePositiveInt(args.depth, DEFAULT_DEPTH, "--depth") : undefined,
            model: args.model,
            thinking: args.thinking,
            ...(args.horizontal ? { horizontal: true } : {}),
          }),
        );
      },
    },
    advance: {
      meta: { name: "advance", description: "Advance fan-out state with completed node findings" },
      args: {
        ...stateArg,
        input: { type: "string" as const, description: "JSON findings file (reads stdin if omitted)" },
      },
      run({ args }: { args: Record<string, any> }) {
        const raw = args.input ? readFileSync(String(args.input), "utf8") : readFileSync(0, "utf8");
        print(advanceFanOut(String(args.state), JSON.parse(raw) as AdvanceItem[]));
      },
    },
    deps: {
      meta: { name: "deps", description: "Expand bidirectional import dependencies for file paths" },
      args: {
        ...cwdArg,
        file: { type: "string" as const, multiple: true, required: true, description: "File path (repeatable)" },
      },
      run({ args }: { args: Record<string, any> }) {
        const files = ((args.file as string[] | undefined) ?? []).filter(Boolean);
        if (files.length === 0) throw new Error("at least one --file <path> is required");
        print(expandBidirectionalDeps(args.cwd || process.cwd(), files));
      },
    },
    status: {
      meta: { name: "status", description: "Inspect current fan-out state summary" },
      args: stateArg,
      run({ args }: { args: Record<string, any> }) {
        const s = readState(String(args.state));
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
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
