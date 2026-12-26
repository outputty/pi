#!/usr/bin/env node
/** Manages prototype branches (`start`, `stubs`, `publish`) and ticket `- Base:` updates. */
import { resolve } from "node:path";
import { createGithubPort, type GithubPort } from "../../extensions/github/client.ts";
import { runGithubTicket } from "../../extensions/github/tickets.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { git } from "../lib/shell.ts";

export type ProtoStub = { file: string; line: number; text: string };
type GitRunner = (args: readonly string[], opts?: { cwd?: string }) => string;

const branchFor = (name: string) => (name.startsWith("prototype/") ? name : `prototype/${name}`);

/**
 * Parses added `TODO: stub` lines from unified diff text.
 *
 * @example
 * const stubs = parseStubDiff("+++ b/src/a.ts\n@@ -1,0 +1,1 @@\n+// TODO: stub - wire later\n");
 */
export function parseStubDiff(diffText: string): ProtoStub[] {
  const stubs: ProtoStub[] = [];
  let file = "";
  let line = 0;
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("+++ ")) {
      file = raw.replace(/^\+\+\+ (?:b\/)?/, "");
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!raw.startsWith("+") || raw.startsWith("+++")) continue;
    const content = raw.slice(1);
    if (content.includes("TODO: stub")) stubs.push({ file, line, text: content.trim() });
    line += 1;
  }
  return stubs;
}

/**
 * Updates or appends the `- Base:` line in a GitHub ticket body.
 *
 * @example
 * const body = updateTicketBase("## Next\n\n- Base: main\n", "prototype/my-idea");
 */
export function updateTicketBase(body: string, branch: string): string {
  if (/^- Base:.*$/m.test(body)) return body.replace(/^- Base:.*$/m, `- Base: ${branch}`);
  const suffix = body.endsWith("\n") || !body ? "" : "\n";
  return `${body}${suffix}- Base: ${branch}\n`;
}

/**
 * Fetches `origin/<base>` and creates `prototype/<name>`.
 *
 * @example
 * orchestrateProtoStart({ name: "my-idea", base: "main" });
 */
export function orchestrateProtoStart(opts: { name: string; base?: string; cwd?: string; gitFn?: GitRunner }) {
  const root = resolve(opts.cwd ?? process.cwd());
  const base = opts.base ?? "main";
  const branch = branchFor(opts.name);
  const runGit = opts.gitFn ?? ((args, o) => git(args, o));
  runGit(["fetch", "origin", base], { cwd: root });
  runGit(["switch", "-c", branch, `origin/${base}`], { cwd: root });
  return { branch, base, cwd: root };
}

/**
 * Lists added `TODO: stub` lines on the current branch relative to `origin/<base>`.
 *
 * @example
 * const res = orchestrateProtoStubs({ base: "main" });
 */
export function orchestrateProtoStubs(opts: { base?: string; cwd?: string; gitFn?: GitRunner } = {}) {
  const root = resolve(opts.cwd ?? process.cwd());
  const base = opts.base ?? "main";
  const runGit = opts.gitFn ?? ((args, o) => git(args, o));
  const diffText = runGit(["diff", "--unified=0", `origin/${base}...HEAD`], { cwd: root });
  const stubs = parseStubDiff(diffText);
  return { base, count: stubs.length, stubs };
}

/**
 * Pushes `prototype/<name>`, collects stubs, and optionally updates `- Base:` on `--ticket`.
 *
 * @example
 * await orchestrateProtoPublish({ ticket: 123, base: "main" });
 */
export async function orchestrateProtoPublish(
  opts: { ticket?: number; base?: string; cwd?: string; gitFn?: GitRunner; githubPort?: GithubPort } = {},
) {
  const root = resolve(opts.cwd ?? process.cwd());
  const base = opts.base ?? "main";
  const runGit = opts.gitFn ?? ((args, o) => git(args, o));
  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root }).trim();
  if (!branch.startsWith("prototype/")) {
    throw new Error(`Current branch '${branch}' is not a prototype/* branch`);
  }
  runGit(["push", "-u", "origin", branch], { cwd: root });
  const { stubs } = orchestrateProtoStubs({ base, cwd: root, gitFn: runGit });
  if (opts.ticket) {
    const ghCtx = await (opts.githubPort ?? createGithubPort()).resolve(root);
    const issue = await runGithubTicket(ghCtx, { action: "view", number: opts.ticket });
    const updatedBody = updateTicketBase(String(issue.body ?? ""), branch);
    await runGithubTicket(ghCtx, { action: "edit", number: opts.ticket, body: updatedBody, keepLabels: true });
  }
  return { branch, base, pushed: true, stubs, ticketUpdated: opts.ticket ?? null };
}

const cwdArg = { cwd: { type: "string" as const, description: "Repository directory" } };
const baseArg = { base: { type: "string" as const, default: "main", description: "Base branch" } };

export const command = {
  meta: { name: "proto", description: "Prototype workflow helpers (start, stubs, publish)" },
  subCommands: {
    start: {
      meta: { name: "start", description: "Fetch base and create prototype/<name> branch" },
      args: {
        name: { type: "positional" as const, required: true, description: "Prototype name (kebab-case or ticket)" },
        ...baseArg,
        ...cwdArg,
      },
      run({ args }: { args: Record<string, any> }) {
        print(orchestrateProtoStart({ name: String(args.name), base: args.base, cwd: args.cwd }));
      },
    },
    stubs: {
      meta: { name: "stubs", description: "List added TODO: stub lines against origin/<base>" },
      args: { ...baseArg, ...cwdArg },
      run({ args }: { args: Record<string, any> }) {
        print(orchestrateProtoStubs({ base: args.base, cwd: args.cwd }));
      },
    },
    publish: {
      meta: { name: "publish", description: "Push prototype branch and optionally update ticket - Base:" },
      args: {
        ticket: { type: "string" as const, description: "GitHub ticket number to update - Base: on" },
        ...baseArg,
        ...cwdArg,
      },
      async run({ args }: { args: Record<string, any> }) {
        print(
          await orchestrateProtoPublish({
            ticket: args.ticket ? Number(args.ticket) : undefined,
            base: args.base,
            cwd: args.cwd,
          }),
        );
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
