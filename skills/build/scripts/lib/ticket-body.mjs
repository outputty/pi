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

/** The file paths a body names in backticks, without a trailing :line, in the order first named. */
export function pathsIn(body) {
  const found = [];
  for (const [, token] of body.matchAll(/`([^`\s]+)`/g)) {
    const path = token.replace(/:\d+(-\d+)?$/, "");
    // A path has a directory or an extension; a bare word or a flag is not one.
    if (!/^[\w.@-]+(\/[\w.@-]+)+$|^[\w-]+\.[a-z]{1,5}$/.test(path)) continue;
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
