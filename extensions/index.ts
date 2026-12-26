import { createEventBus, getAgentDir, type EventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRepoConfigPort } from "../skills/lib/setup.ts";
import { attachOutputCap } from "./bash-output.ts";
import { attachBuildGuards } from "./builder-runs.ts";
import { attachCompaction } from "./context-cap.ts";
import { attachFileTools } from "./file-changes.ts";
import { createGithubPort } from "./github/client.ts";
import { attachGithub } from "./github/index.ts";
import { createSubagentTracker, type OutputtyDeps } from "./lib/deps.ts";
import { attachLinks } from "./links.ts";
import { attachLsp, createLspPort } from "./lsp.ts";
import { attachGithubPiqadoSync } from "./outputty/github-sync.ts";
import { createPiqadoPort } from "./outputty/piqado.ts";
import { attachOutputtyStatus } from "./outputty/status.ts";
import { attachSteering, createSteeringPort } from "./outputty/steering.ts";
import { attachRespond } from "./respond.ts";

const defaultRespondBus: EventBus = createEventBus();

export function createDefaultOutputtyDeps(
  pi: Partial<ExtensionAPI>,
  overrides: Partial<OutputtyDeps> = {},
): OutputtyDeps {
  const bus = overrides.bus ?? pi.events ?? createEventBus();
  const env = overrides.env ?? process.env;
  const resolveAgentDir = overrides.getAgentDir ?? (() => env.PI_CODING_AGENT_DIR?.trim() || getAgentDir());
  return {
    bus,
    respondBus: overrides.respondBus ?? defaultRespondBus,
    subagents: overrides.subagents ?? createSubagentTracker(bus),
    config: overrides.config ?? createRepoConfigPort(),
    piqado: overrides.piqado ?? createPiqadoPort(),
    steering: overrides.steering ?? createSteeringPort(resolveAgentDir, env),
    lsp: overrides.lsp ?? createLspPort(),
    github: overrides.github ?? createGithubPort({ env }),
    env,
    getAgentDir: resolveAgentDir,
    now: overrides.now ?? (() => Date.now()),
  };
}

export function registerOutputty(pi: ExtensionAPI, deps: OutputtyDeps): void {
  for (const attach of [
    attachLinks,
    attachFileTools,
    attachOutputCap,
    attachRespond,
    attachLsp,
    attachCompaction,
    attachBuildGuards,
    attachGithub,
    attachGithubPiqadoSync,
    attachSteering,
    attachOutputtyStatus,
  ]) {
    attach(pi, deps);
  }
  pi.on("session_shutdown", () => deps.subagents.dispose());
}

export default function outputtyExtension(pi: ExtensionAPI): void {
  registerOutputty(pi, createDefaultOutputtyDeps(pi));
}
