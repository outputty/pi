import { execFile, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { buildChildEnv, excludeWorktreePath } from "./env.ts";
import { linkWorktreeEntries } from "./fs.ts";

const execFileAsync = promisify(execFile);

export type RunOptions = Omit<ExecFileSyncOptionsWithStringEncoding, "encoding"> & { cwd?: string; input?: string };

const baseOpts = (o: RunOptions) => {
  const env = o.env ?? buildChildEnv(o.cwd ?? process.cwd());
  return { encoding: "utf8" as const, maxBuffer: 256 * 1024 * 1024, env, ...o };
};

/**
 * Executes a command synchronously with child environment defaults and returns stdout.
 *
 * @example
 * const status = run("git", ["status", "--short"]);
 */
export const run = (cmd: string, args: readonly string[], o: RunOptions = {}): string =>
  execFileSync(cmd, args, { stdio: [o.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"], ...baseOpts(o) });

/**
 * Executes a command asynchronously with child environment defaults and returns stdout.
 *
 * @example
 * const out = await runAsync("git", ["rev-parse", "HEAD"]);
 */
export const runAsync = async (cmd: string, args: readonly string[], o: RunOptions = {}): Promise<string> =>
  String((await execFileAsync(cmd, args, baseOpts(o))).stdout);

/**
 * Runs a `git` subcommand and trims trailing newlines.
 *
 * @example
 * const branch = git(["branch", "--show-current"]);
 */
export const git = (args: readonly string[], o: RunOptions = {}) => run("git", args, o).replace(/[\r\n]+$/, "");

/**
 * Runs a `gh` CLI subcommand and trims surrounding whitespace.
 *
 * @example
 * const url = gh(["pr", "view", "--json", "url", "-q", ".url"]);
 */
export const gh = (args: readonly string[], o: RunOptions = {}) => run("gh", args, o).trim();

/**
 * Runs a `gh` CLI subcommand and parses its JSON output.
 *
 * @example
 * const issue = ghJson<{ title: string }>(["issue", "view", "1", "--json", "title"]);
 */
export const ghJson = <T = any>(args: readonly string[], o: RunOptions = {}): T => JSON.parse(run("gh", args, o));

/**
 * Returns the absolute `--git-common-dir` path for a repository.
 *
 * @example
 * const dir = commonDir({ cwd: process.cwd() });
 */
export const commonDir = (o: RunOptions = {}) => git(["rev-parse", "--path-format=absolute", "--git-common-dir"], o);

/**
 * Finds the first existing `.ts` or `.mjs` script at `<root>/<rel>.<ext>`.
 *
 * @example
 * const script = findScript(root, ".agents/skills/tracker/references/tickets");
 */
export const findScript = (root: string, rel: string) =>
  ["ts", "mjs"].map((e) => join(root, `${rel}.${e}`)).find((p) => existsSync(p));

/**
 * Extracts the destination path from a `git status --porcelain` line.
 *
 * @example
 * const file = porcelainPath("R  old.ts -> new.ts");
 */
export const porcelainPath = (line: string): string => {
  const raw = (line.length > 3 && line[2] === " " ? line.slice(3) : line.slice(2)).trim();
  return (raw.includes(" -> ") ? raw.split(" -> ").pop()! : raw).replace(/^"|"$/g, "");
};

type WtOpts = { detach?: boolean; link?: readonly string[] };

/**
 * Ensures a git worktree exists at `<main>/.worktrees/<name>` and symlinks requested shared entries.
 *
 * @example
 * const wt = ensureWorktree("/repo", "ticket-1", "main", { link: ["node_modules"] });
 */
export function ensureWorktree(main: string, name: string, base = "main", opts: WtOpts = {}): string {
  if (!name) return main;
  const dir = join(main, ".worktrees", name);
  if (!existsSync(dir)) {
    mkdirSync(dirname(dir), { recursive: true });
    git(["fetch", "origin", base], { cwd: main });
    if (opts.detach) {
      git(["worktree", "add", "--detach", dir, `origin/${base}`], { cwd: main });
    } else {
      let branchExists = false;
      try {
        git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`], { cwd: main });
        branchExists = true;
      } catch {}
      // Never use -B: resetting an existing branch silently discards unpushed commits.
      const wtArgs = branchExists
        ? ["worktree", "add", dir, name]
        : ["worktree", "add", "-b", name, dir, `origin/${base}`];
      git(wtArgs, { cwd: main });
    }
  }
  linkWorktreeEntries(main, dir, opts.link ?? [], { exclude: excludeWorktreePath });
  return dir;
}
