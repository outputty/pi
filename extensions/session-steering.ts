/**
 * Persists user session-steering rules outside any repository (`~/.pi/agent/steering/<session-id>.md`) and
 * automatically injects them into `systemPrompt` on every turn (including immediately after compaction) and into
 * `session_before_compact` instructions so user corrections are never lost across long compacted sessions.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Type } from "typebox";

export const STEERING_ENTRY_TYPE = "outputty-session-steering" as const;
export const STEER_SESSION_TOOL = "steer_session" as const;

/** Resolves the directory where external session steering files are stored. */
export function getSteeringDir(env: Record<string, string | undefined> = process.env): string {
  const override = env.OUTPUTTY_STEERING_DIR?.trim();
  if (override) return override;
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "steering");
}

/** Derives a safe filename stem for a session from its session ID or session file path. */
export function sessionSteeringKey(ctx: Partial<ExtensionContext> | undefined): string {
  const manager = ctx?.sessionManager as
    { getSessionId?: () => string; getSessionFile?: () => string | undefined } | undefined;
  const id = manager?.getSessionId?.()?.trim();
  if (id) return id.replace(/[^a-zA-Z0-9._-]/g, "_");
  const file = manager?.getSessionFile?.()?.trim();
  if (file) return basename(file, ".jsonl").replace(/[^a-zA-Z0-9._-]/g, "_");
  return "default";
}

/** Parses markdown bullet rules from a steering file. */
export function parseSteeringMarkdown(content: string): string[] {
  return content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean);
}

/** Formats steering rules as a clean markdown file. */
export function formatSteeringMarkdown(rules: readonly string[]): string {
  if (rules.length === 0) return "# Session Steering\n";
  return `# Session Steering\n\n${rules.map((r) => `- ${r}`).join("\n")}\n`;
}

/** Formats active steering rules for injection into `systemPrompt` or `customInstructions`. */
export function formatSteeringPromptBlock(rules: readonly string[]): string {
  if (rules.length === 0) return "";
  return [
    "## Session Steering (Persisted User Overrides)",
    "Follow these user-confirmed rules for the rest of this session (persisted outside the codebase across compactions):",
    ...rules.map((r) => `- ${r}`),
  ].join("\n");
}

/** Estimates the approximate token count of the injected steering prompt block (~4 bytes/token). */
export function estimateSteeringTokens(rules: readonly string[]): number {
  const block = formatSteeringPromptBlock(rules);
  if (!block) return 0;
  return Math.ceil(Buffer.byteLength(block, "utf8") / 4);
}

/** Style interface for rendering the steering widget lines. */
export interface SteeringWidgetStyle {
  fg(color: "accent" | "muted" | "dim" | "warning", text: string): string;
  bold(text: string): string;
}

/** Renders the collapsible steering widget lines shown above the editor. */
export function renderSteeringWidgetLines(
  rules: readonly string[],
  style: SteeringWidgetStyle,
  options: { expanded?: boolean } = {},
): string[] {
  if (rules.length === 0) return [];
  const expanded = options.expanded ?? false;
  const tokens = estimateSteeringTokens(rules);
  const countLabel = `${rules.length} ${rules.length === 1 ? "rule" : "rules"} · ${tokens} tok`;
  const toggle = expanded ? " [▾ hide]" : " [▸ show]";
  const lines: string[] = [style.bold("Steering") + style.fg("muted", ` (${countLabel})`) + style.fg("dim", toggle)];
  if (expanded) {
    for (let i = 0; i < rules.length; i++) {
      lines.push(`  ${style.fg("accent", `${i + 1}.`)} ${rules[i]}`);
    }
  }
  return lines;
}

function readRulesFromBranch(ctx: Partial<ExtensionContext> | undefined): string[] {
  const entries = (
    ctx?.sessionManager as
      { getBranch?: () => Array<{ type?: string; customType?: string; data?: unknown }> } | undefined
  )?.getBranch?.();
  if (!Array.isArray(entries)) return [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type === "custom" && entry.customType === STEERING_ENTRY_TYPE) {
      const data = entry.data as { rules?: unknown } | undefined;
      if (Array.isArray(data?.rules)) {
        return data.rules.filter((r): r is string => typeof r === "string" && r.trim().length > 0);
      }
    }
  }
  return [];
}

export interface SteeringToolDetails {
  file: string;
  rules: string[];
  added?: boolean;
  removed?: string | null;
}

/** Registers `steer_session`, `/steer`, and automatic post-compaction prompt injection. */
export default function orchestrateSessionSteering(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.PI_SUBAGENT_CHILD === "1") return;

  let currentFile = join(getSteeringDir(env), "default.md");
  let rules: string[] = [];
  let widgetExpanded = false;
  let widgetTui: { requestRender(): void } | undefined;

  const syncStatus = (ctx: Partial<ExtensionContext> | undefined) => {
    const ui = ctx?.ui as
      | (ExtensionContext["ui"] & {
          setWidget?: (
            key: string,
            factory:
              | ((
                  tui: { requestRender(): void },
                  theme: SteeringWidgetStyle,
                ) => {
                  render(): string[];
                  invalidate(): void;
                  handleMouse?: (event: TuiMouseEvent) => TuiMouseEventResult | undefined;
                })
              | undefined,
          ) => void;
        })
      | undefined;
    if (!ui) return;

    if (rules.length === 0) {
      ui.setStatus?.("outputty-steering", undefined);
      if (widgetTui) {
        ui.setWidget?.("outputty-steering", undefined);
        widgetTui = undefined;
      }
      return;
    }

    const tokens = estimateSteeringTokens(rules);
    const label = `steer: ${rules.length} (${tokens} tok)`;
    ui.setStatus?.("outputty-steering", ui.theme?.fg ? ui.theme.fg("dim", label) : label);

    if (typeof ui.setWidget !== "function") return;
    if (widgetTui) {
      widgetTui.requestRender();
      return;
    }
    ui.setWidget("outputty-steering", (tui, theme) => {
      widgetTui = tui;
      return {
        render: () => renderSteeringWidgetLines(rules, ui.theme ?? theme, { expanded: widgetExpanded }),
        invalidate: () => {},
        handleMouse: (event: TuiMouseEvent): TuiMouseEventResult | undefined => {
          if (event.type !== "click" || event.button !== "left" || event.shift || event.alt || event.ctrl) {
            return undefined;
          }
          if (event.y === 0) {
            widgetExpanded = !widgetExpanded;
            widgetTui?.requestRender();
            return { handled: true };
          }
          return undefined;
        },
      };
    });
  };

  const loadForSession = (ctx: Partial<ExtensionContext> | undefined) => {
    const dir = getSteeringDir(env);
    currentFile = join(dir, `${sessionSteeringKey(ctx)}.md`);
    if (existsSync(currentFile)) {
      rules = parseSteeringMarkdown(readFileSync(currentFile, "utf8"));
      return;
    }
    const branchRules = readRulesFromBranch(ctx);
    rules = branchRules;
    if (rules.length > 0) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(currentFile, formatSteeringMarkdown(rules), "utf8");
    }
  };

  const persist = () => {
    mkdirSync(getSteeringDir(env), { recursive: true });
    writeFileSync(currentFile, formatSteeringMarkdown(rules), "utf8");
    pi.appendEntry?.(STEERING_ENTRY_TYPE, { file: currentFile, rules: [...rules] });
  };

  const addRule = (raw: string): { added: boolean; rule: string } => {
    const rule = raw.replace(/\s+/g, " ").trim();
    if (!rule) return { added: false, rule: "" };
    if (rules.includes(rule)) return { added: false, rule };
    rules = [...rules, rule];
    persist();
    return { added: true, rule };
  };

  const removeRule = (indexOneBased: number): string | null => {
    const idx = indexOneBased - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= rules.length) return null;
    const [removed] = rules.splice(idx, 1);
    rules = [...rules];
    persist();
    return removed ?? null;
  };

  const clearRules = () => {
    rules = [];
    persist();
  };

  pi.on("session_start", (_event, ctx) => {
    widgetTui = undefined;
    loadForSession(ctx);
    syncStatus(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    widgetTui = undefined;
    loadForSession(ctx);
    syncStatus(ctx);
  });

  pi.on("before_agent_start", (event, ctx) => {
    // Re-read from disk so manual edits to the external steering file take effect immediately.
    if (existsSync(currentFile)) {
      rules = parseSteeringMarkdown(readFileSync(currentFile, "utf8"));
    }
    syncStatus(ctx);
    const block = formatSteeringPromptBlock(rules);
    if (!block) return;
    return {
      systemPrompt: event.systemPrompt ? `${event.systemPrompt}\n\n${block}` : block,
    };
  });

  pi.on("session_before_compact", (event) => {
    const block = formatSteeringPromptBlock(rules);
    if (!block) return;
    const existing = event.customInstructions?.trim();
    event.customInstructions = existing ? `${existing}\n\n${block}` : block;
  });

  if (typeof pi.registerTool === "function") {
    pi.registerTool({
      name: STEER_SESSION_TOOL,
      label: "Steer Session",
      description:
        "Persist, list, or remove session-wide steering rules outside the codebase (~/.pi/agent/steering/<session-id>.md) so they are automatically re-injected after compaction. Only call action 'add' after the user confirms.",
      promptSnippet: "Persist confirmed user steering rules outside the codebase across compactions",
      promptGuidelines: [
        "When the user gives a general workflow, process, or style correction/steering instruction (e.g. 'always ...', 'never ...', 'from now on ...'), ask for confirmation before calling `steer_session({ action: 'add', rule })` to persist it outside the codebase.",
      ],
      parameters: Type.Object({
        action: Type.Union([Type.Literal("add"), Type.Literal("list"), Type.Literal("remove"), Type.Literal("clear")]),
        rule: Type.Optional(Type.String({ description: "Concise steering rule to persist (for action: 'add')" })),
        index: Type.Optional(Type.Integer({ description: "1-based rule index to remove (for action: 'remove')" })),
      }),
      async execute(
        _toolCallId,
        params,
        _signal,
        _onUpdate,
        ctx,
      ): Promise<{ content: { type: "text"; text: string }[]; details: SteeringToolDetails }> {
        if (params.action === "list") {
          const text =
            rules.length === 0
              ? `No persisted steering rules (file: ${currentFile}).`
              : `Persisted steering rules (${currentFile}):\n${rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}`;
          return { content: [{ type: "text", text }], details: { file: currentFile, rules: [...rules] } };
        }
        if (params.action === "add") {
          const ruleText = typeof params.rule === "string" ? params.rule : "";
          const result = addRule(ruleText);
          syncStatus(ctx);
          if (!result.rule) {
            return {
              content: [{ type: "text", text: "Cannot add an empty steering rule." }],
              details: { added: false, file: currentFile, rules: [...rules] },
            };
          }
          return {
            content: [
              {
                type: "text",
                text: result.added
                  ? `Saved steering rule to ${currentFile}: "${result.rule}"`
                  : `Steering rule already saved in ${currentFile}: "${result.rule}"`,
              },
            ],
            details: { added: result.added, file: currentFile, rules: [...rules] },
          };
        }
        if (params.action === "remove") {
          const removed = typeof params.index === "number" ? removeRule(params.index) : null;
          syncStatus(ctx);
          return {
            content: [
              {
                type: "text",
                text: removed
                  ? `Removed steering rule #${params.index} from ${currentFile}: "${removed}"`
                  : `No steering rule at index ${params.index}.`,
              },
            ],
            details: { removed, file: currentFile, rules: [...rules] },
          };
        }
        clearRules();
        syncStatus(ctx);
        return {
          content: [{ type: "text", text: `Cleared all steering rules in ${currentFile}.` }],
          details: { file: currentFile, rules: [] },
        };
      },
    });
  }

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand("steer", {
      description:
        "Manage persistent session steering rules outside the codebase (/steer <rule> | list | remove <n> | clear)",
      handler: async (args, ctx) => {
        const trimmed = args.trim();
        if (!trimmed || trimmed === "list") {
          if (rules.length === 0) {
            ctx.ui.notify(`No steering rules saved (${currentFile}). Usage: /steer <rule>`, "info");
            return;
          }
          ctx.ui.notify(
            `Steering rules (${currentFile}, ~${estimateSteeringTokens(rules)} tok):\n${rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}`,
            "info",
          );
          return;
        }
        if (trimmed === "clear") {
          clearRules();
          syncStatus(ctx);
          ctx.ui.notify(`Cleared steering rules (${currentFile}).`, "info");
          return;
        }
        if (trimmed.startsWith("remove ")) {
          const idx = Number(trimmed.slice(7).trim());
          const removed = removeRule(idx);
          syncStatus(ctx);
          ctx.ui.notify(
            removed ? `Removed rule #${idx}: ${removed}` : `Invalid rule index: ${idx}`,
            removed ? "info" : "warning",
          );
          return;
        }
        const { added, rule } = addRule(trimmed);
        syncStatus(ctx);
        const tokens = estimateSteeringTokens(rules);
        ctx.ui.notify(
          added
            ? `Saved steering rule (~${tokens} tok total): ${rule}`
            : `Rule already saved (~${tokens} tok total): ${rule}`,
          "info",
        );
      },
    });
  }
}
