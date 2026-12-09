/**
 * Links outputty's rules into pi's agent folder whenever pi loads this package, so an install needs no `ln -s`.
 *
 * Runs in the extension factory, which pi finishes before it loads context files, so the first session
 * already reads `AGENTS.md`. Only a missing link is created: a file or link already at a target stays.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** One link: a file in this package and where pi's agent folder expects it. */
interface RuleLink {
  source: string;
  target: string;
}

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const RULE_LINKS: RuleLink[] = [
  { source: "system/rules.md", target: "AGENTS.md" },
  { source: "templates/rules/typescript.md", target: "rules/typescript.md" },
  { source: "templates/rules.json", target: "rules.json" },
  { source: "templates/pi-goal.json", target: "pi-goal.json" },
];

/** Returns pi's agent folder, honouring `PI_CODING_AGENT_DIR` as pi does. */
function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

/** Returns whether anything, a broken link included, already sits at `path`. */
function isTaken(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    // A missing path is the one case to fill; any other error propagates.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Returns the links whose target is free. */
function getMissingLinks(agentDir: string): RuleLink[] {
  return RULE_LINKS.filter((link) => !isTaken(join(agentDir, link.target)));
}

/** Creates one link, and the folder it sits in. */
function createLink(agentDir: string, link: RuleLink): void {
  const target = join(agentDir, link.target);
  mkdirSync(dirname(target), { recursive: true });
  symlinkSync(join(PACKAGE_ROOT, link.source), target);
}

/** Creates every missing link and tells the user which ones it made at session start. */
export default function orchestrateRuleLinks(pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const created = getMissingLinks(agentDir);
  for (const link of created) createLink(agentDir, link);
  pi.on("session_start", async (_event, ctx) => {
    for (const link of created) ctx.ui.notify(`outputty: linked ~/.pi/agent/${link.target}`, "info");
  });
}
