import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { defineCommand, runMain, type ArgsDef, type CommandDef, type RunMainOptions } from "citty";

type CliRes = { positionals: string[]; values: Record<string, any> };

/**
 * Runs a `citty` command definition with standard CLI handling.
 *
 * @example
 * await runCli({ meta: { name: "tool" }, run() { print({ ok: true }); } });
 */
export function runCli<T extends ArgsDef = ArgsDef>(def: CommandDef<T>, opts?: RunMainOptions): Promise<void> {
  return runMain(defineCommand(def), opts);
}

/**
 * Parses space-delimited string, boolean, and multi-string CLI flags, exiting 2 on unknown flags.
 *
 * @example
 * const { positionals, values } = cli("cwd base", "dry-run");
 */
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

/**
 * Returns `true` when `metaUrl` matches the executed entrypoint script.
 *
 * @example
 * if (isMain(import.meta.url)) print({ ok: true });
 */
export function isMain(metaUrl: string): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

/**
 * Prints a value as pretty-printed JSON to stdout.
 *
 * @example
 * print({ ok: true });
 */
export const print = (result: unknown): void => console.log(JSON.stringify(result, null, 2));
