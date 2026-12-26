#!/usr/bin/env node
/** Runs a verification script/command against an ephemeral detached origin/<base> worktree and removes it. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildChildEnv } from "./lib/env.ts";
import { loadRepoSetup } from "./lib/setup.ts";
import { cli, commonDir, git, isMain, print } from "./lib/shell.ts";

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
    for (const entry of setup.worktree.link) {
      const src = join(mainRoot, entry);
      if (existsSync(src) && !existsSync(join(tmpWt, entry))) symlinkSync(src, join(tmpWt, entry), "dir");
    }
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

if (isMain(import.meta.url)) {
  const raw = process.argv.slice(2);
  const sep = raw.indexOf("--");
  const flagArgs = sep >= 0 ? raw.slice(0, sep) : raw;
  const cmdArgs = sep >= 0 ? raw.slice(sep + 1) : [];
  const { values } = cli("cwd base script", "expect-pass", "", flagArgs);
  if (values.help) {
    console.log("Usage: base-verify.ts --base <branch> [--cwd <dir>] [--script <file>] [--expect-pass] [-- <cmd...>]");
    process.exit(0);
  }
  if (!values.base) throw new Error("--base <branch> is required");
  const res = verifyOnBase({
    cwd: values.cwd || process.cwd(),
    base: values.base,
    script: values.script,
    cmd: cmdArgs,
    expectFail: !values["expect-pass"],
  });
  print(res);
  process.exit(res.passedExpectation ? 0 : 1);
}
