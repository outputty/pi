/**
 * In-process parent-child session bridge for `extensions/todo.ts`.
 *
 * `@tintinweb/pi-subagents` runs child subagents (`reviewer`, `oracle`, `scout`) in the same Node process via
 * `createAgentSession(..., { parentSession })`. Registering the foreground parent session on a `globalThis` symbol
 * lets child subagents:
 * 1. Add and update tasks on the parent's live `todo` tree when `todo` is allowed.
 * 2. Emit live progress updates into the parent's chat transcript via `respond` while they keep working.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { sanitizeTerminalText, type MutationResult, type TaskAction, type TaskMutationParams } from "./task-store.ts";

/** Tool name registered for mid-work live responses from agents and subagents. */
export const RESPOND_TOOL_NAME = "respond" as const;

/** Custom session-entry type used to render live mid-work updates in Pi's chat without polluting LLM context. */
export const AGENT_UPDATE_ENTRY_TYPE = "outputty-agent-update" as const;

/** Durable payload stored on `outputty-agent-update` custom session entries. */
export interface AgentUpdateData {
  sender: string;
  message: string;
  taskId?: number;
  timestamp: number;
}

/** Parent session operations exposed to in-process child subagents. */
export interface ParentSessionBridge {
  sessionId: string;
  sessionFile?: string;
  executeTodo(action: TaskAction, params: TaskMutationParams, callerLabel?: string): MutationResult;
  emitAgentUpdate(data: AgentUpdateData): void;
}

interface GlobalTodoBridgeRegistry {
  bySessionFile: Map<string, ParentSessionBridge>;
  bySessionId: Map<string, ParentSessionBridge>;
  activeForeground?: ParentSessionBridge;
}

const REGISTRY_SYMBOL = Symbol.for("outputty.pi.todoBridge");

function getRegistry(): GlobalTodoBridgeRegistry {
  const holder = globalThis as Record<symbol, GlobalTodoBridgeRegistry | undefined>;
  let registry = holder[REGISTRY_SYMBOL];
  if (!registry) {
    registry = {
      bySessionFile: new Map(),
      bySessionId: new Map(),
    };
    holder[REGISTRY_SYMBOL] = registry;
  }
  return registry;
}

/** Registers a foreground parent session so in-process child subagents can route `todo` and `respond` calls to it. */
export function registerParentBridge(bridge: ParentSessionBridge): void {
  const registry = getRegistry();
  if (bridge.sessionFile) registry.bySessionFile.set(bridge.sessionFile, bridge);
  if (bridge.sessionId) registry.bySessionId.set(bridge.sessionId, bridge);
  registry.activeForeground = bridge;
}

/** Removes a parent session bridge on shutdown or session replacement. */
export function unregisterParentBridge(bridge: ParentSessionBridge): void {
  const registry = getRegistry();
  if (bridge.sessionFile && registry.bySessionFile.get(bridge.sessionFile) === bridge) {
    registry.bySessionFile.delete(bridge.sessionFile);
  }
  if (bridge.sessionId && registry.bySessionId.get(bridge.sessionId) === bridge) {
    registry.bySessionId.delete(bridge.sessionId);
  }
  if (registry.activeForeground === bridge) {
    registry.activeForeground = [...registry.bySessionId.values()].at(-1);
  }
}

/** Clears the global bridge registry (used in unit tests to keep suites isolated). */
export function clearTodoBridgeForTest(): void {
  const registry = getRegistry();
  registry.bySessionFile.clear();
  registry.bySessionId.clear();
  registry.activeForeground = undefined;
}

type SessionManagerLike = {
  getSessionId?: () => string;
  getSessionFile?: () => string | undefined;
  getSessionName?: () => string | undefined;
  getHeader?: () => { parentSession?: string } | null | undefined;
};

/** Returns the linked parent session file path when running inside a `@tintinweb/pi-subagents` child session. */
export function parentSessionFileOf(ctx: Partial<ExtensionContext> | undefined): string | undefined {
  const manager = ctx?.sessionManager as SessionManagerLike | undefined;
  const parent = manager?.getHeader?.()?.parentSession;
  return typeof parent === "string" && parent.trim().length > 0 ? parent : undefined;
}

/** Returns a concise display label for the calling session (e.g. `reviewer#a1b2c3d4` or `agent`). */
export function sessionLabelOf(ctx: Partial<ExtensionContext> | undefined, fallback = "agent"): string {
  const manager = ctx?.sessionManager as SessionManagerLike | undefined;
  const rawName = manager?.getSessionName?.();
  if (typeof rawName === "string" && rawName.trim().length > 0) return sanitizeTerminalText(rawName);
  return fallback;
}

/**
 * Resolves the active parent bridge when `ctx` belongs to an in-process child subagent.
 *
 * Returns `undefined` for foreground parent sessions or isolated headless sessions that have no parent bridge.
 */
export function resolveParentBridge(
  ctx: Partial<ExtensionContext> | undefined,
  ownSessionId: string,
): ParentSessionBridge | undefined {
  const registry = getRegistry();
  const parentFile = parentSessionFileOf(ctx);
  if (parentFile) {
    const exact = registry.bySessionFile.get(parentFile);
    if (exact && exact.sessionId !== ownSessionId) return exact;
    if (registry.activeForeground && registry.activeForeground.sessionId !== ownSessionId) {
      return registry.activeForeground;
    }
    return undefined;
  }
  // In-memory subagent sessions have `hasUI === false` and no `parentSession` header; attach only when a distinct
  // foreground UI parent is live and the session carries a subagent name or non-UI context.
  if (ctx?.hasUI === false && registry.activeForeground && registry.activeForeground.sessionId !== ownSessionId) {
    const manager = ctx.sessionManager as SessionManagerLike | undefined;
    if (manager?.getSessionName?.()) return registry.activeForeground;
  }
  return undefined;
}
