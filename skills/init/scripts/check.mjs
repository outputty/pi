#!/usr/bin/env node
/**
 * Checks the machine and pi's config for outputty, and with --write adds the config entries that are missing.
 *
 * Usage: node check.mjs [--write]
 *
 * Prints { machine, config }: each machine check with `ok` and the `fix` command when it fails, and each config
 * entry of `~/.pi/agent/auth.json` (under `PI_CODING_AGENT_DIR` when set) as "ok", "missing" or
 * "differs". --write adds only the missing entries, after copying each file it changes to `<file>.bak`; a
 * "differs" entry is the user's and stays.
 *
 * Why it exists: init's machine and config steps are fixed checks and fixed JSON entries, so a script gives the same
 * answer every run and leaves the agent the steps that need judgment.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { print, run } from "../../build/scripts/lib/shell.mjs";

/** The entries outputty needs, as a file, a key path and the value at it. */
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
  { file: "subagents.json", key: ["maxSubagentDepth"], value: 1 },
  { file: "subagents.json", key: ["toolDescriptionMode"], value: "compact" },
  { file: "subagents.json", key: ["fallbackSubagent"], value: "none" },
  { file: "antigravity-acp-provider/config.json", key: ["toolActivity"], value: "full" },
  {
    file: "antigravity-acp-provider/config.json",
    key: ["disabledTools"],
    value: [
      "view_file",
      "write_to_file",
      "replace_file_content",
      "multi_replace_file_content",
      "read_file",
      "write_file",
    ],
  },
];

/** Returns pi's agent folder, honouring `PI_CODING_AGENT_DIR` as pi does. */
function getAgentDir() {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

/** Returns a command's output, or null when the command is missing or fails, which the check reports as not ok. */
function readCommand(command, args) {
  try {
    return run(command, args);
  } catch {
    return null;
  }
}

/** Returns the machine checks, each with the command that fixes it. */
function readMachineChecks() {
  const packages = readCommand("pi", ["list"]) ?? "";
  const herdr = readCommand("herdr", ["integration", "status"]) ?? "";
  const claude = readCommand("claude", ["auth", "status"]) ?? "{}";
  const models = readCommand("pi", ["--list-models"]) ?? "";
  return [
    {
      check: "pi package @outputty/pi",
      ok: packages.includes("npm:@outputty/pi"),
      fix: "pi install npm:@outputty/pi",
    },
    { check: "herdr pi integration", ok: /^pi: current\b/m.test(herdr), fix: "herdr integration install pi" },
    { check: "Claude Code login", ok: JSON.parse(claude).loggedIn === true, fix: "claude auth login" },
    {
      check: "model claude-bridge/claude-sonnet-5-5",
      ok: /^claude-bridge\s+claude-sonnet-5-5\s/m.test(models),
      fix: "claude auth login",
    },
    {
      check: "model antigravity-acp/gemini-4-neon",
      ok: /^antigravity-acp\s+gemini-4-neon\s/m.test(models),
      fix: "in pi: /login, then Google Antigravity (ACP)",
    },
    {
      check: "model antigravity-acp/gemini-4-hydrogen",
      ok: /^antigravity-acp\s+gemini-4-hydrogen\s/m.test(models),
      fix: "in pi: /login, then Google Antigravity (ACP)",
    },
  ];
}

/** Returns a JSON file's content, or an empty object for a file that does not exist yet. */
function readJsonFile(path) {
  // A missing file is pi's empty config; --write creates it.
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Returns the value at a key path, or undefined where the path ends early. */
function getValueAt(object, key) {
  return key.reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), object);
}

/** Returns each config entry with its state against the files in `agentDir`. */
function readConfigStates(agentDir) {
  const files = Object.fromEntries(
    [...new Set(CONFIG_ENTRIES.map((entry) => entry.file))].map((file) => [file, readJsonFile(join(agentDir, file))]),
  );
  return CONFIG_ENTRIES.map((entry) => {
    const current = getValueAt(files[entry.file], entry.key);
    const state = current === undefined ? "missing" : isDeepStrictEqual(current, entry.value) ? "ok" : "differs";
    return { file: entry.file, key: entry.key.join("."), state, value: entry.value };
  });
}

/** Sets a value at a key path, creating the objects on the way. */
function setValueAt(object, key, value) {
  const parent = key.slice(0, -1).reduce((node, part) => (node[part] ??= {}), object);
  parent[key.at(-1)] = value;
}

/** Writes every missing entry into its file, after copying the file to `<file>.bak`. */
function writeMissingEntries(agentDir) {
  const missing = CONFIG_ENTRIES.filter((entry, index) => readConfigStates(agentDir)[index].state === "missing");
  for (const file of new Set(missing.map((entry) => entry.file))) {
    const path = join(agentDir, file);
    const content = readJsonFile(path);
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) copyFileSync(path, path + ".bak");
    for (const entry of missing.filter((item) => item.file === file)) setValueAt(content, entry.key, entry.value);
    writeFileSync(path, JSON.stringify(content, null, 2) + "\n", { mode: 0o600 });
  }
}

/** Reads the command line, writes the missing entries when asked, and returns the checks. */
export function orchestrateInitCheck(argv) {
  const { values } = parseArgs({ args: argv, options: { write: { type: "boolean" } } });
  const agentDir = getAgentDir();
  if (values.write) writeMissingEntries(agentDir);
  return { machine: readMachineChecks(), config: readConfigStates(agentDir) };
}

print(orchestrateInitCheck(process.argv.slice(2)));
