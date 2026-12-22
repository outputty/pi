import { truncateHead, truncateTail, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutputtyDeps } from "./lib/deps.ts";
import { extractText, headBytes, readOffsetOf, utf8Bytes } from "./lib/shared.ts";
export const MAX_BYTES = 8_500;
export const CODEMODE_MAX_BYTES = 24_000;
export const READ_BUDGET_WARN_BYTES = 350_000;
const READ_FOOTER_RE = /\n\n\[(?:Truncated|Showing lines|Line \d+ is|\d+ more lines)[^\]]*\]$/;
const FAIL = /^\s*(FAIL\b|❯|×|✘|ERROR\b|AssertionError\b|(?:Type|Reference|Syntax)?Error:|.*error TS\d+:)/;
const OUTPUT_DIR = join(tmpdir(), "pi-bash-output");
const tHead = (s: string, maxBytes: number) => truncateHead(s, { maxLines: Number.MAX_SAFE_INTEGER, maxBytes });
const tTail = (s: string, maxBytes: number) => truncateTail(s, { maxLines: Number.MAX_SAFE_INTEGER, maxBytes });
const cat = (...xs: string[]) => xs.filter(Boolean).join("\n");
export function cutOutput(text: string, savedPath?: string, max: number = MAX_BYTES): string {
  const total = utf8Bytes(text);
  if (total <= max) return text;
  const hint = savedPath ? `full output saved to ${savedPath} - read or rg it` : "rerun with | rg or | tail -n";
  const [hb, tb] = ((u) => [(u * 0.22) | 0, Math.max(120, u - ((u * 0.22) | 0) * 2)])(Math.max(200, max - 240));
  const [head, tail] = [tHead(text, hb), tTail(text, tb)];
  if (head.firstLineExceedsLimit && (tail.lastLinePartial || head.totalLines <= 1)) {
    const note = `[${head.totalLines} lines (${total} bytes) cut; ${hint}]`;
    const avail = Math.max(0, max - utf8Bytes(note) - 2);
    if (!avail) return headBytes(note, max);
    const left = headBytes(text, Math.floor(avail * 0.25));
    return `${left}\n${note}\n${truncateTail(text, { maxLines: 1, maxBytes: avail - utf8Bytes(left) }).content}`;
  }
  const lines = text.replace(/\n$/, "").split("\n");
  const m = lines.slice(head.outputLines, Math.max(head.outputLines, lines.length - tail.outputLines));
  const fail = tHead([...new Set(m.filter((l) => FAIL.test(l)).map((l) => headBytes(l, 240)))].join("\n"), hb).content;
  const ft = fail ? tail : tTail(lines.slice(head.outputLines).join("\n"), tb + hb);
  const note = `[${Math.max(0, lines.length - head.outputLines - ft.outputLines)} lines (${Math.max(0, total - head.outputBytes - ft.outputBytes)} bytes) cut; ${hint}]`;
  const cand = cat(head.content, note, ...(fail ? ["[Failures from cut middle:]", fail] : []), ft.content);
  const fb = utf8Bytes(cand) <= max ? cand : cat(head.content, note, ft.content);
  return utf8Bytes(fb) <= max ? fb : tTail(fb, max).content;
}
const OUTLINE_DECL =
  /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|def|func|fn|struct|impl|trait|pub\s+(?:fn|struct|enum|trait|mod))\b|^#{1,4}\s+\S/;
export function outlineLargeRead(text: string, maxBytes: number = MAX_BYTES): string | null {
  const s = text.replace(READ_FOOTER_RE, "");
  const lines = s.split("\n");
  if (lines.length < 60) return null;
  const head = lines.slice(0, 45).join("\n");
  const outline: string[] = [];
  for (let i = 45; i < lines.length; i++) {
    const raw = lines[i].replace(/^\d+:\s/, "");
    if (OUTLINE_DECL.test(raw)) outline.push(`  L${i + 1}: ${headBytes(raw.trim(), 120)}`);
    if (outline.length >= 60) break;
  }
  if (!outline.length) return null;
  const body = `${head}\n\n[Outline of ${lines.length} lines (showing declarations/headings after L45; read slices with offset/limit):]\n${outline.join("\n")}\n\n[Truncated at 45 lines + ${outline.length} outline entries (${maxBytes} B inline cap). Use offset=46, limit=120 for the next slice.]`;
  return utf8Bytes(body) <= maxBytes ? body : null;
}
export function cutReadOutput(text: string, offset = 1, maxBytes: number = MAX_BYTES, outline = false): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  if (outline && offset === 1) {
    const out = outlineLargeRead(text, maxBytes);
    if (out) return out;
  }
  const [s, cap, start] = [text.replace(READ_FOOTER_RE, ""), Math.max(200, maxBytes - 180), Math.max(1, offset)];
  const [h, one] = ((r) => [r, r.firstLineExceedsLimit || !r.outputLines] as const)(tHead(s, cap));
  return `${one ? headBytes(s.split("\n", 1)[0] ?? "", cap) : h.content}\n\n[Truncated ${one ? `line ${start}` : `at ${h.outputLines} lines`} (${maxBytes} B inline cap). Use offset=${start + (one ? 1 : h.outputLines)}, limit=120 for the next slice.]`;
}
export function appendReadBudgetNote(text: string, cumulativeBytes: number, maxBytes: number = MAX_BYTES): string {
  const note = `[Context budget: ~${Math.round(cumulativeBytes / 1_000)} KB read this session; high read volume can trigger server compaction. Prefer rg -n, lsp, narrow offset/limit (<=120), or editing what you already read.]`;
  if (utf8Bytes(`${text}\n\n${note}`) <= maxBytes) return `${text}\n\n${note}`;
  const [footer, body] = ((m) => [m?.[0] ?? "", m ? text.slice(0, m.index) : text])(READ_FOOTER_RE.exec(text));
  const avail = Math.max(80, maxBytes - utf8Bytes(footer) - utf8Bytes(note) - 4);
  return `${((h) => (h.firstLineExceedsLimit ? headBytes(body, avail) : h.content))(tHead(body, avail))}${footer}\n\n${note}`;
}
export function attachOutputCap(pi: ExtensionAPI, deps: OutputtyDeps): void {
  let [rb, nextWarn] = [0, READ_BUDGET_WARN_BYTES];
  const reset = () => void ([rb, nextWarn] = [0, READ_BUDGET_WARN_BYTES]);
  pi.on("session_start", reset);
  pi.on("session_compact", reset);
  pi.on("tool_result", (ev, ctx) => {
    // Nested results only reach the calling script (codemode), whose own result is capped instead.
    if (ev.parentToolCallId) return undefined;
    const cfg = deps.config.load(ctx?.cwd)?.limits?.toolOutputMaxBytes;
    const baseMax = typeof cfg === "number" && cfg >= 512 ? cfg : MAX_BYTES;
    const isCode = ev.toolName === "codemode";
    const max = isCode ? Math.max(baseMax, CODEMODE_MAX_BYTES) : baseMax;
    const isShell = ev.toolName === "bash" || isCode;
    if (!isShell && (ev.toolName !== "read" || ev.isError)) return undefined;
    const rawIn = ev.input as { offset?: unknown; limit?: unknown } | undefined;
    const isFullRead = !isShell && rawIn?.offset === undefined && rawIn?.limit === undefined;
    let [changed, off] = [false, isShell ? 1 : readOffsetOf(ev.input)];
    const content = ev.content.map((p) => {
      if (p.type !== "text" || (isShell && utf8Bytes(p.text) <= max)) return p;
      const f = isShell ? (mkdirSync(OUTPUT_DIR, { recursive: true }), join(OUTPUT_DIR, `${randomUUID()}.log`)) : "";
      const next = f
        ? (writeFileSync(f, p.text, "utf8"), cutOutput(p.text, f, max))
        : cutReadOutput(p.text, off, max, isFullRead);
      return (next !== p.text && (changed = true), !isShell && (rb += utf8Bytes(next)), { ...p, text: next });
    });
    const i = !isShell && rb >= nextWarn ? content.findLastIndex((p) => p.type === "text") : -1;
    if (i >= 0 && content[i].type === "text") {
      while (nextWarn <= rb) nextWarn += 100_000;
      content[i] = ((changed = true), { ...content[i], text: appendReadBudgetNote(content[i].text, rb, max) });
    }
    return !changed ? undefined : isShell ? { content } : { content, structuredContent: extractText(content) };
  });
}
