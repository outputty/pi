import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, lstatSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OutputtyDeps } from "./lib/deps.ts";

const LINKS = { "AGENTS.md": "system/rules.md", "rules.json": "templates/rules.json" };

export function attachLinks(pi: ExtensionAPI, deps: OutputtyDeps): void {
  const dir = deps.getAgentDir();
  const created: string[] = [];
  for (const [dst, src] of Object.entries(LINKS)) {
    const target = join(dir, dst);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat && (!stat.isSymbolicLink() || existsSync(target))) continue;
    if (stat) unlinkSync(target);
    mkdirSync(dir, { recursive: true });
    try {
      created.push((symlinkSync(join(import.meta.dirname, "..", src), target), target));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  const show = (f: string, h = homedir()) => (f === h || f.startsWith(`${h}/`) ? `~${f.slice(h.length)}` : f);
  pi.on("session_start", (_e, ctx) => created.forEach((f) => ctx?.ui?.notify?.(`outputty: linked ${show(f)}`, "info")));
}
