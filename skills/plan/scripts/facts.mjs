#!/usr/bin/env node
/**
 * Proves a planning session's fact table again, so a reply rests only on facts that hold now: a quote is read at its
 * line, a command is run, and a performance spike is measured before and after.
 *
 * Usage: node facts.mjs <plan-file>
 *
 * The table is the plan file's fenced block opened with ```json facts.
 *
 * Prints one JSON line per missing section of the plan file and per fact, {"id","status":"proved"|"unproved","detail"},
 * a fact's line with its "scope", and exits 1 when any is unproved.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const USAGE = "usage: facts.mjs <plan-file>";
const TABLE_BLOCK = /^```json facts\n([\s\S]*?)\n```$/m;
const DEFAULT_RUNS = 10;
const COMMAND_TIMEOUT_MS = 120_000;
const SECTIONS = ["Tree", "Settled", "Facts", "Rounds", "Corrections", "Reversals", "Spikes", "Attempted"];
const SCOPES = ["today", "end"];

/**
 * Reads the fact table a planning session keeps in its plan file.
 *
 * Args:
 *   path: the plan file, `plans/<slug>.md`.
 *
 * Returns:
 *   The table: `constraints`, `facts` and `objections`, each a list, empty when absent.
 *
 * Raises:
 *   Error: when the plan file holds no ```json facts block.
 */
export function readTable(path) {
  const block = readFileSync(path, "utf8").match(TABLE_BLOCK);
  // A plan with no table has no facts, and every claim in it would be a guess.
  if (!block) throw new Error(`${path} holds no \`\`\`json facts block`);
  const table = JSON.parse(block[1]);
  return { constraints: table.constraints ?? [], facts: table.facts ?? [], objections: table.objections ?? [] };
}

/**
 * Lists the sections of references/plan-file.md that the plan file lacks, so a round cannot skip its record.
 *
 * Returns:
 *   One unproved result per missing `## <section>` heading.
 */
export function findMissingSections(path) {
  const text = readFileSync(path, "utf8");
  return SECTIONS.filter((section) => !new RegExp(`^## ${section}$`, "m").test(text)).map((section) => ({
    id: `## ${section}`,
    status: "unproved",
    detail: `the plan file has no ## ${section} section`,
  }));
}

/** Runs a shell command from the repo the session plans in, and returns its output. */
function runCommand(command) {
  return execFileSync("sh", ["-c", command], {
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * Proves a quote: the text stands on the named line of the file.
 *
 * Returns:
 *   `{status, detail}`; the detail names the line as it reads now when it no longer holds the text.
 */
export function proveQuote({ file, line, text }) {
  const lines = readFileSync(file, "utf8").split("\n");
  const actual = lines[line - 1] ?? "";
  // A quote proves its claim only while the file still says it at that line.
  if (!actual.includes(text)) return { status: "unproved", detail: `${file}:${line} reads ${JSON.stringify(actual)}` };
  return { status: "proved", detail: `${file}:${line}` };
}

/**
 * Proves a command fact: the command exits 0 and prints the expected text.
 *
 * Returns:
 *   `{status, detail}`; the detail holds the output's last line, or the failure.
 */
export function proveRun({ cmd, expect }) {
  let output;
  try {
    output = runCommand(cmd);
  } catch (error) {
    // A command that fails proves nothing; its message is the detail the user reads.
    return {
      status: "unproved",
      detail: `${cmd} failed: ${String(error.stderr || error.message)
        .trim()
        .split("\n")
        .pop()}`,
    };
  }
  // The claim rests on the output, so output without the expected text leaves it unproved.
  if (!output.includes(expect)) return { status: "unproved", detail: `${cmd} printed no ${JSON.stringify(expect)}` };
  return { status: "proved", detail: `${cmd} printed ${JSON.stringify(expect)}` };
}

/** Runs a spike command once and reads the number on its last line. */
function measureOnce(command) {
  const lastLine = runCommand(command).trim().split("\n").pop();
  const value = Number(lastLine);
  // A spike that prints no number measured nothing.
  if (!Number.isFinite(value)) throw new Error(`${command} printed ${JSON.stringify(lastLine)}, not a number`);
  return value;
}

/** Returns the median of a list of numbers. */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Runs the before and after commands in turn, `runs` times each, so drift hits both alike. */
function measurePair(before, after, runs) {
  const samples = { before: [], after: [] };
  for (let run = 0; run < runs; run++) {
    samples.before.push(measureOnce(before));
    samples.after.push(measureOnce(after));
  }
  return samples;
}

/** Describes a list of samples as its median and range. */
function describeSamples(values) {
  return `median ${median(values)} (${Math.min(...values)}..${Math.max(...values)})`;
}

/**
 * Proves a performance fact: on a benchmark the user accepted, the change measures worse than the code before it
 * by more than the before runs vary.
 *
 * Args:
 *   perf: `{constraint, before, after, runs?, better?}`; `before` and `after` print the metric on their last line,
 *     `better` is `"lower"` (the default) or `"higher"`.
 *   constraints: the table's constraints; the named one must carry the user's `usable: true`.
 *
 * Returns:
 *   `{status, detail}`; the detail holds both medians and ranges, or why nothing was measured.
 */
export function provePerf(perf, constraints) {
  const constraint = constraints.find((candidate) => candidate.id === perf.constraint);
  // A benchmark the user has not accepted for this context is not ground truth, so it is not run.
  if (constraint?.usable !== true) {
    return {
      status: "unproved",
      detail: `ask the user whether benchmark ${perf.constraint} is usable here and matters`,
    };
  }
  let samples;
  try {
    samples = measurePair(perf.before, perf.after, perf.runs ?? DEFAULT_RUNS);
  } catch (error) {
    // A spike that cannot run proves no slowdown.
    return { status: "unproved", detail: error.message };
  }
  const detail = `before ${describeSamples(samples.before)}, after ${describeSamples(samples.after)}`;
  const afterMedian = median(samples.after);
  // A gap inside the spread of the before runs is noise, not a slowdown.
  const isWorse =
    perf.better === "higher" ? afterMedian < Math.min(...samples.before) : afterMedian > Math.max(...samples.before);
  if (!isWorse) return { status: "unproved", detail: `no slowdown beyond noise: ${detail}` };
  return { status: "proved", detail };
}

/**
 * Proves each fact of the table by its kind of proof.
 *
 * Returns:
 *   One `{id, status, detail}` per fact, in table order.
 */
export function proveFacts({ facts, constraints }) {
  return facts.map((fact) => ({ id: fact.id, scope: fact.scope, ...proveScopedFact(fact, constraints) }));
}

/** Proves a fact only once it says whether it is about today's code or the end state. */
function proveScopedFact(fact, constraints) {
  // A fact about today's code read as a limit of the end state is the error this field exists to catch.
  if (!SCOPES.includes(fact.scope)) return { status: "unproved", detail: "no scope: today or end" };
  return proveFact(fact, constraints);
}

/** Proves one fact by the one proof it carries. */
function proveFact(fact, constraints) {
  if (fact.quote) return proveQuote(fact.quote);
  if (fact.run) return proveRun(fact.run);
  if (fact.perf) return provePerf(fact.perf, constraints);
  // A fact with no proof is a guess.
  return { status: "unproved", detail: "no quote, run or perf proof" };
}

/** Prints each result as one JSON line, and sets exit code 1 when any is unproved. */
function report(results) {
  for (const result of results) console.log(JSON.stringify(result));
  if (results.some((result) => result.status !== "proved")) process.exitCode = 1;
}

/**
 * Reads the fact table, proves every fact and reports each.
 *
 * Raises:
 *   Error: when no facts file is given.
 */
export function orchestrateFacts(path) {
  // Without the table there is nothing to prove.
  if (!path) throw new Error(USAGE);
  report([...findMissingSections(path), ...proveFacts(readTable(path))]);
}

/** Tells whether this file is the one node was started with, also through a symlink. */
function isMainModule() {
  return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
}

if (isMainModule()) orchestrateFacts(process.argv[2]);
