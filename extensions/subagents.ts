/**
 * Keeps pi-subagents' tools active in every top-level session, so a session resumed from before pi-subagents was
 * installed can still start subagents.
 *
 * pi-subagents keeps the tool selection a resumed session recorded, so a session that never declared `subagent`
 * stays without it. Before each agent run this turns its tools on when they are registered but inactive. A subagent
 * gets the tools its agent file allows, so a child session, which pi-subagents marks with `PI_SUBAGENT_RUN_ID`, is
 * left as it is.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SUBAGENT_TOOLS = ["subagent", "subagent_supervisor", "bg_wait"];

/** Minimum nesting depth needed for build coordinator (0) -> builder (1) -> review coordinator (2) -> parallel review skill workers (3). */
export const DEFAULT_REVIEW_SUBAGENT_DEPTH = 3;

/** Returns pi's agent folder, honouring `PI_CODING_AGENT_DIR` as pi does. */
function getAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

/**
 * Returns whether `maxSubagentDepth` is already configured via `PI_SUBAGENT_MAX_DEPTH` or `extensions/subagent/config.json`.
 *
 * @example
 * hasConfiguredMaxSubagentDepth("/tmp/agent", { PI_SUBAGENT_MAX_DEPTH: "4" }) // true
 * hasConfiguredMaxSubagentDepth("/tmp/empty-agent", {}) // false
 */
export function hasConfiguredMaxSubagentDepth(agentDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.PI_SUBAGENT_MAX_DEPTH?.trim()) return true;
  const configPath = join(agentDir, "extensions", "subagent", "config.json");
  if (!existsSync(configPath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    return parsed?.maxSubagentDepth !== undefined;
  } catch {
    return false;
  }
}

/**
 * Sets `PI_SUBAGENT_MAX_DEPTH` to `3` when neither the environment nor `extensions/subagent/config.json` sets a depth limit.
 *
 * @example
 * applyDefaultSubagentDepth("/tmp/empty-agent", env)
 */
export function applyDefaultSubagentDepth(agentDir: string, env: NodeJS.ProcessEnv = process.env): void {
  if (hasConfiguredMaxSubagentDepth(agentDir, env)) return;
  env.PI_SUBAGENT_MAX_DEPTH = String(DEFAULT_REVIEW_SUBAGENT_DEPTH);
}

/** Returns the subagent tools pi has registered that the model is not offered yet. */
function getInactiveSubagentTools(pi: ExtensionAPI): string[] {
  const registered = new Set(pi.getAllTools().map((tool) => tool.name));
  const active = new Set(pi.getActiveTools());
  return SUBAGENT_TOOLS.filter((name) => registered.has(name) && !active.has(name));
}

/** Turns on the subagent tools a top-level session lacks before each agent run and ensures review fanout depth is available. */
export default function orchestrateSubagentTools(pi: ExtensionAPI): void {
  // A subagent's tools and inherited depth are its agent file's and parent's to choose.
  if (process.env.PI_SUBAGENT_RUN_ID || process.env.PI_SUBAGENT_CHILD) return;
  applyDefaultSubagentDepth(getAgentDir(), process.env);
  pi.on("before_agent_start", async () => {
    const inactive = getInactiveSubagentTools(pi);
    if (inactive.length === 0) return;
    pi.setActiveTools([...pi.getActiveTools(), ...inactive]);
  });
}
