/** Runs one prompt through `pi -p` with no session, tools, or skills and returns its parsed JSON answer. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Extracts the first JSON object from a model's reply, which may wrap it in prose or a code fence.
 *
 * @example
 * parseAnswer('```json\n{"ok":true}\n```') // { ok: true }
 */
export function parseAnswer<T = Record<string, unknown>>(reply: string): T {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end < start) throw new Error("the model returned no JSON object: " + reply.slice(0, 200));
  return JSON.parse(reply.slice(start, end + 1)) as T;
}

/** Builds CLI arguments for a stateless single-prompt classification call, omitting `--model` when unset. */
export function buildModelArgs({ model, promptFile }: { model?: string; promptFile: string }): string[] {
  const args = ["-p", "--no-session", "--no-tools", "--no-skills", "--no-context-files"];
  if (model) args.push("--model", model);
  args.push(
    "@" + promptFile,
    "Answer as the file says. Do not call any tools or inspect files; answer strictly from the prompt and output only the JSON object.",
  );
  return args;
}

/**
 * Runs `prompt` via `pi -p` using `options.model` when configured (or Pi's default model otherwise) and returns its
 * parsed JSON answer.
 *
 * @example
 * askModel("Classify this ticket as JSON.", { cwd: "/repo" })
 */
export function askModel<T = Record<string, unknown>>(
  prompt: string,
  options: { model?: string; cwd?: string } = {},
): T {
  const tempDir = mkdtempSync(join(tmpdir(), "outputty-ask-"));
  const promptFile = join(tempDir, "prompt.md");
  writeFileSync(promptFile, prompt);
  try {
    const reply = execFileSync("pi", buildModelArgs({ model: options.model, promptFile }), {
      cwd: options.cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: TIMEOUT_MS,
    });
    return parseAnswer<T>(reply);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
