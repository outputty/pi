#!/usr/bin/env node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { runGithubTicket } from "../../../extensions/github/tickets.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
import { buildChildEnv, detectCodingBar, discoverTestLayout, resolveRuntimeBins } from "../../lib/env.ts";
import { loadRepoSetup, matchesExtensions } from "../../lib/setup.ts";
import { commonDir, findScript, git, run } from "../../lib/shell.ts";
import {
  computeDiffDocStats,
  rgPatch,
  runChecks,
  runRgZeroChecks,
  runVerifyScript,
  updateReceipt,
} from "./lib/verify.ts";
const MAX_BYTES = 7_000;
export function cleanReviewDirs(root: string, pr?: string | number): string[] {
  const prefix = `${basename(resolve(root))}-review-pr-${pr ? `${pr}-` : ""}`;
  const removed: string[] = [];
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(prefix)) continue;
    const p = join(tmpdir(), name);
    rmSync(p, { recursive: true, force: true });
    removed.push(p);
  }
  return removed;
}
type S = string;
type Env = Record<S, S | undefined>;
const bLen = (s: S) => Buffer.byteLength(s, "utf8");
export const parseNumstat = (text: S) =>
  text.split("\n").flatMap((l) => {
    const [a, d, f] = l ? l.split("\t") : [];
    return f ? [{ file: f.replace(/^"|"$/g, ""), lines: (a === "-" ? 0 : +a) + (d === "-" ? 0 : +d) }] : [];
  });
export function splitDiffChunks(diff: S, dir: S): Array<{ path: S; files: S[]; bytes: number }> {
  if (!diff.trim()) return [];
  const diffsDir = join(dir, "diffs");
  mkdirSync(diffsDir, { recursive: true });
  const out: Array<{ path: S; files: S[]; bytes: number }> = [];
  let [cur, curFiles] = ["", [] as S[]];
  const emit = (text: S, files: S[]) => {
    const path = join(diffsDir, `${String(out.length + 1).padStart(2, "0")}.patch`);
    writeFileSync(path, text);
    out.push({ path, files, bytes: bLen(text) });
  };
  const flush = () => (cur && emit(cur, curFiles), (cur = ""), (curFiles = []));
  for (const sec of diff.split(/(?=^diff --git )/m).filter(Boolean)) {
    const m = /^diff --git (?:"a\/.+" "b\/(.+)"|a\/.+ b\/(.+))$/m.exec(sec);
    const file = m?.[1] ?? m?.[2] ?? "patch";
    if (bLen(sec) > MAX_BYTES) {
      flush();
      let part = "";
      for (const line of sec.split("\n")) {
        const buf = Buffer.from(line, "utf8");
        for (let i = 0; i < buf.length || (!buf.length && i === 0);) {
          let end = Math.min(i + MAX_BYTES, buf.length);
          while (end > i && end < buf.length && (buf[end] & 0xc0) === 0x80) end--;
          const p = buf.subarray(i, end).toString("utf8");
          const next = part ? `${part}\n${p}` : p;
          i = end || 1;
          part = part && bLen(next) > MAX_BYTES ? (emit(part, [file]), p) : next;
        }
      }
      if (part) emit(part, [file]);
      continue;
    }
    if (cur && bLen(cur + sec) > MAX_BYTES) flush();
    cur += sec;
    if (!curFiles.includes(file)) curFiles.push(file);
  }
  flush();
  return out;
}
function loadBaseFailures(root: S, base: S, env: Env): S[] {
  try {
    const feed = join(commonDir({ cwd: root, env }), "outputty-feed");
    if (!existsSync(feed)) return [];
    const sha = base ? git(["rev-parse", `origin/${base}`], { cwd: root, env }).slice(0, 12) : "";
    const ok = (n: S) => n.startsWith("base-failures-") && n.endsWith(".json") && (!sha || n.includes(sha));
    const out: S[] = [];
    for (const n of readdirSync(feed).filter(ok).slice(-2)) {
      const arr = JSON.parse(readFileSync(join(feed, n), "utf8"));
      for (const x of Array.isArray(arr) ? arr : []) {
        if (typeof x === "string" && x.trim()) out.push(x.trim());
        else if (x && typeof x === "object" && "summary" in x) out.push(String(x.summary ?? JSON.stringify(x)));
      }
    }
    return out;
  } catch {
    return [];
  }
}
const sec = (title: S, items: readonly S[]) => (items.length ? `\n\n## ${title}\n${items.join("\n")}` : "");
const JQ =
  '"# " + .title + "\\n\\n" + .body + (if (.comments | length) > 0 then "\\n\\n## Ticket Comments\\n\\n" + ([.comments[].body] | join("\\n\\n---\\n\\n")) else "" end)';
type PrepOpts = {
  pr: number | S;
  ticket: number | S;
  base: S;
  cwd?: S;
  todosFile?: S;
  rgZero?: readonly S[];
  since?: S;
  verifyScript?: S;
};
export async function prepareReview({
  pr,
  ticket,
  base,
  cwd = process.cwd(),
  todosFile,
  rgZero = [],
  since = "",
  verifyScript,
}: PrepOpts) {
  const [root, cfg] = [resolve(cwd), loadRepoSetup(cwd)];
  const env = buildChildEnv(root, process.env, undefined, cfg);
  const opts = { cwd: root, env };
  const g = (a: S[]) => git(a, opts);
  const { nodeBin, runtimeBin } = resolveRuntimeBins(root, cfg);
  const prNum = Number(pr) > 0 ? String(pr) : "";
  if (prNum) cleanReviewDirs(root, prNum);
  const dir = mkdtempSync(join(tmpdir(), `${basename(root)}-review-pr-${prNum || "branch"}-`));
  const diffRange = since ? `${since}..HEAD` : `origin/${base}...HEAD`;
  let diff: string;
  if (since || !prNum) {
    diff = run("git", ["diff", diffRange], opts);
  } else {
    const ghCtx = await createGithubPort().resolve(root);
    const prDiff = await ghCtx.octokit.rest.pulls.get({
      owner: ghCtx.owner,
      repo: ghCtx.repo,
      pull_number: Number(prNum),
      mediaType: { format: "diff" },
    });
    diff = String(prDiff.data);
  }
  const [diffFile, hunksFile, outTodos, preflightFile, briefFile, inlineBundleFile] =
    "diff.patch hunks.txt todos.md preflight.md brief.md inline-bundle.md".split(" ").map((f) => join(dir, f));
  writeFileSync(diffFile, diff);
  const chunks = splitDiffChunks(diff, dir);
  const hScript = findScript(root, ".pi/skills/review/scripts/hunks");
  if (hScript) writeFileSync(hunksFile, run("node", [hScript], { ...opts, input: diff }));
  const files = parseNumstat(since || base ? g(["diff", "--no-renames", "--numstat", diffRange]) : "");
  const totalLines = files.reduce((s, e) => s + e.lines, 0);
  const tFile = join(root, "tmp", `ticket-${ticket}.md`);
  let ticketBody: string;
  if (existsSync(tFile)) {
    ticketBody = readFileSync(tFile, "utf8");
  } else {
    const ghCtx = await createGithubPort().resolve(root);
    const viewed = await runGithubTicket(ghCtx, { action: "view", number: Number(ticket) });
    const comments = ((viewed.comments as string[]) ?? []).map((c) => `--- Comment ---\n${c}`).join("\n");
    ticketBody = `# ${String(viewed.title ?? "")}\n\n${String(viewed.body ?? "")}${comments ? `\n\n${comments}` : ""}`;
  }
  const [headSha, branch] = [g(["rev-parse", "--short", "HEAD"]), g(["branch", "--show-current"])];
  const baseFails = loadBaseFailures(root, base, env).map((f) => `- ${f}`);
  const noTodos =
    "# Session Todos\n\nNo exported todos file was provided; verify diff against `## Ticket` Done when checks below.\n";
  writeFileSync(outTodos, todosFile && existsSync(todosFile) ? readFileSync(todosFile, "utf8") : noTodos);
  const [codingBar, testLayout] = [detectCodingBar(root, cfg), discoverTestLayout(root, cfg)];
  const changed = files.map((e) => e.file);
  const rg = runRgZeroChecks(root, rgZero, cfg.sourceRoots);
  const scope = cfg.sourceRoots.join(", ") || ".";
  const chk = (tpl: any, f: S[]) => runChecks(tpl, { files: f, changedFiles: changed }, root, env);
  const tcFiles = changed.filter((f) => matchesExtensions(f, cfg.typecheckExtensions));
  const tc = chk(cfg.checks.typecheck, tcFiles);
  const lFiles = changed.filter((f) => matchesExtensions(f, cfg.lintExtensions) && existsSync(join(root, f)));
  const lint =
    lFiles.length && cfg.checks.lint ? chk(cfg.checks.lint, lFiles) : { ranAny: false, ok: true, results: [] };
  const failClip = (out: S) => {
    if (out.length <= 1500) return out;
    const errs = out.split("\n").filter((l) => /\berror\b|✖|FAIL/i.test(l));
    return (errs.length ? errs.join("\n") : out.slice(-1500)).slice(0, 1500);
  };
  const fmt = (ok: boolean, pass: S, out: S) => (ok ? pass : `FAIL:\n${failClip(out)}`);
  const warns = (out: S) => out.split("\n").filter((l) => /\bwarning\b/.test(l)).length;
  const lintLine = (r: any) =>
    `- ${r.command} (${lFiles.length} changed files) -> ${fmt(r.ok, `PASS (${warns(r.output)} warning(s))`, r.output)}`;
  const ds = computeDiffDocStats(diff);
  const docStripNote = ds.docStrippedFiles.length
    ? [
        `- WARNING: docstring blocks stripped on surviving file(s): ${ds.docStrippedFiles.map((x) => `${x.file} (${x.net})`).join(", ")}`,
      ]
    : [];
  const vs = runVerifyScript(root, verifyScript, env);
  const pfPlanPath = join(root, "tmp", "preflight-plan.md");
  const hasPfPlan = existsSync(pfPlanPath);
  const pfPlanText = hasPfPlan ? readFileSync(pfPlanPath, "utf8").slice(0, 8_000).trim() : "";
  const pfPlanLine = hasPfPlan
    ? [`- Pre-flight plan (${pfPlanPath}) -> present`]
    : ["- WARNING: tmp/preflight-plan.md missing (builder did not record a fresh-spec Build Pre-flight plan)"];
  const vsLine = vs.ran ? [`- Review verify script (${vs.path}) -> ${fmt(vs.ok, "PASS", vs.output)}`] : [];
  const pfLines = [
    `- Diff stats: +${ds.added} / -${ds.removed} (net ${ds.net >= 0 ? "+" : ""}${ds.net} LOC); docstrings +${ds.docsAdded} / -${ds.docsRemoved} (net ${ds.docsNet >= 0 ? "+" : ""}${ds.docsNet})`,
    ...docStripNote,
    ...pfPlanLine,
    ...vsLine,
    ...rg.passed.map((p) => `- rg -n '${p}' ${scope} -> 0 matches (PASS)`),
    ...rg.failed.map((f) => `- rg -n '${f.pattern}' ${scope} -> MATCHES FOUND:\n${f.output}`),
    ...tc.results.map((r) => `- ${r.command} -> ${fmt(r.ok, "PASS (0 errors)", r.output)}`),
    ...lint.results.map(lintLine),
  ];
  const pfOk = rg.ok && tc.ok && lint.ok && vs.ok;
  const pfBody = (pfLines.length ? pfLines : ["- (no local checks ran)"]).join("\n");
  const pfPlanBlock = hasPfPlan ? `\n\n## Pre-flight Plan (${pfPlanPath})\n${pfPlanText}` : "";
  const vsBlock = vs.ran
    ? `\n\n## Review Verify Script (${vs.ok ? "PASS" : "FAIL"}: ${vs.path})\n\`\`\`js\n${vs.source}\n\`\`\`\n\`\`\`\n${vs.output || "(no output)"}\n\`\`\``
    : "";
  const bfHead = "Known Base Failures (verified pre-existing on base — do not blame PR)";
  writeFileSync(
    preflightFile,
    `# Deterministic Preflight Results\n\n${pfBody}${pfPlanBlock}${vsBlock}${sec(bfHead, baseFails)}\n`,
  );
  // Incremental --since lint covers only new commits, so it can record a failure but never clear an earlier lint failure.
  const lintPatch = since ? (lint.ok ? {} : { linted: false }) : lint.ranAny ? { linted: lint.ok } : {};
  const tcPatch = tc.ranAny ? { typechecked: tc.ok } : {};
  const vsPatch = vs.ran ? { verifyScriptOk: vs.ok } : {};
  updateReceipt(root, { ok: pfOk, ...tcPatch, ...lintPatch, ...vsPatch, ...rgPatch(rgZero.length > 0, rg) }, true);
  const h = existsSync(hunksFile) ? [hunksFile] : [];
  const bundle = [briefFile, preflightFile, outTodos, ...h, ...chunks.map((c) => c.path)];
  const nodeLine = nodeBin && nodeBin !== runtimeBin ? `\n- Node bin: ${nodeBin}` : "";
  const testLine = cfg.checks.testTargeted ? `\n- Targeted test runner: ${cfg.checks.testTargeted}` : "";
  const barLines = codingBar.length ? codingBar.map((f) => `- ${join(root, f)}`) : ["- (none present in repo root)"];
  const skills = cfg.skills.coding.map((s) => `- ${join(root, s)}`);
  const chunkLines = chunks.map((c) => `- ${c.path} (${c.bytes} B): ${c.files.join(", ")}`);
  const sinceNote = since ? ` | Incremental diff since ${since}` : "";
  const brief =
    `# Review ${prNum ? `PR #${prNum}` : `branch ${branch}`}, ticket #${ticket}\nWorktree: ${root}\nBranch: ${branch} -> origin/${base} | HEAD: ${headSha}${sinceNote} | Changed: ${files.length} files, ${totalLines} lines\n\n` +
    `## One-Turn Bundle Load (paste into 1 codemode call)\n\`\`\`js\nreturn await Promise.allSettled(${JSON.stringify(bundle)}.map((path) => tools.read({ path })));\n\`\`\`\n\n` +
    `## Coding Bar & Specs (read only these existing paths)\n${barLines.join("\n")}` +
    sec("Repo Language / Coding Skills", skills) +
    `\n\n## Environment & Test Paths\n- Ecosystem: ${cfg.ecosystem} (${cfg.source})\n- Runtime bin: ${runtimeBin ?? "system PATH"}${nodeLine}\n- Test projects: ${testLayout.projects.join(", ") || "(default)"}\n- Test roots: ${testLayout.dirs.slice(0, 12).join(", ") || "(none)"}${testLine}\n- Preflight file: ${preflightFile}\n- Todos file: ${outTodos}\n- Inline bundle: ${inlineBundleFile}` +
    `\n\n## Changed files\n${files.map((f) => `- ${f.file}: ${f.lines} lines`).join("\n")}` +
    sec("Diff Chunks (< 7 KB each, read all via Promise.allSettled)", chunkLines) +
    sec("Deterministic Preflight", pfLines) +
    sec("Known Base Failures (pre-existing on base — do not blame PR)", baseFails) +
    `\n\n## Ticket\n${ticketBody}`;
  writeFileSync(briefFile, brief);
  const todosText = readFileSync(outTodos, "utf8");
  const diffSection =
    bLen(diff) <= 12_000
      ? `\n\n## Inline Diff (${bLen(diff)} B)\n\`\`\`diff\n${diff}\n\`\`\``
      : `\n\n## Diff Chunks (${bLen(diff)} B total - load via 1 codemode Promise.allSettled)\n${chunkLines.join("\n")}`;
  writeFileSync(inlineBundleFile, `${brief}${pfPlanBlock}${vsBlock}\n\n${todosText}${diffSection}\n`);
  const res = {
    tmpDir: dir,
    pr: Number(pr),
    ticket: Number(ticket),
    headSha,
    ...(since && { since }),
    ...(hasPfPlan && { preflightPlanFile: pfPlanPath }),
    ...(vs.ran && { reviewVerifyOk: vs.ok, reviewVerifyScript: vs.path }),
    totalLines,
    files,
    chunks,
    codingBar,
    testLayout,
  };
  const tail = { preflightOk: pfOk, preflightFile, todosFile: outTodos, diffFile, briefFile, inlineBundleFile };
  return Object.assign(res, tail, runtimeBin && { runtimeBin }, nodeBin && { nodeBin });
}
if (isMain(import.meta.url)) {
  const { values: v } = cli("pr ticket base feature cwd todos-file todos since verify-script", "", "rg-zero");
  const base = v.base ?? v.feature;
  if (!v.ticket || !base) throw new Error("usage: review-prep.ts --pr <n> --ticket <n> --base <branch>");
  const pr = v.pr && Number(v.pr) > 0 ? v.pr : "";
  const o = {
    pr,
    ticket: v.ticket,
    base,
    cwd: v.cwd || process.cwd(),
    todosFile: v["todos-file"] ?? v.todos,
    since: v.since || "",
    verifyScript: v["verify-script"],
  };
  print(await prepareReview({ ...o, rgZero: v["rg-zero"] || [] }));
}
