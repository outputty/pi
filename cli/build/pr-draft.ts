#!/usr/bin/env node
/** Scaffolds and validates tmp/pr.md against .github/PULL_REQUEST_TEMPLATE.md and layer.ts rules. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMain, print, runCli } from "../lib/cli.ts";
import { ghJson } from "../lib/shell.ts";
import { requireTemplate } from "./layer.ts";
import { readReceipt } from "./lib/verify.ts";

const DEFAULT_TEMPLATE = `Closes #<ticket>

## Problem

## Assumptions

None

## Solution

How to verify:

## Attempted

None

## Next
`;

/** Scaffolds `tmp/pr.md` from `.github/PULL_REQUEST_TEMPLATE.md` and the current verification receipt. */
export function scaffoldPrBody(opts: { cwd: string; ticket: number; out?: string; base?: string }): {
  out: string;
  missing: string[];
} {
  const root = resolve(opts.cwd);
  const out = resolve(root, opts.out || "tmp/pr.md");
  const tplPath = join(root, ".github/PULL_REQUEST_TEMPLATE.md");
  let body = existsSync(tplPath) ? readFileSync(tplPath, "utf8") : DEFAULT_TEMPLATE;
  body = body.replace(/#<ticket>|Closes #<n>/gi, `#${opts.ticket}`);
  if (!body.includes(`#${opts.ticket}`)) body = `Closes #${opts.ticket}\n\n${body}`;
  const receipt = readReceipt(root);
  if (receipt) {
    const verifyLine = `HEAD ${receipt.head.slice(0, 7)} verified (typecheck: ${Boolean(receipt.typechecked)}, test: ${Boolean(receipt.tested)}, lint: ${Boolean(receipt.linted)})`;
    body = body.replace(/^(How to verify:\s*)$/m, `$1\n\n- ${verifyLine}`);
  }
  const ticketFile = join(root, `tmp/ticket-${opts.ticket}.md`);
  if (!existsSync(ticketFile)) {
    try {
      const issue = ghJson<{ title: string; body: string }>([
        "issue",
        "view",
        String(opts.ticket),
        "--json",
        "title,body",
      ]);
      mkdirSync(dirname(ticketFile), { recursive: true });
      writeFileSync(ticketFile, `# #${opts.ticket}: ${issue.title}\n\n${issue.body ?? ""}\n`);
    } catch {}
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, body);
  return { out, missing: [] };
}

const cwdArg = { cwd: { type: "string" as const, description: "Worktree directory" } };

export const command = {
  meta: { name: "pr-draft", description: "Scaffold and validate tmp/pr.md" },
  subCommands: {
    scaffold: {
      meta: { name: "scaffold", description: "Scaffold tmp/pr.md from PR template" },
      args: {
        ...cwdArg,
        ticket: { type: "string" as const, required: true, description: "Ticket number" },
        out: { type: "string" as const, description: "Output file path" },
        base: { type: "string" as const, description: "Base branch name" },
      },
      run({ args }: { args: Record<string, any> }) {
        print(
          scaffoldPrBody({
            cwd: resolve(args.cwd || process.cwd()),
            ticket: Number(args.ticket),
            out: args.out,
            base: args.base,
          }),
        );
      },
    },
    validate: {
      meta: { name: "validate", description: "Validate PR draft against template rules" },
      args: {
        ...cwdArg,
        file: { type: "string" as const, description: "PR draft file path" },
        out: { type: "string" as const, description: "Fallback PR draft file path" },
      },
      run({ args }: { args: Record<string, any> }) {
        const root = resolve(args.cwd || process.cwd());
        const f = resolve(root, args.file || args.out || "tmp/pr.md");
        requireTemplate(readFileSync(f, "utf8"), f);
        print({ ok: true, file: f });
      },
    },
  },
};

if (isMain(import.meta.url)) await runCli(command);
