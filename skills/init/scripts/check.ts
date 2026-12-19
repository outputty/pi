#!/usr/bin/env node
/**
 * Checks the machine and pi's config for outputty, and with --write adds the config entries that are missing.
 * Checks configured models in `<cwd>/.pi/setup.json` (plus `.pi/setup.local.json`) without assuming a fixed provider.
 *
 * Usage: node check.ts [--write] [--cwd <dir>]
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { loadRepoSetup, type RepoSetup } from "../../build/scripts/lib/setup.ts";
import { isMain, print, run } from "../../build/scripts/lib/shell.ts";

const CONFIG_ENTRIES = [
  { file: "auth.json", key: ["claude-bridge", "type"], value: "api_key" },
  { file: "auth.json", key: ["claude-bridge", "key"], value: "not-used" },
  { file: "auth.json", key: ["claude-bridge", "env", "CLAUDE_CODE_SAFE_MODE"], value: "1" },
  { file: "settings.json", key: ["hideThinkingBlock"], value: false },
  { file: "settings.json", key: ["hideToolActivity"], value: true },
  { file: "subagents.json", key: ["backgroundByDefault"], value: true },
  { file: "subagents.json", key: ["defaultJoinMode"], value: "smart" },
  { file: "subagents.json", key: ["workflowsEnabled"], value: false },
  { file: "subagents.json", key: ["schedulingEnabled"], value: false },
  { file: "subagents.json", key: ["maxSubagentDepth"], value: 2 },
  { file: "subagents.json", key: ["maxConcurrentNested"], value: 0 },
  { file: "subagents.json", key: ["toolDescriptionMode"], value: "compact" },
  { file: "subagents.json", key: ["fallbackSubagent"], value: "none" },
  { file: "subagents.json", key: ["widgetMode"], value: "off" },
] as const;

function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

function readCommand(command: string, args: readonly string[]): string | null {
  try {
    return run(command, args);
  } catch {
    return null;
  }
}

export function collectConfiguredModels(setup: RepoSetup): string[] {
  const models = new Set<string>();
  for (const [key, value] of Object.entries(setup?.models ?? {})) {
    if (key !== "thinking" && typeof value === "string" && value.trim()) models.add(value.trim());
  }
  for (const [key, value] of Object.entries(setup?.agents ?? {})) {
    if (
      key !== "rules" &&
      key !== "oracleMaxRulings" &&
      value &&
      typeof value === "object" &&
      typeof value.model === "string"
    ) {
      models.add(value.model.trim());
    }
  }
  return [...models];
}

function hasListedModel(modelsOutput: string, spec: string): boolean {
  const slash = spec.indexOf("/");
  if (slash === -1) return modelsOutput.includes(spec);
  const provider = spec.slice(0, slash).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const model = spec.slice(slash + 1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${provider}\\s+${model}\\b`, "m").test(modelsOutput);
}

function readMachineChecks(cwd: string, runner = readCommand) {
  const packages = runner("pi", ["list"]) ?? "";
  const herdr = runner("herdr", ["integration", "status"]) ?? "";
  const setup = loadRepoSetup(cwd);
  const configuredModels = collectConfiguredModels(setup);
  const checks = [
    {
      check: "pi package @outputty/pi",
      ok: packages.includes("npm:@outputty/pi"),
      fix: "pi install npm:@outputty/pi",
    },
    { check: "herdr pi integration", ok: /^pi: current\b/m.test(herdr), fix: "herdr integration install pi" },
  ];
  if (configuredModels.length > 0) {
    const models = runner("pi", ["--list-models"]) ?? "";
    for (const modelSpec of configuredModels) {
      checks.push({
        check: `model ${modelSpec}`,
        ok: hasListedModel(models, modelSpec),
        fix: `configure/login provider for ${modelSpec} in pi (or adjust .pi/setup.json)`,
      });
    }
  }
  return checks;
}

function readJsonFile(path: string): Record<string, any> {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
}

function getValueAt(object: any, key: readonly string[]): unknown {
  return key.reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), object);
}

function readConfigStates(agentDir: string) {
  const files = Object.fromEntries(
    [...new Set(CONFIG_ENTRIES.map((entry) => entry.file))].map((file) => [file, readJsonFile(join(agentDir, file))]),
  );
  return CONFIG_ENTRIES.map((entry) => {
    const current = getValueAt(files[entry.file], entry.key);
    const state = current === undefined ? "missing" : isDeepStrictEqual(current, entry.value) ? "ok" : "differs";
    return { file: entry.file, key: entry.key.join("."), state, value: entry.value };
  });
}

function setValueAt(object: Record<string, any>, key: readonly string[], value: unknown): void {
  const parent = key.slice(0, -1).reduce<Record<string, any>>((node, part) => (node[part] ??= {}), object);
  parent[key.at(-1)!] = value;
}

function writeMissingEntries(agentDir: string): void {
  const states = readConfigStates(agentDir);
  const missing = CONFIG_ENTRIES.filter((_entry, index) => states[index].state === "missing");
  for (const file of new Set(missing.map((entry) => entry.file))) {
    const path = join(agentDir, file);
    const content = readJsonFile(path);
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) copyFileSync(path, path + ".bak");
    for (const entry of missing.filter((item) => item.file === file)) setValueAt(content, entry.key, entry.value);
    writeFileSync(path, JSON.stringify(content, null, 2) + "\n", { mode: 0o600 });
  }
}

/** Reads the command line, writes missing config entries when asked, and returns `{ machine, config }`. */
export function orchestrateInitCheck(
  argv: string[],
  options: { agentDir?: string; cwd?: string; runner?: typeof readCommand } = {},
) {
  const { values } = parseArgs({
    args: argv,
    options: { write: { type: "boolean" }, cwd: { type: "string" } },
  });
  const agentDir = options.agentDir ?? getAgentDir();
  const cwd = resolve(options.cwd ?? values.cwd ?? process.cwd());
  if (values.write) writeMissingEntries(agentDir);
  return { machine: readMachineChecks(cwd, options.runner), config: readConfigStates(agentDir) };
}

if (isMain(import.meta.url)) {
  print(orchestrateInitCheck(process.argv.slice(2)));
}
