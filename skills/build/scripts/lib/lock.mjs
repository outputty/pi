/**
 * Runs one piece of work at a time across every worktree of a repo: the merge gate, which runs the whole suite and
 * slows and fails under load when several builders run it at once.
 *
 * The lock is a directory holding the holder's pid; a holder that died leaves it behind, and the next taker removes it.
 *
 * Examples:
 *   withLock(join(gitCommonDir, "outputty-merge.lock"), () => gateAndMerge()) -> what gateAndMerge returns, after any earlier holder finished
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WAIT_MS = 2000;

/** Returns whether a process with this pid is running. */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Returns the pid a lock directory names, or 0 while its holder has not written it yet. */
function holderOf(dir) {
  try {
    return Number(readFileSync(join(dir, "pid"), "utf8"));
  } catch {
    return 0;
  }
}

/**
 * Returns the pid of the running process that holds the lock at `dir`, or 0 when no running process holds it.
 *
 * Examples:
 *   runningHolder("/code/laygo/.git/outputty-merge.lock") -> 79829 while a merge gate runs, else 0
 */
export function runningHolder(dir) {
  const holder = holderOf(dir);
  return holder && isRunning(holder) ? holder : 0;
}

/** Takes the lock directory, waiting while a running process holds it. */
function take(dir, onWait) {
  for (let waited = false; ; waited = true) {
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, "pid"), String(process.pid));
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const holder = holderOf(dir);
    // A holder that died never frees the lock, so the next taker clears it.
    if (holder && !isRunning(holder)) {
      rmSync(dir, { recursive: true, force: true });
      continue;
    }
    if (!waited) onWait?.(holder);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
  }
}

/**
 * Runs `work` while holding the lock at `dir`, and returns what it returns.
 *
 * Args:
 *   dir: the lock directory, such as `<git common dir>/outputty-merge.lock`, shared by every worktree.
 *   work: the work to run alone.
 *   onWait: told the holder's pid once, when the lock is taken by another process.
 */
export function withLock(dir, work, onWait) {
  take(dir, onWait);
  try {
    return work();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
