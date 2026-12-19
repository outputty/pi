#!/usr/bin/env node
/**
 * Lists each path a ticket names as changed, unchanged or gone on its Base since the ticket was drafted, and says
 * whether the ticket is stale.
 *
 * Usage: node drift.ts <ticket> [--base <branch>] [--body-file <file>]
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { baseOf, classifyPath, draftedAgainst, pathsIn, staleReasons } from "./lib/ticket-body.ts";
import { ghJson, isMain, print, run } from "./lib/shell.ts";

/** Checks whether a ticket's draft commit and referenced paths are still valid on `base`. */
export function checkDrift({
  ticket,
  body,
  base,
  skipFetch = false,
}: {
  ticket: number | string;
  body: string;
  base?: string;
  skipFetch?: boolean;
}) {
  const targetBase = base || baseOf(body);
  const drafted = draftedAgainst(body);
  if (!drafted) {
    return {
      ticket: Number(ticket),
      drafted: "",
      base: targetBase,
      paths: [] as Array<{ path: string; state: "gone" | "changed" | "unchanged" }>,
      stale: true,
      reasons: ["no Drafted against line"],
    };
  }
  if (!skipFetch) run("git", ["fetch", "origin", targetBase]);
  const exists = (filePath: string) => {
    try {
      run("git", ["cat-file", "-e", "origin/" + targetBase + ":" + filePath]);
      return true;
    } catch {
      return false;
    }
  };
  const existedAtDraft = (filePath: string) => {
    try {
      run("git", ["cat-file", "-e", drafted + ":" + filePath]);
      return true;
    } catch {
      return false;
    }
  };
  const paths = pathsIn(body)
    .filter(existedAtDraft)
    .map((filePath) => ({
      path: filePath,
      state: classifyPath(
        exists(filePath),
        run("git", ["diff", "--stat", drafted + "..origin/" + targetBase, "--", filePath]),
      ),
    }));
  const onBase = (() => {
    try {
      run("git", ["merge-base", "--is-ancestor", drafted, "origin/" + targetBase]);
      return true;
    } catch {
      return false;
    }
  })();
  const reasons = staleReasons(onBase, paths);
  return { ticket: Number(ticket), drafted, base: targetBase, paths, stale: reasons.length > 0, reasons };
}

if (isMain(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { base: { type: "string" }, "body-file": { type: "string" } },
  });
  const [ticket] = positionals;
  if (!ticket) throw new Error("usage: drift.ts <ticket> [--base <branch>]");
  const body = values["body-file"]
    ? readFileSync(values["body-file"], "utf8")
    : ghJson<{ body: string }>(["issue", "view", ticket, "--json", "body"]).body;
  print(checkDrift({ ticket, body, base: values.base }));
}
