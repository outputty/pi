/**
 * Reusable framed modal layout component shared by `TaskListPage` and `TaskDetailPage`.
 *
 * Computes bordered box lines alongside exact mouse hit-test regions for `[Esc]`, body rows, and footer buttons.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  padToWidth,
  truncateLine,
  visibleLength,
  type BodyRow,
  type FooterActionDef,
  type FooterActionHit,
} from "./primitives.ts";

export interface ModalFrameProps {
  width: number;
  viewportRows: number;
  scrollOffset: number;
  headerLeft: string;
  bodyRows: readonly BodyRow[];
  actions: readonly FooterActionDef[];
  theme: Theme;
}

export interface RenderedModalFrame {
  lines: string[];
  headerCloseStart: number;
  footerRow: number;
  footerHits: FooterActionHit[];
  bodyTargets: Array<number | undefined>;
  clampedScrollOffset: number;
}

/** Renders a framed modal page with header, scrollable body viewport, and clickable footer action bar. */
export function renderModalFrame(props: ModalFrameProps): RenderedModalFrame {
  const { theme, actions, bodyRows, viewportRows } = props;
  const boxWidth = Math.max(40, props.width);
  const innerWidth = boxWidth - 4;
  const frameLine = (content: string): string =>
    `${theme.fg("dim", "│")} ${padToWidth(content, innerWidth)} ${theme.fg("dim", "│")}`;

  // Header with right-aligned [Esc]
  const closeTag = "[Esc]";
  const maxLeft = Math.max(10, innerWidth - closeTag.length - 1);
  const clippedLeft = truncateLine(props.headerLeft, maxLeft);
  const gap = Math.max(1, innerWidth - visibleLength(clippedLeft) - closeTag.length);
  const headerCloseStart = 2 + visibleLength(clippedLeft) + gap;
  const headerContent = `${clippedLeft}${" ".repeat(gap)}${theme.fg("dim", closeTag)}`;

  // Clamped scrollable body slice
  const maxOffset = Math.max(0, bodyRows.length - viewportRows);
  const clampedScrollOffset = Math.max(0, Math.min(props.scrollOffset, maxOffset));
  const visibleSlice = bodyRows.slice(clampedScrollOffset, clampedScrollOffset + viewportRows);
  const bodyTargets = visibleSlice.map((row) => row.taskId);

  // Footer action buttons + hit columns
  const footerHits: FooterActionHit[] = [];
  const footerParts: string[] = [];
  let col = 2;
  for (const action of actions) {
    const startCol = col;
    const endCol = col + action.label.length - 1;
    footerHits.push({ ...action, startCol, endCol });
    footerParts.push(action.accent ? theme.fg("accent", action.label) : theme.fg("dim", action.label));
    col = endCol + 3;
  }

  let footerLeft = footerParts.join("  ");
  if (bodyRows.length > viewportRows) {
    const scrollTag = `${clampedScrollOffset + 1}-${Math.min(bodyRows.length, clampedScrollOffset + viewportRows)}/${bodyRows.length}`;
    const spaceLeft = innerWidth - visibleLength(footerLeft) - scrollTag.length;
    if (spaceLeft >= 2) {
      footerLeft = `${footerLeft}${" ".repeat(spaceLeft)}${theme.fg("dim", scrollTag)}`;
    }
  }

  const topBorder = theme.fg("dim", `┌${"─".repeat(boxWidth - 2)}┐`);
  const divider = theme.fg("dim", `├${"─".repeat(boxWidth - 2)}┤`);
  const bottomBorder = theme.fg("dim", `└${"─".repeat(boxWidth - 2)}┘`);

  const lines: string[] = [
    topBorder,
    frameLine(headerContent),
    divider,
    ...visibleSlice.map((row) => frameLine(row.text)),
    divider,
    frameLine(footerLeft),
    bottomBorder,
  ];

  return {
    lines,
    headerCloseStart,
    footerRow: lines.length - 2,
    footerHits,
    bodyTargets,
    clampedScrollOffset,
  };
}
