/**
 * Filesystem, git common-dir, orchestrator pointer, and session-ancestor adapter for persistent steering rules
 * split cleanly into read-only `queries` and void `commands`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { getAgentDir, isSubagentChild, parentSessionFileOf } from "../../lib/shared.ts";
import { formatSteeringMarkdown, normalizeRules, parseSteeringRules, STEERING_ENTRY_TYPE } from "../domain/steering.ts";
import type { RepoSteeringPointer, SteeringRule } from "../domain/types.ts";

/** Pure git query resolving absolute `--git-common-dir` for `cwd` (no side effects). */
export function resolveGitCommonDir(cwd?: string): string | null {
  if (!cwd) return null;
  try {
    const out = execFileSync("git", ["-C", resolve(cwd), "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function repoSteeringPointerPath(steeringDir: string, commonDir: string): string {
  const digest = createHash("sha256").update(resolve(commonDir)).digest("hex").slice(0, 16);
  return join(steeringDir, "repos", `${digest}.json`);
}

export function isOrchestratorContext(input: {
  cwd?: string;
  commonDir: string | null;
  sessionName?: string;
  isSubagentChild: boolean;
}): boolean {
  if (input.isSubagentChild) return false;
  const name = typeof input.sessionName === "string" ? input.sessionName.trim() : "";
  if (name) {
    if (/(?:^|-)orchestrator$/.test(name)) return true;
    if (/(?:^|-builder-\d+$)|^(?:plan|proto|research)-/.test(name)) return false;
  }
  if (!input.cwd || !input.commonDir) return false;
  const mainRoot = resolve(dirname(input.commonDir));
  const resolvedCwd = resolve(input.cwd);
  const underMainRoot = resolvedCwd === mainRoot || resolvedCwd.startsWith(`${mainRoot}${sep}`);
  const insideWorktree = resolvedCwd.includes(`${sep}.worktrees${sep}`) || resolvedCwd.endsWith(`${sep}.worktrees`);
  return underMainRoot && !insideWorktree;
}

export function readSessionHeader(sessionFile?: string): { id?: string; parentSession?: string } | null {
  if (!sessionFile || !existsSync(sessionFile)) return null;
  let fd: number | undefined;
  try {
    fd = openSync(sessionFile, "r");
    const buf = Buffer.allocUnsafe(4096);
    const bytes = readSync(fd, buf, 0, buf.length, 0);
    if (bytes <= 0) return null;
    const firstLine = buf.subarray(0, bytes).toString("utf8").split("\n", 1)[0]?.trim();
    if (!firstLine) return null;
    const parsed = JSON.parse(firstLine) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as { id?: string; parentSession?: string }) : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

export function extractSessionIdFromPath(sessionFile: string): string {
  const headerId = readSessionHeader(sessionFile)?.id;
  if (typeof headerId === "string" && headerId.trim()) {
    return headerId.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  }
  const stem = basename(sessionFile, ".jsonl").replace(/^\d{4}-\d{2}-\d{2}T[\d:-]+Z_/, "");
  return stem.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function defaultSessionsDirForCwd(steeringDir: string, cwd: string): string {
  const safePath = `--${resolve(cwd)
    .replace(/^[/\\]/, "")
    .replace(/[/\\:]/g, "-")}--`;
  return join(dirname(steeringDir), "sessions", safePath);
}

/** Pure query reading an existing repository pointer whose `.md` target exists on disk. */
export function readRepoSteeringPointer(steeringDir: string, commonDir: string | null): RepoSteeringPointer | null {
  if (!commonDir) return null;
  const pointerPath = repoSteeringPointerPath(steeringDir, commonDir);
  if (!existsSync(pointerPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(pointerPath, "utf8")) as Partial<RepoSteeringPointer>;
    if (parsed && typeof parsed.file === "string" && existsSync(parsed.file)) {
      return parsed as RepoSteeringPointer;
    }
  } catch {
    // Fall through cleanly.
  }
  return null;
}

/** Pure query locating the newest main-checkout steering `.md` pointer candidate without writing to disk. */
export function findRepoSteeringPointerCandidate(
  steeringDir: string,
  commonDir: string | null,
): RepoSteeringPointer | null {
  if (!commonDir) return null;
  const mainRoot = resolve(dirname(commonDir));
  const sessionsDir = defaultSessionsDirForCwd(steeringDir, mainRoot);
  if (!existsSync(sessionsDir)) return null;

  let candidates: Array<{ fullPath: string; mtimeMs: number }> = [];
  try {
    candidates = readdirSync(sessionsDir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => {
        const fullPath = join(sessionsDir, name);
        return { fullPath, mtimeMs: statSync(fullPath).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return null;
  }

  for (const entry of candidates) {
    const sessionId = extractSessionIdFromPath(entry.fullPath);
    if (!sessionId) continue;
    const candidateFile = join(steeringDir, `${sessionId}.md`);
    if (!existsSync(candidateFile)) continue;
    try {
      const content = readFileSync(candidateFile, "utf8");
      if (!content.split("\n").some((line) => line.trim().startsWith("- "))) continue;
    } catch {
      continue;
    }
    return {
      commonDir: resolve(commonDir),
      sessionId,
      file: resolve(candidateFile),
    };
  }
  return null;
}

/** Command writing `<steeringDir>/repos/<hash>.json` (void). */
export function writeRepoSteeringPointer(
  steeringDir: string,
  commonDir: string | null,
  pointer: Partial<RepoSteeringPointer> & { file?: string },
): void {
  if (!commonDir || !pointer?.file) return;
  const pointerPath = repoSteeringPointerPath(steeringDir, commonDir);
  mkdirSync(dirname(pointerPath), { recursive: true });
  const payload: RepoSteeringPointer = {
    commonDir: resolve(commonDir),
    sessionId: pointer.sessionId ?? extractSessionIdFromPath(pointer.file),
    file: resolve(pointer.file),
    ...(pointer.sessionName ? { sessionName: pointer.sessionName } : {}),
    updatedAt: pointer.updatedAt ?? new Date().toISOString(),
  };
  writeFileSync(pointerPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

/** Explicit seed command used by `herdr` CLI when no repo pointer file exists yet. */
export function ensureRepoSteeringPointer(steeringDir: string, commonDir: string | null): void {
  if (!commonDir || readRepoSteeringPointer(steeringDir, commonDir)) return;
  const candidate = findRepoSteeringPointerCandidate(steeringDir, commonDir);
  if (candidate) writeRepoSteeringPointer(steeringDir, commonDir, candidate);
}

export function resolveParentSteeringFiles(
  startParentFile: string | undefined,
  steeringDir: string,
  excludeFile?: string,
  maxDepth = 8,
): string[] {
  const collected: string[] = [];
  const seenFiles = new Set<string>();
  const excluded = excludeFile ? resolve(excludeFile) : null;
  let cursor = typeof startParentFile === "string" ? startParentFile.trim() : "";
  for (let depth = 0; depth < maxDepth && cursor; depth++) {
    const resolvedCursor = resolve(cursor);
    if (seenFiles.has(resolvedCursor)) break;
    seenFiles.add(resolvedCursor);
    const parentId = extractSessionIdFromPath(resolvedCursor);
    if (parentId) {
      const candidate = resolve(join(steeringDir, `${parentId}.md`));
      if (candidate !== excluded && existsSync(candidate)) {
        collected.unshift(candidate);
      }
    }
    const nextParent = readSessionHeader(resolvedCursor)?.parentSession;
    cursor = typeof nextParent === "string" ? nextParent.trim() : "";
  }
  return collected;
}

export function getSteeringDir(env: Record<string, string | undefined> = process.env): string {
  const override = env.OUTPUTTY_STEERING_DIR?.trim();
  return override || join(getAgentDir(env), "steering");
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

export function sessionSteeringKey(ctx: Partial<ExtensionContext> | undefined): string {
  const mgr = ctx?.sessionManager as { getSessionId?: () => string; getCwd?: () => string } | undefined;
  const sessionId = mgr?.getSessionId?.();
  if (typeof sessionId === "string" && sessionId.trim()) return sanitizeId(sessionId.trim());
  const cwd = (ctx as { cwd?: string } | undefined)?.cwd ?? mgr?.getCwd?.() ?? process.cwd();
  const hash = createHash("sha1").update(resolve(cwd)).digest("hex").slice(0, 12);
  return `cwd-${hash}`;
}

export function readRulesFromBranch(ctx: Partial<ExtensionContext> | undefined): SteeringRule[] {
  const branch = (ctx?.sessionManager as { getBranch?: () => unknown[] } | undefined)?.getBranch?.() ?? [];
  let latest: SteeringRule[] = [];
  for (const raw of branch) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as { type?: unknown; customType?: unknown; data?: { rules?: unknown } };
    if (entry.type === "custom" && entry.customType === STEERING_ENTRY_TYPE && Array.isArray(entry.data?.rules)) {
      latest = normalizeRules(entry.data.rules as Array<string | SteeringRule>);
    }
  }
  return latest;
}

export interface SteeringStore {
  readonly queries: {
    fileRules(file: string): SteeringRule[] | null;
    branchRules(ctx: Partial<ExtensionContext> | undefined): SteeringRule[];
    sessionContext(ctx: Partial<ExtensionContext> | undefined): {
      dir: string;
      sessionId: string;
      file: string;
      commonDir: string | null;
      sessionName?: string;
      parentSessionFile?: string;
      isOrchestrator: boolean;
    };
    pointer(dir: string, commonDir: string | null): RepoSteeringPointer | null;
    pointerCandidate(dir: string, commonDir: string | null): RepoSteeringPointer | null;
    ancestorFiles(parentFile: string | undefined, dir: string, selfFile: string): string[];
  };
  readonly commands: {
    writeFileRules(file: string, rules: readonly SteeringRule[]): void;
    writePointer(dir: string, commonDir: string | null, pointer: RepoSteeringPointer): void;
  };
}

/** Creates the disk + git repo steering store adapter split cleanly into `queries` and `commands`. */
export function createSteeringStore(env: Record<string, string | undefined> = process.env): SteeringStore {
  return {
    queries: {
      fileRules(file) {
        if (!existsSync(file)) return null;
        return parseSteeringRules(readFileSync(file, "utf8"));
      },
      branchRules: readRulesFromBranch,
      sessionContext(ctx) {
        const dir = getSteeringDir(env);
        const sessionId = sessionSteeringKey(ctx);
        const file = join(dir, `${sessionId}.md`);
        const manager = ctx?.sessionManager as { getCwd?: () => string; getSessionName?: () => string } | undefined;
        const cwd = (ctx as { cwd?: string } | undefined)?.cwd ?? manager?.getCwd?.();
        const sessionName = manager?.getSessionName?.();
        const commonDir = resolveGitCommonDir(cwd);
        const parentSessionFile = parentSessionFileOf(ctx);
        const isOrchestrator = isOrchestratorContext({
          cwd,
          commonDir,
          sessionName,
          isSubagentChild: isSubagentChild(ctx, env),
        });
        return { dir, sessionId, file, commonDir, sessionName, parentSessionFile, isOrchestrator };
      },
      pointer: readRepoSteeringPointer,
      pointerCandidate: findRepoSteeringPointerCandidate,
      ancestorFiles: (parentFile, dir, selfFile) => resolveParentSteeringFiles(parentFile, dir, selfFile),
    },
    commands: {
      writeFileRules(file, rules) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, formatSteeringMarkdown(rules), "utf8");
      },
      writePointer(dir, commonDir, pointer) {
        writeRepoSteeringPointer(dir, commonDir, pointer);
      },
    },
  };
}
