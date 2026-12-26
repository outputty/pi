#!/usr/bin/env node
/** Executes a repo command with worktree node_modules/.bin, .nvmrc Node, and CI=true env. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cli, isMain, print } from "../../lib/cli.ts";
import { buildChildEnv } from "../../lib/env.ts";
import { linkWorktreeEntries } from "../../lib/fs.ts";
import { loadRepoSetup } from "../../lib/setup.ts";
import { commonDir } from "../../lib/shell.ts";

export function ensureWorktreeSetup(
  cwd: string,
  opts: { install?: boolean; build?: boolean } = {},
): { linked: string[] } {
  const root = resolve(cwd);
  const mainRoot = dirname(commonDir({ cwd: root }));
  const setup = loadRepoSetup(mainRoot);
  const linked = linkWorktreeEntries(mainRoot, root, setup.worktree.link);
  const env = buildChildEnv(root);
  if (opts.install && !existsSync(join(root, "node_modules"))) {
    execFileSync("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], {
      cwd: root,
      env: { ...env, CI: "true" },
      stdio: "inherit",
    });
  }
  if (opts.build && !existsSync(join(root, "dist"))) {
    execFileSync("pnpm", ["build"], { cwd: root, env, stdio: "inherit" });
  }
  return { linked };
}

export function execInRepo(cwd: string, cmd: string, args: readonly string[]): number {
  const env = buildChildEnv(resolve(cwd));
  try {
    execFileSync(cmd, args, { cwd: resolve(cwd), env, stdio: "inherit" });
    return 0;
  } catch (e: any) {
    return typeof e.status === "number" ? e.status : 1;
  }
}

if (isMain(import.meta.url)) {
  const raw = process.argv.slice(2);
  const sep = raw.indexOf("--");
  const flagArgs = sep >= 0 ? raw.slice(0, sep) : raw;
  const cmdArgs = sep >= 0 ? raw.slice(sep + 1) : [];
  const { positionals, values } = cli("cwd", "setup install build", "", flagArgs);
  if (values.help) {
    console.log("Usage: exec.ts [--cwd <dir>] [--setup] [--install] [--build] -- <cmd> [args...]");
    process.exit(0);
  }
  const cwd = resolve(values.cwd || process.cwd());
  if (values.setup || values.install || values.build) {
    const res = ensureWorktreeSetup(cwd, { install: Boolean(values.install), build: Boolean(values.build) });
    if (cmdArgs.length === 0 && positionals.length === 0) {
      print({ ok: true, cwd, ...res });
      process.exit(0);
    }
  }
  const full = cmdArgs.length ? cmdArgs : positionals;
  if (full.length === 0) throw new Error("usage: exec.ts [--cwd <dir>] [--setup] -- <cmd> [args...]");
  process.exit(execInRepo(cwd, full[0]!, full.slice(1)));
}
