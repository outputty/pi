#!/usr/bin/env node
/** Runs a verification script/command against an ephemeral detached origin/<base> worktree and removes it. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { buildChildEnv } from "../lib/env.ts";
import { linkWorktreeEntries } from "../lib/fs.ts";
import { loadRepoSetup } from "../lib/setup.ts";
import { commonDir, git } from "../lib/shell.ts";

const splitArgs = (raw: readonly string[]) => {
  const sep = raw.indexOf("--");
  return sep < 0
    ? { flagArgs: [...raw], passThrough: [] }
    : { flagArgs: raw.slice(0, sep), passThrough: raw.slice(sep + 1) };
};

/** Runs a verification script or command in a detached `origin/<base>` worktree. */
export function verifyOnBase(opts: {
  cwd: string;
  base: string;
  script?: string;
  cmd?: string[];
  expectFail?: boolean;
}): { base: string; exitCode: number; passedExpectation: boolean; output: string } {
  const worktree = resolve(opts.cwd);
  const mainRoot = dirname(commonDir({ cwd: worktree }));
  const setup = loadRepoSetup(mainRoot);
  const tmpWt = mkdtempSync(join(tmpdir(), "base-verify-"));
  const expectFail = opts.expectFail ?? true;
  try {
    git(["fetch", "origin", opts.base], { cwd: mainRoot });
    git(["worktree", "add", "--detach", tmpWt, `origin/${opts.base}`], { cwd: mainRoot });
    linkWorktreeEntries(mainRoot, tmpWt, setup.worktree.link);
    const env = buildChildEnv(tmpWt);
    let runCmd = opts.cmd?.length ? opts.cmd : ["node", "tmp/review-verify.mjs"];
    if (opts.script) {
      const srcScript = resolve(worktree, opts.script);
      const dstScript = join(tmpWt, "tmp-base-verify.mjs");
      writeFileSync(dstScript, readFileSync(srcScript, "utf8"));
      runCmd = ["node", dstScript];
    } else if (runCmd[0] === "node" && runCmd[1] && !existsSync(join(tmpWt, runCmd[1]))) {
      const srcScript = resolve(worktree, runCmd[1]);
      if (existsSync(srcScript)) {
        const dstScript = join(tmpWt, "tmp-base-verify.mjs");
        writeFileSync(dstScript, readFileSync(srcScript, "utf8"));
        runCmd = ["node", dstScript, ...runCmd.slice(2)];
      }
    }
    let exitCode = 0;
    let output = "";
    try {
      output = execFileSync(runCmd[0]!, runCmd.slice(1), { cwd: tmpWt, env, encoding: "utf8", stdio: "pipe" });
    } catch (e: any) {
      exitCode = typeof e.status === "number" ? e.status : 1;
      output = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
    }
    const passedExpectation = expectFail ? exitCode !== 0 : exitCode === 0;
    return { base: opts.base, exitCode, passedExpectation, output: output.slice(0, 4000) };
  } finally {
    try {
      git(["worktree", "remove", "--force", tmpWt], { cwd: mainRoot });
    } catch {
      rmSync(tmpWt, { recursive: true, force: true });
    }
  }
}

let passThroughCmd: string[] = [];

export const command = {
  meta: { name: "base-verify", description: "Run verification script/command on detached origin/<base>" },
  args: {
    cwd: { type: "string" as const, description: "Worktree directory" },
    base: { type: "string" as const, required: true, description: "Base branch name" },
    script: { type: "string" as const, description: "Verification script path" },
    "expect-pass": { type: "boolean" as const, description: "Expect command to pass on base instead of fail" },
  },
  run({ args, rawArgs }: { args: Record<string, any>; rawArgs?: string[] }) {
    const cmd = passThroughCmd.length ? passThroughCmd : rawArgs ? splitArgs(rawArgs).passThrough : [];
    const res = verifyOnBase({
      cwd: args.cwd || process.cwd(),
      base: String(args.base),
      script: args.script,
      cmd,
      expectFail: !args["expect-pass"],
    });
    print(res);
    process.exit(res.passedExpectation ? 0 : 1);
  },
};

if (isMain(import.meta.url)) {
  const { flagArgs, passThrough } = splitArgs(process.argv.slice(2));
  passThroughCmd = passThrough;
  await runCli(command, { rawArgs: flagArgs });
}
