/** Pure domain rules for blocking tool execution when blocking questions remain open. */
import { isCompletingTodoCall } from "./todos.ts";

export const BLOCKED_MUTATING_TOOLS = new Set(["bash", "edit", "write", "Agent", "bg_run", "compact_session"]);

export const READ_ONLY_CODEMODE_TOOLS = new Set([
  "read",
  "lsp",
  "grep",
  "find",
  "ls",
  "get_subagent_result",
  "bg_status",
  "bg_logs",
  "bg_result",
  "respond",
]);

/** Returns true when a `codemode` snippet invokes mutating tools or unallowed tool dispatch. */
export function isMutatingCodemode(code: unknown): boolean {
  if (typeof code !== "string" || !code.trim()) return false;
  if (/\btools\s*\[/.test(code) || /\b(?:require|import)\b/.test(code)) return true;
  const calls = [...code.matchAll(/\btools\s*\.\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
  return calls.length === 0 || calls.some((name) => !READ_ONLY_CODEMODE_TOOLS.has(name));
}

export function isGatedToolCall(toolName: string, input: Record<string, unknown>): boolean {
  return (
    BLOCKED_MUTATING_TOOLS.has(toolName) ||
    (toolName === "codemode" && isMutatingCodemode(input.code)) ||
    (toolName === "mcp__piqado__todo_manage" && isCompletingTodoCall(input))
  );
}

export function formatBlockingSystemPrompt(blockingCount: number, codesLabel: string): string {
  return `## Open Blocking Questions\n${blockingCount} blocking question(s) (${codesLabel}) are open in piqado. Do not run mutating commands, edit/write files, spawn subagents, compact, or complete todos until the user answers or drops them.`;
}

export function formatBlockingToolReason(blockingCount: number, codesLabel: string, toolName: string): string {
  return `Blocked: ${blockingCount} blocking question(s) (${codesLabel}) must be answered before executing ${toolName}. Wait for the user's answer (or answer/drop via piqado) first.`;
}
