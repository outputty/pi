/**
 * Puts outputty's rules into every pi session's system prompt: the reply shape, questions, briefs, principles and code
 * rules in `system/rules.md`, and the TypeScript rules in `system/typescript.md`.
 *
 * Files are read once, at load, so an edit lands after `/reload`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SYSTEM_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "system");

/** A Markdown file's text without its frontmatter. */
function readBody(name: string): string {
  return fs.readFileSync(path.join(SYSTEM_DIR, name), "utf-8").replace(/^---\n[\s\S]*?\n---\n+/, "");
}

export default function outputty(pi: ExtensionAPI) {
  const sections = {
    "outputty-rules": readBody("rules.md"),
    "outputty-typescript": readBody("typescript.md"),
  };

  pi.on("before_agent_start", async (event) => {
    Object.assign(event.systemPromptOptions.sections, sections);
  });
}
