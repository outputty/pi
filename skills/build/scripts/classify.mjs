#!/usr/bin/env node
/**
 * Decides how a ticket is built: as a stack or one PR, and the complexity of each layer.
 *
 * Usage: node classify.mjs --ticket <n>
 *
 * The labels `stack`, `no-stack` and `high` win over the classifier. Haiku answers the rest from the fixed prompt
 * in `classify/prompt.md`, and the answer is checked against the shape below before it prints:
 * `{"stack":bool,"layers":[{"title","complexity"}],"reason","source"}`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { askModel } from "./lib/model-call.mjs";

const RATINGS = ["simple", "standard", "high"];
const PROMPT = join(dirname(fileURLToPath(import.meta.url)), "classify", "prompt.md");

/** Throws unless the answer has the classifier's shape. */
export function assertClassification(answer) {
  if (typeof answer.stack !== "boolean") throw new Error("classifier: stack must be true or false");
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

/** The user's labels over the classifier's answer: `stack` and `no-stack` set the stack, `high` rates every layer high. */
export function applyLabels(answer, labels) {
  const names = labels.map((label) => label.name);
  const result = { ...answer, source: "classifier" };
  // One PR carries the hardest part of the cut it replaces.
  const hardest = RATINGS[Math.max(...answer.layers.map((layer) => RATINGS.indexOf(layer.complexity)))];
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { ticket: { type: "string" } } });
  const issue = JSON.parse(
    execFileSync("gh", ["issue", "view", values.ticket, "--json", "title,body,labels"], { encoding: "utf8" }),
  );
  const prompt = [readFileSync(PROMPT, "utf8"), "## Ticket " + values.ticket + ": " + issue.title, issue.body].join(
    "\n\n",
  );
  const answer = askModel("haiku", prompt);
  assertClassification(answer);
  console.log(JSON.stringify(applyLabels(answer, issue.labels), null, 2));
}
