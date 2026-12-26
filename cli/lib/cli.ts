import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  defineCommand,
  runMain,
  type ArgDef,
  type ArgsDef,
  type CommandContext,
  type CommandDef,
  type RunMainOptions,
} from "citty";

export type CliArgDef = ArgDef & { multiple?: boolean };
export type CliArgsDef = Record<string, CliArgDef>;

export type CliCommandDef<T extends CliArgsDef = CliArgsDef> = Omit<CommandDef<T>, "args" | "subCommands"> & {
  args?: T;
  subCommands?: Record<string, CliCommandDef<any> | (() => Promise<CliCommandDef<any>>)>;
};

const toCamel = (name: string): string => name.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());

function readAliases(spec: CliArgDef): string[] {
  if (!("alias" in spec) || !spec.alias) return [];
  return Array.isArray(spec.alias) ? spec.alias : [spec.alias];
}

function allowedArgKeys(argsDef: CliArgsDef | undefined): Set<string> {
  const keys = new Set<string>(["_", "help", "h"]);
  for (const [name, spec] of Object.entries(argsDef ?? {})) {
    keys.add(name);
    keys.add(toCamel(name));
    if (name.startsWith("no-")) {
      const pos = name.slice(3);
      keys.add(pos);
      keys.add(toCamel(pos));
    }
    for (const alias of readAliases(spec)) keys.add(alias);
  }
  return keys;
}

function formatValidOptions(argsDef: CliArgsDef | undefined): string {
  const entries = Object.entries(argsDef ?? {}).filter(([, o]) => o.type !== "positional");
  const opts = entries.map(([k, o]) => `--${k}${o.type === "string" ? " <value>" : ""}`);
  opts.push("--help");
  return opts.join(", ");
}

function validateArgs(argsDef: CliArgsDef | undefined, parsed: Record<string, unknown>): void {
  const allowed = allowedArgKeys(argsDef);
  for (const key of Object.keys(parsed)) {
    if (!allowed.has(key)) {
      const flag = key.length === 1 ? `-${key}` : `--${key}`;
      console.error(`Unknown option '${flag}'\nValid options: ${formatValidOptions(argsDef)}`);
      process.exit(2);
    }
  }
}

async function preValidateRawArgs(def: CliCommandDef<any>, rawArgs: readonly string[]): Promise<void> {
  let cur: CliCommandDef<any> = def;
  let idx = 0;
  while (cur.subCommands && idx < rawArgs.length) {
    const tok = rawArgs[idx];
    if (tok === "--") break;
    if (tok.startsWith("-")) break;
    const sub = cur.subCommands[tok];
    if (!sub) break;
    cur = typeof sub === "function" ? await sub() : sub;
    idx++;
  }
  const allowed = allowedArgKeys(cur.args);
  for (let i = idx; i < rawArgs.length; i++) {
    const tok = rawArgs[i];
    if (tok === "--") break;
    if (!tok.startsWith("-") || tok === "-") continue;
    const rawName = tok.startsWith("--") ? tok.slice(2).split("=")[0] : tok.slice(1, 2);
    if (!allowed.has(rawName) && !allowed.has(toCamel(rawName))) {
      const flag = rawName.length === 1 ? `-${rawName}` : `--${rawName}`;
      console.error(`Unknown option '${flag}'\nValid options: ${formatValidOptions(cur.args)}`);
      process.exit(2);
    }
    const spec = cur.args?.[rawName];
    if (spec?.type === "string" && !tok.includes("=") && i + 1 < rawArgs.length) i++;
  }
}

function collectMultiArgs(argsDef: CliArgsDef | undefined, rawArgs: readonly string[]): Record<string, string[]> {
  const multiNames = new Map<string, string>();
  for (const [name, spec] of Object.entries(argsDef ?? {})) {
    if (!spec.multiple) continue;
    multiNames.set(`--${name}`, name);
    for (const alias of readAliases(spec)) multiNames.set(alias.length === 1 ? `-${alias}` : `--${alias}`, name);
  }
  if (multiNames.size === 0) return {};

  const collected: Record<string, string[]> = {};
  for (const name of new Set(multiNames.values())) collected[name] = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const token = rawArgs[i];
    if (token === "--") break;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      const flag = token.slice(0, eqIdx);
      const target = multiNames.get(flag);
      if (target) collected[target].push(token.slice(eqIdx + 1));
      continue;
    }
    const target = multiNames.get(token);
    if (target && i + 1 < rawArgs.length) {
      collected[target].push(rawArgs[i + 1]);
      i++;
    }
  }
  return collected;
}

/**
 * Splits `rawArgs` at the first `--` separator into CLI flags and pass-through command arguments.
 *
 * @example
 * const { flagArgs, passThrough } = splitPassThrough(["--setup", "--", "pnpm", "test"]);
 */
export function splitPassThrough(rawArgs: readonly string[]): { flagArgs: string[]; passThrough: string[] } {
  const sep = rawArgs.indexOf("--");
  if (sep < 0) return { flagArgs: [...rawArgs], passThrough: [] };
  return { flagArgs: rawArgs.slice(0, sep), passThrough: rawArgs.slice(sep + 1) };
}

/**
 * Wraps a `citty` command definition with strict unknown-flag rejection (exit 2) and multi-value flag collection.
 *
 * @example
 * const cmd = defineCliCommand({ meta: { name: "tool" }, run() { print({ ok: true }); } });
 */
export function defineCliCommand<T extends CliArgsDef = CliArgsDef>(def: CliCommandDef<T>): CommandDef<ArgsDef> {
  const wrappedSubs = def.subCommands
    ? Object.fromEntries(
        Object.entries(def.subCommands).map(([k, sub]) => [
          k,
          typeof sub === "function" ? async () => defineCliCommand(await sub()) : defineCliCommand(sub),
        ]),
      )
    : undefined;

  const userSetup = def.setup;
  const userRun = def.run;

  return defineCommand({
    ...(def as Record<string, unknown>),
    args: def.args as ArgsDef | undefined,
    subCommands: wrappedSubs,
    async setup(ctx: CommandContext<ArgsDef>) {
      if (!def.subCommands) {
        validateArgs(def.args, ctx.args as Record<string, unknown>);
      } else {
        const firstPos = Array.isArray(ctx.args._) ? ctx.args._[0] : undefined;
        const hasSub = typeof firstPos === "string" && firstPos in def.subCommands;
        if (!hasSub) validateArgs(def.args, ctx.args as Record<string, unknown>);
      }
      if (userSetup) await userSetup(ctx as CommandContext<T>);
    },
    async run(ctx: CommandContext<ArgsDef>) {
      const multi = collectMultiArgs(def.args, ctx.rawArgs);
      for (const [k, vals] of Object.entries(multi)) {
        (ctx.args as Record<string, unknown>)[k] = vals;
        (ctx.args as Record<string, unknown>)[toCamel(k)] = vals;
      }
      if (userRun) return userRun(ctx as CommandContext<T>);
    },
  } as CommandDef<ArgsDef>);
}

/**
 * Runs a `citty` command definition with standard CLI handling, `--help` (exit 0), and unknown-flag exit `2`.
 *
 * @example
 * await runCli({ meta: { name: "tool" }, run() { print({ ok: true }); } });
 */
export async function runCli<T extends CliArgsDef = CliArgsDef>(
  def: CliCommandDef<T>,
  opts?: RunMainOptions,
): Promise<void> {
  const rawArgs = opts?.rawArgs ?? process.argv.slice(2);
  await preValidateRawArgs(def, rawArgs);
  return runMain(defineCliCommand(def), opts);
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
