/**
 * Shared runtime helpers for `@outputty/pi` extensions.
 *
 * Kept outside `package.json`'s `pi.extensions` entry list so helper imports are never loaded as extensions.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Returns whether `value` is a plain non-array JSON object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Atomically writes JSON to `filePath` via a pid+uuid temp file and rename. */
export function writeJsonAtomic(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, JSON.stringify(value, null, 2) + "\n", "utf8");
  renameSync(tempPath, filePath);
}

/** Parsed target of a `build/scripts/unwrap.ts` invocation. */
export interface UnwrapTarget {
  ticket: string;
  isLayer: boolean;
}

const BLOCKING_QUESTIONS_SYMBOL = Symbol.for("outputty.pi.blockingQuestions");

function blockingRegistry(): Map<string, number> {
  const holder = globalThis as Record<symbol, Map<string, number> | undefined>;
  let map = holder[BLOCKING_QUESTIONS_SYMBOL];
  if (!map) {
    map = new Map();
    holder[BLOCKING_QUESTIONS_SYMBOL] = map;
  }
  return map;
}

/** Returns pi's agent directory, honouring `PI_CODING_AGENT_DIR`. */
export function getAgentDir(env: Record<string, string | undefined> = process.env): string {
  const configured = env.PI_CODING_AGENT_DIR?.trim();
  return configured || join(homedir(), ".pi", "agent");
}

/** Extracts `header.parentSession` from a session manager when present. */
export function parentSessionFileOf(ctx: Partial<ExtensionContext> | undefined): string | undefined {
  const mgr = ctx?.sessionManager as { getHeader?: () => { parentSession?: unknown } | null | undefined } | undefined;
  const parent = mgr?.getHeader?.()?.parentSession;
  return typeof parent === "string" && parent.trim().length > 0 ? parent.trim() : undefined;
}

/**
 * Returns true when running inside a spawned subagent child (`PI_SUBAGENT_CHILD=1` or headless child with
 * `parentSession` header). Interactive `/fork` sessions (`hasUI !== false`) keep full UI enabled.
 */
export function isSubagentChild(
  ctx?: Partial<ExtensionContext>,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.PI_SUBAGENT_CHILD === "1") return true;
  return ctx?.hasUI === false && Boolean(parentSessionFileOf(ctx));
}

/** Returns UTF-8 byte length of `text`. */
export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Slices `text` from the start so the UTF-8 byte length is at most `maxBytes` without splitting surrogate pairs. */
export function sliceUtf8Head(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (utf8Bytes(text.slice(0, mid)) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  let end = low;
  if (end > 0 && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
  return text.slice(0, end);
}

/** Slices `text` from the end so the UTF-8 byte length is at most `maxBytes` without splitting surrogate pairs. */
export function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (utf8Bytes(text.slice(mid)) <= maxBytes) high = mid;
    else low = mid + 1;
  }
  let start = low;
  if (start < text.length && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start++;
  return text.slice(start);
}

/** Truncates `text` strictly within `maxBytes` UTF-8 bytes, keeping head (65%) and tail (35%) context. */
export function truncateUtf8HeadTail(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const marker = "\n[... truncated ...]\n";
  const markerBytes = utf8Bytes(marker);
  if (maxBytes <= markerBytes + 16) return sliceUtf8Head(text, maxBytes);
  const keep = maxBytes - markerBytes;
  const headBytes = Math.ceil(keep * 0.65);
  const tailBytes = keep - headBytes;
  return `${sliceUtf8Head(text, headBytes)}${marker}${sliceUtf8Tail(text, tailBytes)}`;
}

/** Walks up from `targetPath` to the nearest git checkout or worktree root (`.git`), or returns `undefined`. */
export function worktreeRootOf(targetPath: string): string | undefined {
  let dir =
    existsSync(targetPath) && statSync(targetPath).isDirectory() ? resolve(targetPath) : dirname(resolve(targetPath));
  while (true) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Extracts ticket number and `--layer` flag from a shell or codemode invocation of `unwrap.ts`. */
export function parseUnwrapCommand(source: unknown): UnwrapTarget | null {
  if (typeof source !== "string") return null;
  const match = /\bunwrap\.(?:ts|mjs)\b([^\n;&|)]*)/.exec(source);
  if (!match) return null;
  const args = match[1];
  const ticketMatch = /[\s,"'](?:#)?(\d+)\b/.exec(args);
  if (!ticketMatch) return null;
  return {
    ticket: ticketMatch[1],
    isLayer: /[\s,"']--layer(?:\s|=|"|'|$)/.test(args),
  };
}

function blockingKeys(cwd?: string): string[] {
  if (!cwd) return ["__default__"];
  const abs = resolve(cwd);
  const root = worktreeRootOf(abs);
  return root && root !== abs ? [abs, root] : [abs];
}

/** Records the current count of open blocking piqado questions for `cwd`. */
export function setBlockingQuestions(cwd: string | undefined, blockingCount: number): void {
  const reg = blockingRegistry();
  const count = Math.max(0, Number.isFinite(blockingCount) ? blockingCount : 0);
  for (const key of blockingKeys(cwd)) {
    if (count > 0) reg.set(key, count);
    else reg.delete(key);
  }
}

/** Returns whether `cwd` currently has any open blocking piqado questions. */
export function hasBlockingQuestions(cwd?: string): boolean {
  const reg = blockingRegistry();
  if (!cwd) return [...reg.values()].some((count) => count > 0);
  return blockingKeys(cwd).some((key) => (reg.get(key) ?? 0) > 0);
}

/** Clears shared blocking-question state between tests. */
export function clearBlockingQuestionsForTest(): void {
  blockingRegistry().clear();
}
