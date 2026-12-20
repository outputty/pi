import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const utf8Bytes = (s: string) => Buffer.byteLength(s, "utf8");

export function headBytes(text: string, limit: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= limit) return text;
  let end = limit;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (isRecord(b) && b.type === "text" && typeof b.text === "string" ? b.text : ""))
    .filter(Boolean)
    .join("\n");
}

export function readOffsetOf(input: unknown): number {
  const n = isRecord(input) ? Number(input.offset) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error | T): Promise<T> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => {
      const out = onTimeout();
      if (out instanceof Error) rej(out);
      else res(out);
    }, ms);
    t.unref?.();
    promise.then(
      (v) => {
        clearTimeout(t);
        res(v);
      },
      (e) => {
        clearTimeout(t);
        rej(e);
      },
    );
  });
}

export function parentSessionFileOf(ctx: Partial<ExtensionContext> | undefined): string | undefined {
  const mgr = ctx?.sessionManager as { getHeader?: () => { parentSession?: unknown } | null } | undefined;
  const p = mgr?.getHeader?.()?.parentSession;
  return typeof p === "string" && p.trim() ? p.trim() : undefined;
}

export function isSubagentChild(
  ctx?: Partial<ExtensionContext>,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    env.PI_SUBAGENT_CHILD === "1" ||
    env.PIQADO_CHILD_AGENT === "1" ||
    (ctx?.hasUI === false && Boolean(parentSessionFileOf(ctx)))
  );
}

export const isBuildSessionName = (name: unknown): boolean =>
  typeof name === "string" && /(?:^|-)builder-\d+$/i.test(name.trim());

export function worktreeRootOf(targetPath: string): string | undefined {
  let dir =
    existsSync(targetPath) && statSync(targetPath).isDirectory() ? resolve(targetPath) : dirname(resolve(targetPath));
  while (!existsSync(join(dir, ".git"))) {
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return dir;
}
export function mainRepoRootOf(targetPath: string): string {
  const root = worktreeRootOf(targetPath);
  if (!root) return targetPath;
  try {
    const dotGit = join(root, ".git");
    if (statSync(dotGit).isDirectory()) return root;
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
    if (!m) return root;
    const gitDir = resolve(root, m[1].trim());
    const commonFile = join(gitDir, "commondir");
    const common = existsSync(commonFile) ? resolve(gitDir, readFileSync(commonFile, "utf8").trim()) : gitDir;
    return dirname(common);
  } catch {
    return root;
  }
}

export function parseUnwrapCommand(source: unknown): { ticket: string; isLayer: boolean } | null {
  const args = typeof source === "string" ? /\bunwrap\.(?:ts|mjs)\b([^\n;&|)]*)/.exec(source)?.[1] : undefined;
  const ticket = args ? /[\s,"'](?:#)?(\d+)\b/.exec(args)?.[1] : undefined;
  return ticket ? { ticket, isLayer: /[\s,"']--layer(?:\s|=|"|'|$)/.test(args!) } : null;
}
