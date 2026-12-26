#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { cli, isMain, print } from "../../lib/cli.ts";
import { buildChildEnv } from "../../lib/env.ts";
import { loadRepoSetup, matchesExtensions } from "../../lib/setup.ts";
import { git, porcelainPath } from "../../lib/shell.ts";
import {
  computeDiffDocStats,
  rgPatch,
  runChecks,
  runRgZeroChecks,
  runVerifyScript,
  updateReceipt,
} from "./lib/verify.ts";
const uniqExisting = (cwd: string, xs: string[]) => [...new Set(xs.filter((f) => f && existsSync(join(cwd, f))))];
export const dirtyFiles = (cwd: string): string[] =>
  uniqExisting(cwd, git(["status", "--porcelain", "-uall"], { cwd }).split("\n").filter(Boolean).map(porcelainPath));
export function committedFiles(cwd: string, base?: string): string[] {
  const def = "diff-tree --no-commit-id --name-only -r --root HEAD".split(" ");
  try {
    return uniqExisting(cwd, git(base ? ["diff", "--name-only", `origin/${base}...HEAD`] : def, { cwd }).split("\n"));
  } catch {
    return [];
  }
}
export function affectedTsProjects(cwd: string, files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const f of files)
    if (/\.[cm]?tsx?$/.test(f))
      out.add(f.startsWith("__tests__/") || /\.test\.[cm]?[jt]sx?$/.test(f) ? "tsconfig.test.json" : "tsconfig.json");
  return [...out].filter((p) => existsSync(join(cwd, p)));
}
type StepOpts = {
  cwd?: string;
  base?: string;
  typecheck?: boolean;
  tests?: string[];
  rgZero?: string[];
  verifyScript?: string;
};
export function runStepCheck({
  cwd = process.cwd(),
  base,
  typecheck = false,
  tests = [],
  rgZero = [],
  verifyScript,
}: StepOpts = {}) {
  const [root, cfg] = [resolve(cwd), loadRepoSetup(cwd)];
  const env = buildChildEnv(root, process.env, undefined, cfg);
  const chk = (tpl: any, v: Record<string, unknown>) => runChecks(tpl, { ...v, base }, root, env);
  const dirty = dirtyFiles(root);
  const files = dirty.length && !base ? dirty : [...new Set([...dirty, ...committedFiles(root, base)])];
  const lintFiles = files.filter((f) => matchesExtensions(f, cfg.lintExtensions));
  const tcFiles = files.filter((f) => matchesExtensions(f, cfg.typecheckExtensions));
  const okFlags = { linted: true, typechecked: true, tested: true, rgZeroOk: true };
  const s: any = { cwd: root, files, formatted: false, ok: true, ...okFlags };
  let formatOk = true;
  if (dirty.length && cfg.checks.format) {
    const fmt = chk(cfg.checks.format, { files: dirty });
    s.formatted = fmt.ranAny && fmt.ok;
    if (fmt.ranAny && !fmt.ok) ((formatOk = false), Object.assign(s, { ok: false, formatOutput: fmt.output }));
  }
  let lintRan = false;
  if (lintFiles.length && cfg.checks.lint) {
    const lint = chk(cfg.checks.lint, { files: lintFiles });
    lintRan = lint.ranAny;
    const warns = lint.output ? lint.output.split("\n").filter((l) => /\bwarning\b/i.test(l)) : [];
    if (warns.length) Object.assign(s, { lintWarningCount: warns.length, lintWarnings: warns.slice(0, 10) });
    if (lint.ranAny && !lint.ok)
      Object.assign(s, { linted: false, ok: false }, lint.output && { lintOutput: lint.output });
  }
  let tcRan = false;
  if (typecheck && cfg.checks.typecheck?.length) {
    const tc = chk(cfg.checks.typecheck, { files: tcFiles });
    tcRan = tc.ranAny;
    const errs = tc.results.filter((r) => !r.ok).map((r) => `${r.command}:\n${r.output}`);
    if (errs.length) Object.assign(s, { typechecked: false, ok: false, typeOutput: errs.join("\n") });
  }
  let testRan = false;
  if (tests.length && cfg.checks.testTargeted) {
    const tr = chk(cfg.checks.testTargeted, { tests, files });
    testRan = tr.ranAny;
    if (tr.ranAny && !tr.ok) Object.assign(s, { tested: false, ok: false });
    if (tr.output) s.testOutput = tr.output;
  }
  const rg = rgZero.length ? runRgZeroChecks(root, rgZero, cfg.sourceRoots) : null;
  if (rg)
    Object.assign(s, { rgZeroPassed: rg.passed }, !rg.ok && { rgZeroOk: false, ok: false, rgZeroFailed: rg.failed });
  const vs = runVerifyScript(root, verifyScript, env);
  if (vs.ran) {
    Object.assign(
      s,
      { reviewVerifyOk: vs.ok, reviewVerifyScript: vs.path },
      vs.output && { reviewVerifyOutput: vs.output },
    );
    if (!vs.ok) s.ok = false;
  }
  if (base) {
    try {
      const diff = git(["diff", `origin/${base}...HEAD`], { cwd: root });
      const ds = computeDiffDocStats(diff);
      s.diffStats = ds;
    } catch {}
  }
  const r1 = {
    ok: s.ok,
    formatted: formatOk,
    ...(lintRan && { linted: s.linted }),
    ...(tcRan && { typechecked: s.typechecked }),
    ...(vs.ran && { verifyScriptOk: vs.ok }),
  };
  updateReceipt(root, Object.assign(r1, testRan && { tested: s.tested, tests }, rg && rgPatch(true, rg)));
  return s;
}
if (isMain(import.meta.url)) {
  const { positionals, values: v } = cli("cwd base feature verify-script", "typecheck", "test tests rg-zero");
  const tests = [...(v.test || []), ...(v.tests || []), ...positionals];
  const o = {
    cwd: v.cwd || process.cwd(),
    base: v.base ?? v.feature,
    typecheck: v.typecheck === true,
    tests,
    verifyScript: v["verify-script"],
  };
  const res = runStepCheck({ ...o, rgZero: v["rg-zero"] || [] });
  print(res);
  if (!res.ok) process.exit(1);
}
