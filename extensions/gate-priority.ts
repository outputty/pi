/**
 * Holds a subagent's heavy command, a test run, typecheck or build, while a merge gate runs in any worktree of the
 * repo, so the gate has the machine to itself and the command runs right after it.
 *
 * Six builders and their gates sharing one machine slowed a 2-minute gate to 4-13 minutes and failed tests under
 * load. `layer.mjs merge` holds `<git common dir>/outputty-merge.lock` while its gate runs; a builder or review waiting
 * here keeps its session, label and context, and goes on when the lock is free. Top-level sessions are left alone.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { runningHolder } from "../skills/build/scripts/lib/lock.mjs";

const HEAVY =
  /\b(vitest|jest|tsc|pnpm (test|check|typecheck|build|vitest|exec (vitest|tsc))|npm (test|run (test|build|check|typecheck)))\b/;
const POLL_MS = 2000;
const MAX_WAIT_MS = 30 * 60_000;

/**
 * Returns whether a shell command loads the machine the way a merge gate does: tests, typecheck or a build.
 *
 * Examples:
 *   isHeavy("pnpm vitest run __tests__/a.test.ts") -> true
 *   isHeavy("git status --short") -> false
 */
export function isHeavy(command: string): boolean {
  // The merge script waits on the lock itself.
  if (/layer\.mjs merge/.test(command)) return false;
  return HEAVY.test(command);
}

/** Returns the merge lock of the repo `cwd` is in, or undefined outside a git repo. */
function mergeLockOf(cwd: string): string | undefined {
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  });
  // Outside a git repo there is no merge gate to wait for.
  if (common.status !== 0) return undefined;
  return join(common.stdout.trim(), "outputty-merge.lock");
}

/** Holds a subagent's heavy bash command while a merge gate of its repo runs. */
export default function orchestrateGatePriority(pi: ExtensionAPI): void {
  // A top-level session is the user's; only subagents give way to the gate.
  if (!process.env.PI_SUBAGENT_RUN_ID) return;
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    if (!isHeavy(String((event.input as { command?: unknown }).command ?? ""))) return;
    const lock = mergeLockOf(ctx.cwd);
    if (!lock) return;
    const giveUp = Date.now() + MAX_WAIT_MS;
    while (runningHolder(lock) && Date.now() < giveUp) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  });
}
