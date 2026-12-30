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
type MetricCounters = { cyclomatic: number; cognitive: number; maxNesting: number };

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
const LOGICAL_OPS = new Set(["&&", "||", "??"]);

/** Checks whether a file extension is supported by the JS/TS AST parser. */
function isCodeFile(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  return dot !== -1 && CODE_EXTS.has(filePath.slice(dot).toLowerCase());
}

/** Builds a sorted table of line-start character offsets for fast offset-to-line lookup. */
function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index++) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

/** Maps a character offset to its 1-based line number using binary search. */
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

/** Extracts the JSDoc block immediately preceding `anchorStart`, or `null` if absent. */
function findAttachedDocstring(source: string, comments: readonly AstComment[], anchorStart: number): string | null {
  let candidate: AstComment | undefined;
  for (const comment of comments) {
    if (comment.end > anchorStart) break;
    candidate = comment;
  }
  if (!candidate || candidate.type !== "Block" || !candidate.value.startsWith("*")) return null;
  if (source.slice(candidate.end, anchorStart).trim().length > 0) return null;
  const normalized = candidate.value
    .slice(1)
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trimEnd())
    .join("\n")
    .trim();
  return normalized.length > 0 ? normalized : null;
}

/** Visits child AST properties of a node while skipping metadata keys. */
function visitChildKeys(
  ast: AstNode,
  nesting: number,
  nextLogical: string | null,
  visitFn: (node: unknown, nesting: number, parentLogicalOp: string | null, isElseIf: boolean) => void,
): void {
  for (const key of Object.keys(ast)) {
    if (key === "type" || key === "start" || key === "end") continue;
    visitFn(ast[key], nesting, nextLogical, false);
  }
}

/** Updates cyclomatic and cognitive counters for branch and logical AST nodes. */
function countBranchNode(ast: AstNode, type: string, counters: MetricCounters, parentLogicalOp: string | null): void {
  if (BRANCH_NODES.has(type)) {
    counters.cyclomatic += 1;
    return;
  }
  if (type === "SwitchCase" && ast.test !== null) {
    counters.cyclomatic += 1;
    return;
  }
  if (type === "LogicalExpression" && LOGICAL_OPS.has(String(ast.operator ?? ""))) {
    counters.cyclomatic += 1;
    if (ast.operator !== parentLogicalOp) counters.cognitive += 1;
  }
}

/** Measures cyclomatic, cognitive, nesting, and LOC metrics for a single function AST node. */
function measureFunctionMetrics(fnNode: AstNode, lineStarts: readonly number[]): FunctionMetrics {
  const counters: MetricCounters = { cyclomatic: 1, cognitive: 0, maxNesting: 0 };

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
    countBranchNode(ast, type, counters, parentLogicalOp);
    if (type === "IfStatement") {
      visitIfStatement(ast, nesting, isElseIf, counters, visit);
      return;
    }
    if (NESTING_NODES.has(type)) {
      counters.cognitive += 1 + nesting;
      const nextNesting = nesting + 1;
      counters.maxNesting = Math.max(counters.maxNesting, nextNesting);
      visitChildKeys(ast, nextNesting, null, visit);
      return;
    }
    const nextLogical = type === "LogicalExpression" ? String(ast.operator ?? "") : null;
    visitChildKeys(ast, nesting, nextLogical, visit);
  };

  visit(fnNode.body ?? fnNode, 0, null, false);
  const startLine = lineOfOffset(lineStarts, Number(fnNode.start ?? 0));
  const endLine = lineOfOffset(lineStarts, Math.max(Number(fnNode.end ?? 0) - 1, Number(fnNode.start ?? 0)));
  return {
    cyclomatic: counters.cyclomatic,
    cognitive: counters.cognitive,
    nesting: counters.maxNesting,
    loc: Math.max(1, endLine - startLine + 1),
  };
}

/** Handles `IfStatement` cognitive/nesting traversal including `else if` chains. */
function visitIfStatement(
  ast: AstNode,
  nesting: number,
  isElseIf: boolean,
  counters: MetricCounters,
  visitFn: (node: unknown, nesting: number, parentLogicalOp: string | null, isElseIf: boolean) => void,
): void {
  counters.cognitive += isElseIf ? 1 : 1 + nesting;
  const nextNesting = nesting + 1;
  counters.maxNesting = Math.max(counters.maxNesting, nextNesting);
  visitFn(ast.test, nesting, null, false);
  visitFn(ast.consequent, nextNesting, null, false);
  if (!ast.alternate) return;
  if (ast.alternate.type === "IfStatement") {
    visitFn(ast.alternate, nesting, null, true);
    return;
  }
  counters.cognitive += 1;
  visitFn(ast.alternate, nextNesting, null, false);
}

/** Collects identifiers exported via `export { ... }` or `export default id`. */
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

/** Resolves a readable property or method name from a class member key AST node. */
function propertyName(keyNode: AstNode | undefined): string {
  if (!keyNode) return "<anonymous>";
  if (keyNode.type === "Identifier") return String(keyNode.name);
  if (keyNode.type === "Literal") return String(keyNode.value);
  return "<computed>";
}

/** Extracts method and arrow-property functions from a class declaration. */
function collectClassFunctions(
  classNode: AstNode,
  anchorStart: number,
  isExported: boolean,
  recordFn: (id: string, fnNode: AstNode, anchor: number, exported: boolean) => void,
): void {
  const className = classNode.id?.name ? String(classNode.id.name) : "AnonymousClass";
  const classElements = (classNode.body?.body ?? []) as AstNode[];
  for (const element of classElements) {
    const isMethod = element.type === "MethodDefinition" || element.type === "PropertyDefinition";
    if (!isMethod || !element.value || !FUNCTION_NODES.has(element.value.type)) continue;
    recordFn(
      `${className}.${propertyName(element.key)}`,
      element.value,
      Number(element.start ?? anchorStart),
      isExported,
    );
  }
}

/** Compares two parsed functions deterministically by start line then identifier. */
function compareParsedFunctions(leftFn: ParsedFunction, rightFn: ParsedFunction): number {
  if (leftFn.startLine !== rightFn.startLine) return leftFn.startLine - rightFn.startLine;
  return leftFn.id < rightFn.id ? -1 : leftFn.id > rightFn.id ? 1 : 0;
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

  const recordFn = (id: string, fnNode: AstNode, anchorStart: number, isExported: boolean): void => {
    const startLine = lineOfOffset(lineStarts, Number(fnNode.start ?? 0));
    const rawSlice = source.slice(Number(fnNode.start ?? 0), Number(fnNode.end ?? 0));
    functions.push({
      id,
      visibility: isExported ? "exported" : "internal",
      docstring: findAttachedDocstring(source, comments, anchorStart),
      metrics: measureFunctionMetrics(fnNode, lineStarts),
      normalizedSource: rawSlice.replace(/\r\n/g, "\n").trim(),
      startLine,
    });
  };

  for (const stmt of body) {
    const isExportDecl = stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration";
    const decl = isExportDecl ? stmt.declaration : stmt;
    if (!decl) continue;
    const anchorStart = Number(stmt.start ?? decl.start ?? 0);
    extractStatementFunctions(decl, anchorStart, isExportDecl, exportedNames, lineStarts, recordFn);
  }

  functions.sort(compareParsedFunctions);
  return { ok: true, functions };
}

/** Extracts arrow or function-expression initializers from a variable declaration. */
function extractVariableFunctions(
  decl: AstNode,
  anchorStart: number,
  isExportDecl: boolean,
  exportedNames: ReadonlySet<string>,
  recordFn: (id: string, fnNode: AstNode, anchor: number, exported: boolean) => void,
): void {
  const declarators = (decl.declarations ?? []) as AstNode[];
  for (const declarator of declarators) {
    const init = declarator.init;
    if (declarator.id?.type !== "Identifier" || !init || !FUNCTION_NODES.has(init.type)) continue;
    const name = String(declarator.id.name);
    const varAnchor = declarators.length === 1 ? anchorStart : Number(declarator.start ?? anchorStart);
    recordFn(name, init, varAnchor, isExportDecl || exportedNames.has(name));
  }
}

/** Extracts top-level function, variable-function, or class-method entries from one statement. */
function extractStatementFunctions(
  decl: AstNode,
  anchorStart: number,
  isExportDecl: boolean,
  exportedNames: ReadonlySet<string>,
  lineStarts: readonly number[],
  recordFn: (id: string, fnNode: AstNode, anchor: number, exported: boolean) => void,
): void {
  if (decl.type === "FunctionDeclaration") {
    const name = decl.id?.name ? String(decl.id.name) : `default@${lineOfOffset(lineStarts, anchorStart)}`;
    recordFn(name, decl, anchorStart, isExportDecl || exportedNames.has(name));
    return;
  }
  if (decl.type === "VariableDeclaration") {
    extractVariableFunctions(decl, anchorStart, isExportDecl, exportedNames, recordFn);
    return;
  }
  if (decl.type === "ClassDeclaration") {
    const className = decl.id?.name ? String(decl.id.name) : "";
    collectClassFunctions(
      decl,
      anchorStart,
      isExportDecl || (className ? exportedNames.has(className) : false),
      recordFn,
    );
  }
}

/** Resolves `origin/<base>` when available, falling back to local `<base>`. */
function resolveBaseRef(cwd: string, base: string): string {
  const originRef = `origin/${base}`;
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", originRef], { cwd, stdio: "pipe" });
    return originRef;
  } catch {
    return base;
  }
}

/** Reads a file blob at a specific git revision, returning `null` if absent. */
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

/** Lists sorted changed file paths for a git diff range. */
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
    .sort(compareStrings);
}

/** Lexicographically compares two strings without locale variance. */
function compareStrings(leftText: string, rightText: string): number {
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

/** Collects threshold breach labels for a single changed function. */
function collectBreaches(
  after: FunctionMetrics,
  deltas: FunctionMetrics,
  thresholds: ComplexityThresholds,
): { hotspotBreaches: string[]; deltaBreaches: string[] } {
  const hotspotBreaches: string[] = [];
  const deltaBreaches: string[] = [];
  for (const key of ["cyclomatic", "cognitive", "nesting", "loc"] as const) {
    if (after[key] > thresholds.hotspot[key]) hotspotBreaches.push(`${key} > ${thresholds.hotspot[key]}`);
    const deltaKey = `${key}Delta` as keyof ComplexityThresholds["delta"];
    if (deltas[key] > thresholds.delta[deltaKey]) deltaBreaches.push(`${deltaKey} > ${thresholds.delta[deltaKey]}`);
  }
  return { hotspotBreaches, deltaBreaches };
}

/** Classifies before/after docstring state for a changed function. */
function classifyDocstring(beforeDoc: string | null, afterDoc: string | null): DocstringStatus {
  if (afterDoc === null) return beforeDoc === null ? "MISSING" : "STRIPPED";
  return beforeDoc === afterDoc ? "UNCHANGED" : "UPDATED";
}

/** Evaluates complexity deltas, threshold breaches, and docstring status for one changed function. */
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
  const { hotspotBreaches, deltaBreaches } = collectBreaches(after, deltas, thresholds);
  const hasMinorPositive = deltas.cyclomatic > 0 || deltas.cognitive > 0 || deltas.nesting > 0 || deltas.loc > 0;
  const complexityStatus: ChangedFunctionReport["complexityStatus"] =
    hotspotBreaches.length > 0
      ? "hotspot"
      : deltaBreaches.length > 0
        ? "large_delta"
        : hasMinorPositive
          ? "minor_delta"
          : "ok";
  const docstringStatus = classifyDocstring(beforeFn?.docstring ?? null, afterFn.docstring);
  return {
    file,
    id: afterFn.id,
    key: `${file}#${afterFn.id}`,
    visibility: afterFn.visibility,
    before,
    after,
    deltas,
    complexityStatus,
    breaches: hotspotBreaches.length > 0 ? hotspotBreaches : deltaBreaches,
    docstringStatus,
    docstringFailed: docstringStatus === "MISSING" || docstringStatus === "STRIPPED",
  };
}

/** Formats a signed numeric delta for display. */
function formatDelta(value: number): string {
  return value >= 0 ? `+${value}` : `${value}`;
}

/** Formats the complexity status suffix for a changed function line. */
function formatComplexityTag(entry: ChangedFunctionReport): string {
  if (entry.complexityStatus === "hotspot") return ` [FAIL: hotspot breach (${entry.breaches.join(", ")})]`;
  if (entry.complexityStatus === "large_delta") return ` [FAIL: large delta breach (${entry.breaches.join(", ")})]`;
  return entry.complexityStatus === "minor_delta" ? " [WARN: minor delta]" : "";
}

/** Formats the docstring status suffix for a changed function line. */
function formatDocstringTag(status: DocstringStatus): string {
  if (status === "MISSING") return "MISSING [FAIL: docstring required]";
  if (status === "STRIPPED") return "STRIPPED [FAIL: docstring stripped]";
  return status === "UNCHANGED" ? "UNCHANGED [REVIEW: verify accuracy]" : "UPDATED [REVIEW: semantic audit]";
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
  const failParts = [
    summary.largeDeltaBreaches > 0 ? `${summary.largeDeltaBreaches} large delta` : "",
    summary.hotspotBreaches > 0 ? `${summary.hotspotBreaches} hotspot` : "",
    summary.missingDocstrings > 0 ? `${summary.missingDocstrings} missing docstring` : "",
    summary.strippedDocstrings > 0 ? `${summary.strippedDocstrings} stripped docstring` : "",
  ].filter(Boolean);
  const failDetail = failParts.length > 0 ? ` (${failParts.join(", ")})` : "";
  lines.push(
    `Summary: ${summary.changedCount} changed function(s), ${summary.warningCount} warning(s), ${summary.failureCount} failure(s)${failDetail}`,
  );
  lines.push(`Exit code: ${report.ok ? 0 : 1}`);
  return lines.join("\n");
}

/** Compares parsed functions in one file between base and HEAD and records changed or deleted items. */
function diffFileFunctions(
  file: string,
  baseRef: string,
  cwd: string,
  thresholds: ComplexityThresholds,
  functions: ChangedFunctionReport[],
  deletedFunctions: string[],
): boolean {
  const headSource = readGitFile(cwd, "HEAD", file);
  if (headSource === null) return false;
  const headParsed = parseFunctionsInSource(file, headSource);
  if (!headParsed.ok) return false;

  const baseSource = readGitFile(cwd, baseRef, file);
  const baseParsed = baseSource !== null ? parseFunctionsInSource(file, baseSource) : { ok: true, functions: [] };
  if (!baseParsed.ok) return false;

  const baseMap = new Map(baseParsed.functions.map((baseFn) => [baseFn.id, baseFn]));
  const headIds = new Set<string>();
  for (const headFn of headParsed.functions) {
    headIds.add(headFn.id);
    const baseFn = baseMap.get(headFn.id);
    if (baseFn && baseFn.normalizedSource === headFn.normalizedSource && baseFn.docstring === headFn.docstring)
      continue;
    functions.push(evaluateFunction(file, baseFn, headFn, thresholds));
  }
  for (const baseFn of baseParsed.functions) {
    if (!headIds.has(baseFn.id)) deletedFunctions.push(`${file}#${baseFn.id}`);
  }
  return true;
}

/** Aggregates warning and failure counts across evaluated changed functions. */
function summarizeFunctions(functions: readonly ChangedFunctionReport[]): ComplexityReport["summary"] {
  let hotspotBreaches = 0;
  let largeDeltaBreaches = 0;
  let missingDocstrings = 0;
  let strippedDocstrings = 0;
  let warningCount = 0;
  let failureCount = 0;

  for (const fn of functions) {
    if (fn.complexityStatus === "hotspot") ((hotspotBreaches += 1), (failureCount += 1));
    else if (fn.complexityStatus === "large_delta") ((largeDeltaBreaches += 1), (failureCount += 1));
    else if (fn.complexityStatus === "minor_delta") warningCount += 1;
    if (fn.docstringStatus === "MISSING") ((missingDocstrings += 1), (failureCount += 1));
    else if (fn.docstringStatus === "STRIPPED") ((strippedDocstrings += 1), (failureCount += 1));
  }
  return {
    changedCount: functions.length,
    warningCount,
    failureCount,
    hotspotBreaches,
    largeDeltaBreaches,
    missingDocstrings,
    strippedDocstrings,
  };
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
    if (!isCodeFile(file) || !diffFileFunctions(file, baseRef, cwd, thresholds, functions, deletedFunctions)) {
      skippedFiles.push(file);
    }
  }
  const summary = summarizeFunctions(functions);
  const partial: Omit<ComplexityReport, "text"> = {
    ok: summary.failureCount === 0,
    diffRange,
    thresholds,
    changedFiles,
    skippedFiles,
    deletedFunctions,
    functions,
    summary,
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
