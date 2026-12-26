#!/usr/bin/env node
/** Declarative positive/negative ripgrep and path existence gate without shell || true masking. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import picomatch from "picomatch";
import { globSync } from "tinyglobby";
import { isMain, print, runCli } from "../lib/cli.ts";

const DEFAULT_DIRS = ["src", "__tests__", "tests", "extensions", "skills", "agents", "packages", "cli"];
const hasGlob = (pattern: string) => /[*?[\]{}!]/.test(pattern);

function pathMatches(root: string, pattern: string): string[] {
  if (!hasGlob(pattern)) return existsSync(resolve(root, pattern)) ? [pattern] : [];
  const matches = globSync(pattern, { cwd: root, onlyFiles: false, expandDirectories: false });
  if (matches.length > 0) return matches;
  const isMatch = picomatch(pattern);
  return globSync("**/*", { cwd: root, onlyFiles: false, ignore: ["node_modules/**", ".git/**"] }).filter((p) =>
    isMatch(p),
  );
}

/** Runs declarative ripgrep and path existence/absence checks inside `opts.cwd`. */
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
    if (pathMatches(root, p).length > 0) failures.push({ check: "absent", target: p, detail: "path still exists" });
  }
  for (const p of opts.exists ?? []) {
    if (pathMatches(root, p).length === 0) failures.push({ check: "exists", target: p, detail: "path missing" });
  }
  return { ok: failures.length === 0, dirs, failures };
}

export const command = {
  meta: { name: "rg-gate", description: "Declarative positive/negative ripgrep and path gate" },
  args: {
    cwd: { type: "string" as const, description: "Repository directory" },
    dir: { type: "string" as const, multiple: true, description: "Directory to search (repeatable)" },
    zero: { type: "string" as const, multiple: true, description: "Pattern that must have 0 matches (repeatable)" },
    nonzero: { type: "string" as const, multiple: true, description: "Pattern that must have >0 matches (repeatable)" },
    absent: { type: "string" as const, multiple: true, description: "Path/glob that must not exist (repeatable)" },
    exists: { type: "string" as const, multiple: true, description: "Path/glob that must exist (repeatable)" },
  },
  run({ args }: { args: Record<string, any> }) {
    const res = runRgGate({
      cwd: args.cwd || process.cwd(),
      dirs: args.dir,
      zero: args.zero,
      nonzero: args.nonzero,
      absent: args.absent,
      exists: args.exists,
    });
    print(res);
    process.exit(res.ok ? 0 : 1);
  },
};

if (isMain(import.meta.url)) await runCli(command);
