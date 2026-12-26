#!/usr/bin/env node
/** Executes a repo command with worktree node_modules/.bin, .nvmrc Node, and CI=true env. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { buildChildEnv } from "../lib/env.ts";
import { linkWorktreeEntries } from "../lib/fs.ts";
import { loadRepoSetup } from "../lib/setup.ts";
import { commonDir } from "../lib/shell.ts";

const splitArgs = (raw: readonly string[]) => {
  const sep = raw.indexOf("--");
  return sep < 0
    ? { flagArgs: [...raw], passThrough: [] }
    : { flagArgs: raw.slice(0, sep), passThrough: raw.slice(sep + 1) };
};

/** Links shared worktree entries and optionally runs install/build. */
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

/** Executes `cmd` with `args` inside `cwd` using repo child env. */
export function execInRepo(cwd: string, cmd: string, args: readonly string[]): number {
  const env = buildChildEnv(resolve(cwd));
  try {
    execFileSync(cmd, args, { cwd: resolve(cwd), env, stdio: "inherit" });
    return 0;
  } catch (e: any) {
    return typeof e.status === "number" ? e.status : 1;
  }
}

let passThroughCmd: string[] = [];

export const command = {
  meta: { name: "exec", description: "Execute a command in repo worktree with child env" },
  args: {
    cwd: { type: "string" as const, description: "Worktree directory" },
    setup: { type: "boolean" as const, description: "Link worktree entries before running" },
    install: { type: "boolean" as const, description: "Run pnpm install if node_modules missing" },
    build: { type: "boolean" as const, description: "Run pnpm build if dist missing" },
  },
  run({ args, rawArgs }: { args: Record<string, any>; rawArgs?: string[] }) {
    const cwd = resolve(args.cwd || process.cwd());
    const cmdArgs = passThroughCmd.length ? passThroughCmd : rawArgs ? splitArgs(rawArgs).passThrough : [];
    const pos = Array.isArray(args._) ? args._.map(String) : [];
    if (args.setup || args.install || args.build) {
      const res = ensureWorktreeSetup(cwd, { install: Boolean(args.install), build: Boolean(args.build) });
      if (cmdArgs.length === 0 && pos.length === 0) {
        print({ ok: true, cwd, ...res });
        process.exit(0);
      }
    }
    const full = cmdArgs.length ? cmdArgs : pos;
    if (full.length === 0) throw new Error("usage: outputty build exec [--cwd <dir>] [--setup] -- <cmd> [args...]");
    process.exit(execInRepo(cwd, full[0]!, full.slice(1)));
  },
};

if (isMain(import.meta.url)) {
  const { flagArgs, passThrough } = splitArgs(process.argv.slice(2));
  passThroughCmd = passThrough;
  await runCli(command, { rawArgs: flagArgs });
}
