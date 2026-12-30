#!/usr/bin/env node
/** Computes deterministic diff-scoped AST complexity metrics and changed-function docstring gates. */
import { resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { resolveCallersViaLsp } from "../../extensions/lsp.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { type ComplexityThresholds, DEFAULT_TS_EXTENSIONS, loadRepoSetup } from "../lib/setup.ts";
import { git } from "../lib/shell.ts";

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
  callers?: string[];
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
type RecordFn = (id: string, fnNode: AstNode, anchor: number, exported: boolean) => void;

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

/** Normalizes a JSDoc block comment body by stripping leading `*` prefixes. */
function normalizeDocComment(rawValue: string): string | null {
  const lines = rawValue.slice(1).split("\n");
  const cleaned = lines
    .map((line) => line.replace(/^\s*\*\s?/, "").trimEnd())
    .join("\n")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/** Extracts the JSDoc block immediately preceding `anchorStart`, or `null` if absent. */
function findAttachedDocstring(source: string, comments: readonly AstComment[], anchorStart: number): string | null {
  let candidate: AstComment | undefined;
  for (const comment of comments) {
    if (comment.end > anchorStart) break;
    candidate = comment;
  }
  if (!candidate || candidate.type !== "Block") return null;
  if (!candidate.value.startsWith("*")) return null;
  if (source.slice(candidate.end, anchorStart).trim().length > 0) return null;
  return normalizeDocComment(candidate.value);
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

/** Traverses one AST node or array to accumulate complexity counters. */
function visitMetricNode(
  node: unknown,
  fnNode: AstNode,
  nesting: number,
  parentLogicalOp: string | null,
  isElseIf: boolean,
  counters: MetricCounters,
): void {
  const recurse = (child: unknown, childNesting: number, op: string | null, elseIf: boolean) =>
    visitMetricNode(child, fnNode, childNesting, op, elseIf, counters);
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) recurse(item, nesting, null, false);
    return;
  }
  const ast = node as AstNode;
  const type = typeof ast.type === "string" ? ast.type : "";
  if (!type) return;
  if (ast !== fnNode && FUNCTION_NODES.has(type)) {
    recurse(ast.body, nesting + 1, null, false);
    return;
  }
  dispatchMetricAst(ast, type, nesting, parentLogicalOp, isElseIf, counters, recurse);
}

/** Dispatches a typed AST node into branch, `if`, nesting, or generic child traversal. */
function dispatchMetricAst(
  ast: AstNode,
  type: string,
  nesting: number,
  parentLogicalOp: string | null,
  isElseIf: boolean,
  counters: MetricCounters,
  recurse: (child: unknown, childNesting: number, op: string | null, elseIf: boolean) => void,
): void {
  countBranchNode(ast, type, counters, parentLogicalOp);
  if (type === "IfStatement") {
    visitIfStatement(ast, nesting, isElseIf, counters, recurse);
    return;
  }
  if (NESTING_NODES.has(type)) {
    counters.cognitive += 1 + nesting;
    const nextNesting = nesting + 1;
    counters.maxNesting = Math.max(counters.maxNesting, nextNesting);
    visitChildKeys(ast, nextNesting, null, recurse);
    return;
  }
  const nextLogical = type === "LogicalExpression" ? String(ast.operator ?? "") : null;
  visitChildKeys(ast, nesting, nextLogical, recurse);
}

/** Measures cyclomatic, cognitive, nesting, and LOC metrics for a single function AST node. */
function measureFunctionMetrics(fnNode: AstNode, lineStarts: readonly number[]): FunctionMetrics {
  const counters: MetricCounters = { cyclomatic: 1, cognitive: 0, maxNesting: 0 };
  visitMetricNode(fnNode.body ?? fnNode, fnNode, 0, null, false, counters);
  const startLine = lineOfOffset(lineStarts, Number(fnNode.start ?? 0));
  const endLine = lineOfOffset(lineStarts, Math.max(Number(fnNode.end ?? 0) - 1, Number(fnNode.start ?? 0)));
  return {
    cyclomatic: counters.cyclomatic,
    cognitive: counters.cognitive,
    nesting: counters.maxNesting,
    loc: Math.max(1, endLine - startLine + 1),
  };
}

/** Adds named export specifiers from an `ExportNamedDeclaration` to `exported`. */
function addExportSpecifiers(stmt: AstNode, exported: Set<string>): void {
  for (const spec of stmt.specifiers ?? []) {
    if (spec.local?.name) exported.add(String(spec.local.name));
  }
}

/** Collects identifiers exported via `export { ... }` or `export default id`. */
function collectExportedNames(body: readonly AstNode[]): Set<string> {
  const exported = new Set<string>();
  for (const stmt of body) {
    if (stmt.type === "ExportNamedDeclaration") addExportSpecifiers(stmt, exported);
    else if (stmt.type === "ExportDefaultDeclaration" && stmt.declaration?.type === "Identifier") {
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
function collectClassFunctions(classNode: AstNode, anchorStart: number, isExported: boolean, recordFn: RecordFn): void {
  const className = classNode.id?.name ? String(classNode.id.name) : "AnonymousClass";
  const classElements = (classNode.body?.body ?? []) as AstNode[];
  for (const element of classElements) {
    if (element.type !== "MethodDefinition" && element.type !== "PropertyDefinition") continue;
    if (!element.value || !FUNCTION_NODES.has(element.value.type)) continue;
    recordFn(
      `${className}.${propertyName(element.key)}`,
      element.value,
      Number(element.start ?? anchorStart),
      isExported,
    );
  }
}

/** Lexicographically compares two strings without locale variance. */
function compareStrings(leftText: string, rightText: string): number {
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

/** Compares two parsed functions deterministically by start line then identifier. */
function compareParsedFunctions(leftFn: ParsedFunction, rightFn: ParsedFunction): number {
  if (leftFn.startLine !== rightFn.startLine) return leftFn.startLine - rightFn.startLine;
  return compareStrings(leftFn.id, rightFn.id);
}

/** Extracts arrow or function-expression initializers from a variable declaration. */
function extractVariableFunctions(
  decl: AstNode,
  anchorStart: number,
  isExportDecl: boolean,
  exportedNames: ReadonlySet<string>,
  recordFn: RecordFn,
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
  recordFn: RecordFn,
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

/** Builds a `ParsedFunction` entry from an AST node and source metadata. */
function buildParsedFunction(
  id: string,
  fnNode: AstNode,
  anchorStart: number,
  isExported: boolean,
  source: string,
  comments: readonly AstComment[],
  lineStarts: readonly number[],
): ParsedFunction {
  const startLine = lineOfOffset(lineStarts, Number(fnNode.start ?? 0));
  const rawSlice = source.slice(Number(fnNode.start ?? 0), Number(fnNode.end ?? 0));
  return {
    id,
    visibility: isExported ? "exported" : "internal",
    docstring: findAttachedDocstring(source, comments, anchorStart),
    metrics: measureFunctionMetrics(fnNode, lineStarts),
    normalizedSource: rawSlice.replace(/\r\n/g, "\n").trim(),
    startLine,
  };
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
  const recordFn: RecordFn = (id, fnNode, anchor, exported) =>
    functions.push(buildParsedFunction(id, fnNode, anchor, exported, source, comments, lineStarts));

  for (const stmt of body) {
    const isExportDecl = stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration";
    const decl = isExportDecl ? stmt.declaration : stmt;
    if (!decl) continue;
    extractStatementFunctions(
      decl,
      Number(stmt.start ?? decl.start ?? 0),
      isExportDecl,
      exportedNames,
      lineStarts,
      recordFn,
    );
  }
  functions.sort(compareParsedFunctions);
  return { ok: true, functions };
}

/** Resolves `origin/<base>` when available, falling back to local `<base>`. */
function resolveBaseRef(cwd: string, base: string): string {
  const originRef = `origin/${base}`;
  try {
    git(["rev-parse", "--verify", "--quiet", originRef], { cwd });
    return originRef;
  } catch {
    return base;
  }
}

/** Resolves the merge-base commit SHA between `baseRef` and `HEAD`. */
function resolveMergeBase(cwd: string, baseRef: string): string {
  try {
    return git(["merge-base", baseRef, "HEAD"], { cwd });
  } catch {
    return baseRef;
  }
}

/** Reads a file blob at a specific git revision, returning `null` if absent. */
function readGitFile(cwd: string, ref: string, filePath: string): string | null {
  try {
    return git(["show", `${ref}:${filePath}`], { cwd, maxBuffer: 10 * 1024 * 1024 });
  } catch {
    return null;
  }
}

/** Lists sorted changed file paths for a git diff range. */
function listChangedFiles(cwd: string, diffRange: string): string[] {
  return git(["diff", "--name-only", "--no-renames", diffRange], { cwd })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort(compareStrings);
}

/** Collects threshold breach labels for a single changed function. */
function collectBreaches(
  before: FunctionMetrics,
  after: FunctionMetrics,
  deltas: FunctionMetrics,
  thresholds: ComplexityThresholds,
): { hotspotBreaches: string[]; deltaBreaches: string[] } {
  const hotspotBreaches: string[] = [];
  const deltaBreaches: string[] = [];
  const isModified = before.loc > 0;
  for (const key of ["cyclomatic", "cognitive", "nesting", "loc"] as const) {
    const preExisting = before[key] > thresholds.hotspot[key] && deltas[key] <= 0;
    if (!preExisting && after[key] > thresholds.hotspot[key])
      hotspotBreaches.push(`${key} > ${thresholds.hotspot[key]}`);
    const deltaKey = `${key}Delta` as keyof ComplexityThresholds["delta"];
    if (isModified && deltas[key] > thresholds.delta[deltaKey]) {
      deltaBreaches.push(`${deltaKey} > ${thresholds.delta[deltaKey]}`);
    }
  }
  return { hotspotBreaches, deltaBreaches };
}

/** Maps breach lists and deltas to a `complexityStatus` classification. */
function resolveComplexityStatus(
  hotspotBreaches: readonly string[],
  deltaBreaches: readonly string[],
  deltas: FunctionMetrics,
): ChangedFunctionReport["complexityStatus"] {
  if (hotspotBreaches.length > 0) return "hotspot";
  if (deltaBreaches.length > 0) return "large_delta";
  const hasMinor = deltas.cyclomatic > 0 || deltas.cognitive > 0 || deltas.nesting > 0 || deltas.loc > 0;
  return hasMinor ? "minor_delta" : "ok";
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
  const { hotspotBreaches, deltaBreaches } = collectBreaches(before, after, deltas, thresholds);
  const complexityStatus = resolveComplexityStatus(hotspotBreaches, deltaBreaches, deltas);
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

/** Formats one changed-function entry line for the complexity report. */
function formatFunctionLine(fn: ChangedFunctionReport): string {
  const metricsStr =
    `cyclomatic ${fn.before.cyclomatic} -> ${fn.after.cyclomatic} (${formatDelta(fn.deltas.cyclomatic)}), ` +
    `cognitive ${fn.before.cognitive} -> ${fn.after.cognitive} (${formatDelta(fn.deltas.cognitive)}), ` +
    `nesting ${fn.before.nesting} -> ${fn.after.nesting} (${formatDelta(fn.deltas.nesting)}), ` +
    `loc ${fn.before.loc} -> ${fn.after.loc} (${formatDelta(fn.deltas.loc)})`;
  const callerSuffix = fn.callers?.length ? ` | callers: ${fn.callers.join(", ")}` : "";
  return `- ${fn.key} (${fn.visibility}): ${metricsStr}${formatComplexityTag(fn)} | docstring: ${formatDocstringTag(fn.docstringStatus)}${callerSuffix}`;
}

/** Formats the summary line for the complexity report. */
function formatSummaryLine(summary: ComplexityReport["summary"]): string {
  const failParts = [
    summary.largeDeltaBreaches > 0 ? `${summary.largeDeltaBreaches} large delta` : "",
    summary.hotspotBreaches > 0 ? `${summary.hotspotBreaches} hotspot` : "",
    summary.missingDocstrings > 0 ? `${summary.missingDocstrings} missing docstring` : "",
    summary.strippedDocstrings > 0 ? `${summary.strippedDocstrings} stripped docstring` : "",
  ].filter(Boolean);
  const failDetail = failParts.length > 0 ? ` (${failParts.join(", ")})` : "";
  return `Summary: ${summary.changedCount} changed function(s), ${summary.warningCount} warning(s), ${summary.failureCount} failure(s)${failDetail}`;
}

/** Formats a deterministic human-readable complexity and docstring report. */
export function formatComplexityReport(report: Omit<ComplexityReport, "text">): string {
  const lines = [`Complexity & docstring delta (${report.diffRange}):`];
  if (report.functions.length === 0) lines.push("- (no changed JS/TS functions)");
  else for (const fn of report.functions) lines.push(formatFunctionLine(fn));
  lines.push(formatSummaryLine(report.summary));
  lines.push(`Exit code: ${report.ok ? 0 : 1}`);
  return lines.join("\n");
}

/** Parses one file at a git revision, returning `null` if absent or unparseable. */
function parseRevisionFile(cwd: string, ref: string, file: string): ParsedFunction[] | null {
  const source = readGitFile(cwd, ref, file);
  if (source === null) return null;
  const parsed = parseFunctionsInSource(file, source);
  return parsed.ok ? parsed.functions : null;
}

/** Compares parsed functions in one file between base and HEAD without mutating caller state. */
function diffFileFunctions(
  file: string,
  baseSha: string,
  cwd: string,
  thresholds: ComplexityThresholds,
): { changed: ChangedFunctionReport[]; deleted: string[] } | null {
  const headFunctions = parseRevisionFile(cwd, "HEAD", file);
  if (!headFunctions) return null;
  const baseFunctions = readGitFile(cwd, baseSha, file) === null ? [] : parseRevisionFile(cwd, baseSha, file);
  if (!baseFunctions) return null;

  const baseMap = new Map(baseFunctions.map((baseFn) => [baseFn.id, baseFn]));
  const headIds = new Set<string>();
  const changed: ChangedFunctionReport[] = [];
  for (const headFn of headFunctions) {
    headIds.add(headFn.id);
    const baseFn = baseMap.get(headFn.id);
    if (baseFn && baseFn.normalizedSource === headFn.normalizedSource && baseFn.docstring === headFn.docstring)
      continue;
    changed.push(evaluateFunction(file, baseFn, headFn, thresholds));
  }
  const deleted = baseFunctions.filter((baseFn) => !headIds.has(baseFn.id)).map((baseFn) => `${file}#${baseFn.id}`);
  return { changed, deleted };
}

/** Aggregates warning and failure counts across evaluated changed functions. */
function summarizeFunctions(functions: readonly ChangedFunctionReport[]): ComplexityReport["summary"] {
  const summary = {
    changedCount: functions.length,
    warningCount: 0,
    failureCount: 0,
    hotspotBreaches: 0,
    largeDeltaBreaches: 0,
    missingDocstrings: 0,
    strippedDocstrings: 0,
  };
  for (const fn of functions) {
    if (fn.complexityStatus === "hotspot") {
      summary.hotspotBreaches += 1;
      summary.failureCount += 1;
    } else if (fn.complexityStatus === "large_delta") {
      summary.largeDeltaBreaches += 1;
      summary.failureCount += 1;
    } else if (fn.complexityStatus === "minor_delta") {
      summary.warningCount += 1;
    }
    if (fn.docstringStatus === "MISSING") {
      summary.missingDocstrings += 1;
      summary.failureCount += 1;
    } else if (fn.docstringStatus === "STRIPPED") {
      summary.strippedDocstrings += 1;
      summary.failureCount += 1;
    }
  }
  return summary;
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
  const baseSha = opts.since ? opts.since : resolveMergeBase(cwd, baseRef);
  const diffRange = opts.since ? `${baseRef}..HEAD` : `${baseRef}...HEAD`;
  const changedFiles = listChangedFiles(cwd, diffRange);
  const skippedFiles: string[] = [];
  const deletedFunctions: string[] = [];
  const functions: ChangedFunctionReport[] = [];

  for (const file of changedFiles) {
    const diffed = isCodeFile(file) ? diffFileFunctions(file, baseSha, cwd, thresholds) : null;
    if (!diffed) {
      skippedFiles.push(file);
      continue;
    }
    functions.push(...diffed.changed);
    deletedFunctions.push(...diffed.deleted);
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

/**
 * Enriches a complexity report with symbol-level parent callers resolved via repo LSP.
 *
 * @example
 * const enriched = await attachLspCallers(process.cwd(), analyzeComplexity({ base: "main" }));
 */
export async function attachLspCallers(cwd: string, report: ComplexityReport): Promise<ComplexityReport> {
  if (report.functions.length === 0) return report;
  const targets = report.functions.map((fn) => ({ file: fn.file, name: fn.id }));
  const callerMap = await resolveCallersViaLsp(resolve(cwd), targets);
  const functions = report.functions.map((fn) => {
    const callers = callerMap[fn.key];
    return callers?.length ? { ...fn, callers } : fn;
  });
  const next = { ...report, functions };
  return { ...next, text: formatComplexityReport(next) };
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
  async run({ args }: { args: Record<string, any> }) {
    const base = String(args.base || args.feature || "main");
    const cwd = resolve(String(args.cwd || process.cwd()));
    const report = await attachLspCallers(cwd, analyzeComplexity({ base, cwd, since: args.since }));
    if (args.json) print(report);
    else console.log(report.text);
    if (!report.ok) process.exitCode = 1;
  },
};

if (isMain(import.meta.url)) await runCli(command);
