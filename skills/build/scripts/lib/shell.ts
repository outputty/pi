/** Shared process, git, gh, worktree, and CLI entry-point helpers for `@outputty/pi` scripts. */
import { execFile, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildChildEnv } from "./env.ts";

const execFileAsync = promisify(execFile);

export type RunOptions = Omit<ExecFileSyncOptionsWithStringEncoding, "encoding"> & {
  cwd?: string;
  input?: string;
};

/** Runs `command` with `args` and returns its stdout; a failing command throws with its stderr. */
export function run(command: string, args: readonly string[], options: RunOptions = {}): string {
  const cwd = options.cwd ?? process.cwd();
  return execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: options.input !== undefined ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
    env: options.env ?? buildChildEnv(cwd),
    ...options,
  });
}

/** Runs `command` asynchronously with `args` and resolves to its stdout. */
export async function runAsync(command: string, args: readonly string[], options: RunOptions = {}): Promise<string> {
  const cwd = options.cwd ?? process.cwd();
  const { stdout } = await execFileAsync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: options.env ?? buildChildEnv(cwd),
    ...options,
  });
  return String(stdout);
}

/** Runs `git` with `args` and returns trimmed stdout. */
export function git(args: readonly string[], options: RunOptions = {}): string {
  return run("git", args, options).trim();
}

/** Runs `gh` with `args` and returns trimmed stdout. */
export function gh(args: readonly string[], options: RunOptions = {}): string {
  return run("gh", args, options).trim();
}

/** Runs `gh` with `args` and parses its JSON output. */
export function ghJson<T = any>(args: readonly string[], options: RunOptions = {}): T {
  return JSON.parse(run("gh", args, options)) as T;
}

/** Ensures `<mainCheckout>/.worktrees/<worktreeName>` exists on `origin/<baseBranch>`, returning its path. */
export function ensureWorktree(mainCheckout: string, worktreeName: string, baseBranch = "main"): string {
  if (!worktreeName) return mainCheckout;
  const dir = join(mainCheckout, ".worktrees", worktreeName);
  if (existsSync(dir)) return dir;
  mkdirSync(dirname(dir), { recursive: true });
  git(["fetch", "origin", baseBranch], { cwd: mainCheckout });
  git(["worktree", "add", dir, "-b", worktreeName, `origin/${baseBranch}`], { cwd: mainCheckout });
  return dir;
}

/** Returns whether the module `metaUrl` was invoked directly as the CLI entry point. */
export function isMain(metaUrl: string): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

/** Prints a script's result as JSON. */
export function print(result: unknown): void {
  console.log(JSON.stringify(result, null, 2));
}
