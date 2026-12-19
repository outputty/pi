#!/usr/bin/env node
/**
 * Decides how a ticket is built: as a stack or one PR, and the complexity of each layer.
 *
 * Usage: node classify.ts --ticket <n>
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { askModel } from "./lib/model-call.ts";
import { loadRepoSetup, resolveAgentConfig } from "./lib/setup.ts";
import { ghJson, git, isMain, print } from "./lib/shell.ts";

const RATINGS = ["simple", "standard", "high"] as const;
const STACK_ABOVE_LINES = 1000;
const LAYER_LINES = 600;
const PROMPT = join(dirname(fileURLToPath(import.meta.url)), "classify", "prompt.md");

export interface LayerClassification {
  title: string;
  complexity: "simple" | "standard" | "high";
}

export interface TicketClassification {
  stack: boolean;
  lines: number;
  layers: LayerClassification[];
  reason?: string;
  source?: string;
}

export interface IssueInput {
  title?: string;
  body?: string;
  labels?: Array<{ name: string }>;
}

/** Throws unless the answer has the classifier's shape. */
export function assertClassification(answer: any): asserts answer is TicketClassification {
  if (typeof answer?.stack !== "boolean") throw new Error("classifier: stack must be true or false");
  if (!Number.isInteger(answer.lines) || answer.lines < 1)
    throw new Error("classifier: lines must be a positive whole number");
  if (!Array.isArray(answer.layers) || answer.layers.length === 0)
    throw new Error("classifier: layers must be a non-empty list");
  for (const layer of answer.layers) {
    if (typeof layer?.title !== "string") throw new Error("classifier: each layer needs a title");
    if (!RATINGS.includes(layer.complexity))
      throw new Error("classifier: complexity must be one of " + RATINGS.join(", "));
  }
  if (!answer.stack && answer.layers.length !== 1)
    throw new Error("classifier: a ticket that is not stacked has one layer");
}

function hardestOf(layers: readonly LayerClassification[]): LayerClassification["complexity"] {
  return RATINGS[Math.max(...layers.map((layer) => RATINGS.indexOf(layer.complexity)))];
}

function mergeLayers(layers: readonly LayerClassification[], count: number): LayerClassification[] {
  const size = Math.ceil(layers.length / count);
  return Array.from({ length: Math.ceil(layers.length / size) }, (_, index) => {
    const group = layers.slice(index * size, (index + 1) * size);
    return { title: group.map((layer) => layer.title).join("; "), complexity: hardestOf(group) };
  });
}

/** The size rule over the classifier's answer. */
export function applySize(answer: TicketClassification, labels: ReadonlyArray<{ name: string }>): TicketClassification {
  if (labels.some((label) => label.name === "stack")) return answer;
  if (answer.lines <= STACK_ABOVE_LINES)
    return { ...answer, stack: false, layers: [{ title: "whole ticket", complexity: hardestOf(answer.layers) }] };
  const most = Math.ceil(answer.lines / LAYER_LINES);
  if (answer.layers.length <= most) return answer;
  return { ...answer, layers: mergeLayers(answer.layers, most) };
}

/** Appends one classification to `<git common dir>/outputty-feed/classify.jsonl`. */
export function recordClassification(
  commonDir: string,
  ticket: number | string,
  result: TicketClassification,
  at: string,
): void {
  const dir = join(commonDir, "outputty-feed");
  mkdirSync(dir, { recursive: true });
  const line = {
    at,
    ticket: Number(ticket),
    stack: result.stack,
    lines: result.lines,
    layers: result.layers.map((layer) => layer.complexity),
    source: result.source,
  };
  appendFileSync(join(dir, "classify.jsonl"), JSON.stringify(line) + "\n");
}

/** The user's labels over the classifier's answer: `stack` and `no-stack` set the stack, `high` rates every layer high. */
export function applyLabels(
  answer: TicketClassification,
  labels: ReadonlyArray<{ name: string }>,
): TicketClassification {
  const names = labels.map((label) => label.name);
  const result: TicketClassification = { ...answer, source: "classifier" };
  const hardest = hardestOf(answer.layers);
  if (names.includes("no-stack"))
    Object.assign(result, {
      stack: false,
      layers: [{ title: "whole ticket", complexity: hardest }],
      source: "label no-stack",
    });
  if (names.includes("stack")) Object.assign(result, { stack: true, source: "label stack" });
  if (names.includes("high")) result.layers = result.layers.map((layer) => ({ ...layer, complexity: "high" }));
  return result;
}

/** Returns a stable digest of a ticket's title, body, and label names for classification caching. */
export function issueDigest(issue: IssueInput): string {
  const labels = (issue.labels ?? []).map((label) => label.name).sort();
  return createHash("sha256")
    .update(JSON.stringify({ title: issue.title ?? "", body: issue.body ?? "", labels }))
    .digest("hex")
    .slice(0, 16);
}

/** Reads a cached classification for `ticket` when its `digest` matches the recorded one. */
export function readCachedClassification(
  commonDir: string,
  ticket: number | string,
  digest: string,
): TicketClassification | null {
  const file = join(commonDir, "outputty-feed", "classify-cache", `${Number(ticket)}.json`);
  if (!existsSync(file)) return null;
  try {
    const cached = JSON.parse(readFileSync(file, "utf8")) as { digest?: string; result?: unknown };
    if (cached?.digest !== digest || !cached?.result) return null;
    assertClassification(cached.result);
    return cached.result;
  } catch {
    return null;
  }
}

function writeCachedClassification(
  commonDir: string,
  ticket: number | string,
  digest: string,
  result: TicketClassification,
): void {
  const dir = join(commonDir, "outputty-feed", "classify-cache");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${Number(ticket)}.json`), JSON.stringify({ digest, result }));
}

/** Classifies one already-fetched GitHub issue and caches/records the result. */
export function classifyIssue({
  ticket,
  issue,
  commonDir,
  ask = askModel,
}: {
  ticket: number | string;
  issue: IssueInput;
  commonDir: string;
  ask?: (prompt: string, options?: { model?: string; cwd?: string }) => unknown;
}): TicketClassification {
  const labels = issue.labels ?? [];
  const labelNames = labels.map((label) => label.name);
  if (labelNames.includes("no-stack") && labelNames.includes("high")) {
    const deterministic: TicketClassification = {
      stack: false,
      lines: 1,
      layers: [{ title: "whole ticket", complexity: "high" }],
      reason: "labels no-stack and high determine one high-complexity PR",
      source: "label no-stack",
    };
    recordClassification(commonDir, ticket, deterministic, new Date().toISOString());
    return deterministic;
  }
  const digest = issueDigest(issue);
  const cached = readCachedClassification(commonDir, ticket, digest);
  if (cached) return { ...cached, source: "cache" };

  const repoRoot = dirname(commonDir);
  const setup = loadRepoSetup(repoRoot);
  const classifierModel = resolveAgentConfig(setup, "classifier").model;
  const prompt = [readFileSync(PROMPT, "utf8"), "## Ticket " + ticket + ": " + issue.title, issue.body].join("\n\n");
  const answer = ask(prompt, { model: classifierModel, cwd: repoRoot });
  assertClassification(answer);
  const result = applyLabels(applySize(answer, labels), labels);
  writeCachedClassification(commonDir, ticket, digest, result);
  recordClassification(commonDir, ticket, result, new Date().toISOString());
  return result;
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { ticket: { type: "string" } } });
  const issue = ghJson<IssueInput>(["issue", "view", String(values.ticket), "--json", "title,body,labels"]);
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  print(classifyIssue({ ticket: values.ticket ?? "", issue, commonDir: common }));
}
