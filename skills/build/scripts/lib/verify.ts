import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { readJsonOptional, runCommandTemplate } from "./setup.ts";
type S = string;
type B = boolean;
type Env = Record<S, S | undefined>;
type RgFail = { pattern: S; output: S };
type RgPart = { rgZeroOk?: B; rgZeroPassed?: S[]; rgZeroFailed?: RgFail[] };
export type VerifyReceipt = {
  head: S;
  at?: S;
  ok?: B;
  formatted?: B;
  linted?: B;
  typechecked?: B;
  tested?: B;
  verifyScriptOk?: B;
  tests?: S[];
} & RgPart;
const revParse = (root: S, args: S[]): S | null => {
  try {
    const stdio: ("ignore" | "pipe")[] = ["ignore", "pipe", "pipe"];
    return execFileSync("git", ["rev-parse", ...args], { cwd: resolve(root), encoding: "utf8", stdio }).trim();
  } catch {
    return null;
  }
};
export const headShaOf = (root: S) => revParse(root, ["HEAD"]);
export const receiptPathFor = (root: S) => {
  const d = revParse(root, ["--path-format=absolute", "--git-dir"]);
  return d ? join(d, "outputty-verify.json") : null;
};
export const readReceipt = (root: S): VerifyReceipt | null => {
  const p = receiptPathFor(root);
  return p ? (readJsonOptional(p) as VerifyReceipt | null) : null;
};
export function updateReceipt(root: S, patch: Partial<VerifyReceipt>, preserve = false): VerifyReceipt | null {
  const [head, path] = [headShaOf(root), receiptPathFor(root)];
  if (!head || !path) return null;
  const prev = readReceipt(root);
  const base: VerifyReceipt = prev?.head === head ? prev : { head };
  const next: VerifyReceipt = { ...base, ...patch, head, at: new Date().toISOString() };
  if (preserve) {
    const dims = ["formatted", "linted", "typechecked", "tested", "rgZeroOk", "verifyScriptOk"] as const;
    for (const k of dims) if (base[k] === false && patch[k] !== true) ((next[k] = false), (next.ok = false));
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic.sync(path, JSON.stringify(next, null, 2) + "\n");
  return next;
}
export const rgPatch = (ran: B, rg: { ok: B; passed: S[]; failed: RgFail[] }) =>
  ran ? { rgZeroOk: rg.ok, rgZeroPassed: rg.passed, rgZeroFailed: rg.failed } : {};
export function runChecks(tpl: S | S[] | undefined, vars: Record<S, unknown>, cwd: S, env: Env) {
  const list = Array.isArray(tpl) ? tpl : tpl ? [tpl] : [];
  const results = list.map((cmd) => runCommandTemplate(cmd, vars, cwd, env)).filter((r) => r.ran || r.missing);
  const output = results.flatMap((r) => (r.output ? [r.output] : [])).join("\n");
  return { ranAny: results.length > 0, ok: results.every((r) => r.ok), results, output };
}
type Dirs = S | readonly S[];
export function runRgZeroChecks(root: S, patterns?: readonly S[], searchDir: Dirs = "src/") {
  const [dir, passed, failed] = [resolve(root), [] as S[], [] as RgFail[]];
  if (!patterns?.length) return { ok: true, passed, failed };
  const dirs = (Array.isArray(searchDir) ? searchDir : [searchDir]).filter((d) => existsSync(join(dir, d)));
  const targets = dirs.length ? dirs : ["."];
  const piRg = join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent"), "bin/rg");
  const rgBin = !spawnSync("rg", ["--version"], { encoding: "utf8" }).error ? "rg" : existsSync(piRg) ? piRg : null;
  const o = { cwd: dir, encoding: "utf8" as const };
  for (const pattern of patterns) {
    const res = spawnSync(rgBin ?? "grep", [rgBin ? "-n" : "-rnE", pattern, ...targets], o);
    const out = `${res.stdout || res.stderr || res.error?.message || ""}`.trim().split("\n").slice(0, 15).join("\n");
    if (res.status === 1) passed.push(pattern);
    else failed.push({ pattern, output: out });
  }
  return { ok: !failed.length, passed, failed };
}
export function computeDiffDocStats(diff: S) {
  let [added, removed, docsAdded, docsRemoved] = [0, 0, 0, 0];
  const docStrippedFiles: Array<{ file: S; net: number }> = [];
  for (const sec of diff.split(/(?=^diff --git )/m).filter(Boolean)) {
    const m = /^diff --git (?:"a\/.+" "b\/(.+)"|a\/.+ b\/(.+))$/m.exec(sec);
    const file = m?.[1] ?? m?.[2] ?? "";
    const deleted = /\ndeleted file mode\b|\n\+\+\+ \/dev\/null\b/.test(sec);
    let [fa, fr] = [0, 0];
    for (const l of sec.split("\n")) {
      if (l.startsWith("+++") || l.startsWith("---")) continue;
      if (l.startsWith("+")) ((added += 1), /^\+\s*(\/\*\*|""")/.test(l) && (fa += 1));
      else if (l.startsWith("-")) ((removed += 1), /^-\s*(\/\*\*|""")/.test(l) && (fr += 1));
    }
    ((docsAdded += fa), (docsRemoved += fr));
    if (!deleted && file && fr - fa >= 3) docStrippedFiles.push({ file, net: fa - fr });
  }
  return {
    added,
    removed,
    net: added - removed,
    docsAdded,
    docsRemoved,
    docsNet: docsAdded - docsRemoved,
    docStrippedFiles,
  };
}
export function runVerifyScript(root: S, scriptPath?: S, env: Env = process.env) {
  const rel = scriptPath?.trim() || "tmp/review-verify.mjs";
  const abs = resolve(root, rel);
  if (!existsSync(abs)) return { ran: false, path: "", ok: true, output: "", source: "" };
  const res = spawnSync(process.execPath, [abs], { cwd: resolve(root), env, encoding: "utf8", timeout: 60_000 });
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}${res.error ? `\n${res.error.message}` : ""}`.trim();
  const source = readFileSync(abs, "utf8").slice(0, 8_000);
  return { ran: true, path: abs, ok: !res.error && res.status === 0, output, source };
}
