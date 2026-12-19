/** Runs commands without a shell, so no argument needs quoting, and returns what they print. */
import { execFile, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Runs `command` with `args` and returns its stdout; a failing command throws with its stderr. */
export function run(
  command: string,
  args: readonly string[],
  options: Omit<ExecFileSyncOptionsWithStringEncoding, "encoding"> = {},
): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

/** Runs `command` asynchronously with `args` and resolves to its stdout. */
export async function runAsync(
  command: string,
  args: readonly string[],
  options: Omit<ExecFileSyncOptionsWithStringEncoding, "encoding"> = {},
): Promise<string> {
  const { stdout } = await execFileAsync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
  return String(stdout);
}

/** Prints a script's result as JSON. */
export function print(result: unknown): void {
  console.log(JSON.stringify(result, null, 2));
}
