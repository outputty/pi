/** Runs one prompt through a Claude model with no session and returns its JSON answer, for the classifier. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export const MODELS = {
  haiku: "claude-bridge/claude-haiku-5-5",
};
const TIMEOUT_MS = 15 * 60 * 1000;
// Only the provider loads, so no skill, rule, tool or context file of the session changes the answer.
const BRIDGE = join(homedir(), ".pi", "agent", "npm", "node_modules", "pi-claude-bridge");

/** The first JSON object in a model's reply, which may wrap it in prose or a fence. */
export function parseAnswer(reply) {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  // A reply with no object is the model failing the task, not an empty answer.
  if (start === -1 || end < start) throw new Error("the model returned no JSON object: " + reply.slice(0, 200));
  return JSON.parse(reply.slice(start, end + 1));
}

/** Asks the named model the prompt and returns its parsed JSON answer; throws when pi fails or times out. */
export function askModel(name, prompt) {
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
    BRIDGE,
  ];
  const reply = execFileSync("pi", [...args, "--model", MODELS[name], "@" + promptFile, "Answer as the file says."], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: TIMEOUT_MS,
  });
  return parseAnswer(reply);
}
