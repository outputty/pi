/**
 * Persists user session-steering rules outside any repository (`~/.pi/agent/steering/<session-id>.md`) and
 * provides `steer_session`, `/steer`, prompt injection, and rule-toggling for the unified Outputty extension.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Type } from "typebox";

export const STEERING_ENTRY_TYPE = "outputty-session-steering" as const;
export const STEER_SESSION_TOOL = "steer_session" as const;

/** A single persisted session-steering rule and whether it is currently enabled. */
export interface SteeringRule {
  text: string;
  enabled: boolean;
}

/** Structured details returned by the `steer_session` tool. */
export interface SteeringToolDetails {
  file: string;
  rules: string[];
  states?: SteeringRule[];
  added?: boolean;
  removed?: string | null;
  toggled?: { index: number; enabled: boolean } | null;
}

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
    .filter((rule) => rule.enabled)
    .map((rule) => rule.text);
}

/** Formats steering rules as a clean markdown checklist file. */
export function formatSteeringMarkdown(rules: readonly (string | SteeringRule)[]): string {
  const normalized = normalizeRules(rules);
  if (normalized.length === 0) return "# Session Steering\n";
  return `# Session Steering\n\n${normalized.map((rule) => `- [${rule.enabled ? "x" : " "}] ${rule.text}`).join("\n")}\n`;
}

/** Normalizes string or object steering rules into `SteeringRule` entries. */
export function normalizeRules(rules: readonly (string | SteeringRule)[]): SteeringRule[] {
  return rules
    .map((rule) => (typeof rule === "string" ? { text: rule, enabled: true } : rule))
    .filter((rule) => rule.text.trim().length > 0);
}

/** Extracts the text of enabled steering rules. */
export function activeRuleTexts(rules: readonly (string | SteeringRule)[]): string[] {
  return normalizeRules(rules)
    .filter((rule) => rule.enabled)
    .map((rule) => rule.text);
}

/** Formats active steering rules for injection into `systemPrompt` or `customInstructions`. */
export function formatSteeringPromptBlock(rules: readonly (string | SteeringRule)[]): string {
  const active = activeRuleTexts(rules);
  if (active.length === 0) return "";
  return [
    "## Session Steering (Persisted User Overrides)",
    "Follow these user-confirmed rules for the rest of this session (persisted outside the codebase across compactions):",
    ...active.map((rule) => `- ${rule}`),
  ].join("\n");
}

/** Estimates the approximate token count of the injected steering prompt block (~4 bytes/token). */
export function estimateSteeringTokens(rules: readonly (string | SteeringRule)[]): number {
  const block = formatSteeringPromptBlock(rules);
  if (!block) return 0;
  return Math.ceil(Buffer.byteLength(block, "utf8") / 4);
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
      for (let idx = 0; idx < word.length; idx += width) {
        lines.push(word.slice(idx, idx + width));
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

function readRulesFromBranch(ctx: Partial<ExtensionContext> | undefined): SteeringRule[] {
  const entries = (
    ctx?.sessionManager as
      { getBranch?: () => Array<{ type?: string; customType?: string; data?: unknown }> } | undefined
  )?.getBranch?.();
  if (!Array.isArray(entries)) return [];
  for (let idx = entries.length - 1; idx >= 0; idx--) {
    const entry = entries[idx];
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

function digestRules(items: readonly SteeringRule[]): string {
  return items.map((rule) => `${rule.enabled ? 1 : 0}:${rule.text}`).join("\n");
}

/** Controller managing session-steering state, `steer_session`, `/steer`, and persistence. */
export interface SteeringController {
  getRules(): SteeringRule[];
  loadForSession(ctx: Partial<ExtensionContext> | undefined): void;
  syncFromDisk(): boolean;
  getPromptBlock(): string;
  toggleRule(indexOneBased: number, enabled?: boolean): { index: number; enabled: boolean } | null;
  registerToolAndCommand(): void;
}

/**
 * Creates a steering state controller bound to a Pi extension instance and invokes `onChange` on updates.
 *
 * @example
 * const steering = createSteeringController(pi, { onChange: () => refreshWidget() });
 */
export function createSteeringController(
  pi: ExtensionAPI,
  options: {
    env?: Record<string, string | undefined>;
    onChange?: (info: { attention: boolean; ctx?: Partial<ExtensionContext> }) => void;
  } = {},
): SteeringController {
  const env = options.env ?? process.env;
  let currentFile = join(getSteeringDir(env), "default.md");
  let rules: SteeringRule[] = [];

  const persist = () => {
    mkdirSync(getSteeringDir(env), { recursive: true });
    writeFileSync(currentFile, formatSteeringMarkdown(rules), "utf8");
    pi.appendEntry?.(STEERING_ENTRY_TYPE, { file: currentFile, rules: rules.map((rule) => ({ ...rule })) });
  };

  const loadForSession = (ctx: Partial<ExtensionContext> | undefined) => {
    const dir = getSteeringDir(env);
    currentFile = join(dir, `${sessionSteeringKey(ctx)}.md`);
    if (existsSync(currentFile)) {
      rules = parseSteeringRules(readFileSync(currentFile, "utf8"));
      return;
    }
    rules = readRulesFromBranch(ctx);
    if (rules.length > 0) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(currentFile, formatSteeringMarkdown(rules), "utf8");
    }
  };

  const syncFromDisk = (): boolean => {
    if (!existsSync(currentFile)) return false;
    const nextRules = parseSteeringRules(readFileSync(currentFile, "utf8"));
    const changed = digestRules(nextRules) !== digestRules(rules);
    rules = nextRules;
    return changed;
  };

  const addRule = (raw: string): { added: boolean; rule: string } => {
    const rule = raw.replace(/\s+/g, " ").trim();
    if (!rule) return { added: false, rule: "" };
    const existing = rules.find((entry) => entry.text === rule);
    if (existing) {
      if (!existing.enabled) {
        existing.enabled = true;
        rules = [...rules];
        persist();
        return { added: true, rule };
      }
      return { added: false, rule };
    }
    rules = [...rules, { text: rule, enabled: true }];
    persist();
    return { added: true, rule };
  };

  const removeRule = (indexOneBased: number): string | null => {
    const idx = indexOneBased - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= rules.length) return null;
    const [removed] = rules.splice(idx, 1);
    rules = [...rules];
    persist();
    return removed?.text ?? null;
  };

  const toggleRule = (indexOneBased: number, enabled?: boolean): { index: number; enabled: boolean } | null => {
    const idx = indexOneBased - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= rules.length) return null;
    const nextEnabled = typeof enabled === "boolean" ? enabled : !rules[idx].enabled;
    rules = rules.map((rule, idxAt) => (idxAt === idx ? { ...rule, enabled: nextEnabled } : rule));
    persist();
    return { index: indexOneBased, enabled: nextEnabled };
  };

  const clearRules = () => {
    rules = [];
    persist();
  };

  const notifyChange = (attention: boolean, ctx?: Partial<ExtensionContext>) => {
    options.onChange?.({ attention, ctx });
  };

  const registerToolAndCommand = () => {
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
                : `Persisted steering rules (${currentFile}):\n${rules.map((rule, idx) => `${idx + 1}. [${rule.enabled ? "x" : " "}] ${rule.text}`).join("\n")}`;
            return {
              content: [{ type: "text", text }],
              details: { file: currentFile, rules: active, states: rules.map((rule) => ({ ...rule })) },
            };
          }
          if (params.action === "add") {
            const ruleText = typeof params.rule === "string" ? params.rule : "";
            const result = addRule(ruleText);
            if (result.added) notifyChange(true, ctx);
            const nextActive = activeRuleTexts(rules);
            if (!result.rule) {
              return {
                content: [{ type: "text", text: "Cannot add an empty steering rule." }],
                details: {
                  added: false,
                  file: currentFile,
                  rules: nextActive,
                  states: rules.map((rule) => ({ ...rule })),
                },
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
                states: rules.map((rule) => ({ ...rule })),
              },
            };
          }
          if (params.action === "toggle") {
            const toggled = typeof params.index === "number" ? toggleRule(params.index, params.enabled) : null;
            if (toggled) notifyChange(true, ctx);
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
              details: {
                toggled,
                file: currentFile,
                rules: nextActive,
                states: rules.map((rule) => ({ ...rule })),
              },
            };
          }
          if (params.action === "remove") {
            const removed = typeof params.index === "number" ? removeRule(params.index) : null;
            if (removed) notifyChange(true, ctx);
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
              details: {
                removed,
                file: currentFile,
                rules: nextActive,
                states: rules.map((rule) => ({ ...rule })),
              },
            };
          }
          const hadRules = rules.length > 0;
          clearRules();
          if (hadRules) notifyChange(true, ctx);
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
              `Steering rules (${currentFile}, ~${estimateSteeringTokens(rules)} tok):\n${rules.map((rule, idx) => `${idx + 1}. [${rule.enabled ? "x" : " "}] ${rule.text}`).join("\n")}`,
              "info",
            );
            return;
          }
          if (trimmed === "clear") {
            const hadRules = rules.length > 0;
            clearRules();
            if (hadRules) notifyChange(true, ctx);
            ctx.ui.notify(`Cleared steering rules (${currentFile}).`, "info");
            return;
          }
          if (trimmed.startsWith("toggle ")) {
            const idx = Number(trimmed.slice(7).trim());
            const toggled = toggleRule(idx);
            if (toggled) notifyChange(true, ctx);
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
            if (removed) notifyChange(true, ctx);
            ctx.ui.notify(
              removed ? `Removed rule #${idx}: ${removed}` : `Invalid rule index: ${idx}`,
              removed ? "info" : "warning",
            );
            return;
          }
          const { added, rule } = addRule(trimmed);
          if (added) notifyChange(true, ctx);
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
  };

  return {
    getRules: () => rules.map((rule) => ({ ...rule })),
    loadForSession,
    syncFromDisk,
    getPromptBlock: () => formatSteeringPromptBlock(rules),
    toggleRule,
    registerToolAndCommand,
  };
}
