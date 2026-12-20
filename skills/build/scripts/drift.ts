#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { cli, ghJson, isMain, print, run } from "./lib/shell.ts";
import { baseOf, classifyPath, draftedAgainst, pathsIn, staleReasons } from "./lib/ticket-body.ts";
const gitOk = (args: string[]) => {
  try {
    run("git", args);
    return true;
  } catch {
    return false;
  }
};
type DriftOpts = { ticket: number | string; body: string; base?: string; skipFetch?: boolean };
type PathState = { path: string; state: "gone" | "changed" | "unchanged" };
export function checkDrift({ ticket, body, base, skipFetch = false }: DriftOpts) {
  const [targetBase, drafted] = [base || baseOf(body), draftedAgainst(body)];
  if (!drafted) {
    const reasons = ["no Drafted against line"];
    return { ticket: Number(ticket), drafted: "", base: targetBase, paths: [] as PathState[], stale: true, reasons };
  }
  if (!skipFetch) run("git", ["fetch", "origin", targetBase]);
  const ref = `origin/${targetBase}`;
  const diff = (p: string) => run("git", ["diff", "--stat", `${drafted}..${ref}`, "--", p]);
  const atDraft = pathsIn(body).filter((p) => gitOk(["cat-file", "-e", `${drafted}:${p}`]));
  const paths = atDraft.map((p) => ({
    path: p,
    state: classifyPath(gitOk(["cat-file", "-e", `${ref}:${p}`]), diff(p)),
  }));
  const reasons = staleReasons(gitOk(["merge-base", "--is-ancestor", drafted, ref]), paths);
  return { ticket: Number(ticket), drafted, base: targetBase, paths, stale: reasons.length > 0, reasons };
}
if (isMain(import.meta.url)) {
  const { positionals, values } = cli("base body-file");
  const [ticket] = positionals;
  if (!ticket) throw new Error("usage: drift.ts <ticket> [--base <branch>]");
  const f = values["body-file"];
  const body = f ? readFileSync(f, "utf8") : ghJson<{ body: string }>(["issue", "view", ticket, "--json", "body"]).body;
  print(checkDrift({ ticket, body, base: values.base }));
}
