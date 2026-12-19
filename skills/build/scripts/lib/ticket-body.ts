/** What a ticket's body says about where its plan was read: the commit it was drafted against and the paths it names. */

export function baseOf(body: string): string {
  const match = /^- Base: `([^`]+)`/m.exec(body);
  return match ? match[1] : "main";
}

export function draftedAgainst(body: string): string {
  const match = /Drafted against:\s*`([0-9a-f]{7,40})`/i.exec(body);
  return match ? match[1] : "";
}

const KNOWN_FILE_EXTENSION =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yml|yaml|toml|sql|css|scss|html|sh|bash|zsh|py|go|rs|rb|java|kt|swift|c|h|cpp|hpp|txt|env|lock|xml|svg|csv|ini|cfg)$/i;
const BRANCH_PREFIX = /^(feature|prototype|spike|origin|refs)\//;
const SCOPED_PACKAGE = /^@[\w-]+\/[\w.-]+$/;
const BASE_LINE = /^-\s+Base:\s*`[^`]+`/gm;

function isLikelyRepoPath(candidate: string): boolean {
  if (candidate.includes("/")) {
    if (!/^[\w.@-]+(\/[\w.@-]+)+$/.test(candidate)) return false;
    if (!KNOWN_FILE_EXTENSION.test(candidate) && (BRANCH_PREFIX.test(candidate) || SCOPED_PACKAGE.test(candidate))) {
      return false;
    }
    return true;
  }
  return /^[\w.-]+\.[a-z0-9]{1,5}$/i.test(candidate) && KNOWN_FILE_EXTENSION.test(candidate);
}

/** Returns the file paths a ticket body names in backticks, without trailing `:line`, in the order first named. */
export function pathsIn(body: string): string[] {
  const found: string[] = [];
  const withoutBase = body.replace(BASE_LINE, "");
  for (const [, token] of withoutBase.matchAll(/`([^`\s]+)`/g)) {
    const path = token.replace(/:\d+(-\d+)?$/, "");
    if (!isLikelyRepoPath(path)) continue;
    if (!found.includes(path)) found.push(path);
  }
  return found;
}

/** What happened to a path since the draft: "gone" when it is absent now, "changed" when its diff is not empty. */
export function classifyPath(existsNow: boolean, diffText: string): "gone" | "changed" | "unchanged" {
  if (!existsNow) return "gone";
  if (diffText.trim()) return "changed";
  return "unchanged";
}

/** Why a ticket must be planned again before it is built; returns `[]` when the plan still holds. */
export function staleReasons(onBase: boolean, paths: ReadonlyArray<{ path: string; state: string }>): string[] {
  const reasons: string[] = [];
  if (!onBase) reasons.push("drafted against a commit that is not on its Base");
  for (const path of paths.filter((item) => item.state === "gone")) reasons.push(path.path + " is gone");
  return reasons;
}
