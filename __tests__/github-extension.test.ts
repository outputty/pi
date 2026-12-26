import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseGithubRemote, resolveGithubToken } from "../extensions/github/client.ts";
import { attachGithub } from "../extensions/github/index.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "../extensions/lib/deps.ts";

function createFakeOctokit() {
  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  const issues = new Map<
    number,
    {
      id: number;
      number: number;
      title: string;
      body: string;
      state: string;
      labels: Array<{ name: string }>;
      assignees: Array<{ login: string }>;
      html_url: string;
      created_at: string;
    }
  >([
    [
      10,
      {
        id: 10010,
        number: 10,
        title: "Existing ticket",
        body: "## Problem\nFix bug.\n\n## Assumptions\nNone\n\n## Solution\nWorks.\n\n### Outcomes\n- **Positive:** fixed.\n",
        state: "open",
        labels: [{ name: "needs-planning" }, { name: "feature:demo" }],
        assignees: [{ login: "dev" }],
        html_url: "https://github.com/o/r/issues/10",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
  ]);
  const prs = new Map<
    number,
    {
      number: number;
      head: { ref: string; sha: string };
      base: { ref: string };
      body: string;
      html_url: string;
      state: string;
      merged_at: string | null;
    }
  >([
    [
      201,
      {
        number: 201,
        head: { ref: "feat-L1", sha: "sha1" },
        base: { ref: "feature/foo" },
        body: "PR 1",
        html_url: "https://github.com/o/r/pull/201",
        state: "open",
        merged_at: null,
      },
    ],
    [
      202,
      {
        number: 202,
        head: { ref: "feat-L2", sha: "sha2" },
        base: { ref: "feat-L1" },
        body: "Closes #10\n\nPR 2",
        html_url: "https://github.com/o/r/pull/202",
        state: "open",
        merged_at: null,
      },
    ],
  ]);

  const octokit = {
    request: async (route: string, args: Record<string, unknown>) => {
      calls.push({ op: route, args });
      if (route.startsWith("GET ")) return { data: [] };
      return { data: {} };
    },
    rest: {
      issues: {
        listForRepo: async (args: Record<string, unknown>) => {
          calls.push({ op: "issues.listForRepo", args });
          return { data: [...issues.values()] };
        },
        get: async (args: { issue_number: number }) => {
          calls.push({ op: "issues.get", args });
          const hit = issues.get(args.issue_number);
          if (!hit) throw new Error(`Not found #${args.issue_number}`);
          return { data: hit };
        },
        listComments: async () => ({ data: [] }),
        createLabel: async (args: Record<string, unknown>) => {
          calls.push({ op: "issues.createLabel", args });
          return { data: {} };
        },
        create: async (args: { title: string; body: string; labels?: string[] }) => {
          calls.push({ op: "issues.create", args });
          const num = 134;
          const created = {
            id: 10134,
            number: num,
            title: args.title,
            body: args.body,
            state: "open",
            labels: (args.labels ?? []).map((name) => ({ name })),
            assignees: [],
            html_url: `https://github.com/o/r/issues/${num}`,
            created_at: "2026-01-02T00:00:00Z",
          };
          issues.set(num, created);
          return { data: created };
        },
        update: async (args: {
          issue_number: number;
          title?: string;
          body?: string;
          state?: string;
          labels?: string[];
        }) => {
          calls.push({ op: "issues.update", args });
          const cur = issues.get(args.issue_number)!;
          if (args.title !== undefined) cur.title = args.title;
          if (args.body !== undefined) cur.body = args.body;
          if (args.state !== undefined) cur.state = args.state;
          if (args.labels !== undefined) cur.labels = args.labels.map((name) => ({ name }));
          return { data: cur };
        },
        createComment: async (args: Record<string, unknown>) => {
          calls.push({ op: "issues.createComment", args });
          return { data: {} };
        },
      },
      pulls: {
        list: async (args: Record<string, unknown>) => {
          calls.push({ op: "pulls.list", args });
          return { data: [...prs.values()].filter((p) => p.state === "open") };
        },
        create: async (args: { base: string; head: string; title: string; body: string }) => {
          calls.push({ op: "pulls.create", args });
          const num = 203;
          const created = {
            number: num,
            head: { ref: args.head, sha: "sha3" },
            base: { ref: args.base },
            body: args.body,
            html_url: `https://github.com/o/r/pull/${num}`,
            state: "open",
            merged_at: null,
          };
          prs.set(num, created);
          return { data: created };
        },
        update: async (args: { pull_number: number; base?: string; title?: string; body?: string }) => {
          calls.push({ op: "pulls.update", args });
          const pr = prs.get(args.pull_number)!;
          if (args.base) pr.base.ref = args.base;
          if (args.body) pr.body = args.body;
          return { data: pr };
        },
        merge: async (args: { pull_number: number }) => {
          calls.push({ op: "pulls.merge", args });
          const pr = prs.get(args.pull_number)!;
          pr.state = "closed";
          pr.merged_at = "2026-01-03T00:00:00Z";
          return { data: { merged: true } };
        },
      },
    },
  };

  return { octokit: octokit as never, calls };
}

function createHarness() {
  const bus = createEventBus();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  for (const ev of Object.values(OUTPUTTY_EVENTS)) {
    bus.on(ev, (payload) => emitted.push({ event: ev, payload }));
  }
  const { octokit, calls } = createFakeOctokit();
  const tools = new Map<string, { execute: Function }>();
  const pi = {
    registerTool: (def: { name: string; execute: Function }) => {
      tools.set(def.name, def);
    },
  } as unknown as ExtensionAPI;

  const deps = {
    bus,
    respondBus: createEventBus(),
    subagents: { hasActive: () => false, count: () => 0, clear: () => {}, dispose: () => {} },
    config: { load: () => ({}) as never, invalidate: () => {} },
    piqado: { connect: async () => ({ ok: false, error: "offline" }) },
    steering: { resolveFile: () => "", read: () => [], write: () => {}, watch: () => () => {} },
    lsp: { start: async () => ({}) as never },
    github: { resolve: async () => ({ octokit, owner: "o", repo: "r" }) },
    env: {},
    getAgentDir: () => "/tmp",
    now: () => 1,
  } satisfies OutputtyDeps;

  attachGithub(pi, deps);
  return { tools, emitted, calls };
}

describe("extensions/github tools and auth", () => {
  test("resolveGithubToken prefers gh auth token and falls back to GITHUB_TOKEN", () => {
    assert.equal(
      resolveGithubToken({ GITHUB_TOKEN: "env-tok" }, () => "cli-tok\n"),
      "cli-tok",
    );
    assert.equal(
      resolveGithubToken({ GITHUB_TOKEN: "env-tok" }, () => ""),
      "env-tok",
    );
    assert.throws(() => resolveGithubToken({}, () => ""), /GitHub authentication required/);
  });

  test("parseGithubRemote handles HTTPS and SSH URLs", () => {
    assert.deepEqual(parseGithubRemote("https://github.com/outputty/pi.git"), { owner: "outputty", repo: "pi" });
    assert.deepEqual(parseGithubRemote("git@github.com:outputty/pi.git"), { owner: "outputty", repo: "pi" });
    assert.throws(() => parseGithubRemote("/tmp/local-repo"), /Cannot parse GitHub owner\/repo/);
  });

  test("github_ticket executes all 11 actions, enforces validation, and emits pi.events", async () => {
    const { tools, emitted, calls } = createHarness();
    const ticketTool = tools.get("github_ticket")!;
    const ctx = { cwd: "/tmp/repo" };

    // Reject ready ticket lacking Outcomes / Negative / with Files:
    const invalidCreate = await ticketTool.execute(
      "c0",
      {
        action: "create",
        title: "Remove legacy wrapper",
        body: "## Problem\nRemove legacy wrapper.\n\n## Assumptions\nNone\n\n## Solution\nNew.\n\n### Outcomes\n- **Positive:** works.\n",
        feature: "feature/foo",
      },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(invalidCreate.isError, true);
    assert.match(invalidCreate.details.error, /must include Negative outcomes/);

    // Valid create -> emits action + created
    const created = await ticketTool.execute(
      "c1",
      {
        action: "create",
        title: "Add sync",
        body: "## Problem\nNeed sync.\n\n## Assumptions\nNone\n\n## Solution\nSync.\n\n### Outcomes\n- **Positive:** synced.\n",
        feature: "feature/foo",
      },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(created.details.number, 134);
    assert.deepEqual(created.details.labels, ["ready", "feature:foo"]);

    // List & view
    const listed = await ticketTool.execute("c2", { action: "list" }, undefined, undefined, ctx);
    assert.ok(Array.isArray(listed.details.tickets));
    const viewed = await ticketTool.execute("c3", { action: "view", number: 134 }, undefined, undefined, ctx);
    assert.equal(viewed.details.number, 134);

    // Halt -> unhalt -> ready -> edit -> block -> close -> reopen -> batch
    const halted = await ticketTool.execute(
      "c4",
      { action: "halt", number: 134, reason: "Spec question" },
      undefined,
      undefined,
      ctx,
    );
    assert.ok(halted.details.labels.includes("needs-planning"));
    const unhalted = await ticketTool.execute("c5", { action: "unhalt", number: 134 }, undefined, undefined, ctx);
    assert.ok(unhalted.details.labels.includes("ready"));
    const readied = await ticketTool.execute("c6", { action: "ready", number: 10 }, undefined, undefined, ctx);
    assert.ok(readied.details.labels.includes("ready"));
    const edited = await ticketTool.execute(
      "c7",
      { action: "edit", number: 134, title: "Updated sync" },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(edited.details.title, "Updated sync");
    const blocked = await ticketTool.execute(
      "c8",
      { action: "block", number: 134, blockedBy: [10], reason: "Waiting on #10" },
      undefined,
      undefined,
      ctx,
    );
    assert.deepEqual(blocked.details.blockedBy, [10]);
    assert.ok(
      calls.some(
        (c) =>
          c.op === "POST /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by" &&
          c.args.issue_number === 134 &&
          c.args.issue_id === 10010,
      ),
    );
    const closed = await ticketTool.execute("c9", { action: "close", number: 134 }, undefined, undefined, ctx);
    assert.equal(closed.details.state, "closed");
    const reopened = await ticketTool.execute("c10", { action: "reopen", number: 134 }, undefined, undefined, ctx);
    assert.equal(reopened.details.state, "open");
    const batched = await ticketTool.execute(
      "c11",
      { action: "batch", operations: [{ action: "close", number: 134 }] },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(batched.details.count, 1);

    assert.ok(emitted.some((e) => e.event === OUTPUTTY_EVENTS.GITHUB_TICKET_CREATED));
    assert.ok(emitted.some((e) => e.event === OUTPUTTY_EVENTS.GITHUB_TICKET_HALTED));
    assert.ok(emitted.some((e) => e.event === OUTPUTTY_EVENTS.GITHUB_TICKET_CLOSED));
  });

  test("github_pr_stack executes chain, publish, and bottom-up stacked merge", async () => {
    const { tools, emitted, calls } = createHarness();
    const prTool = tools.get("github_pr_stack")!;
    const ctx = { cwd: "/tmp/repo" };

    const chained = await prTool.execute(
      "p1",
      { action: "chain", base: "feature/foo", top: "feat-L2" },
      undefined,
      undefined,
      ctx,
    );
    assert.deepEqual(
      chained.details.chain.map((p: { number: number }) => p.number),
      [201, 202],
    );

    const published = await prTool.execute(
      "p2",
      {
        action: "publish",
        base: "feature/foo",
        below: "feat-L2",
        branch: "feat-L3",
        title: "Layer 3",
        body: "L3",
        stack: true,
        layer: 3,
      },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(published.details.pr, 203);
    assert.deepEqual(published.details.chain, [201, 202, 203]);

    const merged = await prTool.execute(
      "p3",
      { action: "merge", pr: 203, stack: true, into: "feature/foo" },
      undefined,
      undefined,
      ctx,
    );
    assert.deepEqual(merged.details.mergedPrs, [201, 202, 203]);
    assert.deepEqual(merged.details.closed, [10]);
    assert.ok(
      calls.some((c) => c.op === "pulls.update" && c.args.pull_number === 202 && c.args.base === "feature/foo"),
    );
    assert.ok(emitted.some((e) => e.event === OUTPUTTY_EVENTS.GITHUB_PR_STACK_MERGED));
  });
});
