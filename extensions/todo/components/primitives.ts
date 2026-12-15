/**
 * Shared ANSI/OSC8-safe TUI layout primitives for the `todo` web-app components and pages.
 */
import type { Component } from "@earendil-works/pi-tui";
import { sanitizeMultilineTerminalText } from "../state/task-store.ts";

const ANSI_ESCAPE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const OSC8_CLOSE = /^\x1b\]8;[^;]*;(?:\x07|\x1b\\)$/;

/** One renderable body row inside a modal page, optionally linked to a clickable `taskId`. */
export interface BodyRow {
  text: string;
  taskId?: number;
}

/** Declarative footer button rendered by `ModalFrame`. */
export interface FooterActionDef {
  key: string;
  label: string;
  accent?: boolean;
  onTrigger: () => void;
}

/** Hit-tested footer action region computed during frame render. */
export interface FooterActionHit extends FooterActionDef {
  startCol: number;
  endCol: number;
}

/** Creates a minimal single-line Pi TUI `Component` without requiring a runtime `@earendil-works/pi-tui` import. */
export function singleLineComponent(text: string): Component {
  return {
    render(width: number): string[] {
      return [truncateLine(text, width)];
    },
    invalidate(): void {},
  };
}

/** Returns the visible column count of a string after stripping ANSI escape sequences. */
export function visibleLength(text: string): number {
  return [...text.replace(ANSI_ESCAPE, "")].length;
}

/** Truncates a possibly ANSI-styled line to at most `width` visible columns, closing open OSC 8 links cleanly. */
export function truncateLine(line: string, width: number): string {
  if (width <= 0) return "";
  if (visibleLength(line) <= width) return line;
  const limit = Math.max(0, width - 1);
  let visible = 0;
  let out = "";
  let index = 0;
  let sawAnsi = false;
  let inHyperlink = false;
  while (index < line.length && visible < limit) {
    if (line[index] === "\x1b") {
      ANSI_ESCAPE.lastIndex = index;
      const match = ANSI_ESCAPE.exec(line);
      if (match && match.index === index) {
        const sequence = match[0];
        out += sequence;
        index += sequence.length;
        if (sequence.startsWith("\x1b]8;")) {
          inHyperlink = !OSC8_CLOSE.test(sequence);
          continue;
        }
        sawAnsi = true;
        continue;
      }
    }
    const codePoint = line.codePointAt(index)!;
    const ch = String.fromCodePoint(codePoint);
    out += ch;
    index += ch.length;
    visible += 1;
  }
  const closeLink = inHyperlink ? "\x1b]8;;\x1b\\" : "";
  const resetStyle = sawAnsi ? "\x1b[0m" : "";
  return `${out}…${closeLink}${resetStyle}`;
}

/** Pads or truncates a possibly ANSI-styled string to exactly `width` visible columns. */
export function padToWidth(line: string, width: number): string {
  if (width <= 0) return "";
  const clipped = truncateLine(line, width);
  const pad = Math.max(0, width - visibleLength(clipped));
  return `${clipped}${" ".repeat(pad)}`;
}

/** Word-wraps plain multi-line text to `maxWidth`, preserving explicit line breaks. */
export function wrapPlainText(text: string, maxWidth: number): string[] {
  const safeWidth = Math.max(8, maxWidth);
  const clean = sanitizeMultilineTerminalText(text);
  if (!clean) return [];
  const wrapped: string[] = [];

  for (const rawLine of clean.split("\n")) {
    if (!rawLine.trim()) {
      wrapped.push("");
      continue;
    }
    const leadingMatch = /^(\s*)/.exec(rawLine);
    const indent = leadingMatch ? leadingMatch[1].slice(0, Math.min(8, Math.floor(safeWidth / 3))) : "";
    const words = rawLine.trim().split(/\s+/);
    let current = indent;
    for (const word of words) {
      const candidate = current === indent ? `${indent}${word}` : `${current} ${word}`;
      if (candidate.length <= safeWidth) {
        current = candidate;
        continue;
      }
      if (current !== indent) wrapped.push(current);
      if (indent.length + word.length <= safeWidth) {
        current = `${indent}${word}`;
        continue;
      }
      let remaining = word;
      while (remaining.length > safeWidth - indent.length) {
        const chunkLen = Math.max(1, safeWidth - indent.length);
        wrapped.push(`${indent}${remaining.slice(0, chunkLen)}`);
        remaining = remaining.slice(chunkLen);
      }
      current = `${indent}${remaining}`;
    }
    if (current.trim().length > 0 || wrapped.length === 0) wrapped.push(current);
  }
  return wrapped;
}
