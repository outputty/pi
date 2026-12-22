#!/usr/bin/env node
/** Lists, reads, claims, files, tags, batches, and sends back tickets via `gh`. */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import * as ord from "./lib/order.ts";
import { print, runAsync } from "./lib/shell.ts";
import * as tk from "./lib/ticket.ts";

const gh = async (cmd: string, ...a: string[]) => (await runAsync("gh", [...cmd.split(" "), ...a])).trim();
const ghJson = async <T = any>(cmd: string, ...a: string[]) => JSON.parse(await gh(cmd, ...a)) as T;
const mkLbl = (name: string, color: string) => gh("label create", name, "--color", color, "--force");
const pick = (a: any[], k: string) => a.map((x) => x[k]);
const JQ = '.[] | select(.state == "open") | .number';
const openBlockers = (n: number | string) =>
  gh(`api repos/{owner}/{repo}/issues/${n}/dependencies/blocked_by --jq`, JQ).then((s) =>
    s.split("\n").filter(Boolean).map(Number),
  );
async function openTickets(onlyParked: boolean, feature?: string) {
  const f = feature ? ["--label", tk.featureLabel(feature)] : [];
  const q1 = ghJson<any[]>("issue list --state open --limit 200 --json number,title,labels,assignees,createdAt", ...f);
  const q2 = ghJson<any[]>("pr list --state all --limit 200 --json number,title,state");
  const [issues, prs] = await Promise.all([q1, q2]);
  const isP = (i: any) => i.labels.some((l: any) => l.name === "parked");
  const shown = issues.filter((i) => isP(i) === onlyParked);
  const bl = onlyParked ? shown.map(() => []) : await Promise.all(shown.map((i) => openBlockers(i.number)));
  const tickets = shown.map((i, idx) => {
    const [labels, assignees] = [pick(i.labels, "name"), pick(i.assignees, "login")];
    const h = { number: i.number, title: i.title, createdAt: i.createdAt, labels, assignees, openBlockers: bl[idx] };
    return { ...h, prs: prs.filter((p) => p.title.includes(`#${i.number}`)) };
  });
  return { tickets, parkedCount: issues.filter(isP).length };
}
const ensureLabel = async (f?: string, l = tk.featureLabel(f)) => (await mkLbl(l, "1d76db"), l);
const PRIORITY_COLORS: Record<string, string> = { high: "d93f0b", medium: "fbca04", low: "c5def5" };
async function ensurePriority(raw?: string): Promise<string | undefined> {
  const p =
    typeof raw === "string"
      ? raw
          .trim()
          .toLowerCase()
          .replace(/^priority:/, "")
      : "";
  if (!p) return undefined;
  if (!(p in PRIORITY_COLORS)) throw new Error(`invalid priority '${raw}': use high, medium, or low`);
  const name = `priority:${p}`;
  await mkLbl(name, PRIORITY_COLORS[p]);
  return name;
}
async function fileTicket(o: Record<string, any>) {
  const label = tk.labelFor(readFileSync(o.bodyFile, "utf8"), o.title);
  const pri = await ensurePriority(o.priority);
  const parts = [
    ...(o.stack && label === "ready" ? ["ready", "stack"] : [label]),
    await ensureLabel(o.feature),
    ...(pri ? [pri] : []),
  ];
  const labels = parts.join(",");
  const extra = o.blockedBy ? ["--blocked-by", o.blockedBy] : [];
  const url = await gh("issue create --title", o.title, "--body-file", o.bodyFile, "--label", labels, ...extra);
  return { ticket: Number(url.split("/").at(-1)), label: labels, url };
}
const EF_NO_LBL: [string, string][] = JSON.parse(
  '[["title","--title"],["bodyFile","--body-file"],["addBlockedBy","--add-blocked-by"],["removeBlockedBy","--remove-blocked-by"]]',
);
const READINESS_COLORS: Record<string, string> = { ready: "0e8a16", "needs-planning": "fbca04" };
async function editTicket(op: Record<string, any>) {
  const [id, t] = [String(op.ticket), Number(op.ticket)];
  const baseArgs = EF_NO_LBL.flatMap(([k, f]) => (op[k] ? [f, String(op[k])] : []));
  let label: "ready" | "needs-planning" | undefined;
  let labelArgs: string[];
  if (op.bodyFile) {
    const cur = await ghJson<{ title?: string; labels?: Array<{ name: string }> }>(
      "issue view",
      id,
      "--json",
      "title,labels",
    );
    const curLabels = pick(cur.labels ?? [], "name");
    label = tk.labelFor(readFileSync(op.bodyFile, "utf8"), op.title ?? cur.title ?? "");
    labelArgs = tk.computeEditLabelArgs(curLabels, label, {
      addLabel: op.addLabel,
      removeLabel: op.removeLabel,
      keepLabels: Boolean(op.keepLabels),
    });
    for (let i = 0; i < labelArgs.length; i += 2) {
      if (labelArgs[i] === "--add-label" && labelArgs[i + 1] in READINESS_COLORS) {
        await mkLbl(labelArgs[i + 1], READINESS_COLORS[labelArgs[i + 1]]);
      }
    }
  } else {
    labelArgs = [
      ...(op.addLabel ? ["--add-label", String(op.addLabel)] : []),
      ...(op.removeLabel ? ["--remove-label", String(op.removeLabel)] : []),
    ];
  }
  await gh("issue edit", id, ...baseArgs, ...labelArgs);
  return { ticket: t, edited: true, ...(label && { label }) };
}
async function batch(opsFile: string) {
  const ops = JSON.parse(readFileSync(opsFile, "utf8"));
  if (!Array.isArray(ops)) throw new Error("batch file must be a JSON array of operations");
  const results: any[] = [];
  for (const op of ops) {
    const [id, t] = [String(op.ticket), Number(op.ticket)];
    if (op.action === "file") results.push(await fileTicket({ ...op, stack: Boolean(op.stack) }));
    else if (op.action === "edit") results.push(await editTicket(op));
    else if (op.action === "close") {
      const [r, c] = [op.reason || "completed", op.comment ? ["--comment", op.comment] : []];
      results.push((await gh("issue close", id, "--reason", r, ...c), { ticket: t, closed: true }));
    } else throw new Error(`unknown batch action: ${op.action}`);
  }
  return { count: results.length, results };
}
const o = (s: string, type: "string" | "boolean") => Object.fromEntries(s.split(" ").map((k) => [k, { type }]));
const opts = {
  ...o("why what title body-file blocked-by feature file priority add-label remove-label", "string"),
  ...o("parked stack keep-labels", "boolean"),
};
const USAGE =
  "usage: tickets.ts features | list [--parked] [--feature <branch>] | park <n> | unpark <n> | read <n> | claim <n> | send-back <n> --why <text> --what <text> | tag <n> --feature <branch> | edit <n> [--title <t>] [--body-file <f>] [--add-label <l>] [--remove-label <l>] [--keep-labels] | file --title <t> --body-file <f> --feature <branch> [--blocked-by <n,m>] [--priority <high|medium|low>] [--stack] | batch --file <ops.json>";
const parse = () => {
  try {
    return parseArgs({ allowPositionals: true, options: opts as any });
  } catch (e) {
    if (!/^ERR_PARSE_ARGS_/.test(String((e as { code?: unknown }).code))) throw e;
    console.error(`${String((e as Error).message).split(". To specify")[0]}\n${USAGE}`);
    return process.exit(2);
  }
};
const p = parse();
const [[command, num], v] = [p.positionals, p.values as Record<string, any>];
const edit = async (f: string, a: string, o: any) => (await gh("issue edit", num, f, a), { ticket: +num, ...o });
const CMDS: Record<string, () => Promise<unknown>> = {
  features: async () => {
    const r = ord.unblockedFeatures((await openTickets(false)).tickets);
    return { features: ord.renderFeatures(r.features), waiting: `features with no buildable ticket: ${r.waiting}` };
  },
  list: async () => {
    const { tickets, parkedCount } = await openTickets(v.parked === true, v.feature);
    const ordT = ord.orderTickets(tickets);
    const pk = v.parked ? {} : { parked: `${parkedCount} parked: ask for them with \`tickets.ts list --parked\`` };
    return { list: ord.renderList(ordT), buildable: ordT.filter(ord.isBuildable).map((t) => t.number), ...pk };
  },
  park: async () => (await mkLbl("parked", "d4c5f9"), edit("--add-label", "parked", { parked: true })),
  unpark: () => edit("--remove-label", "parked", { parked: false }),
  claim: () => edit("--add-assignee", "@me", { claimed: true }),
  read: async () => {
    const view = ghJson<any>("issue view", num, "--json", "number,title,body,labels,assignees,comments");
    const [i, open] = await Promise.all([view, openBlockers(num)]);
    const labels = pick(i.labels, "name");
    const a = { number: i.number, title: i.title, labels, assignees: pick(i.assignees, "login"), openBlockers: open };
    const b = { base: tk.baseOf(i.body), hasOutcomes: tk.hasOutcomes(i.body), stack: labels.includes("stack") };
    return { ...a, ...b, body: i.body, comments: pick(i.comments, "body") };
  },
  "send-back": async () => {
    const body = tk.sendBackComment(v.why ?? "", v.what ?? "");
    const { comments } = await ghJson<any>("issue view", num, "--json", "comments");
    const posted = comments.some((c: any) => c.body === body);
    if (!posted) await gh("issue comment", num, "--body", body);
    await gh("issue edit", num, ..."--add-label needs-planning --remove-label ready --remove-assignee @me".split(" "));
    return { ticket: +num, commented: !posted, prompt: tk.planPrompt(num, v.why ?? "", v.what ?? "") };
  },
  tag: () => ensureLabel(v.feature).then((label) => edit("--add-label", label, { label })),
  edit: () =>
    editTicket({
      ticket: num,
      title: v.title,
      bodyFile: v["body-file"],
      addLabel: v["add-label"],
      removeLabel: v["remove-label"],
      keepLabels: v["keep-labels"] === true,
    }),
  file: () => fileTicket({ ...v, bodyFile: v["body-file"], blockedBy: v["blocked-by"], stack: v.stack === true }),
  batch: () => batch(v.file),
};
const ok: Record<string, boolean> = { features: true, list: true, batch: !!v.file, tag: !!(num && v.feature) };
const numOk = ["park", "unpark", "read", "claim", "send-back", "edit"].includes(command) && !!num;
if (!(ok[command] || numOk || (command === "file" && v.title && v["body-file"] && v.feature))) throw new Error(USAGE);
print(await CMDS[command]());
