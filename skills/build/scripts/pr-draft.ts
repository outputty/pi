#!/usr/bin/env node
/** Scaffolds and validates tmp/pr.md against .github/PULL_REQUEST_TEMPLATE.md and layer.ts rules. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createGithubPort } from "../../../extensions/github/client.ts";
import { runGithubTicket } from "../../../extensions/github/tickets.ts";
import { requireTemplate } from "./layer.ts";
import { cli, isMain, print } from "../../lib/cli.ts";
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

export async function scaffoldPrBody(opts: { cwd: string; ticket: number; out?: string; base?: string }): Promise<{
  out: string;
  missing: string[];
}> {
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
      const ghCtx = await createGithubPort().resolve(root);
      const issue = await runGithubTicket(ghCtx, { action: "view", number: opts.ticket });
      mkdirSync(dirname(ticketFile), { recursive: true });
      writeFileSync(ticketFile, `# #${opts.ticket}: ${String(issue.title ?? "")}\n\n${String(issue.body ?? "")}\n`);
    } catch {}
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, body);
  return { out, missing: [] };
}

if (isMain(import.meta.url)) {
  const { positionals, values } = cli("cwd ticket out base file");
  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(
      "Usage: pr-draft.ts <scaffold|validate> --ticket <n> [--out tmp/pr.md] [--file tmp/pr.md] [--cwd <dir>]",
    );
    process.exit(values.help ? 0 : 2);
  }
  const root = resolve(values.cwd || process.cwd());
  if (cmd === "scaffold") {
    if (!values.ticket) throw new Error("--ticket <n> is required");
    print(scaffoldPrBody({ cwd: root, ticket: Number(values.ticket), out: values.out, base: values.base }));
  } else if (cmd === "validate") {
    const f = resolve(root, values.file || values.out || "tmp/pr.md");
    requireTemplate(readFileSync(f, "utf8"), f);
    print({ ok: true, file: f });
  } else {
    throw new Error(`unknown subcommand: ${cmd}`);
  }
}
