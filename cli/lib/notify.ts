/** Safely resolves and notifies the repository's Herdr orchestrator pane. */
import { basename, dirname, join, resolve } from "node:path";
import { readJsonOptional } from "./setup.ts";
import { commonDir, run } from "./shell.ts";

/**
 * Sends a prompt message to the repository's Herdr orchestrator pane (by name, `orchestrator.json` `paneId`, or main-checkout fallback).
 *
 * @example
 * notifyOrchestratorFor(process.cwd(), "READY #1 PR #2 merged into main.");
 */
export function notifyOrchestratorFor(cwd: string, message: string, explicitTarget?: string): boolean {
  if (process.env.HERDR_ENV !== "1") return false;
  try {
    const h = (...a: string[]) => run("herdr", a);
    if (explicitTarget) return (h("agent", "prompt", explicitTarget, message), true);
    const cDir = commonDir(cwd ? { cwd } : undefined).trim();
    const mainCheckout = resolve(dirname(cDir));
    const expected = `${basename(mainCheckout)}-orchestrator`;
    const list: any[] = JSON.parse(h("agent", "list")).result?.agents ?? [];
    const ws = process.env.HERDR_WORKSPACE_ID;
    const inWs = list.filter((a) => !ws || a.workspace_id === ws);
    const ptr = readJsonOptional(join(cDir, "outputty-feed/orchestrator.json"));
    const hit =
      inWs.find((a) => a.name === expected) ??
      (ptr?.paneId
        ? (inWs.find((a) => a.pane_id === ptr.paneId) ?? list.find((a) => a.pane_id === ptr.paneId))
        : undefined) ??
      inWs.find(
        (a) =>
          a.cwd &&
          resolve(a.cwd) === mainCheckout &&
          !/(?:^|-)builder-\d+$|^(?:plan|proto|research)-/i.test(String(a.name ?? "")),
      );
    const target = hit?.pane_id;
    if (!target || target === process.env.HERDR_PANE_ID) return false;
    if (!hit.name || hit.name === "<unnamed>")
      try {
        h("agent", "rename", target, expected);
      } catch {}
    return (h("agent", "prompt", target, message), true);
  } catch {
    return false;
  }
}
