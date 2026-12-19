/** Pure domain rules, markdown serialization, prompt formatting, and token estimation for session steering. */
import type { SteeringRule } from "./types.ts";

export const STEERING_TOOL_NAME = "steer_session" as const;
export const STEERING_ENTRY_TYPE = "outputty-session-steering" as const;

export function normalizeRules(rules: readonly (string | SteeringRule)[]): SteeringRule[] {
  const out: SteeringRule[] = [];
  for (const entry of rules) {
    if (typeof entry === "string") {
      const text = entry.trim();
      if (text) out.push({ text, enabled: true });
    } else if (entry && typeof entry === "object" && typeof entry.text === "string" && entry.text.trim()) {
      out.push({
        text: entry.text.trim(),
        enabled: entry.enabled !== false,
        ...(entry.source ? { source: entry.source } : {}),
        ...(entry.sourceFile ? { sourceFile: entry.sourceFile } : {}),
      });
    }
  }
  return out;
}

export function activeRuleTexts(rules: readonly (string | SteeringRule)[]): string[] {
  return normalizeRules(rules)
    .filter((rule) => rule.enabled)
    .map((rule) => rule.text);
}

export function parseSteeringRules(markdown: string): SteeringRule[] {
  const rules: SteeringRule[] = [];
  const seen = new Set<string>();
  for (const line of markdown.split(/\r?\n/)) {
    const unchecked = /^\s*-\s+\[\s\]\s+(.+)$/.exec(line);
    const checked = /^\s*-\s+\[[xX]\]\s+(.+)$/.exec(line);
    const plain = !unchecked && !checked ? /^\s*-\s+(.+)$/.exec(line) : null;
    const rawText = (checked?.[1] ?? unchecked?.[1] ?? plain?.[1] ?? "").trim();
    if (!rawText) continue;
    const normalized = rawText.replace(/\s+/g, " ").trim();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      rules.push({ text: normalized, enabled: !unchecked });
    }
  }
  return rules;
}

export function formatSteeringMarkdown(rules: readonly (string | SteeringRule)[]): string {
  const normalized = normalizeRules(rules);
  if (normalized.length === 0) return "";
  return [
    "# Outputty Session Steering Rules",
    "",
    ...normalized.map((rule) => `- [${rule.enabled ? "x" : " "}] ${rule.text}`),
    "",
  ].join("\n");
}

export function formatSteeringPromptBlock(rules: readonly (string | SteeringRule)[]): string {
  const active = activeRuleTexts(rules);
  if (active.length === 0) return "";
  return [
    "## Persistent User Steering Rules (Session-Wide)",
    "Follow these user-confirmed steering rules in addition to repository instructions:",
    ...active.map((rule, idx) => `${idx + 1}. ${rule}`),
  ].join("\n");
}

export function estimateSteeringTokens(rules: readonly (string | SteeringRule)[]): number {
  const block = formatSteeringPromptBlock(rules);
  return block ? Math.max(1, Math.ceil(block.length / 4)) : 0;
}

export function digestRules(rules: readonly SteeringRule[]): string {
  return rules.map((r) => `${r.enabled ? "1" : "0"}:${r.source ?? ""}:${r.text}`).join("\n");
}

export function wrapSteeringText(text: string, width: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  const cap = Math.max(16, width);
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      if (word.length <= cap) current = word;
      else for (let i = 0; i < word.length; i += cap) lines.push(word.slice(i, i + cap));
      continue;
    }
    if (current.length + 1 + word.length <= cap) current += ` ${word}`;
    else {
      lines.push(current);
      if (word.length <= cap) current = word;
      else {
        for (let i = 0; i < word.length; i += cap) lines.push(word.slice(i, i + cap));
        current = "";
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}
