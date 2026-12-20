const EXT =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yml|yaml|toml|sql|css|scss|html|sh|bash|zsh|py|go|rs|rb|java|kt|swift|c|h|cpp|hpp|txt|env|lock|xml|svg|csv|ini|cfg)$/i;
export const baseOf = (body: string) => /^- Base: `([^`]+)`/m.exec(body)?.[1] ?? "main";
export const draftedAgainst = (body: string) => /Drafted against:\s*`([0-9a-f]{7,40})`/i.exec(body)?.[1] ?? "";
const isRepoPath = (s: string) => {
  if (!s.includes("/")) return /^[\w.-]+\.[a-z0-9]{1,5}$/i.test(s) && EXT.test(s);
  if (!/^[\w.@-]+(\/[\w.@-]+)+$/.test(s)) return false;
  return EXT.test(s) || (!/^(feature|prototype|spike|origin|refs)\//.test(s) && !/^@[\w-]+\/[\w.-]+$/.test(s));
};
export const pathsIn = (body: string): string[] => {
  const out = new Set<string>();
  for (const [, tok] of body.replace(/^-\s+Base:\s*`[^`]+`/gm, "").matchAll(/`([^`\s]+)`/g)) {
    const p = tok.replace(/:\d+(-\d+)?$/, "");
    if (isRepoPath(p)) out.add(p);
  }
  return [...out];
};
export const classifyPath = (existsNow: boolean, diffText: string): "gone" | "changed" | "unchanged" =>
  !existsNow ? "gone" : diffText.trim() ? "changed" : "unchanged";
export const staleReasons = (onBase: boolean, paths: ReadonlyArray<{ path: string; state: string }>): string[] => [
  ...(onBase ? [] : ["drafted against a commit that is not on its Base"]),
  ...paths.filter((p) => p.state === "gone").map((p) => `${p.path} is gone`),
];
export const closingTickets = (body = ""): number[] => [
  ...new Set([...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map((m) => Number(m[1]))),
];
