#!/usr/bin/env node
/**
 * Lists, reads, claims and sends back tickets.
 *
 * Usage:
 *   node tickets.ts features | list [--feature <branch>] [--parked] | park <n> | unpark <n> | read <n> | claim <n>
 *   node tickets.ts file --title <t> --body-file <f> --feature <branch> [--blocked-by <n,m>] [--stack]
 *   node tickets.ts tag <n> --feature <branch>
 *   node tickets.ts send-back <n> --why <text> --what <text>
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { isBuildable, orderTickets, renderFeatures, renderList, unblockedFeatures } from "./lib/order.ts";
import { print, run, runAsync } from "./lib/shell.ts";
import { baseOf, featureLabel, hasDoneWhen, labelFor, planPrompt, sendBackComment } from "./lib/ticket.ts";

const gh = (...args: string[]) => run("gh", args).trim();
const ghAsync = async (...args: string[]) => (await runAsync("gh", args)).trim();
const json = <T = any>(...args: string[]) => JSON.parse(gh(...args)) as T;
const jsonAsync = async <T = any>(...args: string[]) => JSON.parse(await ghAsync(...args)) as T;

function openBlockers(number: number | string): number[] {
  return gh(
    "api",
    "repos/{owner}/{repo}/issues/" + number + "/dependencies/blocked_by",
    "--jq",
    '.[] | select(.state == "open") | .number',
  )
    .split("\n")
    .filter(Boolean)
    .map(Number);
}

async function openBlockersAsync(number: number | string): Promise<number[]> {
  const out = await ghAsync(
    "api",
    "repos/{owner}/{repo}/issues/" + number + "/dependencies/blocked_by",
    "--jq",
    '.[] | select(.state == "open") | .number',
  );
  return out.split("\n").filter(Boolean).map(Number);
}

async function openTickets(onlyParked: boolean, feature?: string) {
  const byFeature = feature ? ["--label", featureLabel(feature)] : [];
  const [issues, prs] = await Promise.all([
    jsonAsync<
      Array<{
        number: number;
        title: string;
        labels: Array<{ name: string }>;
        assignees: Array<{ login: string }>;
        createdAt: string;
      }>
    >(
      "issue",
      "list",
      "--state",
      "open",
      "--limit",
      "200",
      ...byFeature,
      "--json",
      "number,title,labels,assignees,createdAt",
    ),
    jsonAsync<Array<{ number: number; title: string; state: string }>>(
      "pr",
      "list",
      "--state",
      "all",
      "--limit",
      "200",
      "--json",
      "number,title,state",
    ),
  ]);
  const isParked = (issue: { labels: Array<{ name: string }> }) =>
    issue.labels.some((label) => label.name === "parked");
  const parkedCount = issues.filter(isParked).length;
  const shown = issues.filter((issue) => isParked(issue) === onlyParked);
  const blockersList = onlyParked
    ? shown.map(() => [] as number[])
    : await Promise.all(shown.map((issue) => openBlockersAsync(issue.number)));
  const tickets = shown.map((issue, idx) => ({
    number: issue.number,
    title: issue.title,
    createdAt: issue.createdAt,
    labels: issue.labels.map((label) => label.name),
    assignees: issue.assignees.map((person) => person.login),
    openBlockers: blockersList[idx],
    prs: prs.filter((pr) => pr.title.includes("#" + issue.number)),
  }));
  return { tickets, parkedCount };
}

async function list(onlyParked: boolean, feature?: string) {
  const { tickets, parkedCount } = await openTickets(onlyParked, feature);
  const ordered = orderTickets(tickets);
  const buildable = ordered.filter(isBuildable).map((ticket) => ticket.number);
  const parked = parkedCount + " parked: ask for them with `tickets.ts list --parked`";
  return { list: renderList(ordered), buildable, ...(onlyParked ? {} : { parked }) };
}

async function features() {
  const { features, waiting } = unblockedFeatures((await openTickets(false)).tickets);
  return { features: renderFeatures(features), waiting: "features with no buildable ticket: " + waiting };
}

function park(number: string) {
  gh("label", "create", "parked", "--color", "d4c5f9", "--force");
  gh("issue", "edit", number, "--add-label", "parked");
  return { ticket: Number(number), parked: true };
}

function unpark(number: string) {
  gh("issue", "edit", number, "--remove-label", "parked");
  return { ticket: Number(number), parked: false };
}

function read(number: string) {
  const issue = json<{
    number: number;
    title: string;
    body: string;
    labels: Array<{ name: string }>;
    assignees: Array<{ login: string }>;
    comments: Array<{ body: string }>;
  }>("issue", "view", number, "--json", "number,title,body,labels,assignees,comments");
  return {
    number: issue.number,
    title: issue.title,
    labels: issue.labels.map((label) => label.name),
    assignees: issue.assignees.map((person) => person.login),
    openBlockers: openBlockers(number),
    base: baseOf(issue.body),
    hasDoneWhen: hasDoneWhen(issue.body),
    stack: issue.labels.some((label) => label.name === "stack"),
    body: issue.body,
    comments: issue.comments.map((comment) => comment.body),
  };
}

function sendBack(number: string, why: string, what: string) {
  const body = sendBackComment(why, what);
  const comments = json<{ comments: Array<{ body: string }> }>("issue", "view", number, "--json", "comments").comments;
  const posted = comments.some((comment) => comment.body === body);
  if (!posted) gh("issue", "comment", number, "--body", body);
  gh("issue", "edit", number, "--add-label", "needs-planning", "--remove-label", "ready", "--remove-assignee", "@me");
  return { ticket: Number(number), commented: !posted, prompt: planPrompt(number, why, what) };
}

function ensureFeatureLabel(feature?: string): string {
  const label = featureLabel(feature);
  gh("label", "create", label, "--color", "1d76db", "--force");
  return label;
}

function tag(number: string, feature: string) {
  const label = ensureFeatureLabel(feature);
  gh("issue", "edit", number, "--add-label", label);
  return { ticket: Number(number), label };
}

function fileTicket(title: string, bodyFile: string, feature: string, blockedBy: string | undefined, isStack: boolean) {
  const label = labelFor(readFileSync(bodyFile, "utf8"));
  const status = isStack && label === "ready" ? "ready,stack" : label;
  const labels = status + "," + ensureFeatureLabel(feature);
  const args = ["issue", "create", "--title", title, "--body-file", bodyFile, "--label", labels];
  if (blockedBy) args.push("--blocked-by", blockedBy);
  const url = gh(...args);
  return { ticket: Number(url.split("/").at(-1)), label: labels, url };
}

async function batch(opsFile: string) {
  const ops = JSON.parse(readFileSync(opsFile, "utf8")) as any[];
  if (!Array.isArray(ops)) throw new Error("batch file must be a JSON array of operations");
  const results: Array<Record<string, any>> = [];
  for (const op of ops) {
    if (op.action === "file") {
      results.push(fileTicket(op.title, op.bodyFile, op.feature, op.blockedBy, Boolean(op.stack)));
    } else if (op.action === "edit") {
      const args = ["issue", "edit", String(op.ticket)];
      if (op.title) args.push("--title", op.title);
      if (op.bodyFile) args.push("--body-file", op.bodyFile);
      if (op.addLabel) args.push("--add-label", op.addLabel);
      if (op.removeLabel) args.push("--remove-label", op.removeLabel);
      if (op.addBlockedBy) args.push("--add-blocked-by", String(op.addBlockedBy));
      if (op.removeBlockedBy) args.push("--remove-blocked-by", String(op.removeBlockedBy));
      gh(...args);
      results.push({ ticket: Number(op.ticket), edited: true });
    } else if (op.action === "close") {
      const args = ["issue", "close", String(op.ticket), "--reason", op.reason || "completed"];
      if (op.comment) args.push("--comment", op.comment);
      gh(...args);
      results.push({ ticket: Number(op.ticket), closed: true });
    } else {
      throw new Error("unknown batch action: " + op.action);
    }
  }
  return { count: results.length, results };
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    why: { type: "string" },
    what: { type: "string" },
    parked: { type: "boolean" },
    title: { type: "string" },
    "body-file": { type: "string" },
    "blocked-by": { type: "string" },
    stack: { type: "boolean" },
    feature: { type: "string" },
    file: { type: "string" },
  },
});
const [command, number] = positionals;
if (command === "features") print(await features());
else if (command === "list") print(await list(values.parked === true, values.feature));
else if (command === "park" && number) print(park(number));
else if (command === "unpark" && number) print(unpark(number));
else if (command === "read" && number) print(read(number));
else if (command === "claim" && number) {
  gh("issue", "edit", number, "--add-assignee", "@me");
  print({ ticket: Number(number), claimed: true });
} else if (command === "send-back" && number) print(sendBack(number, values.why ?? "", values.what ?? ""));
else if (command === "tag" && number && values.feature) print(tag(number, values.feature));
else if (command === "file" && values.title && values["body-file"] && values.feature)
  print(fileTicket(values.title, values["body-file"], values.feature, values["blocked-by"], values.stack === true));
else if (command === "batch" && values.file) print(await batch(values.file));
else
  throw new Error(
    "usage: tickets.ts features | list [--parked] [--feature <branch>] | park <n> | unpark <n> | read <n> | claim <n> | send-back <n> --why <text> --what <text> | tag <n> --feature <branch> | file --title <t> --body-file <f> --feature <branch> [--blocked-by <n,m>] [--stack] | batch --file <ops.json>",
  );
