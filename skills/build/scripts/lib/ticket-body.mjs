/** What a ticket's body says about where its plan was read: the commit it was drafted against and the paths it names. */

/** The branch in the "- Base:" line, or "main" when the ticket has none. */
export function baseOf(body) {
  const match = /^- Base: `([^`]+)`/m.exec(body);
  return match ? match[1] : "main";
}

/** The Base commit in the "Drafted against" line, or "" when the body has none. */
export function draftedAgainst(body) {
  const match = /Drafted against:\s*`([0-9a-f]{7,40})`/i.exec(body);
  return match ? match[1] : "";
}

const KNOWN_FILE_EXTENSION =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yml|yaml|toml|sql|css|scss|html|sh|bash|zsh|py|go|rs|rb|java|kt|swift|c|h|cpp|hpp|txt|env|lock|xml|svg|csv|ini|cfg)$/i;
const BRANCH_PREFIX = /^(feature|prototype|spike|origin|refs)\//;
const SCOPED_PACKAGE = /^@[\w-]+\/[\w.-]+$/;
const BASE_LINE = /^-\s+Base:\s*`[^`]+`/gm;

/** Returns whether `candidate` looks like a repository file path rather than a branch ref, scoped package, or API name. */
function isLikelyRepoPath(candidate) {
  if (candidate.includes("/")) {
    if (!/^[\w.@-]+(\/[\w.@-]+)+$/.test(candidate)) return false;
    if (!KNOWN_FILE_EXTENSION.test(candidate) && (BRANCH_PREFIX.test(candidate) || SCOPED_PACKAGE.test(candidate))) {
      return false;
    }
    return true;
  }
  return /^[\w.-]+\.[a-z0-9]{1,5}$/i.test(candidate) && KNOWN_FILE_EXTENSION.test(candidate);
}

/**
 * Returns the file paths a ticket body names in backticks, without trailing `:line`, in the order first named.
 *
 * Ignores `- Base:` lines, branch refs (`feature/...`, `origin/...`), bare `@scope/pkg` names, and dotted API
 * identifiers such as `layer.query` so `pick.mjs` does not falsely serialize unrelated tickets.
 *
 * @example
 * pathsIn("- Base: `feature/x`\nSee `src/a.ts:12`, `layer.query`, and `README.md`.") // ["src/a.ts", "README.md"]
 */
export function pathsIn(body) {
  const found = [];
  const withoutBase = body.replace(BASE_LINE, "");
  for (const [, token] of withoutBase.matchAll(/`([^`\s]+)`/g)) {
    const path = token.replace(/:\d+(-\d+)?$/, "");
    if (!isLikelyRepoPath(path)) continue;
    if (!found.includes(path)) found.push(path);
  }
  return found;
}

/** What happened to a path since the draft: "gone" when it is absent now, "changed" when its diff is not empty. */
export function classifyPath(existsNow, diffText) {
  if (!existsNow) return "gone";
  if (diffText.trim()) return "changed";
  return "unchanged";
}

/**
 * Why a ticket must be planned again before it is built: its plan was read on another branch than its Base, or a path
 * it names is gone. Returns [] when the plan still holds.
 */
export function staleReasons(onBase, paths) {
  const reasons = [];
  // A plan read on another branch rests on code its build never sees.
  if (!onBase) reasons.push("drafted against a commit that is not on its Base");
  for (const path of paths.filter((item) => item.state === "gone")) reasons.push(path.path + " is gone");
  return reasons;
}
