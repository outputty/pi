#!/usr/bin/env node
/** Inspects a repository and proposes `.pi/setup.json`, `.gitignore` hygiene, and skills for `/skill:init`. */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import * as env from "../lib/env.ts";
import { DEFAULT_TS_EXTENSIONS, discoverRepoCodingSkills, loadRepoSetup, readJsonOptional } from "../lib/setup.ts";
import { collectConfiguredModels } from "./check.ts";

const withLint = (cmd: string) => ({ lint: `${cmd} {files}`, lintOne: `${cmd} {file}` });
const CFG: any = JSON.parse(
  '{"gi":["plans/",".worktrees/","tmp/",".pi/setup.local.json"],"locks":[["pnpm-lock.yaml","corepack pnpm install --prefer-offline (drop --frozen-lockfile if ERR_PNPM_OUTDATED_LOCKFILE)"],["package-lock.json","npm ci --prefer-offline"],["yarn.lock","yarn install --frozen-lockfile"]],"base":{"ecosystem":"generic","worktree":{"link":[]},"env":{"pathPrepend":[],"node":false},"checks":{},"limits":{"compactAtTokens":350000},"models":{},"agents":{"rules":[],"oracleMaxRulings":1}},"statics":{"go.mod":{"ecosystem":"go","sourceRoots":["."],"lintExtensions":[".go"],"typecheckExtensions":[".go"],"checks":{"format":"gofmt -w {files}","lint":"go vet ./...","testTargeted":"go test {tests}","testRelated":"go test ./..."},"lsp":false},"Cargo.toml":{"ecosystem":"rust","worktree":{"link":["target"]},"lintExtensions":[".rs"],"typecheckExtensions":[".rs"],"checks":{"format":"rustfmt {files}","lint":"cargo clippy --all-targets","typecheck":["cargo check --all-targets"],"testTargeted":"cargo test {tests}","testRelated":"cargo test"},"lsp":false}}}',
);

/**
 * Detects a suggested `.pi/setup.json` template from repository markers.
 *
 * @example
 * const template = detectRepoSetupTemplate(process.cwd());
 */
export function detectRepoSetupTemplate(repoRoot = process.cwd()): Record<string, any> {
  const root = resolve(repoRoot);
  const has = (...names: string[]) => names.some((n) => existsSync(join(root, n)));
  const [codingSkills, testRoots] = [discoverRepoCodingSkills(root), env.discoverDefaultTestDirs(root)];
  const base: Record<string, any> = structuredClone(CFG.base);
  base.sourceRoots = has("src") ? ["src/"] : ["."];
  base.test = { roots: testRoots, projects: [] as string[], extraArgs: [] as string[] };
  if (codingSkills.length) base.skills = { coding: codingSkills, review: ".pi/skills/review/SKILL.md" };
  if (has("package.json", ".nvmrc", "tsconfig.json", "tsconfig.test.json", "node_modules")) {
    const hasBin = (t: string) => has(`node_modules/.bin/${t}`);
    const tsconfigs = ["tsconfig.json", "tsconfig.test.json"].filter((n) => has(n));
    const pkgTest = String(readJsonOptional(join(root, "package.json"))?.scripts?.test ?? "");
    const checks: Record<string, any> = {};
    if (hasBin("prettier")) checks.format = "prettier --write --ignore-unknown {files}";
    if (hasBin("oxlint")) Object.assign(checks, withLint("oxlint --report-unused-disable-directives-severity=error"));
    else if (hasBin("eslint")) Object.assign(checks, withLint("eslint"));
    const tc = hasBin("tsrs") ? "tsrs" : hasBin("tsc") ? "tsc" : "";
    if (tc) checks.typecheck = (tsconfigs.length ? tsconfigs : ["tsconfig.json"]).map((c) => `${tc} --noEmit -p ${c}`);
    if (hasBin("vitest")) {
      checks.testTargeted = "vitest run --reporter=dot {tests}";
      checks.testRelated = "vitest related {changedFiles} --run --reporter=dot";
    } else if (hasBin("jest")) checks.testTargeted = "jest {tests}";
    else if (pkgTest.includes("node --test")) checks.testTargeted = "node --test {tests}";
    const hint = CFG.locks.find(([f]: [string]) => has(f))?.[1];
    if (hint) checks.bootstrapHint = hint;
    const lintExtensions = [...DEFAULT_TS_EXTENSIONS];
    const lsp = { command: ["tsc", "--lsp", "--stdio"], extensions: [...DEFAULT_TS_EXTENSIONS] };
    const test = { roots: testRoots, projects: env.discoverVitestProjects(root), extraArgs: [] };
    const ecosystem = tsconfigs.length ? "typescript" : "javascript";
    const js1 = { ecosystem, worktree: { link: ["node_modules"] }, test };
    const js2 = { env: { pathPrepend: ["node_modules/.bin"], node: true }, checks, lintExtensions, lsp };
    return { ...base, ...js1, ...js2, typecheckExtensions: DEFAULT_TS_EXTENSIONS.slice(0, 4) };
  }
  if (has("pyproject.toml", "pytest.ini", "setup.py", "requirements.txt")) {
    const hasBin = (t: string) => [".venv/bin", "venv/bin"].some((d) => existsSync(join(root, d, t)));
    const checks: Record<string, any> = {
      ...(hasBin("ruff") && { format: "ruff format {files}", ...withLint("ruff check") }),
      ...(hasBin("pyright") ? { typecheck: ["pyright"] } : hasBin("mypy") ? { typecheck: ["mypy ."] } : {}),
      ...(hasBin("pytest") && { testTargeted: "pytest -q {tests}", testRelated: "pytest -q" }),
    };
    const py = { ecosystem: "python", worktree: { link: [".venv", "venv"].filter((d) => has(d)) }, checks, lsp: false };
    const pyEnv = { env: { pathPrepend: [".venv/bin", "venv/bin"], node: false }, lintExtensions: [".py", ".pyi"] };
    return { ...base, ...py, ...pyEnv, typecheckExtensions: [".py", ".pyi"] };
  }
  const marker = Object.keys(CFG.statics).find((m) => has(m));
  return marker ? { ...base, ...structuredClone(CFG.statics[marker]) } : base;
}

/**
 * Inspects `.gitignore` for required and unwanted entries.
 *
 * @example
 * const gi = inspectGitignore(process.cwd());
 */
export function inspectGitignore(root: string) {
  const p = join(root, ".gitignore");
  if (!existsSync(p)) return { exists: false, missingIgnore: [...CFG.gi], unwantedIgnores: [] as string[] };
  const raw = readFileSync(p, "utf8").split(/\r?\n/);
  const lines = raw.map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const norm = new Set(lines.map((l) => l.replace(/^\/|\/$/g, "")));
  const missingIgnore = (CFG.gi as string[]).filter((e) => !norm.has(e.replace(/\/$/, "")));
  const unwantedIgnores = lines.filter((l) => /^\/?\.pi(?:\/|\/setup\.json|\/skills\/?)?$/.test(l));
  return { exists: true, missingIgnore, unwantedIgnores };
}

/**
 * Inspects repository setup, `.gitignore`, skills, and test layout.
 *
 * @example
 * const report = inspectRepoSetup(process.cwd());
 */
export function inspectRepoSetup(rootDir = process.cwd()) {
  const root = resolve(rootDir);
  const has = (...p: string[]) => existsSync(join(root, ...p));
  const [hasConfig, cur, sug] = [has(".pi", "setup.json"), loadRepoSetup(root), detectRepoSetupTemplate(root)];
  const ecosystem = hasConfig && cur.ecosystem !== "unknown" ? cur.ecosystem : sug.ecosystem;
  const codingSkills = hasConfig && cur.skills.coding.length ? cur.skills.coding : (sug.skills?.coding ?? []);
  const lsp = hasConfig ? (cur.lsp ?? false) : (sug.lsp ?? false);
  const [hasSetupLocal, hasPreCommitHook] = [has(".pi", "setup.local.json"), has(".githooks", "pre-commit")];
  const [hasReviewSkill, gitignore] = [has(".pi", "skills", "review", "SKILL.md"), inspectGitignore(root)];
  const [configuredModels, codingBar] = [collectConfiguredModels(cur), env.detectCodingBar(root, cur)];
  const [testLayout, { agents, limits }] = [env.discoverTestLayout(root, cur), cur];
  const r1 = { cwd: root, hasConfig, hasSetupLocal, hasPreCommitHook, ecosystem, configuredModels, agents, limits };
  return { ...r1, lsp, codingBar, codingSkills, hasReviewSkill, gitignore, testLayout, suggestedSetup: sug };
}

export const command = {
  meta: { name: "detect", description: "Inspect repository and propose .pi/setup.json" },
  args: { cwd: { type: "string" as const, description: "Repository directory" } },
  run({ args }: { args: { cwd?: string } }) {
    print(inspectRepoSetup(args.cwd || process.cwd()));
  },
};

if (isMain(import.meta.url)) await runCli(command);
