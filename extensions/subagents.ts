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

const SUBAGENT_TOOLS = ["subagent", "subagent_supervisor", "bg_wait"];

/** Returns the subagent tools pi has registered that the model is not offered yet. */
function getInactiveSubagentTools(pi: ExtensionAPI): string[] {
  const registered = new Set(pi.getAllTools().map((tool) => tool.name));
  const active = new Set(pi.getActiveTools());
  return SUBAGENT_TOOLS.filter((name) => registered.has(name) && !active.has(name));
}

/** Turns on the subagent tools a top-level session lacks before each agent run. */
export default function orchestrateSubagentTools(pi: ExtensionAPI): void {
  // A subagent's tools are its agent file's to choose.
  if (process.env.PI_SUBAGENT_RUN_ID) return;
  pi.on("before_agent_start", async () => {
    const inactive = getInactiveSubagentTools(pi);
    if (inactive.length === 0) return;
    pi.setActiveTools([...pi.getActiveTools(), ...inactive]);
  });
}
