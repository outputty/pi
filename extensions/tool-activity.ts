/**
 * Adds an opt-in hidden tool activity mode to interactive pi sessions, toggled with `Ctrl+Shift+O` or
 * `/tool-activity` and persisted in `~/.pi/agent/settings.json` (`hideToolActivity`).
 *
 * When enabled, model-initiated tool calls, streaming args, results, failures, and tool-result images render as
 * empty in both live output and session replay while assistant text stays visible. Underlying tool components stay
 * intact and come back collapsed when revealed. Existing visible behaviour remains the default.
 */
import { ToolExecutionComponent, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Keyboard shortcut that toggles tool activity visibility in interactive pi sessions. */
export const TOOL_ACTIVITY_SHORTCUT = "ctrl+shift+o" as const;

/** Slash command that shows, hides, or toggles tool activity visibility. */
export const TOOL_ACTIVITY_COMMAND = "tool-activity" as const;

/** Actions accepted by `/tool-activity`. */
export type ToolActivityAction = "toggle" | "hide" | "show" | "status" | "invalid";

/** Optional overrides for testing `orchestrateToolActivity` against an isolated agent directory. */
export interface ToolActivityOptions {
  agentDir?: string;
}

interface RenderHost {
  requestRender(force?: boolean): void;
}

interface TrackedToolExecution {
  render(width: number): string[];
  handleMouse?(event: unknown): unknown;
  updateDisplay(): void;
  invalidate(): void;
  setExpanded(expanded: boolean): void;
  ui?: RenderHost;
}

interface ToolActivityController {
  isHidden: () => boolean;
  seen: WeakSet<TrackedToolExecution>;
  instances: Set<WeakRef<TrackedToolExecution>>;
  renderHosts: Set<WeakRef<RenderHost>>;
  seenRenderHosts: WeakSet<RenderHost>;
}

const PATCH_SYMBOL = Symbol.for("outputty.toolActivity.controller");
const FOOTER_STATUS_KEY = "tool-activity";
const COMMAND_OPTIONS = [
  { value: "toggle", label: "toggle", description: "Toggle tool activity visibility" },
  { value: "hide", label: "hide", description: "Hide tool calls, results, errors, and tool images" },
  { value: "show", label: "show", description: "Show tool activity again (collapsed)" },
  { value: "status", label: "status", description: "Show whether tool activity is currently hidden" },
];

/** Returns pi's agent folder, honouring `PI_CODING_AGENT_DIR` as pi does. */
function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

/** Returns whether `value` is a plain JSON object record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads `hideToolActivity` (or `display.hideToolActivity`) from a settings object, defaulting to `false`.
 *
 * @example
 * readHideToolActivity({ hideToolActivity: true }) // true
 * readHideToolActivity({ display: { hideToolActivity: true } }) // true
 * readHideToolActivity({}) // false
 */
export function readHideToolActivity(settings: unknown): boolean {
  if (!isRecord(settings)) return false;
  if (typeof settings.hideToolActivity === "boolean") return settings.hideToolActivity;
  if (isRecord(settings.display) && typeof settings.display.hideToolActivity === "boolean") {
    return settings.display.hideToolActivity;
  }
  return false;
}

/**
 * Reads the persisted `hideToolActivity` setting from `settingsPath`, returning `false` if missing or unreadable.
 *
 * @example
 * readPersistedHideToolActivity("/tmp/settings.json") // false
 */
export function readPersistedHideToolActivity(settingsPath: string): boolean {
  if (!existsSync(settingsPath)) return false;
  try {
    const raw = readFileSync(settingsPath, "utf8").replace(/^\uFEFF/, "");
    return readHideToolActivity(JSON.parse(raw));
  } catch {
    return false;
  }
}

/**
 * Persists `hideToolActivity` to `settingsPath` atomically while preserving every unrelated key.
 *
 * @example
 * writePersistedHideToolActivity("/tmp/settings.json", true)
 */
export function writePersistedHideToolActivity(settingsPath: string, hidden: boolean): void {
  let settings: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    const raw = readFileSync(settingsPath, "utf8").replace(/^\uFEFF/, "");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      throw new Error(`${settingsPath} must contain a JSON object`);
    }
    settings = parsed;
  }
  settings.hideToolActivity = hidden;
  if (isRecord(settings.display) && "hideToolActivity" in settings.display) {
    settings.display.hideToolActivity = hidden;
  }
  mkdirSync(dirname(settingsPath), { recursive: true });
  const tempPath = `${settingsPath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, JSON.stringify(settings, null, 2) + "\n", "utf8");
  renameSync(tempPath, settingsPath);
}

/**
 * Parses `/tool-activity` command arguments into a normalized action.
 *
 * @example
 * parseToolActivityAction("") // "toggle"
 * parseToolActivityAction("hide") // "hide"
 * parseToolActivityAction("on") // "show"
 */
export function parseToolActivityAction(args: string): ToolActivityAction {
  const token = args.trim().toLowerCase();
  if (token === "" || token === "toggle") return "toggle";
  if (token === "hide" || token === "off" || token === "hidden") return "hide";
  if (token === "show" || token === "on" || token === "visible") return "show";
  if (token === "status") return "status";
  return "invalid";
}

/** Returns matching `/tool-activity` argument completions for `prefix`. */
function getCommandCompletions(prefix: string) {
  const normalized = prefix.trim().toLowerCase();
  const matches = COMMAND_OPTIONS.filter((option) => option.value.startsWith(normalized));
  return matches.length > 0 ? matches : null;
}

/** Records a live `ToolExecutionComponent` and its render host using weak references so GC reclaims old turns. */
function trackToolExecution(controller: ToolActivityController, instance: TrackedToolExecution): void {
  if (!controller.seen.has(instance)) {
    controller.seen.add(instance);
    controller.instances.add(new WeakRef(instance));
  }
  const host = instance.ui;
  if (host && typeof host.requestRender === "function" && !controller.seenRenderHosts.has(host)) {
    controller.seenRenderHosts.add(host);
    controller.renderHosts.add(new WeakRef(host));
  }
}

/**
 * Installs a single idempotent render/mouse visibility guard on `ToolExecutionComponent.prototype` and points it at
 * `isHidden`. Calling again (such as after `/reload`) reuses the existing wrapper without stacking.
 */
function ensureToolActivityPatch(isHidden: () => boolean): ToolActivityController {
  const prototype = ToolExecutionComponent.prototype as unknown as TrackedToolExecution & {
    [PATCH_SYMBOL]?: ToolActivityController;
  };
  const existing = prototype[PATCH_SYMBOL];
  if (existing) {
    existing.isHidden = isHidden;
    return existing;
  }

  const controller: ToolActivityController = {
    isHidden,
    seen: new WeakSet(),
    instances: new Set(),
    renderHosts: new Set(),
    seenRenderHosts: new WeakSet(),
  };
  prototype[PATCH_SYMBOL] = controller;

  const originalRender = prototype.render;
  prototype.render = function renderWithToolActivityVisibility(width: number): string[] {
    trackToolExecution(controller, this);
    if (controller.isHidden()) return [];
    return originalRender.call(this, width);
  };

  const originalUpdateDisplay = prototype.updateDisplay;
  if (typeof originalUpdateDisplay === "function") {
    prototype.updateDisplay = function updateDisplayWithToolActivityTracking(): void {
      trackToolExecution(controller, this);
      originalUpdateDisplay.call(this);
    };
  }

  const originalHandleMouse = prototype.handleMouse;
  if (typeof originalHandleMouse === "function") {
    prototype.handleMouse = function handleMouseWithToolActivityVisibility(event: unknown): unknown {
      if (controller.isHidden()) return undefined;
      return originalHandleMouse.call(this, event);
    };
  }

  return controller;
}

/** Updates every live tracked `ToolExecutionComponent` (collapsing on reveal) and forces a clean TUI redraw. */
function refreshTrackedTools(controller: ToolActivityController, hidden: boolean): void {
  for (const instanceRef of controller.instances) {
    const instance = instanceRef.deref();
    if (!instance) {
      controller.instances.delete(instanceRef);
      continue;
    }
    if (!hidden) instance.setExpanded(false);
    instance.invalidate();
  }
  for (const hostRef of controller.renderHosts) {
    const host = hostRef.deref();
    if (!host) {
      controller.renderHosts.delete(hostRef);
      continue;
    }
    host.requestRender(true);
  }
}

/** Syncs the dim footer badge showing when tool activity is currently hidden. */
function syncFooterStatus(ctx: ExtensionContext, hidden: boolean): void {
  if (!ctx.hasUI) return;
  ctx.ui.setStatus(FOOTER_STATUS_KEY, hidden ? ctx.ui.theme.fg("dim", "tools hidden") : undefined);
}

/**
 * Registers hidden tool activity mode (`Ctrl+Shift+O`, `/tool-activity`, and `hideToolActivity` in settings.json).
 *
 * @example
 * orchestrateToolActivity(pi)
 */
export default function orchestrateToolActivity(pi: ExtensionAPI, options: ToolActivityOptions = {}): void {
  const settingsPath = join(options.agentDir ?? getAgentDir(), "settings.json");
  let hidden = readPersistedHideToolActivity(settingsPath);
  const controller = ensureToolActivityPatch(() => hidden);

  function applyVisibility(nextHidden: boolean, ctx: ExtensionContext): void {
    hidden = nextHidden;
    let persistError: string | undefined;
    try {
      writePersistedHideToolActivity(settingsPath, nextHidden);
    } catch (error) {
      persistError = error instanceof Error ? error.message : String(error);
    }

    if (!nextHidden && ctx.hasUI) {
      // Reset pi's global expansion flag before notifying so revealed tools return collapsed and the status notice wins.
      ctx.ui.setToolsExpanded(false);
    }
    refreshTrackedTools(controller, nextHidden);
    syncFooterStatus(ctx, nextHidden);

    if (!ctx.hasUI) return;
    if (persistError) {
      ctx.ui.notify(`outputty: could not save hideToolActivity (${persistError})`, "warning");
    }
    ctx.ui.notify(
      nextHidden ? "Tool activity: hidden (Ctrl+Shift+O or /tool-activity to show)" : "Tool activity: visible",
      "info",
    );
  }

  pi.on("session_start", async (_event, ctx) => {
    hidden = readHideToolActivity(pi.getSettings());
    syncFooterStatus(ctx, hidden);
  });

  pi.registerShortcut(TOOL_ACTIVITY_SHORTCUT, {
    description: "Show or hide tool activity",
    handler: (ctx) => {
      applyVisibility(!hidden, ctx);
    },
  });

  pi.registerCommand(TOOL_ACTIVITY_COMMAND, {
    description: "Show, hide, or toggle tool activity (Ctrl+Shift+O)",
    getArgumentCompletions: (argumentPrefix) => getCommandCompletions(argumentPrefix),
    handler: async (args, ctx) => {
      const action = parseToolActivityAction(args);
      if (action === "invalid") {
        if (ctx.hasUI) ctx.ui.notify("Usage: /tool-activity [show|hide|toggle|status]", "warning");
        return;
      }
      if (action === "status") {
        if (ctx.hasUI) ctx.ui.notify(`Tool activity: ${hidden ? "hidden" : "visible"}`, "info");
        return;
      }
      const nextHidden = action === "toggle" ? !hidden : action === "hide";
      applyVisibility(nextHidden, ctx);
    },
  });
}
