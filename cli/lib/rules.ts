/** Discovers, matches, and validates `.pi/rules` and `AGENTS.md` files. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import picomatch from "picomatch";
import { globSync } from "tinyglobby";

export const MAX_RULE_BYTES = 3072;

export type RuleFrontmatter = {
  paths?: string[];
  body: string;
};

export type RuleValidationIssue = {
  file: string;
  bytes: number;
  errors: string[];
};

const stripQuotes = (s: string) => s.trim().replace(/^["']|["']$/g, "");

/** Parses optional YAML `paths` frontmatter from a rule markdown file. */
export function parseRuleFrontmatter(content: string): RuleFrontmatter {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!m) return { body: content };
  const [, rawYaml, body] = m;
  const lines = rawYaml.split(/\r?\n/);
  const paths: string[] = [];
  let inPaths = false;
  for (const line of lines) {
    const keyMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (keyMatch && !line.startsWith(" ") && !line.startsWith("\t")) {
      inPaths = keyMatch[1] === "paths";
      if (inPaths && keyMatch[2].trim()) paths.push(stripQuotes(keyMatch[2]));
      continue;
    }
    if (!inPaths) continue;
    const item = /^\s*-\s+(.+)$/.exec(line);
    if (item) paths.push(stripQuotes(item[1]));
    else if (line.trim() && !line.trim().startsWith("#")) inPaths = false;
  }
  return paths.length ? { paths, body } : { body };
}

/** Lists repo-relative rule markdown files under `.pi/rules` and `.agents/rules`. */
export function discoverRuleFiles(root: string): string[] {
  const absRoot = resolve(root);
  const dirs = [".pi/rules", ".agents/rules"].filter((d) => existsSync(join(absRoot, d)));
  if (!dirs.length) return [];
  return globSync(
    dirs.map((d) => `${d}/**/*.md`),
    { cwd: absRoot, dot: true, onlyFiles: true },
  )
    .map((f) => f.replace(/\\/g, "/"))
    .sort();
}

/** Returns rule files that are unconditional or match any path in `changedFiles`. */
export function matchingRuleFiles(root: string, changedFiles: readonly string[]): string[] {
  const absRoot = resolve(root);
  const normChanged = changedFiles.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, ""));
  return discoverRuleFiles(absRoot).filter((rel) => {
    const full = join(absRoot, rel);
    if (!existsSync(full)) return false;
    const { paths } = parseRuleFrontmatter(readFileSync(full, "utf8"));
    if (!paths?.length) return true;
    const isMatch = picomatch(paths, { dot: true });
    return normChanged.some((f) => isMatch(f));
  });
}

const isRuleTarget = (rel: string) =>
  rel === "AGENTS.md" || /^\.(pi|agents)\/rules\/.*\.md$/.test(rel.replace(/\\/g, "/"));

/** Validates byte budgets (<= 3 KB) and `paths` globs for rule files. */
export function validateRuleFiles(root: string, files?: readonly string[]): RuleValidationIssue[] {
  const absRoot = resolve(root);
  const targets = files?.length
    ? files.map((f) => f.replace(/\\/g, "/")).filter(isRuleTarget)
    : [...(existsSync(join(absRoot, "AGENTS.md")) ? ["AGENTS.md"] : []), ...discoverRuleFiles(absRoot)];
  const issues: RuleValidationIssue[] = [];
  for (const rel of targets) {
    const full = join(absRoot, rel);
    if (!existsSync(full)) continue;
    const bytes = statSync(full).size;
    const errors: string[] = [];
    if (bytes > MAX_RULE_BYTES)
      errors.push(`Exceeds ${MAX_RULE_BYTES} B cap (${bytes} B); delete or simplify rules first.`);
    if (rel !== "AGENTS.md") {
      const { paths } = parseRuleFrontmatter(readFileSync(full, "utf8"));
      for (const glob of paths ?? []) {
        if (!glob) errors.push("Empty paths glob.");
        else if (glob.startsWith("/") || glob.startsWith("./") || glob.includes("\\"))
          errors.push(`Glob "${glob}" must be repo-relative with "/" separators.`);
        else if (globSync(glob, { cwd: absRoot, dot: true, onlyFiles: true }).length === 0)
          errors.push(`Glob "${glob}" matches 0 files in repo.`);
      }
    }
    if (errors.length) issues.push({ file: rel, bytes, errors });
  }
  return issues;
}
