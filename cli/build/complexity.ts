#!/usr/bin/env node
/** Computes deterministic diff-scoped AST complexity metrics and changed-function docstring gates. */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { isMain, print, runCli } from "../lib/cli.ts";
import { type ComplexityThresholds, DEFAULT_TS_EXTENSIONS, loadRepoSetup } from "../lib/setup.ts";

export type Visibility = "exported" | "internal";
export type DocstringStatus = "MISSING" | "STRIPPED" | "UNCHANGED" | "UPDATED";

export interface FunctionMetrics {
  cyclomatic: number;
  cognitive: number;
  nesting: number;
  loc: number;
}

export interface ParsedFunction {
  id: string;
  visibility: Visibility;
  docstring: string | null;
  metrics: FunctionMetrics;
  normalizedSource: string;
  startLine: number;
}

export interface ChangedFunctionReport {
  file: string;
  id: string;
  key: string;
  visibility: Visibility;
  before: FunctionMetrics;
  after: FunctionMetrics;
  deltas: FunctionMetrics;
  complexityStatus: "ok" | "minor_delta" | "large_delta" | "hotspot";
  breaches: string[];
  docstringStatus: DocstringStatus;
  docstringFailed: boolean;
}

export interface ComplexityReport {
  ok: boolean;
  diffRange: string;
  thresholds: ComplexityThresholds;
  changedFiles: string[];
  skippedFiles: string[];
  deletedFunctions: string[];
  functions: ChangedFunctionReport[];
  summary: {
    changedCount: number;
    warningCount: number;
    failureCount: number;
    hotspotBreaches: number;
    largeDeltaBreaches: number;
    missingDocstrings: number;
    strippedDocstrings: number;
  };
  text: string;
}

type AstNode = Record<string, any>;
type AstComment = { type: string; value: string; start: number; end: number };

const CODE_EXTS = new Set(DEFAULT_TS_EXTENSIONS);
const ZERO_METRICS: FunctionMetrics = { cyclomatic: 0, cognitive: 0, nesting: 0, loc: 0 };
const NESTING_NODES = new Set([
  "IfStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "SwitchStatement",
  "CatchClause",
  "ConditionalExpression",
]);
const FUNCTION_NODES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const BRANCH_NODES = new Set([
  "IfStatement",
  "ConditionalExpression",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "CatchClause",
]);

function isCodeFile(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  return dot !== -1 && CODE_EXTS.has(filePath.slice(dot).toLowerCase());
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index++) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function lineOfOffset(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lineStarts[mid] <= offset) low = mid + 1;
    else high = mid - 1;
  }
  return high + 1;
}

function findAttachedDocstring(source: string, comments: readonly AstComment[], anchorStart: number): string | null {
  let candidate: AstComment | undefined;
  for (const comment of comments) {
    if (comment.end > anchorStart) break;
    candidate = comment;
  }
  if (!candidate || candidate.type !== "Block" || !candidate.value.startsWith("*")) return null;
  const gap = source.slice(candidate.end, anchorStart);
  if (gap.trim().length > 0) return null;
  const normalized = candidate.value
    .slice(1)
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trimEnd())
    .join("\n")
    .trim();
  return normalized.length > 0 ? normalized : null;
}

function measureFunctionMetrics(fnNode: AstNode, lineStarts: readonly number[]): FunctionMetrics {
  let cyclomatic = 1;
  let cognitive = 0;
  let maxNesting = 0;

  const visit = (node: unknown, nesting: number, parentLogicalOp: string | null, isElseIf: boolean): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, nesting, null, false);
      return;
    }
    const ast = node as AstNode;
    const type = typeof ast.type === "string" ? ast.type : "";
    if (!type) return;

    if (ast !== fnNode && FUNCTION_NODES.has(type)) {
      visit(ast.body, nesting + 1, null, false);
      return;
    }

    if (BRANCH_NODES.has(type)) cyclomatic += 1;
    else if (type === "SwitchCase" && ast.test !== null) cyclomatic += 1;
    else if (
      type === "LogicalExpression" &&
      (ast.operator === "&&" || ast.operator === "||" || ast.operator === "??")
    ) {
      cyclomatic += 1;
      if (ast.operator !== parentLogicalOp) cognitive += 1;
    }

    if (type === "IfStatement") {
      cognitive += isElseIf ? 1 : 1 + nesting;
      const nextNesting = nesting + 1;
      if (nextNesting > maxNesting) maxNesting = nextNesting;
      visit(ast.test, nesting, null, false);
      visit(ast.consequent, nextNesting, null, false);
      if (ast.alternate) {
        if (ast.alternate.type === "IfStatement") {
          visit(ast.alternate, nesting, null, true);
        } else {
          cognitive += 1;
          visit(ast.alternate, nextNesting, null, false);
        }
      }
      return;
    }

    if (NESTING_NODES.has(type)) {
      cognitive += 1 + nesting;
      const nextNesting = nesting + 1;
      if (nextNesting > maxNesting) maxNesting = nextNesting;
      for (const key of Object.keys(ast)) {
        if (key === "type" || key === "start" || key === "end") continue;
        visit(ast[key], nextNesting, null, false);
      }
      return;
    }

    const nextLogical = type === "LogicalExpression" ? String(ast.operator ?? "") : null;
    for (const key of Object.keys(ast)) {
      if (key === "type" || key === "start" || key === "end") continue;
      visit(ast[key], nesting, nextLogical, false);
    }
  };

  visit(fnNode.body ?? fnNode, 0, null, false);
  const startLine = lineOfOffset(lineStarts, Number(fnNode.start ?? 0));
  const endLine = lineOfOffset(lineStarts, Math.max(Number(fnNode.end ?? 0) - 1, Number(fnNode.start ?? 0)));
  return {
    cyclomatic,
    cognitive,
    nesting: maxNesting,
    loc: Math.max(1, endLine - startLine + 1),
  };
}

function collectExportedNames(body: readonly AstNode[]): Set<string> {
  const exported = new Set<string>();
  for (const stmt of body) {
    if (stmt.type === "ExportNamedDeclaration") {
      for (const spec of stmt.specifiers ?? []) {
        if (spec.local?.name) exported.add(String(spec.local.name));
      }
    } else if (stmt.type === "ExportDefaultDeclaration" && stmt.declaration?.type === "Identifier") {
      exported.add(String(stmt.declaration.name));
    }
  }
  return exported;
}

function propertyName(keyNode: AstNode | undefined): string {
  if (!keyNode) return "<anonymous>";
  if (keyNode.type === "Identifier") return String(keyNode.name);
  if (keyNode.type === "Literal") return String(keyNode.value);
  return "<computed>";
}

/**
 * Parses one source file in a single AST pass to extract function metrics, visibility, and docstrings.
 *
 * @example
 * const parsed = parseFunctionsInSource("src/example.ts", "export function run() { return 1; }");
 */
export function parseFunctionsInSource(filePath: string, source: string): { ok: boolean; functions: ParsedFunction[] } {
  const parsed = parseSync(filePath, source);
  if (parsed.errors.length > 0) return { ok: false, functions: [] };

  const comments = (parsed.comments ?? []) as AstComment[];
  const lineStarts = buildLineStarts(source);
  const body = (parsed.program?.body ?? []) as AstNode[];
  const exportedNames = collectExportedNames(body);
  const functions: ParsedFunction[] = [];

  const recordFunction = (id: string, fnNode: AstNode, anchorStart: number, isExported: boolean): void => {
    const startLine = lineOfOffset(lineStarts, Number(fnNode.start ?? 0));
    const docstring = findAttachedDocstring(source, comments, anchorStart);
    const metrics = measureFunctionMetrics(fnNode, lineStarts);
    const rawSlice = source.slice(Number(fnNode.start ?? 0), Number(fnNode.end ?? 0));
    functions.push({
      id,
      visibility: isExported ? "exported" : "internal",
      docstring,
      metrics,
      normalizedSource: rawSlice.replace(/\r\n/g, "\n").trim(),
      startLine,
    });
  };

  const inspectClass = (classNode: AstNode, anchorStart: number, isExported: boolean): void => {
    const className = classNode.id?.name ? String(classNode.id.name) : "AnonymousClass";
    const classElements = (classNode.body?.body ?? []) as AstNode[];
    for (const element of classElements) {
      if (element.type === "MethodDefinition" && element.value && FUNCTION_NODES.has(element.value.type)) {
        const name = `${className}.${propertyName(element.key)}`;
        recordFunction(name, element.value, Number(element.start ?? anchorStart), isExported);
      } else if (element.type === "PropertyDefinition" && element.value && FUNCTION_NODES.has(element.value.type)) {
        const name = `${className}.${propertyName(element.key)}`;
        recordFunction(name, element.value, Number(element.start ?? anchorStart), isExported);
      }
    }
  };

  for (const stmt of body) {
    const isExportDecl = stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration";
    const decl = isExportDecl ? stmt.declaration : stmt;
    if (!decl) continue;
    const anchorStart = Number(stmt.start ?? decl.start ?? 0);

    if (decl.type === "FunctionDeclaration") {
      const name = decl.id?.name ? String(decl.id.name) : `default@${lineOfOffset(lineStarts, anchorStart)}`;
      recordFunction(name, decl, anchorStart, isExportDecl || exportedNames.has(name));
    } else if (decl.type === "VariableDeclaration") {
      const declarators = (decl.declarations ?? []) as AstNode[];
      for (const declarator of declarators) {
        if (declarator.id?.type === "Identifier" && declarator.init && FUNCTION_NODES.has(declarator.init.type)) {
          const name = String(declarator.id.name);
          const varAnchor = declarators.length === 1 ? anchorStart : Number(declarator.start ?? anchorStart);
          recordFunction(name, declarator.init, varAnchor, isExportDecl || exportedNames.has(name));
        }
      }
    } else if (decl.type === "ClassDeclaration") {
      const className = decl.id?.name ? String(decl.id.name) : "";
      inspectClass(decl, anchorStart, isExportDecl || (className ? exportedNames.has(className) : false));
    }
  }

  functions.sort((leftFn, rightFn) =>
    leftFn.startLine !== rightFn.startLine ? leftFn.startLine - rightFn.startLine : leftFn.id < rightFn.id ? -1 : 1,
  );
  return { ok: true, functions };
}

function resolveBaseRef(cwd: string, base: string): string {
  const originRef = `origin/${base}`;
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", originRef], { cwd, stdio: "pipe" });
    return originRef;
  } catch {
    return base;
  }
}

function readGitFile(cwd: string, ref: string, filePath: string): string | null {
  try {
    return execFileSync("git", ["show", `${ref}:${filePath}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

function listChangedFiles(cwd: string, diffRange: string): string[] {
  const out = execFileSync("git", ["diff", "--name-only", "--no-renames", diffRange], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort((leftFile, rightFile) => (leftFile < rightFile ? -1 : leftFile > rightFile ? 1 : 0));
}

function evaluateFunction(
  file: string,
  beforeFn: ParsedFunction | undefined,
  afterFn: ParsedFunction,
  thresholds: ComplexityThresholds,
): ChangedFunctionReport {
  const before = beforeFn?.metrics ?? ZERO_METRICS;
  const after = afterFn.metrics;
  const deltas: FunctionMetrics = {
    cyclomatic: after.cyclomatic - before.cyclomatic,
    cognitive: after.cognitive - before.cognitive,
    nesting: after.nesting - before.nesting,
    loc: after.loc - before.loc,
  };

  const hotspotBreaches: string[] = [];
  if (after.cyclomatic > thresholds.hotspot.cyclomatic)
    hotspotBreaches.push(`cyclomatic > ${thresholds.hotspot.cyclomatic}`);
  if (after.cognitive > thresholds.hotspot.cognitive)
    hotspotBreaches.push(`cognitive > ${thresholds.hotspot.cognitive}`);
  if (after.nesting > thresholds.hotspot.nesting) hotspotBreaches.push(`nesting > ${thresholds.hotspot.nesting}`);
  if (after.loc > thresholds.hotspot.loc) hotspotBreaches.push(`loc > ${thresholds.hotspot.loc}`);

  const deltaBreaches: string[] = [];
  if (deltas.cyclomatic > thresholds.delta.cyclomaticDelta)
    deltaBreaches.push(`cyclomaticDelta > ${thresholds.delta.cyclomaticDelta}`);
  if (deltas.cognitive > thresholds.delta.cognitiveDelta)
    deltaBreaches.push(`cognitiveDelta > ${thresholds.delta.cognitiveDelta}`);
  if (deltas.nesting > thresholds.delta.nestingDelta)
    deltaBreaches.push(`nestingDelta > ${thresholds.delta.nestingDelta}`);
  if (deltas.loc > thresholds.delta.locDelta) deltaBreaches.push(`locDelta > ${thresholds.delta.locDelta}`);

  const hasMinorPositive = deltas.cyclomatic > 0 || deltas.cognitive > 0 || deltas.nesting > 0 || deltas.loc > 0;
  const complexityStatus: ChangedFunctionReport["complexityStatus"] =
    hotspotBreaches.length > 0
      ? "hotspot"
      : deltaBreaches.length > 0
        ? "large_delta"
        : hasMinorPositive
          ? "minor_delta"
          : "ok";
  const breaches = hotspotBreaches.length > 0 ? hotspotBreaches : deltaBreaches;

  const beforeDoc = beforeFn?.docstring ?? null;
  const afterDoc = afterFn.docstring;
  let docstringStatus: DocstringStatus;
  if (afterDoc === null) docstringStatus = beforeDoc === null ? "MISSING" : "STRIPPED";
  else if (beforeDoc === afterDoc) docstringStatus = "UNCHANGED";
  else docstringStatus = "UPDATED";

  return {
    file,
    id: afterFn.id,
    key: `${file}#${afterFn.id}`,
    visibility: afterFn.visibility,
    before,
    after,
    deltas,
    complexityStatus,
    breaches,
    docstringStatus,
    docstringFailed: docstringStatus === "MISSING" || docstringStatus === "STRIPPED",
  };
}

function formatDelta(value: number): string {
  return value >= 0 ? `+${value}` : `${value}`;
}

function formatComplexityTag(entry: ChangedFunctionReport): string {
  if (entry.complexityStatus === "hotspot") return ` [FAIL: hotspot breach (${entry.breaches.join(", ")})]`;
  if (entry.complexityStatus === "large_delta") return ` [FAIL: large delta breach (${entry.breaches.join(", ")})]`;
  if (entry.complexityStatus === "minor_delta") return " [WARN: minor delta]";
  return "";
}

function formatDocstringTag(status: DocstringStatus): string {
  if (status === "MISSING") return "MISSING [FAIL: docstring required]";
  if (status === "STRIPPED") return "STRIPPED [FAIL: docstring stripped]";
  if (status === "UNCHANGED") return "UNCHANGED [REVIEW: verify accuracy]";
  return "UPDATED [REVIEW: semantic audit]";
}

/** Formats a deterministic human-readable complexity and docstring report. */
export function formatComplexityReport(report: Omit<ComplexityReport, "text">): string {
  const lines = [`Complexity & docstring delta (${report.diffRange}):`];
  if (report.functions.length === 0) {
    lines.push("- (no changed JS/TS functions)");
  } else {
    for (const fn of report.functions) {
      const metricsStr =
        `cyclomatic ${fn.before.cyclomatic} -> ${fn.after.cyclomatic} (${formatDelta(fn.deltas.cyclomatic)}), ` +
        `cognitive ${fn.before.cognitive} -> ${fn.after.cognitive} (${formatDelta(fn.deltas.cognitive)}), ` +
        `nesting ${fn.before.nesting} -> ${fn.after.nesting} (${formatDelta(fn.deltas.nesting)}), ` +
        `loc ${fn.before.loc} -> ${fn.after.loc} (${formatDelta(fn.deltas.loc)})`;
      lines.push(
        `- ${fn.key} (${fn.visibility}): ${metricsStr}${formatComplexityTag(fn)} | docstring: ${formatDocstringTag(fn.docstringStatus)}`,
      );
    }
  }
  const { summary } = report;
  const failParts: string[] = [];
  if (summary.largeDeltaBreaches > 0) failParts.push(`${summary.largeDeltaBreaches} large delta`);
  if (summary.hotspotBreaches > 0) failParts.push(`${summary.hotspotBreaches} hotspot`);
  if (summary.missingDocstrings > 0) failParts.push(`${summary.missingDocstrings} missing docstring`);
  if (summary.strippedDocstrings > 0) failParts.push(`${summary.strippedDocstrings} stripped docstring`);
  const failDetail = failParts.length > 0 ? ` (${failParts.join(", ")})` : "";
  lines.push(
    `Summary: ${summary.changedCount} changed function(s), ${summary.warningCount} warning(s), ${summary.failureCount} failure(s)${failDetail}`,
  );
  lines.push(`Exit code: ${report.ok ? 0 : 1}`);
  return lines.join("\n");
}

/**
 * Analyzes git diff complexity deltas and changed-function docstrings between base and HEAD.
 *
 * @example
 * const report = analyzeComplexity({ base: "main", cwd: process.cwd() });
 */
export function analyzeComplexity(opts: { base: string; cwd?: string; since?: string }): ComplexityReport {
  const cwd = resolve(opts.cwd || process.cwd());
  const thresholds = loadRepoSetup(cwd).complexity;
  const baseRef = opts.since ? opts.since : resolveBaseRef(cwd, opts.base);
  const diffRange = opts.since ? `${baseRef}..HEAD` : `${baseRef}...HEAD`;
  const changedFiles = listChangedFiles(cwd, diffRange);
  const skippedFiles: string[] = [];
  const deletedFunctions: string[] = [];
  const functions: ChangedFunctionReport[] = [];

  for (const file of changedFiles) {
    if (!isCodeFile(file)) {
      skippedFiles.push(file);
      continue;
    }
    const headSource = readGitFile(cwd, "HEAD", file);
    if (headSource === null) {
      skippedFiles.push(file);
      continue;
    }
    const headParsed = parseFunctionsInSource(file, headSource);
    if (!headParsed.ok) {
      skippedFiles.push(file);
      continue;
    }

    const baseSource = readGitFile(cwd, baseRef, file);
    const baseParsed = baseSource !== null ? parseFunctionsInSource(file, baseSource) : { ok: true, functions: [] };
    if (!baseParsed.ok) {
      skippedFiles.push(file);
      continue;
    }

    const baseMap = new Map<string, ParsedFunction>();
    for (const baseFn of baseParsed.functions) baseMap.set(baseFn.id, baseFn);
    const headIds = new Set<string>();

    for (const headFn of headParsed.functions) {
      headIds.add(headFn.id);
      const baseFn = baseMap.get(headFn.id);
      if (baseFn && baseFn.normalizedSource === headFn.normalizedSource && baseFn.docstring === headFn.docstring) {
        continue;
      }
      functions.push(evaluateFunction(file, baseFn, headFn, thresholds));
    }

    for (const baseFn of baseParsed.functions) {
      if (!headIds.has(baseFn.id)) deletedFunctions.push(`${file}#${baseFn.id}`);
    }
  }

  let hotspotBreaches = 0;
  let largeDeltaBreaches = 0;
  let missingDocstrings = 0;
  let strippedDocstrings = 0;
  let warningCount = 0;
  let failureCount = 0;

  for (const fn of functions) {
    if (fn.complexityStatus === "hotspot") {
      hotspotBreaches += 1;
      failureCount += 1;
    } else if (fn.complexityStatus === "large_delta") {
      largeDeltaBreaches += 1;
      failureCount += 1;
    } else if (fn.complexityStatus === "minor_delta") {
      warningCount += 1;
    }
    if (fn.docstringStatus === "MISSING") {
      missingDocstrings += 1;
      failureCount += 1;
    } else if (fn.docstringStatus === "STRIPPED") {
      strippedDocstrings += 1;
      failureCount += 1;
    }
  }

  const ok = failureCount === 0;
  const partial: Omit<ComplexityReport, "text"> = {
    ok,
    diffRange,
    thresholds,
    changedFiles,
    skippedFiles,
    deletedFunctions,
    functions,
    summary: {
      changedCount: functions.length,
      warningCount,
      failureCount,
      hotspotBreaches,
      largeDeltaBreaches,
      missingDocstrings,
      strippedDocstrings,
    },
  };
  return { ...partial, text: formatComplexityReport(partial) };
}

export const command = {
  meta: { name: "complexity", description: "Run deterministic diff-scoped complexity and docstring gate" },
  args: {
    base: { type: "string" as const, description: "Base branch name (defaults to main)" },
    feature: { type: "string" as const, description: "Feature branch alias for --base" },
    cwd: { type: "string" as const, description: "Worktree directory" },
    since: { type: "string" as const, description: "Previous HEAD SHA for incremental diff" },
    json: { type: "boolean" as const, description: "Print structured JSON instead of text report" },
  },
  run({ args }: { args: Record<string, any> }) {
    const base = String(args.base || args.feature || "main");
    const report = analyzeComplexity({ base, cwd: args.cwd, since: args.since });
    if (args.json) print(report);
    else console.log(report.text);
    if (!report.ok) process.exitCode = 1;
  },
};

if (isMain(import.meta.url)) await runCli(command);
