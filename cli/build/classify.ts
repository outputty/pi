#!/usr/bin/env node
/** Classifies a ticket's complexity and layer plan from metadata, labels, and area/line heuristics. */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createGithubPort } from "../../extensions/github/client.ts";
import { runGithubTicket } from "../../extensions/github/tickets.ts";
import { isMain, print, runCli } from "../lib/cli.ts";
import { writeJsonAtomic } from "../lib/fs.ts";
import { commonDir as getCommonDir } from "../lib/shell.ts";
import { areasIn } from "./lib/ticket-body.ts";

const RATINGS = ["simple", "standard", "high"] as const;
const [STACK_ABOVE, LAYER_LINES] = [1000, 600];
export type Complexity = (typeof RATINGS)[number];
export type LayerClassification = { title: string; complexity: Complexity };
type L = LayerClassification;
export type TicketClassification = { stack: boolean; lines: number; layers: L[]; reason?: string; source?: string };
export type IssueInput = { title?: string; body?: string; labels?: Array<{ name: string }> };
type Label = { name: string };
const hardest = (ls: readonly L[]) => RATINGS[Math.max(...ls.map((l) => RATINGS.indexOf(l.complexity)))];
const wholeOf = (ls: readonly L[]) => [{ title: "whole ticket", complexity: hardest(ls) }];
const err = (m: string) => new Error(`classifier: ${m}`);

/** Validates a ticket classification object. */
export function assertClassification(a: any): asserts a is TicketClassification {
  if (typeof a?.stack !== "boolean") throw err("stack must be true or false");
  if (!Number.isInteger(a.lines) || a.lines < 1) throw err("lines must be a positive whole number");
  if (!Array.isArray(a.layers) || !a.layers.length) throw err("layers must be a non-empty list");
  for (const l of a.layers) {
    if (typeof l?.title !== "string") throw err("each layer needs a title");
    if (!RATINGS.includes(l.complexity)) throw err(`complexity must be one of ${RATINGS.join(", ")}`);
  }
  if (!a.stack && a.layers.length !== 1) throw err("a ticket that is not stacked has one layer");
}

/** Caps layer count based on line budget unless `stack` label is present. */
export function applySize(a: TicketClassification, labels: readonly Label[]): TicketClassification {
  if (labels.some((l) => l.name === "stack")) return a;
  if (a.lines <= STACK_ABOVE) return { ...a, stack: false, layers: wholeOf(a.layers) };
  const most = Math.ceil(a.lines / LAYER_LINES);
  if (a.layers.length <= most) return a;
  const sz = Math.ceil(a.layers.length / most);
  const layers = Array.from({ length: Math.ceil(a.layers.length / sz) }, (_, i) => {
    const g = a.layers.slice(i * sz, (i + 1) * sz);
    return { title: g.map((l) => l.title).join("; "), complexity: hardest(g) };
  });
  return { ...a, layers };
}

/** Applies `no-stack`, `stack`, and `high` GitHub label overrides to a classification. */
export function applyLabels(a: TicketClassification, labels: readonly Label[]): TicketClassification {
  const names = new Set(labels.map((l) => l.name));
  const res: TicketClassification = { ...a, source: a.source ?? "classifier" };
  if (names.has("no-stack")) Object.assign(res, { stack: false, layers: wholeOf(a.layers), source: "label no-stack" });
  if (names.has("stack")) Object.assign(res, { stack: true, source: "label stack" });
  if (names.has("high")) res.layers = res.layers.map((l) => ({ ...l, complexity: "high" }));
  return res;
}

/** Reads cached ticket complexity from `<commonDir>/outputty-feed/classify-cache.json`. */
export function readCachedComplexity(dir: string, ticket: number | string): Complexity | undefined {
  try {
    const p = join(dir, "outputty-feed", "classify-cache.json");
    if (!existsSync(p)) return undefined;
    const raw = JSON.parse(readFileSync(p, "utf8"))?.[String(ticket)]?.complexity;
    return RATINGS.includes(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Appends a classification record to `classify.jsonl` and updates `classify-cache.json`. */
export function recordClassification(dir: string, ticket: number | string, r: TicketClassification, at: string): void {
  const out = join(dir, "outputty-feed");
  mkdirSync(out, { recursive: true });
  const layers = r.layers.map((l) => l.complexity);
  const row = { at, ticket: Number(ticket), stack: r.stack, lines: r.lines, layers, source: r.source };
  appendFileSync(join(out, "classify.jsonl"), JSON.stringify(row) + "\n");
  const cachePath = join(out, "classify-cache.json");
  let cache: Record<string, any> = {};
  try {
    if (existsSync(cachePath)) cache = JSON.parse(readFileSync(cachePath, "utf8")) ?? {};
  } catch {}
  cache[String(ticket)] = { at, complexity: hardest(r.layers), stack: r.stack, lines: r.lines, layers };
  writeJsonAtomic(cachePath, cache);
}

/** Validates, applies size/label rules, and persists a classification. */
export function finalizeClassification(draft: unknown, ticket: number | string, labels: readonly Label[], dir: string) {
  assertClassification(draft);
  const res = applyLabels(applySize(draft, labels), labels);
  assertClassification(res);
  recordClassification(dir, ticket, res, new Date().toISOString());
  return res;
}

function sectionBullets(body: string, heading: RegExp): string[] {
  const lines = body.split(/\r?\n/);
  const [start, items] = [lines.findIndex((l) => heading.test(l.trim())), [] as string[]];
  for (let i = start + 1; start >= 0 && i < lines.length && !/^#{1,3}\s/.test(lines[i].trim()); i++) {
    const m = /^(?:[-*]|\d+\.)\s+(.+)/.exec(lines[i].trim());
    if (m) items.push(m[1].trim());
  }
  return items;
}

type ClassifyOpts = { ticket: number | string; issue: IssueInput; commonDir: string };

/** Deterministically classifies a GitHub issue from metadata, labels, and area/line heuristics. */
export function classifyIssue({ ticket, issue, commonDir }: ClassifyOpts): TicketClassification {
  const [body, labels] = [issue.body ?? "", issue.labels ?? []];
  const names = new Set(labels.map((l) => l.name));
  const stamped = /^\s*(?:[-*]\s*)?(?:\*\*)?Complexity(?:\*\*)?:\s*`?(simple|standard|high)`?\b/im.exec(body);
  const c = (stamped?.[1].toLowerCase() as Complexity | undefined) ?? "standard";
  const META =
    /^(?:\*\*)?(?:Areas?|Domain|Base|Complexity|Gating|Estimated Lines|Lines|Follow-?up|Blocked by|Depends on|Note)(?:\*\*)?:/i;
  const explicitLayers = sectionBullets(body, /^#{1,3}\s*Layers\b/i);
  const next = explicitLayers.length
    ? explicitLayers
    : sectionBullets(body, /^#{1,3}\s*Next\b/i).filter((l) => !META.test(l));
  const areas = areasIn(body).length;
  const outcomes = sectionBullets(body, /^#{2,3}\s*Outcomes\b/i).length;
  const exp = /^\s*(?:[-*]\s*)?(?:Estimated\s+)?Lines:\s*`?(\d+)`?/im.exec(body);
  const est = areas
    ? Math.max(80, areas * 200)
    : outcomes
      ? Math.max(80, outcomes * 100)
      : next.length
        ? Math.max(50, next.length * 150)
        : 200;
  const lines = exp ? Math.max(1, Number(exp[1])) : est;
  const stack = (names.has("stack") || lines > STACK_ABOVE) && !names.has("no-stack");
  const n = Math.max(2, Math.ceil(lines / LAYER_LINES));
  const titles = next.length >= 2 ? next : Array.from({ length: n }, (_, i) => `Layer ${i + 1}`);
  const layers = (stack ? titles : ["whole ticket"]).map((title) => ({ title, complexity: c }));
  const reason = stamped ? `ticket metadata Complexity: ${c}` : `heuristic (${areas} areas, ~${lines} lines)`;
  const draft = { stack, lines, layers, reason, source: stamped ? "metadata" : "heuristic" };
  return finalizeClassification(draft, ticket, labels, commonDir);
}
export const command = {
  meta: { name: "classify", description: "Classify a ticket's complexity and layer plan" },
  args: {
    target: { type: "positional" as const, required: false, description: "Ticket number" },
    ticket: { type: "string" as const, description: "Ticket number" },
  },
  async run({ args }: { args: Record<string, any> }) {
    const ticket = args.ticket ?? args.target ?? args._?.[0];
    if (!ticket) throw new Error("usage: outputty build classify --ticket <n>");
    const ghCtx = await createGithubPort().resolve(process.cwd());
    const viewed = await runGithubTicket(ghCtx, { action: "view", number: Number(ticket) });
    const issue: IssueInput = {
      title: String(viewed.title ?? ""),
      body: String(viewed.body ?? ""),
      labels: ((viewed.labels as string[]) ?? []).map((name) => ({ name })),
    };
    print(classifyIssue({ ticket, issue, commonDir: getCommonDir() }));
  },
};

if (isMain(import.meta.url)) await runCli(command);
