#!/usr/bin/env node
/**
 * Measures how repeatably the objection classifier files the labelled cases: each run sends every case to the live
 * classifier, and each case reports how many runs matched its label.
 *
 * Usage: node objection-agreement.mjs [runs]
 *
 * Prints one JSON line per case, {"claim","want","matched":"<n>/<runs>","answers":[...]}, then one with the
 * milliseconds per call.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { classify } from "./objection.mjs";

const CASES_PATH = new URL("./objection-cases.json", import.meta.url);
const DEFAULT_RUNS = 10;

/** Turns each case into an objection with its claim as its only fact, the shape `classify` reads. */
function toObjections(cases) {
  const factsById = new Map(cases.map((item, index) => [index, { claim: item.claim }]));
  const objections = cases.map((item, index) => ({ claim: item.claim, kind: item.kind, facts: [index] }));
  return { objections, factsById };
}

/** Runs the classifier `runs` times over every case and returns each run's verdicts and duration. */
function sampleRuns(cases, runs) {
  const { objections, factsById } = toObjections(cases);
  return Array.from({ length: runs }, () => {
    const started = Date.now();
    const verdicts = classify(objections, factsById);
    return { verdicts, ms: Date.now() - started };
  });
}

/** Tells whether one verdict matches a case's label: a KEEP must also be of the case's kind. */
function isMatch(item, verdict) {
  if (item.want === "DROP") return verdict.verdict === "DROP";
  return verdict.verdict === "KEEP" && verdict.kind === item.kind;
}

/** Prints each case's agreement, then the call durations. */
function report(cases, samples) {
  cases.forEach((item, index) => {
    const answers = samples.map((sample) => sample.verdicts[index]);
    const matched = answers.filter((verdict) => isMatch(item, verdict)).length;
    const distinct = [...new Set(answers.map((verdict) => verdict.verdict + " " + verdict.kind))];
    console.log(
      JSON.stringify({
        claim: item.claim,
        want: item.want,
        matched: `${matched}/${samples.length}`,
        answers: distinct,
      }),
    );
  });
  console.log(JSON.stringify({ ms: samples.map((sample) => sample.ms) }));
}

/** Reads the cases, runs the classifier over them and reports agreement. */
export function orchestrateAgreement(runs = DEFAULT_RUNS) {
  const cases = JSON.parse(readFileSync(CASES_PATH, "utf8"));
  report(cases, sampleRuns(cases, Number(runs)));
}

/** Tells whether this file is the one node was started with, also through a symlink. */
function isMainModule() {
  return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
}

if (isMainModule()) orchestrateAgreement(process.argv[2]);
