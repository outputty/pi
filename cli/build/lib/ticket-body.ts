export const baseOf = (body: string): string => /^- Base:\s*`?([^`\n]+?)`?\s*$/m.exec(body)?.[1]?.trim() ?? "main";
export const areasIn = (body: string): string[] => {
  const out = new Set<string>();
  for (const [, raw] of body.matchAll(/^\s*[-*]\s*(?:\*\*)?(?:Areas?|Domain)(?:\*\*)?:\s*(.+)$/gim)) {
    const cleaned = raw.replace(/\([^)]*\)/g, "");
    for (const part of cleaned.split(",")) {
      const m = /`([^`\n]+)`/.exec(part);
      const tok = (m ? m[1] : part)
        .trim()
        .toLowerCase()
        .replace(/^\/+|\/+$/g, "");
      if (tok && !/^none\b|^</.test(tok) && /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/.test(tok)) out.add(tok);
    }
  }
  return [...out];
};
export const outcomesIn = (body: string): string =>
  /^#{2,3}\s+Outcomes\s*\n([\s\S]*?)(?=^#{2,3}\s|(?![\s\S]))/im.exec(body)?.[1]?.trim() ?? "";
export const closingTickets = (body = ""): number[] => [
  ...new Set([...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map((m) => Number(m[1]))),
];
