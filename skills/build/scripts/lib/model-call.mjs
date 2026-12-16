/** Runs one prompt through a Gemini model with no session and returns its JSON answer, for classifiers. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const PROVIDER_ENTRY = join("@estebanforge", "pi-antigravity-bridge", "extensions", "index.ts");

export const MODELS = {
  hydrogen: "antigravity/gemini-4-hydrogen",
  neon: "antigravity/gemini-4-neon",
};

const TIMEOUT_MS = 15 * 60 * 1000;

/** Finds the installed Antigravity provider extension across local, hoisted, and global pi npm directories. */
function resolveProviderExtension() {
  const candidates = [
    join(PACKAGE_ROOT, "node_modules", PROVIDER_ENTRY),
    join(PACKAGE_ROOT, "..", "..", PROVIDER_ENTRY),
    join(homedir(), ".pi", "agent", "npm", "node_modules", PROVIDER_ENTRY),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates.at(-1);
}

/**
 * Extracts the first JSON object from a model's reply, which may wrap it in prose or a code fence.
 *
 * @example
 * parseAnswer('```json\n{"ok":true}\n```') // { ok: true }
 */
export function parseAnswer(reply) {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  // A reply with no object is the model failing the task, not an empty answer.
  if (start === -1 || end < start) throw new Error("the model returned no JSON object: " + reply.slice(0, 200));
  return JSON.parse(reply.slice(start, end + 1));
}

/**
 * Asks the named Gemini model the prompt without session, tools, skills, or extra extensions, and returns its parsed
 * JSON answer.
 *
 * @example
 * askModel("hydrogen", "Classify this ticket as JSON.")
 */
export function askModel(name, prompt) {
  const model = MODELS[name];
  if (!model) throw new Error("unknown model name: " + name);
  const promptFile = join(mkdtempSync(join(tmpdir(), "outputty-ask-")), "prompt.md");
  writeFileSync(promptFile, prompt);
  // Only the provider loads, so no skill, rule, tool or context file of the session changes the answer.
  const args = [
    "-p",
    "--no-session",
    "--no-tools",
    "--no-skills",
    "--no-context-files",
    "--no-extensions",
    "-e",
    resolveProviderExtension(),
  ];
  const reply = execFileSync(
    "pi",
    [
      ...args,
      "--model",
      model,
      "@" + promptFile,
      "Answer as the file says. Do not call any tools or inspect files; answer strictly from the prompt and output only the JSON object.",
    ],
    {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: TIMEOUT_MS,
    },
  );
  return parseAnswer(reply);
}
