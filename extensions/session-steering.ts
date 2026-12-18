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

export interface SteeringRule {
  text: string;
  enabled: boolean;
}

/** Parses markdown bullet rules (`- [x] ...`, `- [ ] ...`, or legacy `- ...`) into structured rules. */
export function parseSteeringRules(content: string): SteeringRule[] {
  const parsed: SteeringRule[] = [];
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    const body = line.slice(2).trim();
    if (!body) continue;
    if (/^\[[xX]\]\s+/.test(body)) {
      const text = body.slice(3).trim();
      if (text) parsed.push({ text, enabled: true });
    } else if (/^\[ \]\s+/.test(body)) {
      const text = body.slice(3).trim();
      if (text) parsed.push({ text, enabled: false });
    } else {
      parsed.push({ text: body, enabled: true });
    }
  }
  return parsed;
}

/** Parses active (enabled) markdown bullet rules from a steering file. */
export function parseSteeringMarkdown(content: string): string[] {
  return parseSteeringRules(content)
    .filter((r) => r.enabled)
    .map((r) => r.text);
}

/** Formats steering rules as a clean markdown checklist file. */
export function formatSteeringMarkdown(rules: readonly (string | SteeringRule)[]): string {
  const normalized = normalizeRules(rules);
  if (normalized.length === 0) return "# Session Steering\n";
  return `# Session Steering\n\n${normalized.map((r) => `- [${r.enabled ? "x" : " "}] ${r.text}`).join("\n")}\n`;
}

function normalizeRules(rules: readonly (string | SteeringRule)[]): SteeringRule[] {
  return rules
    .map((r) => (typeof r === "string" ? { text: r, enabled: true } : r))
    .filter((r) => r.text.trim().length > 0);
}

/** Extracts the text of enabled steering rules. */
export function activeRuleTexts(rules: readonly (string | SteeringRule)[]): string[] {
  return normalizeRules(rules)
    .filter((r) => r.enabled)
    .map((r) => r.text);
}

/** Formats active steering rules for injection into `systemPrompt` or `customInstructions`. */
export function formatSteeringPromptBlock(rules: readonly (string | SteeringRule)[]): string {
  const active = activeRuleTexts(rules);
  if (active.length === 0) return "";
  return [
    "## Session Steering (Persisted User Overrides)",
    "Follow these user-confirmed rules for the rest of this session (persisted outside the codebase across compactions):",
    ...active.map((r) => `- ${r}`),
  ].join("\n");
}

/** Estimates the approximate token count of the injected steering prompt block (~4 bytes/token). */
export function estimateSteeringTokens(rules: readonly (string | SteeringRule)[]): number {
  const block = formatSteeringPromptBlock(rules);
  if (!block) return 0;
  return Math.ceil(Buffer.byteLength(block, "utf8") / 4);
}

/** Style interface for rendering the steering widget lines. */
export interface SteeringWidgetStyle {
  fg(color: "accent" | "muted" | "dim" | "warning" | "success", text: string): string;
  bold(text: string): string;
}

/** Word-wraps text into lines of at most `maxWidth` characters. */
export function wrapSteeringText(text: string, maxWidth: number): string[] {
  const width = Math.max(12, maxWidth);
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > width) {
      if (current) {
        lines.push(current);
        current = "";
      }
      for (let i = 0; i < word.length; i += width) {
        lines.push(word.slice(i, i + width));
      }
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= width) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface SteeringWidgetLayout {
  lines: string[];
  /** Maps each rendered line index `y` to a 0-based rule index, or `null` for header/scroll rows. */
  lineRuleIndices: (number | null)[];
  hasAbove: boolean;
  hasBelow: boolean;
  aboveRow: number | null;
  belowRow: number | null;
  totalBodyLines: number;
  maxScroll: number;
}

/** Computes wrapped, scrollable lines and click-hit metadata for the steering widget. */
export function layoutSteeringWidget(
  rules: readonly (string | SteeringRule)[],
  style: SteeringWidgetStyle,
  options: {
    expanded?: boolean;
    needsAttention?: boolean;
    scrollOffset?: number;
    maxRows?: number;
    width?: number;
  } = {},
): SteeringWidgetLayout {
  const normalized = normalizeRules(rules);
  if (normalized.length === 0) {
    return {
      lines: [],
      lineRuleIndices: [],
      hasAbove: false,
      hasBelow: false,
      aboveRow: null,
      belowRow: null,
      totalBodyLines: 0,
      maxScroll: 0,
    };
  }
  const expanded = options.expanded ?? false;
  const needsAttention = options.needsAttention ?? false;
  const maxRows = options.maxRows ?? 8;
  const width = options.width ?? 100;
  const activeCount = normalized.filter((r) => r.enabled).length;
  const tokens = estimateSteeringTokens(normalized);
  const countText =
    activeCount === normalized.length
      ? `${normalized.length} ${normalized.length === 1 ? "rule" : "rules"}`
      : `${activeCount}/${normalized.length} rules`;
  const countLabel = `${countText} · ${tokens} tok`;
  const toggle = expanded ? " [▾ hide]" : " [▸ show]";
  const indicator = style.fg(needsAttention ? "accent" : "dim", needsAttention ? "● " : "○ ");
  const header = indicator + style.bold("Steering") + style.fg("muted", ` (${countLabel})`) + style.fg("dim", toggle);

  const lines: string[] = [header];
  const lineRuleIndices: (number | null)[] = [null];
  if (!expanded) {
    return {
      lines,
      lineRuleIndices,
      hasAbove: false,
      hasBelow: false,
      aboveRow: null,
      belowRow: null,
      totalBodyLines: 0,
      maxScroll: 0,
    };
  }

  const bodyEntries: Array<{ line: string; ruleIndex: number }> = [];
  for (let i = 0; i < normalized.length; i++) {
    const rule = normalized[i];
    const numPrefix = `${i + 1}. `;
    const box = rule.enabled ? "[x]" : "[ ]";
    const plainPrefix = `  ${numPrefix}${box} `;
    const wrapWidth = Math.max(20, width - plainPrefix.length);
    const wrapped = wrapSteeringText(rule.text, wrapWidth);
    const contIndent = " ".repeat(plainPrefix.length);
    for (let j = 0; j < wrapped.length; j++) {
      if (rule.enabled) {
        const rendered =
          j === 0 ? `  ${style.fg("accent", numPrefix)}${box} ${wrapped[j]}` : `${contIndent}${wrapped[j]}`;
        bodyEntries.push({ line: rendered, ruleIndex: i });
      } else {
        const rendered =
          j === 0 ? style.fg("dim", `${plainPrefix}${wrapped[j]}`) : style.fg("dim", `${contIndent}${wrapped[j]}`);
        bodyEntries.push({ line: rendered, ruleIndex: i });
      }
    }
  }

  const maxScroll = Math.max(0, bodyEntries.length - maxRows);
  const offset = Math.max(0, Math.min(options.scrollOffset ?? 0, maxScroll));
  const hasAbove = offset > 0;
  let aboveRow: number | null = null;
  if (hasAbove) {
    aboveRow = lines.length;
    lines.push(style.fg("dim", `  ▲ ${offset} above`));
    lineRuleIndices.push(null);
  }

  for (const entry of bodyEntries.slice(offset, offset + maxRows)) {
    lines.push(entry.line);
    lineRuleIndices.push(entry.ruleIndex);
  }

  const hasBelow = offset + maxRows < bodyEntries.length;
  let belowRow: number | null = null;
  if (hasBelow) {
    belowRow = lines.length;
    lines.push(style.fg("dim", `  ▼ ${bodyEntries.length - offset - maxRows} more`));
    lineRuleIndices.push(null);
  }

  return {
    lines,
    lineRuleIndices,
    hasAbove,
    hasBelow,
    aboveRow,
    belowRow,
    totalBodyLines: bodyEntries.length,
    maxScroll,
  };
}

/** Renders the collapsible steering widget lines shown above the editor. */
export function renderSteeringWidgetLines(
  rules: readonly (string | SteeringRule)[],
  style: SteeringWidgetStyle,
  options: {
    expanded?: boolean;
    needsAttention?: boolean;
    scrollOffset?: number;
    maxRows?: number;
    width?: number;
  } = {},
): string[] {
  return layoutSteeringWidget(rules, style, options).lines;
}

function readRulesFromBranch(ctx: Partial<ExtensionContext> | undefined): SteeringRule[] {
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
        const parsed: SteeringRule[] = [];
        for (const item of data.rules) {
          if (typeof item === "string" && item.trim().length > 0) {
            parsed.push({ text: item.trim(), enabled: true });
          } else if (
            item &&
            typeof item === "object" &&
            typeof (item as { text?: unknown }).text === "string" &&
            (item as { text: string }).text.trim().length > 0
          ) {
            parsed.push({
              text: (item as { text: string }).text.trim(),
              enabled: (item as { enabled?: unknown }).enabled !== false,
            });
          }
        }
        return parsed;
      }
    }
  }
  return [];
}

export interface SteeringToolDetails {
  file: string;
  rules: string[];
  states?: SteeringRule[];
  added?: boolean;
  removed?: string | null;
  toggled?: { index: number; enabled: boolean } | null;
}

/** Registers `steer_session`, `/steer`, and automatic post-compaction prompt injection. */
export default function orchestrateSessionSteering(
  pi: ExtensionAPI,
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.PI_SUBAGENT_CHILD === "1") return;

  let currentFile = join(getSteeringDir(env), "default.md");
  let rules: SteeringRule[] = [];
  let widgetExpanded = false;
  let widgetNeedsAttention = false;
  let widgetScrollOffset = 0;
  let lastLayout: SteeringWidgetLayout | undefined;
  let widgetTui: { requestRender(): void } | undefined;

  const digestRules = (items: readonly SteeringRule[]): string =>
    items.map((r) => `${r.enabled ? 1 : 0}:${r.text}`).join("\n");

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
                  render(width?: number): string[];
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
      lastLayout = undefined;
      return;
    }

    const activeCount = rules.filter((r) => r.enabled).length;
    const tokens = estimateSteeringTokens(rules);
    const countPart = activeCount === rules.length ? `${rules.length}` : `${activeCount}/${rules.length}`;
    const label = `steer: ${countPart} (${tokens} tok)`;
    ui.setStatus?.("outputty-steering", ui.theme?.fg ? ui.theme.fg("dim", label) : label);

    if (typeof ui.setWidget !== "function") return;
    if (widgetTui) {
      widgetTui.requestRender();
      return;
    }
    ui.setWidget("outputty-steering", (tui, theme) => {
      widgetTui = tui;
      return {
        render: (width?: number) => {
          const layout = layoutSteeringWidget(rules, ui.theme ?? theme, {
            expanded: widgetExpanded,
            needsAttention: widgetNeedsAttention,
            scrollOffset: widgetScrollOffset,
            width,
          });
          lastLayout = layout;
          return layout.lines;
        },
        invalidate: () => {},
        handleMouse: (event: TuiMouseEvent): TuiMouseEventResult | undefined => {
          if (event.type === "wheel") {
            if (!widgetExpanded || !lastLayout) return undefined;
            const delta = event.wheelDelta ?? 0;
            if (delta !== 0 && lastLayout.maxScroll > 0) {
              widgetScrollOffset = Math.max(0, Math.min(lastLayout.maxScroll, widgetScrollOffset + delta));
              widgetNeedsAttention = false;
              widgetTui?.requestRender();
              return { handled: true };
            }
            return undefined;
          }
          if (event.type !== "click" || event.button !== "left" || event.shift || event.alt || event.ctrl) {
            return undefined;
          }
          if (event.y === 0) {
            widgetExpanded = !widgetExpanded;
            widgetNeedsAttention = false;
            widgetTui?.requestRender();
            return { handled: true };
          }
          if (!widgetExpanded || !lastLayout) return undefined;
          if (lastLayout.aboveRow !== null && event.y === lastLayout.aboveRow) {
            widgetScrollOffset = Math.max(0, widgetScrollOffset - 4);
            widgetNeedsAttention = false;
            widgetTui?.requestRender();
            return { handled: true };
          }
          if (lastLayout.belowRow !== null && event.y === lastLayout.belowRow) {
            widgetScrollOffset = Math.min(lastLayout.maxScroll, widgetScrollOffset + 4);
            widgetNeedsAttention = false;
            widgetTui?.requestRender();
            return { handled: true };
          }
          const ruleIndex = lastLayout.lineRuleIndices[event.y];
          if (typeof ruleIndex === "number" && ruleIndex >= 0 && ruleIndex < rules.length) {
            toggleRule(ruleIndex + 1);
            widgetNeedsAttention = false;
            syncStatus(ctx);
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
    widgetNeedsAttention = false;
    widgetScrollOffset = 0;
    if (existsSync(currentFile)) {
      rules = parseSteeringRules(readFileSync(currentFile, "utf8"));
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
    pi.appendEntry?.(STEERING_ENTRY_TYPE, { file: currentFile, rules: rules.map((r) => ({ ...r })) });
  };

  const addRule = (raw: string): { added: boolean; rule: string } => {
    const rule = raw.replace(/\s+/g, " ").trim();
    if (!rule) return { added: false, rule: "" };
    const existing = rules.find((r) => r.text === rule);
    if (existing) {
      if (!existing.enabled) {
        existing.enabled = true;
        rules = [...rules];
        widgetNeedsAttention = true;
        persist();
        return { added: true, rule };
      }
      return { added: false, rule };
    }
    rules = [...rules, { text: rule, enabled: true }];
    widgetNeedsAttention = true;
    persist();
    return { added: true, rule };
  };

  const removeRule = (indexOneBased: number): string | null => {
    const idx = indexOneBased - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= rules.length) return null;
    const [removed] = rules.splice(idx, 1);
    rules = [...rules];
    widgetNeedsAttention = true;
    persist();
    return removed?.text ?? null;
  };

  const toggleRule = (indexOneBased: number, enabled?: boolean): { index: number; enabled: boolean } | null => {
    const idx = indexOneBased - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= rules.length) return null;
    const nextEnabled = typeof enabled === "boolean" ? enabled : !rules[idx].enabled;
    rules = rules.map((r, i) => (i === idx ? { ...r, enabled: nextEnabled } : r));
    persist();
    return { index: indexOneBased, enabled: nextEnabled };
  };

  const clearRules = () => {
    if (rules.length > 0) widgetNeedsAttention = true;
    rules = [];
    widgetScrollOffset = 0;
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
      const nextRules = parseSteeringRules(readFileSync(currentFile, "utf8"));
      if (digestRules(nextRules) !== digestRules(rules)) {
        widgetNeedsAttention = true;
      }
      rules = nextRules;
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
        "Persist, list, toggle, or remove session-wide steering rules outside the codebase (~/.pi/agent/steering/<session-id>.md) so they are automatically re-injected after compaction. Only call action 'add' after the user confirms.",
      promptSnippet: "Persist confirmed user steering rules outside the codebase across compactions",
      promptGuidelines: [
        "When the user gives a general workflow, process, or style correction/steering instruction (e.g. 'always ...', 'never ...', 'from now on ...'), ask for confirmation before calling `steer_session({ action: 'add', rule })` to persist it outside the codebase.",
      ],
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal("add"),
          Type.Literal("list"),
          Type.Literal("toggle"),
          Type.Literal("remove"),
          Type.Literal("clear"),
        ]),
        rule: Type.Optional(Type.String({ description: "Concise steering rule to persist (for action: 'add')" })),
        index: Type.Optional(
          Type.Integer({ description: "1-based rule index to toggle or remove (for action: 'toggle' or 'remove')" }),
        ),
        enabled: Type.Optional(Type.Boolean({ description: "Explicit enabled state for action: 'toggle'" })),
      }),
      async execute(
        _toolCallId,
        params,
        _signal,
        _onUpdate,
        ctx,
      ): Promise<{ content: { type: "text"; text: string }[]; details: SteeringToolDetails }> {
        const active = activeRuleTexts(rules);
        if (params.action === "list") {
          const text =
            rules.length === 0
              ? `No persisted steering rules (file: ${currentFile}).`
              : `Persisted steering rules (${currentFile}):\n${rules.map((r, i) => `${i + 1}. [${r.enabled ? "x" : " "}] ${r.text}`).join("\n")}`;
          return {
            content: [{ type: "text", text }],
            details: { file: currentFile, rules: active, states: rules.map((r) => ({ ...r })) },
          };
        }
        if (params.action === "add") {
          const ruleText = typeof params.rule === "string" ? params.rule : "";
          const result = addRule(ruleText);
          syncStatus(ctx);
          const nextActive = activeRuleTexts(rules);
          if (!result.rule) {
            return {
              content: [{ type: "text", text: "Cannot add an empty steering rule." }],
              details: { added: false, file: currentFile, rules: nextActive, states: rules.map((r) => ({ ...r })) },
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
            details: {
              added: result.added,
              file: currentFile,
              rules: nextActive,
              states: rules.map((r) => ({ ...r })),
            },
          };
        }
        if (params.action === "toggle") {
          const toggled = typeof params.index === "number" ? toggleRule(params.index, params.enabled) : null;
          if (toggled) widgetNeedsAttention = true;
          syncStatus(ctx);
          const nextActive = activeRuleTexts(rules);
          return {
            content: [
              {
                type: "text",
                text: toggled
                  ? `Steering rule #${toggled.index} is now ${toggled.enabled ? "enabled" : "disabled"}.`
                  : `No steering rule at index ${params.index}.`,
              },
            ],
            details: { toggled, file: currentFile, rules: nextActive, states: rules.map((r) => ({ ...r })) },
          };
        }
        if (params.action === "remove") {
          const removed = typeof params.index === "number" ? removeRule(params.index) : null;
          syncStatus(ctx);
          const nextActive = activeRuleTexts(rules);
          return {
            content: [
              {
                type: "text",
                text: removed
                  ? `Removed steering rule #${params.index} from ${currentFile}: "${removed}"`
                  : `No steering rule at index ${params.index}.`,
              },
            ],
            details: { removed, file: currentFile, rules: nextActive, states: rules.map((r) => ({ ...r })) },
          };
        }
        clearRules();
        syncStatus(ctx);
        return {
          content: [{ type: "text", text: `Cleared all steering rules in ${currentFile}.` }],
          details: { file: currentFile, rules: [], states: [] },
        };
      },
    });
  }

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand("steer", {
      description:
        "Manage persistent session steering rules outside the codebase (/steer <rule> | list | toggle <n> | remove <n> | clear)",
      handler: async (args, ctx) => {
        const trimmed = args.trim();
        if (!trimmed || trimmed === "list") {
          if (rules.length === 0) {
            ctx.ui.notify(`No steering rules saved (${currentFile}). Usage: /steer <rule>`, "info");
            return;
          }
          ctx.ui.notify(
            `Steering rules (${currentFile}, ~${estimateSteeringTokens(rules)} tok):\n${rules.map((r, i) => `${i + 1}. [${r.enabled ? "x" : " "}] ${r.text}`).join("\n")}`,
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
        if (trimmed.startsWith("toggle ")) {
          const idx = Number(trimmed.slice(7).trim());
          const toggled = toggleRule(idx);
          if (toggled) widgetNeedsAttention = true;
          syncStatus(ctx);
          ctx.ui.notify(
            toggled
              ? `Rule #${idx} ${toggled.enabled ? "enabled" : "disabled"} (~${estimateSteeringTokens(rules)} tok active).`
              : `Invalid rule index: ${idx}`,
            toggled ? "info" : "warning",
          );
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
