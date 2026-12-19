/**
 * Loads `<repo>/.pi/setup.json` (plus optional `.pi/setup.local.json`) or falls back to marker-based repo detection
 * so `@outputty/pi` scripts, extensions, hooks, and subagents remain repo-, language-, and model-agnostic.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const DEFAULT_CODING_BAR = ["code.md", "principles.md", "AGENTS.md", "prd.md", "trd.md", "glossary.md"];
const JS_TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];
const SHELL_META = /[|&;<>()`$]/;
const RESERVED_AGENT_KEYS = new Set(["rules", "oracleMaxRulings"]);

export interface AgentRoleConfig {
  model?: string;
  thinking?: string;
  rules?: string[];
}

export interface RepoSetup {
  source: "detected" | "config";
  ecosystem: string;
  worktree: { link: string[] };
  env: { pathPrepend: string[]; node: boolean };
  sourceRoots: string[];
  docsRoots: string[];
  codingBar: string[];
  test: { roots: string[]; projects: string[]; extraArgs: string[] };
  lintExtensions: string[];
  typecheckExtensions: string[];
  checks: Record<string, any>;
  lsp: unknown;
  models: Record<string, any>;
  agents: { rules: string[]; oracleMaxRulings?: number; [role: string]: any };
  limits: { compactAtTokens?: number; compactPromptMaxBytes?: number; toolOutputMaxBytes?: number };
  skills: { coding: string[]; review: string };
}

/** Reads and parses a JSON object file when present, returning `null` if missing or invalid. */
export function readJsonOptional(path: string): Record<string, any> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function asStringArray(value: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(value))
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return fallback;
}

function discoverTsconfigs(root: string): string[] {
  return ["tsconfig.json", "tsconfig.test.json"].filter((name) => existsSync(join(root, name)));
}

/** Extracts Vitest project names from `vitest.config.*` when present. */
export function discoverVitestProjects(root: string): string[] {
  const projects: string[] = [];
  for (const cfg of ["vitest.config.ts", "vitest.config.mts", "vitest.config.js"]) {
    const full = join(root, cfg);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, "utf8");
    for (const match of text.matchAll(/\bname:\s*["']([^"']+)["']/g)) {
      if (!projects.includes(match[1])) projects.push(match[1]);
    }
  }
  return projects;
}

/** Discovers non-review coding/workflow skills inside `<repoRoot>/.pi/skills/`. */
export function discoverRepoCodingSkills(root: string): string[] {
  const skillsDir = join(root, ".pi", "skills");
  if (!existsSync(skillsDir)) return [];
  try {
    return readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !/^review(?:$|-)/.test(entry.name))
      .map((entry) => `.pi/skills/${entry.name}/SKILL.md`)
      .filter((rel) => existsSync(join(root, rel)))
      .sort();
  } catch {
    return [];
  }
}

/** Discovers common test root directories (`__tests__/`, `tests/`, `test/`). */
export function discoverDefaultTestDirs(root: string): string[] {
  const dirs: string[] = [];
  for (const candidate of ["__tests__", "tests", "test"]) {
    const full = join(root, candidate);
    if (!existsSync(full)) continue;
    try {
      for (const entry of readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        dirs.push(entry.isDirectory() ? `${candidate}/${entry.name}/` : `${candidate}/${entry.name}`);
      }
    } catch {
      // Ignore unreadable directory.
    }
  }
  return dirs;
}

function baseDefaults(root: string, fields: Partial<RepoSetup>): RepoSetup {
  return {
    source: "detected",
    ecosystem: "generic",
    worktree: { link: [] },
    env: { pathPrepend: [], node: false },
    sourceRoots: existsSync(join(root, "src")) ? ["src/"] : ["."],
    docsRoots: ["README.md", "docs/"],
    codingBar: DEFAULT_CODING_BAR,
    test: { roots: discoverDefaultTestDirs(root), projects: [], extraArgs: [] },
    lintExtensions: [],
    typecheckExtensions: [],
    checks: {},
    lsp: undefined,
    models: {},
    agents: { rules: [] },
    limits: {},
    skills: {
      coding: discoverRepoCodingSkills(root),
      review: ".pi/skills/review/SKILL.md",
    },
    ...fields,
  };
}

function detectEcosystem(root: string): RepoSetup {
  const hasAny = (names: string[]) => names.some((name) => existsSync(join(root, name)));
  const hasNode = hasAny(["package.json", ".nvmrc", "tsconfig.json", "tsconfig.test.json", "node_modules"]);
  const hasPython = hasAny(["pyproject.toml", "pytest.ini", "setup.py", "requirements.txt"]);

  if (hasNode) {
    const binDir = join(root, "node_modules", ".bin");
    const hasBin = (tool: string) => existsSync(join(binDir, tool));
    const tsconfigs = discoverTsconfigs(root);
    const pkgTest = String(readJsonOptional(join(root, "package.json"))?.scripts?.test ?? "");
    const checks: Record<string, any> = {};
    if (hasBin("prettier")) checks.format = "prettier --write --ignore-unknown {files}";
    if (hasBin("oxlint")) {
      checks.lint = "oxlint --report-unused-disable-directives-severity=error {files}";
      checks.lintOne = "oxlint --report-unused-disable-directives-severity=error {file}";
    } else if (hasBin("eslint")) {
      checks.lint = "eslint {files}";
      checks.lintOne = "eslint {file}";
    }
    if (hasBin("tsrs"))
      checks.typecheck = (tsconfigs.length ? tsconfigs : ["tsconfig.json"]).map((c) => `tsrs --noEmit -p ${c}`);
    else if (hasBin("tsc"))
      checks.typecheck = (tsconfigs.length ? tsconfigs : ["tsconfig.json"]).map((c) => `tsc --noEmit -p ${c}`);
    if (hasBin("vitest")) {
      checks.testTargeted = "vitest run --reporter=dot {tests}";
      checks.testRelated = "vitest related {changedFiles} --run --reporter=dot";
    } else if (hasBin("jest")) {
      checks.testTargeted = "jest {tests}";
    } else if (pkgTest.includes("node --test")) {
      checks.testTargeted = "node --test {tests}";
    }
    if (existsSync(join(root, "pnpm-lock.yaml"))) {
      checks.bootstrapHint =
        "corepack pnpm install --prefer-offline (drop --frozen-lockfile if ERR_PNPM_OUTDATED_LOCKFILE)";
    } else if (existsSync(join(root, "package-lock.json"))) {
      checks.bootstrapHint = "npm ci --prefer-offline";
    } else if (existsSync(join(root, "yarn.lock"))) {
      checks.bootstrapHint = "yarn install --frozen-lockfile";
    }
    return baseDefaults(root, {
      ecosystem: tsconfigs.length > 0 ? "typescript" : "javascript",
      worktree: { link: ["node_modules"] },
      env: { pathPrepend: ["node_modules/.bin"], node: true },
      test: { roots: discoverDefaultTestDirs(root), projects: discoverVitestProjects(root), extraArgs: [] },
      lintExtensions: JS_TS_EXTENSIONS,
      typecheckExtensions: TS_EXTENSIONS,
      checks,
    });
  }

  if (hasPython) {
    const hasBin = (tool: string) => [".venv/bin", "venv/bin"].some((dir) => existsSync(join(root, dir, tool)));
    const checks: Record<string, any> = {};
    if (hasBin("ruff")) {
      checks.format = "ruff format {files}";
      checks.lint = "ruff check {files}";
      checks.lintOne = "ruff check {file}";
    }
    if (hasBin("pyright")) checks.typecheck = ["pyright"];
    else if (hasBin("mypy")) checks.typecheck = ["mypy ."];
    if (hasBin("pytest")) {
      checks.testTargeted = "pytest -q {tests}";
      checks.testRelated = "pytest -q";
    }
    return baseDefaults(root, {
      ecosystem: "python",
      worktree: { link: [".venv", "venv"].filter((dir) => existsSync(join(root, dir))) },
      env: { pathPrepend: [".venv/bin", "venv/bin"], node: false },
      lintExtensions: [".py", ".pyi"],
      typecheckExtensions: [".py", ".pyi"],
      checks,
      lsp: false,
    });
  }

  if (existsSync(join(root, "go.mod"))) {
    return baseDefaults(root, {
      ecosystem: "go",
      worktree: { link: [] },
      env: { pathPrepend: [], node: false },
      sourceRoots: ["."],
      lintExtensions: [".go"],
      typecheckExtensions: [".go"],
      checks: {
        format: "gofmt -w {files}",
        lint: "go vet ./...",
        testTargeted: "go test {tests}",
        testRelated: "go test ./...",
      },
      lsp: false,
    });
  }

  if (existsSync(join(root, "Cargo.toml"))) {
    return baseDefaults(root, {
      ecosystem: "rust",
      worktree: { link: ["target"] },
      env: { pathPrepend: [], node: false },
      lintExtensions: [".rs"],
      typecheckExtensions: [".rs"],
      checks: {
        format: "rustfmt {files}",
        lint: "cargo clippy --all-targets",
        typecheck: ["cargo check --all-targets"],
        testTargeted: "cargo test {tests}",
        testRelated: "cargo test",
      },
      lsp: false,
    });
  }

  return baseDefaults(root, {
    ecosystem: "generic",
    worktree: { link: [] },
    env: { pathPrepend: [], node: false },
  });
}

function normalizeChecks(checksObj: unknown): Record<string, any> {
  if (!checksObj || typeof checksObj !== "object") return {};
  const normalized: Record<string, any> = { ...(checksObj as Record<string, any>) };
  if (normalized.typecheck !== undefined) {
    normalized.typecheck = asStringArray(normalized.typecheck);
  }
  return normalized;
}

function mergeAgents(baseAgents: Record<string, any> = {}, localAgents: Record<string, any> = {}) {
  const merged: RepoSetup["agents"] = {
    rules: asStringArray(localAgents.rules !== undefined ? localAgents.rules : baseAgents.rules),
  };
  const maxRulings = asNonNegativeInt(localAgents.oracleMaxRulings ?? baseAgents.oracleMaxRulings);
  if (maxRulings !== undefined) merged.oracleMaxRulings = maxRulings;
  const roleKeys = new Set([
    ...Object.keys(baseAgents).filter((k) => !RESERVED_AGENT_KEYS.has(k)),
    ...Object.keys(localAgents).filter((k) => !RESERVED_AGENT_KEYS.has(k)),
  ]);
  for (const role of roleKeys) {
    const b = baseAgents[role] && typeof baseAgents[role] === "object" ? baseAgents[role] : {};
    const l = localAgents[role] && typeof localAgents[role] === "object" ? localAgents[role] : {};
    const rules = l.rules !== undefined ? asStringArray(l.rules) : b.rules !== undefined ? asStringArray(b.rules) : [];
    merged[role] = {
      ...(asString(l.model ?? b.model) ? { model: asString(l.model ?? b.model) } : {}),
      ...(asString(l.thinking ?? b.thinking) ? { thinking: asString(l.thinking ?? b.thinking) } : {}),
      ...(rules.length > 0 ? { rules } : {}),
    };
  }
  return merged;
}

function mergeModels(baseModels: Record<string, any> = {}, localModels: Record<string, any> = {}) {
  const merged: Record<string, any> = {};
  const keys = new Set([...Object.keys(baseModels), ...Object.keys(localModels)]);
  for (const key of keys) {
    if (key === "thinking") continue;
    const val = asString(localModels[key] ?? baseModels[key]);
    if (val) merged[key] = val;
  }
  const bThinking = baseModels.thinking && typeof baseModels.thinking === "object" ? baseModels.thinking : {};
  const lThinking = localModels.thinking && typeof localModels.thinking === "object" ? localModels.thinking : {};
  const thinking: Record<string, string> = {};
  for (const role of new Set([...Object.keys(bThinking), ...Object.keys(lThinking)])) {
    const val = asString(lThinking[role] ?? bThinking[role]);
    if (val) thinking[role] = val;
  }
  if (Object.keys(thinking).length > 0) merged.thinking = thinking;
  return merged;
}

/**
 * Loads `<repoRoot>/.pi/setup.json` (plus optional `.pi/setup.local.json`), or auto-detects repo defaults.
 * When `.pi/setup.json` defines `checks`, detected checks are not merged underneath them so explicit repo contracts
 * remain authoritative.
 */
export function loadRepoSetup(repoRoot = process.cwd()): RepoSetup {
  const root = resolve(repoRoot);
  const detected = detectEcosystem(root);
  const base = readJsonOptional(join(root, ".pi", "setup.json"));
  const local = readJsonOptional(join(root, ".pi", "setup.local.json"));
  if (!base && !local) return detected;

  const raw: Record<string, any> = {
    ...(base ?? {}),
    ...(local ?? {}),
    worktree: { ...(base?.worktree ?? {}), ...(local?.worktree ?? {}) },
    env: { ...(base?.env ?? {}), ...(local?.env ?? {}) },
    test: { ...(base?.test ?? {}), ...(local?.test ?? {}) },
    limits: { ...(base?.limits ?? {}), ...(local?.limits ?? {}) },
    skills: { ...(base?.skills ?? {}), ...(local?.skills ?? {}) },
  };

  const hasExplicitChecks = base?.checks !== undefined || local?.checks !== undefined;
  const checks = hasExplicitChecks
    ? normalizeChecks({ ...(base?.checks ?? {}), ...(local?.checks ?? {}) })
    : detected.checks;

  const limits: RepoSetup["limits"] = {};
  for (const key of ["compactAtTokens", "compactPromptMaxBytes", "toolOutputMaxBytes"] as const) {
    const val = asPositiveNumber(raw.limits[key]);
    if (val !== undefined) limits[key] = val;
  }

  return {
    source: "config",
    ecosystem: asString(raw.ecosystem) ?? detected.ecosystem,
    worktree: {
      link: raw.worktree.link !== undefined ? asStringArray(raw.worktree.link) : detected.worktree.link,
    },
    env: {
      pathPrepend: raw.env.pathPrepend !== undefined ? asStringArray(raw.env.pathPrepend) : detected.env.pathPrepend,
      node: raw.env.node !== undefined ? Boolean(raw.env.node) : detected.env.node,
    },
    sourceRoots: raw.sourceRoots !== undefined ? asStringArray(raw.sourceRoots, ["."]) : detected.sourceRoots,
    docsRoots: raw.docsRoots !== undefined ? asStringArray(raw.docsRoots) : detected.docsRoots,
    codingBar: raw.codingBar !== undefined ? asStringArray(raw.codingBar) : detected.codingBar,
    test: {
      roots: raw.test.roots !== undefined ? asStringArray(raw.test.roots) : detected.test.roots,
      projects: raw.test.projects !== undefined ? asStringArray(raw.test.projects) : detected.test.projects,
      extraArgs: raw.test.extraArgs !== undefined ? asStringArray(raw.test.extraArgs) : detected.test.extraArgs,
    },
    lintExtensions: raw.lintExtensions !== undefined ? asStringArray(raw.lintExtensions) : detected.lintExtensions,
    typecheckExtensions:
      raw.typecheckExtensions !== undefined ? asStringArray(raw.typecheckExtensions) : detected.typecheckExtensions,
    checks,
    lsp: raw.lsp !== undefined ? raw.lsp : detected.lsp,
    models: mergeModels(base?.models, local?.models),
    agents: mergeAgents(base?.agents, local?.agents),
    limits,
    skills: {
      coding: raw.skills.coding !== undefined ? asStringArray(raw.skills.coding) : detected.skills.coding,
      review: asString(raw.skills.review) ?? detected.skills.review,
    },
  };
}

/** Resolves configured `model`, `thinking`, and merged `rules` for `role`. */
export function resolveAgentConfig(
  setup: RepoSetup | undefined,
  role: string,
): { model?: string; thinking?: string; rules: string[] } {
  const models = setup?.models ?? {};
  const agents = setup?.agents ?? { rules: [] };
  const aliases =
    role === "reviewer-neon"
      ? ["reviewer-neon", "reviewerHeavy"]
      : role === "builderFast"
        ? ["builderFast", "builder-fast"]
        : [role];
  let roleEntry: AgentRoleConfig = {};
  for (const key of aliases) {
    if (agents[key] && typeof agents[key] === "object") {
      roleEntry = agents[key] as AgentRoleConfig;
      break;
    }
  }
  const model = roleEntry.model ?? aliases.map((k) => models[k]).find(Boolean);
  const thinking = roleEntry.thinking ?? aliases.map((k) => models.thinking?.[k]).find(Boolean);
  const rules = [...(agents.rules ?? []), ...(roleEntry.rules ?? [])];
  return {
    ...(model ? { model } : {}),
    ...(thinking ? { thinking } : {}),
    rules,
  };
}

/** Builds a starter `.pi/setup.json` template tailored to `repoRoot` for `/skill:init`. */
export function detectRepoSetupTemplate(repoRoot = process.cwd()): Record<string, any> {
  const detected = detectEcosystem(resolve(repoRoot));
  const template: Record<string, any> = {
    ecosystem: detected.ecosystem,
    worktree: detected.worktree,
    env: detected.env,
    sourceRoots: detected.sourceRoots,
    test: detected.test,
    checks: detected.checks,
    models: {},
    agents: { rules: [], oracleMaxRulings: 1 },
  };
  if (detected.lintExtensions.length > 0) template.lintExtensions = detected.lintExtensions;
  if (detected.typecheckExtensions.length > 0) template.typecheckExtensions = detected.typecheckExtensions;
  if (detected.skills.coding.length > 0) template.skills = detected.skills;
  if (detected.ecosystem === "typescript" || detected.ecosystem === "javascript") {
    template.lsp = { command: ["tsc", "--lsp", "--stdio"], extensions: JS_TS_EXTENSIONS };
  }
  return template;
}

/** Returns whether `filePath` matches any extension in `extensions` (or `true` when `extensions` is empty). */
export function matchesExtensions(filePath: string, extensions?: readonly string[]): boolean {
  if (!extensions || extensions.length === 0) return true;
  const lower = String(filePath).toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext.toLowerCase()));
}

function splitTokens(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote = "";
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = "";
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

function shellQuote(arg: unknown): string {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

function spawnResult(cmd: string, args: string[], commandLabel: string, options: Record<string, any>) {
  const res = spawnSync(cmd, args, options);
  if (res.error && (res.error as NodeJS.ErrnoException).code === "ENOENT") {
    return { ran: false, ok: true, output: "", command: commandLabel };
  }
  return {
    ran: true,
    ok: res.status === 0,
    output: (String(res.stdout ?? "") + String(res.stderr ?? "")).trim(),
    command: commandLabel,
  };
}

/** Executes a configured check command template (`{files}`, `{file}`, `{tests}`, `{changedFiles}`, `{base}`) cleanly. */
export function runCommandTemplate(
  template: string | string[] | undefined,
  vars: Record<string, unknown> = {},
  cwd = process.cwd(),
  env: Record<string, string | undefined> = process.env,
  extra: { timeout?: number } = {},
) {
  if (!template) return { ran: false, ok: true, output: "", command: "" };
  const spawnOpts = {
    cwd,
    env,
    encoding: "utf8",
    ...(extra.timeout ? { timeout: extra.timeout } : {}),
  };

  if (typeof template === "string" && SHELL_META.test(template)) {
    const rendered = template
      .replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, key: string) => {
        const raw = vars[key];
        if (Array.isArray(raw)) return raw.map(shellQuote).join(" ");
        return raw !== undefined && raw !== null ? String(raw) : "";
      })
      .trim();
    return rendered
      ? spawnResult("sh", ["-c", rendered], rendered, spawnOpts)
      : { ran: false, ok: true, output: "", command: "" };
  }

  const rawTokens = Array.isArray(template) ? template.map(String) : splitTokens(String(template));
  const argv: string[] = [];
  for (const token of rawTokens) {
    const wholeVar = /^\{([a-zA-Z0-9_]+)\}$/.exec(token);
    if (wholeVar) {
      const value = vars[wholeVar[1]];
      if (Array.isArray(value)) argv.push(...value.map(String));
      else if (value !== undefined && value !== null && String(value).length > 0) argv.push(String(value));
      continue;
    }
    argv.push(
      token.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, key: string) => {
        const value = vars[key];
        return Array.isArray(value) ? value.join(" ") : String(value ?? "");
      }),
    );
  }
  if (argv.length === 0) return { ran: false, ok: true, output: "", command: "" };
  return spawnResult(argv[0], argv.slice(1), argv.join(" "), spawnOpts);
}
