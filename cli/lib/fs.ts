import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { globSync } from "tinyglobby";
import writeFileAtomic from "write-file-atomic";

type Dict = Record<string, any>;

const isObj = (v: unknown): v is Dict => Boolean(v && typeof v === "object" && !Array.isArray(v));

/**
 * Reads and parses a JSON object file, returning `null` if missing or invalid.
 *
 * @example
 * const pkg = readJsonOptional("package.json");
 */
export function readJsonOptional(path: string): Dict | null {
  try {
    const parsed = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
    return isObj(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Atomically writes pretty-printed JSON with a trailing newline, creating parent directories.
 *
 * @example
 * writeJsonAtomic("tmp/state.json", { ok: true });
 */
export function writeJsonAtomic(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic.sync(path, JSON.stringify(data, null, 2) + "\n");
}

/**
 * Symlinks shared worktree directories (e.g. `node_modules`) from `srcRoot` into `dstRoot`,
 * replacing dangling symlinks while leaving existing targets intact.
 *
 * @example
 * const linked = linkWorktreeEntries("/repo", "/repo/.worktrees/t1", ["node_modules"]);
 */
export function linkWorktreeEntries(
  srcRoot: string,
  dstRoot: string,
  entries: readonly string[],
  opts: { exclude?: (dir: string, entry: string) => void } = {},
): string[] {
  const linked: string[] = [];
  const expanded = entries.map((e) => e.replace(/\/+$/, "")).filter(Boolean);
  if (expanded.includes("node_modules") && existsSync(join(srcRoot, "pnpm-workspace.yaml"))) {
    const wsDirs = globSync("packages/**/node_modules", {
      cwd: srcRoot,
      onlyDirectories: true,
      deep: 4,
      ignore: ["**/node_modules/**/node_modules"],
    });
    for (const rawRel of wsDirs) {
      const rel = rawRel.replace(/\/+$/, "");
      if (rel && !expanded.includes(rel) && existsSync(join(dstRoot, dirname(rel)))) expanded.push(rel);
    }
  }
  for (const entry of expanded) {
    const src = join(srcRoot, entry);
    const dst = join(dstRoot, entry);
    if (!existsSync(src)) continue;
    try {
      if (lstatSync(dst).isSymbolicLink() && !existsSync(dst)) unlinkSync(dst);
      else continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    mkdirSync(dirname(dst), { recursive: true });
    symlinkSync(src, dst, "dir");
    opts.exclude?.(dstRoot, entry);
    linked.push(entry);
  }
  return linked;
}
