#!/usr/bin/env node
/**
 * Decides how a ticket is built: as a stack or one PR, and the complexity of each layer.
 *
 * Usage: node classify.mjs --ticket <n>
 *
 * A ticket is one PR unless the change is large: Hydrogen estimates the lines it changes outside tests and docs, from the
 * fixed prompt in `classify/prompt.md`, and only an estimate above STACK_ABOVE_LINES stacks, in the fewest layers of
 * about LAYER_LINES each. The labels `stack`, `no-stack` and `high` win over both. The answer is checked against the
 * shape below before it prints: `{"stack":bool,"lines":n,"layers":[{"title","complexity"}],"reason","source"}`.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { askModel } from "./lib/model-call.mjs";

const RATINGS = ["simple", "standard", "high"];
// A reviewer reads a PR of this size in one sitting, so a smaller change stays one PR.
const STACK_ABOVE_LINES = 1000;
const LAYER_LINES = 600;
const PROMPT = join(dirname(fileURLToPath(import.meta.url)), "classify", "prompt.md");

/** Throws unless the answer has the classifier's shape. */
export function assertClassification(answer) {
  if (typeof answer.stack !== "boolean") throw new Error("classifier: stack must be true or false");
  if (!Number.isInteger(answer.lines) || answer.lines < 1)
    throw new Error("classifier: lines must be a positive whole number");
  if (!Array.isArray(answer.layers) || answer.layers.length === 0)
    throw new Error("classifier: layers must be a non-empty list");
  for (const layer of answer.layers) {
    if (typeof layer.title !== "string") throw new Error("classifier: each layer needs a title");
    if (!RATINGS.includes(layer.complexity))
      throw new Error("classifier: complexity must be one of " + RATINGS.join(", "));
  }
  // One PR is one layer: a ticket that is not stacked cannot carry several.
  if (!answer.stack && answer.layers.length !== 1)
    throw new Error("classifier: a ticket that is not stacked has one layer");
}

/** Returns the hardest complexity among layers. */
function hardestOf(layers) {
  return RATINGS[Math.max(...layers.map((layer) => RATINGS.indexOf(layer.complexity)))];
}

/** Joins neighbouring layers into `count` layers, each carrying its parts' titles and the hardest complexity. */
function mergeLayers(layers, count) {
  const size = Math.ceil(layers.length / count);
  return Array.from({ length: Math.ceil(layers.length / size) }, (_, index) => {
    const group = layers.slice(index * size, (index + 1) * size);
    return { title: group.map((layer) => layer.title).join("; "), complexity: hardestOf(group) };
  });
}

/**
 * The size rule over the classifier's answer: a change of at most STACK_ABOVE_LINES is one PR, and a larger one has
 * at most one layer per LAYER_LINES. A `stack` label keeps the classifier's cut.
 */
export function applySize(answer, labels) {
  if (labels.some((label) => label.name === "stack")) return answer;
  if (answer.lines <= STACK_ABOVE_LINES)
    return { ...answer, stack: false, layers: [{ title: "whole ticket", complexity: hardestOf(answer.layers) }] };
  const most = Math.ceil(answer.lines / LAYER_LINES);
  if (answer.layers.length <= most) return answer;
  return { ...answer, layers: mergeLayers(answer.layers, most) };
}

/**
 * Appends one classification to `<git common dir>/outputty-feed/classify.jsonl`, so the ratings outlive the session that
 * printed them and a later build can count review verdicts by rating.
 *
 * Args:
 *   commonDir: the repo's git common directory, shared by every worktree.
 *   ticket: the ticket number.
 *   result: the classification that printed.
 *   at: when it ran, as an ISO timestamp.
 */
export function recordClassification(commonDir, ticket, result, at) {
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
export function applyLabels(answer, labels) {
  const names = labels.map((label) => label.name);
  const result = { ...answer, source: "classifier" };
  // One PR carries the hardest part of the cut it replaces.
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
export function issueDigest(issue) {
  const labels = (issue.labels ?? []).map((label) => label.name).sort();
  return createHash("sha256")
    .update(JSON.stringify({ title: issue.title ?? "", body: issue.body ?? "", labels }))
    .digest("hex")
    .slice(0, 16);
}

/** Reads a cached classification for `ticket` when its `digest` matches the recorded one. */
export function readCachedClassification(commonDir, ticket, digest) {
  const file = join(commonDir, "outputty-feed", "classify-cache", `${Number(ticket)}.json`);
  if (!existsSync(file)) return null;
  try {
    const cached = JSON.parse(readFileSync(file, "utf8"));
    if (cached?.digest !== digest || !cached?.result) return null;
    assertClassification(cached.result);
    return cached.result;
  } catch {
    return null;
  }
}

/** Stores a classification for `ticket` keyed by `digest` so subsequent layers or re-unwraps skip `askModel`. */
function writeCachedClassification(commonDir, ticket, digest, result) {
  const dir = join(commonDir, "outputty-feed", "classify-cache");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${Number(ticket)}.json`), JSON.stringify({ digest, result }));
}

/**
 * Classifies one already-fetched GitHub issue, applies size and label overrides, records the rating in
 * `outputty-feed/classify.jsonl`, and returns the classification.
 *
 * @example
 * classifyIssue({ ticket: 42, issue: { title: "Fix bug", body: "...", labels: [] }, commonDir: "/repo/.git" })
 */
export function classifyIssue({ ticket, issue, commonDir, ask = askModel }) {
  const labels = issue.labels ?? [];
  const labelNames = labels.map((label) => label.name);
  if (labelNames.includes("no-stack") && labelNames.includes("high")) {
    const deterministic = {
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

  const prompt = [readFileSync(PROMPT, "utf8"), "## Ticket " + ticket + ": " + issue.title, issue.body].join("\n\n");
  const answer = ask("hydrogen", prompt);
  assertClassification(answer);
  const result = applyLabels(applySize(answer, labels), labels);
  writeCachedClassification(commonDir, ticket, digest, result);
  recordClassification(commonDir, ticket, result, new Date().toISOString());
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { ticket: { type: "string" } } });
  const issue = JSON.parse(
    execFileSync("gh", ["issue", "view", values.ticket, "--json", "title,body,labels"], { encoding: "utf8" }),
  );
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    encoding: "utf8",
  }).trim();
  console.log(JSON.stringify(classifyIssue({ ticket: values.ticket, issue, commonDir: common }), null, 2));
}
