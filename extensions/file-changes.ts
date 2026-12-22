import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { buildChildEnv } from "../skills/build/scripts/lib/env.ts";
import { matchesExtensions, runCommandTemplate } from "../skills/build/scripts/lib/setup.ts";
import type { OutputtyDeps, RepoConfigPort } from "./lib/deps.ts";
import { extractText, readOffsetOf, worktreeRootOf } from "./lib/shared.ts";
const READ_FOOTER_RE = /\n\n\[(?:Showing lines|Line \d+ is|\d+ more lines)[^\]]*\]$/;
export function numberReadLines(text: string, startLine = 1): string {
  const m = READ_FOOTER_RE.exec(text);
  const body = m ? text.slice(0, m.index) : text;
  return body ? body.replace(/^/gm, () => `${startLine++}: `) + (m?.[0] ?? "") : text;
}
export function lintEditedFile(cwd: string, filePath: string, configPort: RepoConfigPort): string {
  if (!filePath.trim()) return "";
  const abs = resolve(cwd, filePath.replace(/^@/, "").replace(/^~(?=\/|$)/, homedir));
  const root = existsSync(abs) ? (worktreeRootOf(abs) ?? cwd) : "";
  const cfg = root ? configPort.load(root) : undefined;
  const cmd = cfg?.checks.lintOne;
  if (!cmd || !matchesExtensions(abs, cfg.lintExtensions)) return "";
  const res = runCommandTemplate(cmd, { file: abs, files: [abs] }, root, buildChildEnv(root), { timeout: 3_000 });
  if (!res.ran) return "";
  const label = /\boxlint\b/i.test(res.command) ? "Oxlint" : "Lint";
  const n = res.ok ? (res.output.match(/^.*\bwarning\b.*$/gim)?.length ?? 0) : -1;
  if (n >= 0) return n ? `\n${label} (${filePath}): 0 errors, ${n} warning(s).` : "";
  return `\n${label} errors in ${filePath}:\n${res.output ? res.output.split("\n").slice(0, 12).join("\n") : "Check exited with non-zero status."}`;
}
export function attachFileTools(pi: ExtensionAPI, deps: OutputtyDeps): void {
  pi.on("tool_result", (ev, ctx) => {
    if (ev.isError) return undefined;
    if (ev.toolName === "read") {
      // Nested calls (codemode `tools.read`) return raw text so scripts can `JSON.parse` it.
      if (ev.parentToolCallId) return undefined;
      const c = ev.content;
      if (c.some((p) => p.type === "image" || (p.type === "text" && p.text.startsWith("Read image file [")))) return;
      const off = readOffsetOf(ev.input);
      const content = c.map((p) => (p.type === "text" ? { ...p, text: numberReadLines(p.text, off) } : p));
      return { content, structuredContent: extractText(content) };
    }
    if (ev.toolName !== "write" && ev.toolName !== "edit") return undefined;
    const p = String((ev.input as { path?: unknown })?.path ?? "");
    const note = lintEditedFile(ctx?.cwd ?? process.cwd(), p, deps.config);
    return note ? { content: [...ev.content, { type: "text", text: note }] } : undefined;
  });
}
