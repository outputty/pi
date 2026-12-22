import { execFile, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { buildChildEnv, excludeWorktreePath } from "./env.ts";
const execFileAsync = promisify(execFile);
export type RunOptions = Omit<ExecFileSyncOptionsWithStringEncoding, "encoding"> & { cwd?: string; input?: string };
const baseOpts = (o: RunOptions) => {
  const env = o.env ?? buildChildEnv(o.cwd ?? process.cwd());
  return { encoding: "utf8" as const, maxBuffer: 256 * 1024 * 1024, env, ...o };
};
export const run = (cmd: string, args: readonly string[], o: RunOptions = {}): string =>
  execFileSync(cmd, args, { stdio: [o.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"], ...baseOpts(o) });
export const runAsync = async (cmd: string, args: readonly string[], o: RunOptions = {}): Promise<string> =>
  String((await execFileAsync(cmd, args, baseOpts(o))).stdout);
export const git = (args: readonly string[], o: RunOptions = {}) => run("git", args, o).replace(/[\r\n]+$/, "");
export const gh = (args: readonly string[], o: RunOptions = {}) => run("gh", args, o).trim();
export const ghJson = <T = any>(args: readonly string[], o: RunOptions = {}): T => JSON.parse(run("gh", args, o));
export const commonDir = (o: RunOptions = {}) => git(["rev-parse", "--path-format=absolute", "--git-common-dir"], o);
export const findScript = (root: string, rel: string) =>
  ["ts", "mjs"].map((e) => join(root, `${rel}.${e}`)).find((p) => existsSync(p));
export const porcelainPath = (line: string): string => {
  const raw = (line.length > 3 && line[2] === " " ? line.slice(3) : line.slice(2)).trim();
  return (raw.includes(" -> ") ? raw.split(" -> ").pop()! : raw).replace(/^"|"$/g, "");
};
type WtOpts = { detach?: boolean; link?: readonly string[] };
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
  for (const entry of opts.link ?? []) {
    const [src, dst] = [join(main, entry), join(dir, entry)];
    if (!existsSync(src)) continue;
    try {
      if (lstatSync(dst).isSymbolicLink() && !existsSync(dst)) unlinkSync(dst);
      else continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    mkdirSync(dirname(dst), { recursive: true });
    symlinkSync(src, dst, "dir");
    excludeWorktreePath(dir, entry);
  }
  return dir;
}
type CliRes = { positionals: string[]; values: Record<string, any> };
export function cli(s = "", b = "", m = "", args = process.argv.slice(2)): CliRes {
  const mk = (k: string, spec: any) =>
    k
      .split(" ")
      .filter(Boolean)
      .map((x) => [x, spec]);
  const a = [
    ...mk(s, { type: "string" }),
    ...mk(b, { type: "boolean" }),
    ...mk(m, { type: "string", multiple: true }),
    ["help", { type: "boolean", short: "h" }],
  ];
  try {
    return parseArgs({ args, allowPositionals: true, options: Object.fromEntries(a) }) as CliRes;
  } catch (e) {
    if (!/^ERR_PARSE_ARGS_/.test(String((e as { code?: unknown }).code))) throw e;
    const valid = a.map(([k, o]) => `--${k}${o.type === "string" ? " <value>" : ""}`).join(", ");
    console.error(`${String((e as Error).message).split(". To specify")[0]}\nValid options: ${valid}`);
    return process.exit(2);
  }
}
export function isMain(metaUrl: string): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}
export const print = (result: unknown): void => console.log(JSON.stringify(result, null, 2));
