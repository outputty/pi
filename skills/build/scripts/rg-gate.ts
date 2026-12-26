#!/usr/bin/env node
/** Declarative positive/negative ripgrep and path existence gate without shell || true masking. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { cli, isMain, print } from "../../lib/cli.ts";

const DEFAULT_DIRS = ["src", "__tests__", "tests", "extensions", "skills", "agents", "packages"];

export function runRgGate(opts: {
  cwd: string;
  dirs?: string[];
  zero?: string[];
  nonzero?: string[];
  absent?: string[];
  exists?: string[];
}): {
  ok: boolean;
  dirs: string[];
  failures: Array<{ check: string; target: string; detail: string }>;
} {
  const root = resolve(opts.cwd);
  const candidateDirs = opts.dirs?.length ? opts.dirs : DEFAULT_DIRS;
  const dirs = candidateDirs.filter((d) => existsSync(join(root, d)));
  const failures: Array<{ check: string; target: string; detail: string }> = [];

  const rg = (pat: string): { count: number; sample: string } => {
    if (dirs.length === 0) return { count: 0, sample: "" };
    try {
      const out = execFileSync("rg", ["-n", pat, ...dirs], { cwd: root, encoding: "utf8", stdio: "pipe" });
      const lines = out.trim().split("\n").filter(Boolean);
      return { count: lines.length, sample: lines.slice(0, 5).join("\n") };
    } catch (e: any) {
      if (e.status === 1) return { count: 0, sample: "" };
      throw e;
    }
  };

  for (const pat of opts.zero ?? []) {
    const res = rg(pat);
    if (res.count > 0) failures.push({ check: "rg-zero", target: pat, detail: `${res.count} matches:\n${res.sample}` });
  }
  for (const pat of opts.nonzero ?? []) {
    const res = rg(pat);
    if (res.count === 0) failures.push({ check: "rg-nonzero", target: pat, detail: "0 matches" });
  }
  for (const p of opts.absent ?? []) {
    if (existsSync(resolve(root, p))) failures.push({ check: "absent", target: p, detail: "path still exists" });
  }
  for (const p of opts.exists ?? []) {
    if (!existsSync(resolve(root, p))) failures.push({ check: "exists", target: p, detail: "path missing" });
  }
  return { ok: failures.length === 0, dirs, failures };
}

if (isMain(import.meta.url)) {
  const { values } = cli("cwd", "", "dir zero nonzero absent exists");
  if (values.help) {
    console.log(
      "Usage: rg-gate.ts [--cwd <dir>] [--dir <d>...] [--zero <pat>...] [--nonzero <pat>...] [--absent <path>...] [--exists <path>...]",
    );
    process.exit(0);
  }
  const res = runRgGate({
    cwd: values.cwd || process.cwd(),
    dirs: values.dir,
    zero: values.zero,
    nonzero: values.nonzero,
    absent: values.absent,
    exists: values.exists,
  });
  print(res);
  process.exit(res.ok ? 0 : 1);
}
