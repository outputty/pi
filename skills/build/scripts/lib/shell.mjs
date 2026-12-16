/** Runs commands without a shell, so no argument needs quoting, and returns what they print. */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Runs `command` with `args` and returns its stdout; a failing command throws with its stderr. */
export function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

/** Runs `command` asynchronously with `args` and resolves to its stdout. */
export async function runAsync(command, args, options = {}) {
  const { stdout } = await execFileAsync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
  return stdout;
}

/** Prints a script's result as JSON. */
export function print(result) {
  console.log(JSON.stringify(result, null, 2));
}
