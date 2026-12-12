/** The repo's whole gate, run once per commit in the gate worktree, with a pass recorded so the same commit never runs it twice. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newFailures } from "./errors.mjs";
import { run } from "./shell.mjs";

/**
 * The command that runs the repo's whole gate.
 *
 * Args:
 *   root: the repo's checkout.
 *   named: the command the caller named with `--gate`, if any.
 *
 * Returns: `named`, else `pnpm check` when `package.json` has a `check` script.
 *
 * Raises: when neither names a gate.
 */
export function gateCommand(root, named) {
  if (named) return named;
  const manifest = join(root, "package.json");
  // A repo with a `check` script names its whole gate there.
  if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).scripts?.check) return "pnpm check";
  throw new Error('no gate: package.json has no check script, so name the repo\'s gate with --gate "<command>"');
}

/** The command that installs a checkout's dependencies: pnpm's when the commit has a pnpm lockfile, else none. */
function setupCommand(worktree) {
  return existsSync(join(worktree, "pnpm-lock.yaml")) ? "pnpm install --frozen-lockfile --prefer-offline" : null;
}

/** The exit code and output of a shell command run in `cwd`; a failing command is a result, not an error. */
export function runCommand(command, cwd) {
  try {
    return { code: 0, output: run("sh", ["-c", command + " 2>&1"], { cwd, env: { ...process.env, CI: "true" } }) };
  } catch (error) {
    return { code: error.status ?? 1, output: String(error.stdout || "") + String(error.stderr || "") };
  }
}

/**
 * Runs `command` on one commit in `<root>/tmp/<name>`, a worktree kept between runs with its own installed dependencies.
 *
 * Args:
 *   root: a checkout of the repo.
 *   commit: the commit to check out.
 *   command: what to run there.
 *   name: the worktree's folder under `tmp`.
 *
 * Returns: `{ code, output }` of the command.
 *
 * Raises: when the dependencies do not install, so a broken setup never reads as the code's failure.
 */
export function runAt(root, commit, command, name) {
  const worktree = join(root, "tmp", name);
  mkdirSync(join(root, "tmp"), { recursive: true });
  if (!existsSync(worktree)) run("git", ["worktree", "add", "--detach", worktree, commit], { cwd: root });
  run("git", ["checkout", "-q", "--detach", "-f", commit], { cwd: worktree });
  // A file an earlier commit's run left, such as a build output, would reach this commit's run.
  run("git", ["clean", "-q", "-fdx", "-e", "node_modules"], { cwd: worktree });
  const setup = setupCommand(worktree);
  const installed = setup ? runCommand(setup, worktree) : { code: 0 };
  if (installed.code !== 0)
    throw new Error(
      "setup failed at " + commit + ": " + setup + "\n(last 2000 characters)\n" + installed.output.slice(-2000),
    );
  return runCommand(command, worktree);
}

/**
 * The commit `head` forked from `base` at, which new errors are told from.
 *
 * Why it exists: a base that moved on with a fix its open branches lack, such as a typecheck that no longer needs a
 * build, made every error the fix removed read as new on those branches.
 *
 * Args:
 *   root: a checkout of the repo.
 *   head: the commit under check.
 *   base: the branch it builds on, such as `origin/<feature branch>`.
 *
 * Returns: the merge base's sha.
 */
export function forkPoint(root, head, base) {
  return run("git", ["merge-base", head, base], { cwd: root }).trim();
}

/** Where a pass is recorded: shared by every worktree of the repo, keyed by the command and the commit, and by the base when the pass needed it. */
function recordFile(root, command, sha, baseSha) {
  const common = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root }).trim();
  const dir = join(common, "outputty-feed", "gate");
  mkdirSync(dir, { recursive: true });
  const key = [createHash("sha1").update(command).digest("hex").slice(0, 12), sha, baseSha].filter(Boolean).join("-");
  return join(dir, key + ".json");
}

/**
 * The gate's verdict at one commit: `pass` when the command exits 0 or prints only errors its fork point from `base` prints too.
 *
 * Args:
 *   root: a checkout of the repo.
 *   sha: the commit to gate, such as a PR's head.
 *   base: the ref new errors are told from, such as `origin/<feature branch>`.
 *   command: the gate, from `gateCommand`.
 *
 * Returns: `{ sha, base, command, verdict, status, newErrors, log, reused }`; `log` is the head's output under `root/tmp`.
 *
 * Examples:
 *   gateAt({ root, sha: headOfPr, base: "origin/feature/x", command: "pnpm check" }) -> { verdict: "fail", newErrors: ["FAIL docs/a.md > returns the json"], ... }
 */
export function gateAt({ root, sha, base, command }) {
  const commit = run("git", ["rev-parse", sha + "^{commit}"], { cwd: root }).trim();
  const baseSha = forkPoint(root, commit, base);
  for (const file of [recordFile(root, command, commit), recordFile(root, command, commit, baseSha)]) {
    // A pass is a fact about the commit, so the same commit is not gated again.
    if (existsSync(file)) return { ...JSON.parse(readFileSync(file, "utf8")), reused: true };
  }
  const head = runAt(root, commit, command, "gate");
  const log = join(root, "tmp", "gate-" + commit.slice(0, 12) + ".log");
  writeFileSync(log, head.output);
  const fresh = head.code === 0 ? [] : newFailures(head, runAt(root, baseSha, command, "gate"));
  const status = head.code === 0 ? "pass" : fresh.length ? "fail" : "pre-existing only";
  const result = {
    sha: commit,
    base,
    command,
    verdict: status === "fail" ? "fail" : "pass",
    status,
    newErrors: fresh.slice(0, 20),
    newErrorCount: fresh.length,
    log,
  };
  if (status !== "fail")
    writeFileSync(recordFile(root, command, commit, status === "pass" ? null : baseSha), JSON.stringify(result));
  return { ...result, reused: false };
}
