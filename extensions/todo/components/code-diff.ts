/**
 * Reusable before/after production code diff component for the task detail page.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { sanitizeMultilineTerminalText } from "../state/task-store.ts";
import { truncateLine, type BodyRow } from "./primitives.ts";

function styleCodeLine(rawLine: string, theme: Theme): string {
  if (/^\+(?!\+\+)/.test(rawLine)) return theme.fg("success", rawLine);
  if (/^-(?!--)/.test(rawLine)) return theme.fg("error", rawLine);
  if (/^(?:@@|---|\+\+\+|\/\/|#|diff --git )/.test(rawLine.trim())) return theme.fg("accent", rawLine);
  return theme.fg("text", rawLine);
}

/** Renders a titled before/after code diff block fitted to `innerWidth`. */
export function renderCodeDiffBlock(codeExample: string, innerWidth: number, theme: Theme): BodyRow[] {
  const rows: BodyRow[] = [{ text: "" }, { text: theme.fg("accent", theme.bold("Code Change")) }];
  const cleanCode = sanitizeMultilineTerminalText(codeExample);
  const codeWidth = Math.max(12, innerWidth - 4);
  for (const rawLine of cleanCode.split("\n")) {
    const clipped = truncateLine(rawLine, codeWidth);
    rows.push({ text: `  ${theme.fg("dim", "│")} ${styleCodeLine(clipped, theme)}` });
  }
  return rows;
}
