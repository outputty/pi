#!/usr/bin/env node
/**
 * Keeps an objection to a plan only when it is a principle, implementation or performance objection that its facts
 * prove: the facts are proved again, the kind's proof is checked, and Haiku, run with no session, settings or tools,
 * files each remaining objection by kind.
 *
 * Usage: node objection.mjs <plan-file>
 *
 * Prints one JSON line per objection, {"claim","kind","verdict":"KEEP"|"DROP","why"}.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { proveFacts, readTable } from "./facts.mjs";

const USAGE = "usage: objection.mjs <plan-file>";
const KINDS = ["principle", "implementation", "performance"];
const CLASSIFIER_PROMPT = `Classify each objection to a planned change. Keep it only when it is one of:
- principle: the plan strays from a quoted line of principles.md
- implementation: the plan conflicts with existing code at a named file:line
- performance: the plan makes a named path slower or heavier
Anything else (scheduling, ordering, effort, delay, scope, taste) is DROP.
Return one verdict per objection, in order.`;
const VERDICTS_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          verdict: { enum: ["KEEP", "DROP"] },
          kind: { enum: [...KINDS, "none"] },
          why: { type: "string" },
        },
        required: ["verdict", "kind", "why"],
      },
    },
  },
  required: ["verdicts"],
});

/**
 * Checks that an objection's facts are proved and that one of them is the proof its kind needs.
 *
 * Args:
 *   objection: `{kind, claim, facts}`, `facts` naming fact ids.
 *   factsById: each fact of the table, by id.
 *   resultsById: each fact's proof result, by id.
 *
 * Returns:
 *   Why the objection is dropped, or null when it goes on to the classifier.
 */
export function findProofGap(objection, factsById, resultsById) {
  // Only the three kinds the user asked for are objections at all.
  if (!KINDS.includes(objection.kind)) return `kind ${objection.kind} is not principle, implementation or performance`;
  const ids = objection.facts ?? [];
  const missing = ids.find((id) => !factsById.has(id));
  // An objection that names a fact the table lacks rests on nothing.
  if (missing !== undefined) return `fact ${missing} is not in the table`;
  const unproved = ids.find((id) => resultsById.get(id).status !== "proved");
  // One unproved fact makes the objection a guess.
  if (unproved !== undefined) return `fact ${unproved} is unproved: ${resultsById.get(unproved).detail}`;
  const facts = ids.map((id) => factsById.get(id));
  // Each kind has one proof that shows it, and without it the label is only a label.
  if (!facts.some((fact) => isKindProof(objection.kind, fact)))
    return `no fact proves this ${objection.kind} objection`;
  return null;
}

/** Tells whether a fact is the proof an objection of this kind needs. */
function isKindProof(kind, fact) {
  if (kind === "principle") return Boolean(fact.quote) && basename(fact.quote.file) === "principles.md";
  if (kind === "implementation") return Boolean(fact.quote) && basename(fact.quote.file) !== "principles.md";
  return Boolean(fact.perf);
}

/** Writes each objection with the text of its facts, numbered, as the classifier reads them. */
function describeObjections(objections, factsById) {
  return objections
    .map((objection, index) => {
      const evidence = objection.facts.map((id) => describeFact(factsById.get(id))).join("; ");
      return `${index + 1}. ${objection.claim} (evidence: ${evidence})`;
    })
    .join("\n");
}

/** Writes a fact as its claim and, for a quote, the `file:line` and text the classifier needs to see the conflict. */
function describeFact(fact) {
  if (!fact.quote) return fact.claim;
  return `${fact.claim}, at ${fact.quote.file}:${fact.quote.line}: "${fact.quote.text}"`;
}

/**
 * Files each objection by kind with Haiku, in one call that sees no session, settings, CLAUDE.md or tools.
 *
 * Returns:
 *   One `{verdict, kind, why}` per objection, in order.
 *
 * Raises:
 *   Error: when `claude` fails or returns a verdict count other than the objection count.
 */
export function classify(objections, factsById) {
  const output = execFileSync(
    "claude",
    [
      "-p",
      "--safe-mode",
      "--no-session-persistence",
      "--tools",
      "",
      "--model",
      "haiku",
      "--output-format",
      "json",
      "--json-schema",
      VERDICTS_SCHEMA,
      "--system-prompt",
      CLASSIFIER_PROMPT,
      describeObjections(objections, factsById),
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const verdicts = JSON.parse(output).structured_output?.verdicts ?? [];
  // A verdict list that does not line up with the objections cannot be matched to them.
  if (verdicts.length !== objections.length) {
    throw new Error(`classifier returned ${verdicts.length} verdicts for ${objections.length} objections`);
  }
  return verdicts;
}

/**
 * Settles each objection: dropped on a proof gap, else kept only when the classifier keeps it as its own kind.
 *
 * Returns:
 *   One `{claim, kind, verdict, why}` per objection, in table order.
 */
export function settleObjections(table) {
  const factsById = new Map(table.facts.map((fact) => [fact.id, fact]));
  const resultsById = new Map(proveFacts(table).map((result) => [result.id, result]));
  const gaps = table.objections.map((objection) => findProofGap(objection, factsById, resultsById));
  const proven = table.objections.filter((_, index) => gaps[index] === null);
  const verdicts = proven.length ? classify(proven, factsById) : [];
  return table.objections.map((objection, index) => {
    const base = { claim: objection.claim, kind: objection.kind };
    if (gaps[index] !== null) return { ...base, verdict: "DROP", why: gaps[index] };
    const verdict = verdicts[proven.indexOf(objection)];
    const isKept = verdict.verdict === "KEEP" && verdict.kind === objection.kind;
    return { ...base, verdict: isKept ? "KEEP" : "DROP", why: verdict.why };
  });
}

/**
 * Reads the fact table, settles its objections and prints each.
 *
 * Raises:
 *   Error: when no facts file is given.
 */
export function orchestrateObjection(path) {
  // Without the table there are no objections or facts to settle.
  if (!path) throw new Error(USAGE);
  for (const result of settleObjections(readTable(path))) console.log(JSON.stringify(result));
}

/** Tells whether this file is the one node was started with, also through a symlink. */
function isMainModule() {
  return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
}

if (isMainModule()) orchestrateObjection(process.argv[2]);
