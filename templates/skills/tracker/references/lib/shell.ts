/** Runs commands without a shell and prints JSON results. */
import { execFile, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { promisify } from "node:util";

type Opts = Omit<ExecFileSyncOptionsWithStringEncoding, "encoding">;
const execFileAsync = promisify(execFile);
const BASE = { encoding: "utf8" as const, maxBuffer: 256 * 1024 * 1024 };

export const run = (cmd: string, args: readonly string[], opts: Opts = {}): string =>
  execFileSync(cmd, args, { ...BASE, stdio: ["ignore", "pipe", "pipe"], ...opts });

export const runAsync = async (cmd: string, args: readonly string[], opts: Opts = {}): Promise<string> =>
  String((await execFileAsync(cmd, args, { ...BASE, ...opts })).stdout);

export const print = (result: unknown): void => console.log(JSON.stringify(result, null, 2));
