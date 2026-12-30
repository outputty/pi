import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = join(ROOT, "cli/build");
const SKILLS_LIB = join(ROOT, "cli/lib");
const GITHUB_EXT = join(ROOT, "extensions/github");
const HERDR = join(ROOT, "cli/herdr");
const load = (path) => import(path);
const node = (script, args, options = {}) =>
  execFileSync("node", [script, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });

function tempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, git };
}

describe("the herdr session script starts each case by its rules without hardcoding models", () => {
  const session = (args, cwd = ROOT) =>
    JSON.parse(node(join(HERDR, "session.ts"), [...args, "--dry-run", "--repo", "shop"], { cwd }));

  test("plan, build, orchestrator, research, and proto omit --model/--thinking by default and honor .pi/setup.json", async () => {
    const startedPlan = session([
      "plan",
      "--ticket",
      "1769",
      "--why",
      "a ruling is open",
      "--what",
      "decide it",
      "--agents",
      "x",
    ]);
    assert.equal(startedPlan.kind, "pi");
    assert.equal(startedPlan.name, "plan-1769");
    assert.equal(startedPlan.worktree, "plan-1769");
    assert.deepEqual(startedPlan.args, ["--name", "plan-1769", "--model", "helium"]);
    assert.equal(startedPlan.prompt, "/skill:plan 1769 Why: a ruling is open. What: decide it.");

    const lib = await load(join(HERDR, "lib/plan-session.ts"));
    assert.deepEqual(
      lib.piArgs(lib.planSession({ case: "plan", ticket: "1769", why: "a", what: "b" }, "shop", [], {})),
      ["--name", "plan-1769"],
    );

    const emptyDir = mkdtempSync(join(tmpdir(), "empty-ticket-"));
    writeFileSync(join(emptyDir, "t.json"), JSON.stringify({ title: "T", body: "", comments: [] }));
    assert.throws(
      () => session(["plan", "--ticket", "1769", "--agents", "x", "--ticket-file", join(emptyDir, "t.json")]),
      /needs --why and --what/,
    );

    const startedBuild = session([
      "build",
      "--ticket",
      "5",
      "--feature",
      "feature/x",
      "--go-ahead",
      "--agents",
      "shop-builder-1,shop-orchestrator",
    ]);
    assert.equal(startedBuild.name, "shop-builder-2");
    assert.equal(startedBuild.placement, "agents");
    assert.equal(startedBuild.worktree, "ticket-5");
    assert.deepEqual(startedBuild.args, ["--name", "shop-builder-2"]);
    assert.equal(startedBuild.prompt, "/skill:build 5 Feature branch: feature/x GO-AHEAD feature/x");

    // Repo .pi/setup.json configures per-role models and thinking cleanly via planSession + setup.ts.
    const setup = {
      models: {
        orchestrator: "openai/gpt-5-mini",
        builder: "anthropic/claude-opus",
        builderFast: "openai/gpt-5",
        planner: "anthropic/claude-sonnet",
        researcher: "openai/o3",
        proto: "openai/gpt-5-mini",
        thinking: { builder: "medium", researcher: "high" },
      },
    };
    assert.deepEqual(
      lib.piArgs(
        lib.planSession(
          { case: "build", ticket: "5", feature: "feature/x", complexity: "standard" },
          "shop",
          [],
          setup,
        ),
      ),
      ["--name", "shop-builder-1", "--model", "openai/gpt-5", "--thinking", "medium"],
    );
    assert.deepEqual(
      lib.piArgs(
        lib.planSession({ case: "build", ticket: "5", feature: "feature/x", complexity: "high" }, "shop", [], setup),
      ),
      ["--name", "shop-builder-1", "--model", "anthropic/claude-opus", "--thinking", "medium"],
    );
    // Explicit thinking.builderFast wins for simple/standard while high keeps thinking.builder.
    const tieredSetup = {
      models: {
        ...setup.models,
        thinking: { builder: "high", builderFast: "low" },
      },
    };
    assert.deepEqual(
      lib.piArgs(
        lib.planSession(
          { case: "build", ticket: "5", feature: "feature/x", complexity: "simple" },
          "shop",
          [],
          tieredSetup,
        ),
      ),
      ["--name", "shop-builder-1", "--model", "openai/gpt-5", "--thinking", "low"],
    );
    const orch = lib.planSession({ case: "orchestrator" }, "shop", [], setup);
    assert.deepEqual(lib.piArgs(orch), ["--name", "shop-orchestrator", "--model", "openai/gpt-5-mini"]);
    assert.match(orch.prompt, /needs-planning.*plain-English blocker summary/);
    assert.deepEqual(lib.piArgs(lib.planSession({ case: "research", slug: "c", topic: "cache" }, "shop", [], setup)), [
      "--name",
      "research-c",
      "--model",
      "openai/o3",
      "--thinking",
      "high",
    ]);
    assert.deepEqual(lib.piArgs(lib.planSession({ case: "proto", slug: "p", idea: "x" }, "shop", [], setup)), [
      "--name",
      "proto-p",
      "--model",
      "openai/gpt-5-mini",
    ]);
    assert.throws(() => session(["build-loop", "--feature", "feature/x", "--agents", "x"]), /unknown case build-loop/);
  });

  test("a plan tab forked from a headless planner's run starts pi with --fork", () => {
    const started = session(["plan", "--ticket", "2145", "--fork", "/runs/planner/session.jsonl", "--agents", "x"]);
    assert.equal(started.name, "plan-2145");
    assert.equal(started.placement, "tab");
    assert.deepEqual(started.args, [
      "--name",
      "plan-2145",
      "--model",
      "helium",
      "--fork",
      "/runs/planner/session.jsonl",
    ]);
    assert.equal(started.prompt, "/skill:plan 2145 resume");
  });

  test("there is no question case: a builder asks in its own pane", () => {
    assert.throws(() => session(["question", "--agents", "x"]), /unknown case question/);
  });

  test("a plan for a ticket takes its Why and What from the ticket, so its prompt is never bare", async () => {
    const lib = await load(join(HERDR, "lib/plan-session.ts"));
    const marked = {
      title: "T",
      body: "",
      comments: [{ body: "hi" }, { body: "needs-planning:\n**Why:** a ruling is open\n**What:** decide it" }],
    };
    assert.deepEqual(lib.reasonFromTicket(marked), { why: "a ruling is open", what: "decide it" });
    const plain = { title: "Cursor paths", body: "## Problem\n\nA nested path is refused.\n", comments: [] };
    assert.deepEqual(lib.reasonFromTicket(plain), { why: "Cursor paths", what: "A nested path is refused." });
    assert.equal(lib.reasonFromTicket({ title: "T", body: "", comments: [] }), null);
    const dir = mkdtempSync(join(tmpdir(), "ticket-"));
    writeFileSync(join(dir, "t.json"), JSON.stringify(marked));
    const started = session(["plan", "--ticket", "9", "--ticket-file", join(dir, "t.json"), "--agents", "x"]);
    assert.equal(started.prompt, "/skill:plan 9 Why: a ruling is open. What: decide it.");
  });

  test("a planning session never starts a build", async () => {
    const lib = await load(join(HERDR, "lib/plan-session.ts"));
    assert.throws(() => lib.forbidBuildFrom("build", "plan-1769"), /never starts a build/);
    for (const own of ["shop-builder-1", "shop-orchestrator", "shop", undefined]) lib.forbidBuildFrom("build", own);
    lib.forbidBuildFrom("plan", "plan-1769");
  });

  test("a session whose agent exists is not started again", () => {
    assert.equal(session(["orchestrator", "--agents", "shop-orchestrator"]).status, "exists");
  });

  test("a plan session with --base records the target base branch and includes it in the prompt", () => {
    const started = session([
      "plan",
      "--slug",
      "dedup-audit",
      "--base",
      "feature/consistency-pass",
      "--idea",
      "audit dedup plugins",
      "--agents",
      "x",
    ]);
    assert.equal(started.base, "feature/consistency-pass");
    assert.equal(started.worktree, "plan-dedup-audit");
    assert.equal(started.prompt, "/skill:plan Base: feature/consistency-pass. audit dedup plugins");
  });
});

describe("the build scripts read state and do only what is missing", () => {
  test("a stack's chain, its base and its restack plan come from the PRs' own base branches", async () => {
    const chain = await load(join(BUILD, "lib/chain.ts"));
    const prs = [
      { number: 3, headRefName: "l3", baseRefName: "l2" },
      { number: 1, headRefName: "l1", baseRefName: "feature/x" },
      { number: 2, headRefName: "l2", baseRefName: "l1" },
    ];
    assert.deepEqual(
      chain.chainFrom(prs, "l3", "feature/x").map((pr) => pr.number),
      [1, 2, 3],
    );
    assert.equal(chain.bottomBase(prs, "l3"), "feature/x");
    // The feature branch has its own open PR into main (#2041), so a stack merge walked onto main and refused (#2259).
    const withFeaturePr = [...prs, { number: 9, headRefName: "feature/x", baseRefName: "main" }];
    assert.equal(chain.bottomBase(withFeaturePr, "l3"), "main");
    assert.equal(chain.bottomBase(withFeaturePr, "l3", "feature/x"), "feature/x");
    assert.deepEqual(chain.restackPlan(chain.chainFrom(prs, "l3", "feature/x"), "l1"), [
      { branch: "l2", onto: "l1" },
      { branch: "l3", onto: "l2" },
    ]);
    assert.throws(() => chain.chainFrom(prs, "l3", "main"), /no open PR for branch feature\/x/);
    chain.requireLayerOnChain(chain.chainFrom(prs, "l3", "feature/x"), 3);
    // Layer 2 opened on the feature branch, as #2093 was, is no stack.
    const opened = [{ number: 5, headRefName: "l2", baseRefName: "feature/x" }];
    assert.throws(
      () => chain.requireLayerOnChain(chain.chainFrom(opened, "l2", "feature/x"), 2),
      /layer 2 has 0 open layer PR\(s\) under it, not 1/,
    );
  });

  test("a PR body in the template's shape passes, and one missing a part is refused by name before anything is pushed", async () => {
    const layer = await load(join(BUILD, "layer.ts"));
    const templateBody = readFileSync(join(ROOT, ".github/PULL_REQUEST_TEMPLATE.md"), "utf8");
    assert.deepEqual(layer.missingParts(templateBody), []);
    assert.deepEqual(layer.missingParts(templateBody.replace("How to verify:", "### How to verify:")), []);
    // #2336's body, as a builder wrote it.
    const short = "Closes #2315\n\n## Solution\nEach engine subpath exports its settings type.";
    assert.deepEqual(layer.missingParts(short), [
      "## Problem",
      "## Assumptions",
      "How to verify:",
      "## Attempted",
      "## Next",
    ]);
    const dir = mkdtempSync(join(tmpdir(), "pr-body-"));
    writeFileSync(join(dir, "pr.md"), short);
    assert.throws(
      () =>
        node(
          join(BUILD, "layer.ts"),
          ["publish", "--base", "main", "--title", "t", "--body-file", join(dir, "pr.md")],
          { cwd: dir },
        ),
      /lacks ## Problem, ## Assumptions, How to verify:, ## Attempted, ## Next/,
    );
  });

  test("layer.ts publish, merge, and closeTicket execute git/gh cleanly and reject unpushed or failing receipts", async () => {
    const layer = await load(join(BUILD, "layer.ts"));
    const verify = await load(join(BUILD, "lib/verify.ts"));
    assert.equal(layer.ticketClosedBy("Fix.\n\nCloses #1575 <!-- top PR only -->"), 1575);
    assert.equal(layer.ticketClosedBy("resolves #12"), 12);
    assert.equal(layer.ticketClosedBy("Mentions #9 only"), null);

    const { dir, git } = tempRepo();
    const head = verify.headShaOf(dir);
    assert.throws(
      () => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: "deadbeef" }),
      /local HEAD differs from remote PR head/,
    );
    verify.updateReceipt(dir, { ok: true, tested: false });
    assert.throws(
      () => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: head }),
      /last verification on HEAD failed/,
    );

    // Full CLI merge with local mock GitHub API verifying Octokit PR merge & ticket close.
    const origin = mkdtempSync(join(tmpdir(), "layer-origin-"));
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git("remote", "add", "origin", "https://github.com/o/r.git");
    git("checkout", "-q", "-b", "feat/l1");
    writeFileSync(join(dir, "a.txt"), "changed\n");
    git("add", "a.txt");
    git("commit", "-q", "-m", "feat");
    const l1Head = verify.headShaOf(dir);
    verify.updateReceipt(dir, { ok: true, typechecked: true, tested: true });

    mkdirSync(join(dir, "tmp"), { recursive: true });
    const bodyFile = join(dir, "tmp/pr.md");
    writeFileSync(
      bodyFile,
      readFileSync(join(ROOT, ".github/PULL_REQUEST_TEMPLATE.md"), "utf8").replace("Closes #", "Closes #42\n"),
    );
    const validPrBody = readFileSync(bodyFile, "utf8");
    const apiCalls: string[] = [];
    const server = createServer((req, res) => {
      apiCalls.push(`${req.method} ${req.url}`);
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url?.startsWith("/repos/o/r/pulls")) {
        res.end(
          JSON.stringify([
            {
              number: 88,
              head: { ref: "feat/l1", sha: l1Head },
              base: { ref: "feature/x" },
              body: validPrBody,
              html_url: "https://github.com/o/r/pull/88",
            },
          ]),
        );
      } else if (req.method === "GET" && req.url === "/repos/o/r/issues/42") {
        res.end(JSON.stringify({ number: 42, state: "open" }));
      } else {
        res.end(JSON.stringify({ merged: true, state: "closed" }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const bin = mkdtempSync(join(tmpdir(), "layer-gh-"));
      writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n");
      chmodSync(join(bin, "gh"), 0o755);
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_TOKEN: "test-token",
        GITHUB_API_URL: `http://127.0.0.1:${port}`,
      };
      const { stdout } = await execFileAsync("node", [join(BUILD, "layer.ts"), "merge", "88"], {
        cwd: dir,
        env,
        encoding: "utf8",
      });
      const merged = JSON.parse(stdout);
      assert.deepEqual(merged, { merged: 88, into: "feature/x", closed: [42] });
      assert.ok(apiCalls.some((c) => c === "PUT /repos/o/r/pulls/88/merge"));
      assert.ok(apiCalls.some((c) => c === "PATCH /repos/o/r/issues/42"));
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(origin, { recursive: true, force: true });
    }
  });

  test("the ledger keeps one line per ticket, in ticket order, and rewrites its section of a PR body", async () => {
    const ledger = await load(join(BUILD, "ledger.ts"));
    let text = ledger.upsertLine("", 9, "second");
    text = ledger.upsertLine(text, 3, "first");
    text = ledger.upsertLine(text, 9, "second, revised");
    assert.equal(text, "- #3 first\n- #9 second, revised\n");
    assert.equal(ledger.replaceSection("Body\n", "Built", text), "Body\n\n## Built\n\n" + text);
    assert.equal(
      ledger.replaceSection("Body\n\n## Built\n\nold\n\n## Next\n\nx\n", "Built", text),
      "Body\n\n## Built\n\n" + text + "\n## Next\n\nx\n",
    );
  });

  test("drift.ts is removed and ticket-body.ts parses Base, coarse Area tags, and Outcomes cleanly", async () => {
    assert.equal(existsSync(join(BUILD, "drift.ts")), false);
    const body = await load(join(BUILD, "lib/ticket-body.ts"));
    const text = [
      "## Problem",
      "",
      "Rewrite query engine.",
      "",
      "### Outcomes",
      "",
      "- **Positive:** `query()` returns typed rows.",
      "- **Negative:** legacy cursor bridge is eliminated.",
      "",
      "## Next",
      "",
      "- Area: `engine/sql`, `CLI` (non-binding hint)",
      "- Base: `feature/kernel`",
    ].join("\n");
    assert.deepEqual(body.areasIn(text), ["engine/sql", "cli"]);
    assert.match(body.outcomesIn(text), /Positive:.*typed rows/);
    assert.match(body.outcomesIn(text), /Negative:.*cursor bridge/);
    assert.equal(body.baseOf(text), "feature/kernel");
    assert.equal(body.baseOf("no base"), "main");
    assert.equal(body.draftedAgainst, undefined);
    assert.equal(body.pathsIn, undefined);
    assert.equal(body.classifyPath, undefined);
    assert.equal(body.staleReasons, undefined);
  });
});

describe("the tracker scripts order tickets, refuse a blank send-back and label each ticket with its feature", () => {
  const ticket = (number, extra) => ({
    number,
    title: "t" + number,
    createdAt: "2026-0" + number,
    labels: ["ready"],
    assignees: [],
    openBlockers: [],
    prs: [],
    ...extra,
  });

  test("buildable tickets come first by priority", async () => {
    const order = await load(join(GITHUB_EXT, "ticket-body.ts"));
    const tickets = [
      ticket(1, { labels: ["ready", "priority:low"] }),
      ticket(2, { labels: [] }),
      ticket(3, { labels: ["ready", "priority:high"] }),
      ticket(4, { openBlockers: [9] }),
      ticket(5),
    ];
    assert.deepEqual(
      order.orderTickets(tickets).map((entry) => entry.number),
      [3, 5, 1, 4, 2],
    );
    assert.equal(order.statusOf(tickets[3]), "blocked by #9");
    assert.equal(order.statusOf(tickets[2]), "buildable · priority:high");
  });

  test("a send-back needs both parts, and a plan prompt carries them", async () => {
    const body = await load(join(GITHUB_EXT, "ticket-body.ts"));
    assert.throws(() => body.sendBackComment("a reason", "  "), /needs a Why and a What/);
    assert.equal(body.sendBackComment("r.", "w."), "needs-planning:\n**Why:** r.\n**What:** w.");
    assert.equal(body.planPrompt("7", "r.", "w"), "/skill:plan 7 Why: r. What: w.");
    assert.equal(body.baseOf("- Base: `prototype/x`"), "prototype/x");
    assert.equal(body.baseOf("no base"), "main");
  });

  test("a minimal rewrite-first ticket files ready on its Outcomes, and the build reads its Base and Area", async () => {
    const ticket = await load(join(GITHUB_EXT, "ticket-body.ts"));
    const build = await load(join(ROOT, "cli/build/lib/ticket-body.ts"));
    const minimal =
      "## Problem\n\nA read declares bad rows with validation().\n\n## Assumptions\n\nNone\n\n## Solution\n\n```ts\nread().validation()\n// => bad rows rejected\n```\n\n### Outcomes\n\n- **Positive:** bad rows are reported via validation().\n\n### Decisions\n\nNone\n\n## Attempted\n\nNone\n\n## Next\n\n- Area: `kernel/validation`\n- Base: `feature/x`\n";
    assert.equal(ticket.labelFor(minimal), "ready");
    assert.ok(ticket.hasOutcomes(minimal));
    assert.equal(ticket.baseOf(minimal), "feature/x");
    assert.equal(build.baseOf(minimal), "feature/x");
    assert.deepEqual(build.areasIn(minimal), ["kernel/validation"]);
    // An Outcomes list with no bullet is refused.
    assert.throws(
      () => ticket.labelFor(minimal.replace("- **Positive:** bad rows are reported via validation().", "")),
      /needs its Outcomes/,
    );
    // Draft-time patch anchors (Files: / Drafted against:) are refused.
    assert.throws(
      () => ticket.labelFor(`${minimal}- Files: \`src/kernel/at-run.ts\`\n`),
      /remove draft-time Files: and Drafted against:/,
    );
    assert.throws(
      () => ticket.labelFor(`${minimal}- Drafted against: \`52021fa7b\`\n`),
      /remove draft-time Files: and Drafted against:/,
    );
  });

  test("a ticket files ready when settled, needs-planning when it lists open questions, and a stub or the bare template is refused", async () => {
    const ticket = await load(join(GITHUB_EXT, "ticket-body.ts"));
    const template = readFileSync(join(ROOT, "templates/ISSUE_TEMPLATE/task.md"), "utf8");
    assert.throws(() => ticket.labelFor(template), /needs its Outcomes/);
    const settled =
      "## Problem\n\nx\n\n## Assumptions\n\nNone\n\n## Solution\n\ny\n\n### Outcomes\n\n- **Positive:** `laygo rows` prints 2 rows.\n\n## Next\n\n- Area: `cli`\n- Base: `main`\n";
    assert.equal(ticket.labelFor(settled), "ready");
    assert.equal(ticket.labelFor(settled.replace("None", "None open.")), "ready");
    const open = settled.replace("None", "- Which key does the child take?");
    assert.equal(ticket.labelFor(open), "needs-planning");
    assert.deepEqual(ticket.openQuestions(open), ["Which key does the child take?"]);
    // A ticket in the old shape, with no Outcomes section, is refused.
    assert.throws(() => ticket.labelFor(settled.replace("### Outcomes", "### Done when")), /needs its Outcomes/);
  });

  test("refactor/replacement tickets are refused ready without conceptual Negative outcomes", async () => {
    const ticket = await load(join(GITHUB_EXT, "ticket-body.ts"));
    const baseRefactor = (outcomes: string) =>
      `## Problem\n\nDecouple plugin engine and dissolve dual-stack splice bridge.\n\n## Assumptions\n\nNone\n\n## Solution\n\nNew classless stack.\n\n### Outcomes\n\n${outcomes}\n\n## Next\n\n- Area: \`engine/plugins\`\n- Base: \`main\`\n`;
    // Positive-only outcomes cannot file a refactor ticket as ready.
    assert.throws(
      () => ticket.labelFor(baseRefactor("- **Positive:** new classless stack handles plugin hooks.")),
      /must include Negative outcomes/,
    );
    assert.throws(
      () => ticket.labelFor(baseRefactor("- **Positive:** works.\n- **Negative:** None")),
      /must include Negative outcomes/,
    );
    assert.throws(
      () =>
        ticket.labelFor(
          "## Problem\n\nx\n\n## Assumptions\n\nNone\n\n## Solution\n\ny\n\n### Outcomes\n\n- **Positive:** new wrapper responds.\n",
          "Replace legacy fluent API with wrapper",
        ),
      /must include Negative outcomes/,
    );
    // General updates/switches/deletions of existing config, flags, handlers, or code also require Negative outcomes.
    assert.throws(
      () =>
        ticket.labelFor(
          "## Problem\n\nUpdate config format from outputty.json to setup.json.\n\n## Assumptions\n\nNone\n\n## Solution\n\nsetup.json loads.\n\n### Outcomes\n\n- **Positive:** setup.json loads cleanly.\n",
        ),
      /must include Negative outcomes/,
    );
    assert.equal(
      ticket.labelFor(
        "## Problem\n\nUpdate config format from outputty.json to setup.json.\n\n## Assumptions\n\nNone\n\n## Solution\n\nsetup.json loads.\n\n### Outcomes\n\n- **Positive:** setup.json loads cleanly.\n- **Negative:** legacy outputty.json reader and fallback are completely removed.\n",
      ),
      "ready",
    );
    assert.equal(
      ticket.labelFor(
        baseRefactor(
          "- **Positive:** plugins run on the classless pipeline.\n- **Negative:** AsyncLocalStorage and dual-stack splice bridge cease to exist.",
        ),
      ),
      "ready",
    );
    // Open questions still file needs-planning, and non-refactor UI bugs mentioning "delete" are not falsely flagged.
    assert.equal(
      ticket.labelFor(baseRefactor("- **Positive:** works.").replace("None", "- Keep option A or B?")),
      "needs-planning",
    );
    assert.equal(
      ticket.labelFor(
        "## Problem\n\nFix delete button crash in user settings.\n\n## Assumptions\n\nNone\n\n## Solution\n\nClicking delete succeeds.\n\n### Outcomes\n\n- **Positive:** clicking delete removes the item cleanly.\n",
      ),
      "ready",
    );
  });
  test("show me tickets lists the features with a buildable ticket now, the most buildable first", async () => {
    const order = await load(join(GITHUB_EXT, "ticket-body.ts"));
    const tickets = [
      ticket(1, { labels: ["ready", "feature:kernel"] }),
      ticket(2, { labels: ["ready", "feature:kernel"], openBlockers: [1] }),
      ticket(3, { labels: ["ready", "feature:cli"] }),
      ticket(4, { labels: ["ready", "feature:cli"] }),
      ticket(5, { labels: ["needs-planning", "feature:docs"] }),
      ticket(6, { labels: ["ready"] }),
    ];
    const { features, waiting } = order.unblockedFeatures(tickets);
    assert.deepEqual(order.renderFeatures(features).split("\n\n"), [
      "1. feature/cli   2 buildable of 2 open",
      "2. feature/kernel   1 buildable of 2 open · 1 blocked",
      "3. no feature label   1 buildable of 1 open",
    ]);
    // feature/docs has nothing buildable now, so it is only counted.
    assert.equal(waiting, 1);
  });

  test("a ticket is labelled with the feature it targets, and filing refuses one without it", async () => {
    const ticket = await load(join(GITHUB_EXT, "ticket-body.ts"));
    assert.equal(ticket.featureLabel("feature/consistency-pass"), "feature:consistency-pass");
    assert.throws(() => ticket.featureLabel("feature/"), /needs the feature it targets/);
    // computeEditLabels automatically flips needs-planning/parked -> ready when edited body is settled, and ready -> needs-planning when assumptions are open.
    assert.deepEqual(ticket.computeEditLabels(["needs-planning", "feature:x"], "ready"), {
      add: ["ready"],
      remove: ["needs-planning"],
    });
    assert.deepEqual(ticket.computeEditLabels(["needs-planning", "parked"], "ready"), {
      add: ["ready"],
      remove: ["needs-planning", "parked"],
    });
    assert.deepEqual(ticket.computeEditLabels(["ready", "feature:x"], "ready"), { add: [], remove: [] });
    assert.deepEqual(ticket.computeEditLabels(["ready", "feature:x"], "needs-planning"), {
      add: ["needs-planning"],
      remove: ["ready"],
    });
    assert.deepEqual(ticket.computeEditLabels(["needs-planning"], "ready", { keepLabels: true }), {
      add: [],
      remove: [],
    });
    assert.deepEqual(ticket.computeEditLabels(["needs-planning"], "ready", { addLabels: ["needs-planning"] }), {
      add: ["needs-planning"],
      remove: [],
    });
  });
});

describe("the build picks tickets by facts a script reads", () => {
  test("each ticket is one builder; one sharing an overlapping Area with a ticket started before it waits, and it says why it skips the rest", async () => {
    const { areasOverlap, orchestratePick } = await load(join(BUILD, "lib/pick.ts"));
    assert.equal(areasOverlap("engine", "engine/sql"), true);
    assert.equal(areasOverlap("engine/sql", "engine"), true);
    assert.equal(areasOverlap("engine/sql", "engine/sql"), true);
    assert.equal(areasOverlap("engine/sql", "engine/cache"), false);
    const ticket = (number, over = {}) => ({
      number,
      closed: false,
      onFeature: false,
      openBlockers: [],
      areas: ["area-" + number],
      ...over,
    });
    const picked = orchestratePick([
      ticket(1, { areas: ["engine"] }),
      ticket(2, { areas: ["engine/sql"] }),
      ticket(3, { closed: true }),
      ticket(4, { openBlockers: [9] }),
      ticket(5, { onFeature: true }),
      ticket(6, { areas: ["cli"] }),
      ticket(7, { areas: [] }),
    ]);
    assert.deepEqual(picked.take, [1, 6, 7]);
    assert.equal(picked.batches, undefined);
    assert.deepEqual(
      picked.skip.map((entry) => [entry.ticket, entry.reason, entry.why]),
      [
        [2, "overlap", "area engine/sql overlaps with #1, which starts first"],
        [3, "done", "closed, or its PR merged into the feature branch"],
        [4, "blocked", "open blockers #9"],
        [5, "done", "closed, or its PR merged into the feature branch"],
      ],
    );
  });
});

describe("every script a skill names exists", () => {
  test("the build skill names only scripts that sit in a scripts or references folder", () => {
    const folders = [BUILD, HERDR];
    const docDirs = [join(ROOT, "skills/build")];
    const files = docDirs.flatMap((dir) =>
      [
        join(dir, "SKILL.md"),
        ...(existsSync(join(dir, "references"))
          ? readdirSync(join(dir, "references"))
              .filter((entry) => entry.endsWith(".md"))
              .map((entry) => join(dir, "references", entry))
          : []),
      ].filter((path) => existsSync(path)),
    );
    const known = new Set(folders.flatMap((folder) => readdirSync(folder)));
    const named = new Set(
      files.flatMap((path) => [...readFileSync(path, "utf8").matchAll(/\b([\w-]+\.ts)\b/g)].map((match) => match[1])),
    );
    assert.deepEqual(
      [...named].filter((name) => !known.has(name)),
      [],
    );
  });
});

describe("the build classifies a ticket", () => {
  test("each classification is kept in the git directory, so a later build can count review verdicts by rating", async () => {
    const { recordClassification } = await load(join(BUILD, "classify.ts"));
    const dir = mkdtempSync(join(tmpdir(), "classify-log-"));
    const result = {
      stack: true,
      lines: 1800,
      layers: [
        { title: "a", complexity: "high" },
        { title: "b", complexity: "simple" },
      ],
      source: "classifier",
    };
    recordClassification(dir, "2192", result, "2026-12-12T10:00:00Z");
    recordClassification(
      dir,
      "2156",
      { ...result, stack: false, layers: [{ title: "c", complexity: "standard" }] },
      "2026-12-12T11:00:00Z",
    );
    const lines = readFileSync(join(dir, "outputty-feed", "classify.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(lines[0], {
      at: "2026-12-12T10:00:00Z",
      ticket: 2192,
      stack: true,
      lines: 1800,
      layers: ["high", "simple"],
      source: "classifier",
    });
    assert.deepEqual(lines[1].layers, ["standard"]);
  });

  test("labels win over the classifier, and a ticket that is not stacked has one layer", async () => {
    const classify = await load(join(BUILD, "classify.ts"));
    const answer = {
      stack: true,
      lines: 2400,
      layers: [
        { title: "a", complexity: "simple" },
        { title: "b", complexity: "standard" },
      ],
      reason: "r",
    };
    classify.assertClassification(answer);
    assert.deepEqual(
      classify.applyLabels(answer, [{ name: "high" }]).layers.map((layer) => layer.complexity),
      ["high", "high"],
    );
    const single = classify.applyLabels(answer, [{ name: "no-stack" }]);
    assert.deepEqual(
      [single.stack, single.layers, single.source],
      [false, [{ title: "whole ticket", complexity: "standard" }], "label no-stack"],
    );
    assert.throws(
      () => classify.assertClassification({ stack: false, lines: 10, layers: [answer.layers[0], answer.layers[1]] }),
      /one layer/,
    );
  });

  test("a change of at most 1000 lines is one PR, and a larger one has at most one layer per 600 lines, unless labelled stack", async () => {
    const classify = await load(join(BUILD, "classify.ts"));
    const layers = ["a", "b", "c", "d", "e", "f"].map((title) => ({
      title,
      complexity: title === "e" ? "high" : "simple",
    }));
    const small = classify.applySize({ stack: true, lines: 300, layers, reason: "r" }, []);
    assert.deepEqual([small.stack, small.layers], [false, [{ title: "whole ticket", complexity: "high" }]]);
    const large = classify.applySize({ stack: true, lines: 1500, layers, reason: "r" }, []);
    assert.deepEqual(large.layers, [
      { title: "a; b", complexity: "simple" },
      { title: "c; d", complexity: "simple" },
      { title: "e; f", complexity: "high" },
    ]);
    assert.equal(
      classify.applySize({ stack: true, lines: 300, layers, reason: "r" }, [{ name: "stack" }]).layers.length,
      6,
    );
  });

  test("classifyIssue deterministically classifies from metadata, labels, and area/line heuristics and logs to classify.jsonl", async () => {
    const { classifyIssue } = await load(join(BUILD, "classify.ts"));
    const base = mkdtempSync(join(tmpdir(), "classify-det-"));
    const commonDir = join(base, ".git");

    // Ticket body Complexity metadata sets complexity with source "metadata".
    const stamped = classifyIssue({
      ticket: 98,
      issue: {
        title: "Tighten check",
        body: "- **Complexity**: `simple`\n\n## Next\n- Area: `engine/a`, `engine/b`\n- Base: `main`\n",
        labels: [],
      },
      commonDir,
    });
    assert.equal(stamped.stack, false);
    assert.equal(stamped.lines, 400);
    assert.equal(stamped.source, "metadata");
    assert.deepEqual(stamped.layers, [{ title: "whole ticket", complexity: "simple" }]);

    // Without metadata, file/line heuristic estimates lines and splits large tickets across Next bullets.
    const large = classifyIssue({
      ticket: 99,
      issue: {
        title: "Refactor pipeline",
        body: [
          "- Estimated Lines: `1500`",
          "",
          "## Next",
          "- Layer one: extract parser",
          "- Layer two: wire runtime",
          "- Layer three: migrate callers",
        ].join("\n"),
        labels: [],
      },
      commonDir,
    });
    assert.equal(large.stack, true);
    assert.equal(large.lines, 1500);
    assert.equal(large.source, "heuristic");
    assert.deepEqual(large.layers, [
      { title: "Layer one: extract parser", complexity: "standard" },
      { title: "Layer two: wire runtime", complexity: "standard" },
      { title: "Layer three: migrate callers", complexity: "standard" },
    ]);

    // `stack` label forces stacked layers even on small tickets; `no-stack` + `high` override size and metadata.
    const forcedStack = classifyIssue({
      ticket: 100,
      issue: {
        title: "Small stacked",
        body: "Change A and B\n\n## Next\n- Part 1\n- Part 2\n",
        labels: [{ name: "stack" }],
      },
      commonDir,
    });
    assert.equal(forcedStack.stack, true);
    assert.equal(forcedStack.source, "label stack");
    assert.deepEqual(forcedStack.layers, [
      { title: "Part 1", complexity: "standard" },
      { title: "Part 2", complexity: "standard" },
    ]);

    // Metadata bullets under ## Next (Area/Base) are never mistaken for stack layer titles.
    const metaOnlyNext = classifyIssue({
      ticket: 102,
      issue: {
        title: "Collapse engines",
        body: "- Estimated Lines: `1400`\n\n## Next\n- Area: `engine/sql`, `cli`\n- Base: `feature/x`\n",
        labels: [{ name: "stack" }],
      },
      commonDir,
    });
    assert.deepEqual(
      metaOnlyNext.layers.map((l) => l.title),
      ["Layer 1", "Layer 2", "Layer 3"],
    );
    // `--help` on build scripts prints usage cleanly instead of crashing with ERR_PARSE_ARGS_UNKNOWN_OPTION.
    const helpOut = execFileSync("node", [join(BUILD, "layer.ts"), "--help"], { encoding: "utf8" });
    assert.match(helpOut, /USAGE layer start\|publish\|restack\|merge\|notify/);

    const collapsedHigh = classifyIssue({
      ticket: 101,
      issue: {
        title: "Big but single high-risk PR",
        body: "Complexity: simple\nLines: 2000\n",
        labels: [{ name: "no-stack" }, { name: "high" }],
      },
      commonDir,
    });
    assert.equal(collapsedHigh.stack, false);
    assert.equal(collapsedHigh.source, "label no-stack");
    assert.deepEqual(collapsedHigh.layers, [{ title: "whole ticket", complexity: "high" }]);

    // Every deterministic classification is appended to <commonDir>/outputty-feed/classify.jsonl.
    const logged = readFileSync(join(commonDir, "outputty-feed", "classify.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      logged.map((row) => [row.ticket, row.stack, row.source, row.layers]),
      [
        [98, false, "metadata", ["simple"]],
        [99, true, "heuristic", ["standard", "standard", "standard"]],
        [100, true, "label stack", ["standard", "standard"]],
        [102, true, "label stack", ["standard", "standard", "standard"]],
        [101, false, "label no-stack", ["high"]],
      ],
    );
  });

  test("unwrap classifies, creates the ticket worktree, and builds a fresh-spec Pre-flight kickoff without drift checks", () => {
    const origin = mkdtempSync(join(tmpdir(), "unwrap-origin-"));
    const dir = mkdtempSync(join(tmpdir(), "unwrap-work-"));
    const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
    git(origin, "init", "-q", "--bare");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "remote", "add", "origin", origin);
    mkdirSync(join(dir, ".pi"), { recursive: true });
    writeFileSync(
      join(dir, ".pi/setup.json"),
      JSON.stringify({
        ecosystem: "typescript",
        sourceRoots: ["src/"],
        worktree: { link: ["node_modules"] },
        checks: { typecheck: ["tsc --noEmit"] },
      }),
    );
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "prd.md"), "# PRD\n");
    writeFileSync(join(dir, "trd.md"), "# TRD\n");
    writeFileSync(join(dir, "src/app.ts"), "export const v = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "push", "-q", "origin", "main");

    writeFileSync(
      join(dir, "ticket.md"),
      "## Problem\n\nRewrite app.\n\n### Outcomes\n\n- **Positive:** v2 works.\n- **Negative:** v1 removed.\n\n## Next\n\n- Area: `core/app`\n- Base: `main`\n",
    );
    writeFileSync(
      join(dir, "class.json"),
      JSON.stringify({
        stack: false,
        lines: 120,
        layers: [{ title: "whole ticket", complexity: "standard" }],
        reason: "small change",
      }),
    );

    const unwrapped = JSON.parse(
      node(
        join(BUILD, "unwrap.ts"),
        [
          "42",
          "--base",
          "main",
          "--no-claim",
          "--body-file",
          join(dir, "ticket.md"),
          "--classification-file",
          join(dir, "class.json"),
        ],
        { cwd: dir },
      ),
    );
    assert.equal(unwrapped.stale, undefined);
    assert.deepEqual(unwrapped.areas, ["core/app"]);
    assert.equal(unwrapped.ecosystem, "typescript");
    assert.equal(unwrapped.configSource, "config");
    assert.equal(unwrapped.classification.stack, false);
    assert.ok(existsSync(unwrapped.worktree));
    assert.match(unwrapped.worktree, /\.worktrees\/ticket-42$/);
    assert.ok(existsSync(unwrapped.ticketFile));
    assert.match(readFileSync(unwrapped.ticketFile, "utf8"), /# #42 Ticket 42/);
    const briefText = readFileSync(unwrapped.briefFile, "utf8");
    assert.match(briefText, /## Fresh Specs & Coding Bar/);
    assert.match(briefText, /prd\.md/);
    assert.match(briefText, /trd\.md/);
    assert.match(briefText, /## Build Pre-flight/);
    assert.match(briefText, /VERDICT: CLOSED/);
    assert.match(briefText, /VERDICT: NEEDS-USER/);
    assert.doesNotMatch(briefText, /Scoped Drift Since Drafted/);
  });

  test("step-check.ts collects dirty files and affected tsconfig projects cleanly", async () => {
    const stepCheck = await load(join(BUILD, "step-check.ts"));
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, ".pi"), { recursive: true });
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    const logFile = join(dir, ".git", "step-check.log");
    const makeBin = (name: string, script: string) => {
      const p = join(dir, "node_modules/.bin", name);
      writeFileSync(p, `#!/usr/bin/env node\n${script}\n`);
      chmodSync(p, 0o755);
    };
    makeBin(
      "fake-lint",
      `require("node:fs").appendFileSync(${JSON.stringify(logFile)}, "lint:" + process.argv.slice(2).join(",") + "\\n");`,
    );
    makeBin(
      "fake-tsc",
      `require("node:fs").appendFileSync(${JSON.stringify(logFile)}, "tsc:" + process.argv.slice(2).join(",") + "\\n");`,
    );
    writeFileSync(
      join(dir, ".pi/setup.json"),
      JSON.stringify({
        ecosystem: "typescript",
        env: { pathPrepend: ["node_modules/.bin"], node: true },
        sourceRoots: ["src/"],
        lintExtensions: [".ts", ".tsx"],
        typecheckExtensions: [".ts", ".tsx"],
        checks: {
          lint: "fake-lint {files}",
          typecheck: ["fake-tsc --noEmit"],
        },
      }),
    );
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
    git("add", ".pi/setup.json", ".gitignore");
    git("commit", "-q", "-m", "setup");

    writeFileSync(join(dir, "tsconfig.json"), "{}");
    writeFileSync(join(dir, "tsconfig.test.json"), "{}");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "__tests__"), { recursive: true });
    writeFileSync(join(dir, "src/a.ts"), "export const a = 1;\n");
    writeFileSync(join(dir, "__tests__/a.test.ts"), "export const t = 1;\n");
    const dirty = stepCheck.dirtyFiles(dir);
    assert.deepEqual(dirty.sort(), ["__tests__/a.test.ts", "src/a.ts", "tsconfig.json", "tsconfig.test.json"]);
    assert.deepEqual(stepCheck.affectedTsProjects(dir, dirty).sort(), ["tsconfig.json", "tsconfig.test.json"]);
    const summary = stepCheck.runStepCheck({ cwd: dir });
    assert.equal(summary.ok, true);
    assert.equal(summary.linted, true);
    assert.equal(summary.typechecked, true);
    git("status", "--short");

    // Once committed, --base main still inspects committed changes and records a verification receipt on HEAD.
    git("remote", "add", "origin", dir);
    git("add", "-A");
    git("commit", "-q", "-m", "initial");
    git("branch", "-f", "origin/main", "HEAD");
    git("checkout", "-q", "-b", "feat-step");
    writeFileSync(join(dir, "src/a.ts"), "export const a = 2;\n");
    git("add", "src/a.ts");
    git("commit", "-q", "-m", "update a");
    const postCommit = stepCheck.runStepCheck({ cwd: dir, base: "main", typecheck: true, rgZero: ["legacyHelper"] });
    assert.deepEqual(postCommit.files, ["src/a.ts"]);
    assert.equal(postCommit.ok, true);
    assert.equal(postCommit.rgZeroOk, true);
    const invocations = readFileSync(logFile, "utf8");
    assert.match(invocations, /lint:src\/a\.ts/);
    assert.match(invocations, /tsc:--noEmit/);
    const verify = await load(join(BUILD, "lib/verify.ts"));
    const receipt = verify.readReceipt(dir);
    assert.equal(receipt.head, verify.headShaOf(dir));
    assert.equal(receipt.typechecked, true);
    assert.deepEqual(receipt.rgZeroPassed, ["legacyHelper"]);
  });

  test("env.ts resolves .nvmrc Node bins, coding bar, test layout, and excludes symlinked node_modules", async () => {
    const envLib = await load(join(SKILLS_LIB, "env.ts"));
    const fakeHome = mkdtempSync(join(tmpdir(), "env-home-"));
    const { dir, git } = tempRepo();
    writeFileSync(join(dir, ".nvmrc"), "26\n");
    writeFileSync(join(dir, "principles.md"), "# Principles\n");
    mkdirSync(join(dir, "__tests__/unit"), { recursive: true });
    writeFileSync(
      join(dir, "vitest.config.ts"),
      'export default { projects: [{ name: "laygo" }, { name: "types" }] };',
    );
    git("add", "-A");
    git("commit", "-q", "-m", "configs");
    const bin24 = join(fakeHome, ".nvm/versions/node/v24.24.0/bin");
    const bin26 = join(fakeHome, ".nvm/versions/node/v26.15.0/bin");
    mkdirSync(bin24, { recursive: true });
    mkdirSync(bin26, { recursive: true });
    writeFileSync(join(bin24, "node"), "");
    writeFileSync(join(bin26, "node"), "");
    assert.equal(envLib.resolveNodeBin(dir, fakeHome), bin26);
    assert.match(
      envLib.buildChildEnv(dir, { PATH: bin24 }, fakeHome).PATH,
      new RegExp("^" + bin26.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    assert.deepEqual(envLib.detectCodingBar(dir), ["principles.md"]);
    assert.deepEqual(envLib.discoverTestLayout(dir), { projects: ["laygo", "types"], dirs: ["__tests__/unit/"] });
    writeFileSync(join(dir, "node_modules"), "x");
    envLib.excludeWorktreePath(dir, "node_modules");
    assert.equal(git("status", "--porcelain").trim(), "");
  });

  test("layer.ts verifyBeforeMerge blocks dirty worktrees, missing receipts, and stale HEAD receipts", async () => {
    const layer = await load(join(BUILD, "layer.ts"));
    const verify = await load(join(BUILD, "lib/verify.ts"));
    const { dir, git } = tempRepo();
    const head = verify.headShaOf(dir);
    assert.throws(
      () => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: head }),
      /no verification receipt for HEAD/,
    );
    verify.updateReceipt(dir, { ok: true, linted: true });
    assert.throws(
      () => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: head }),
      /verification receipt incomplete/,
    );
    verify.updateReceipt(dir, { ok: true, typechecked: true, tested: true });
    assert.doesNotThrow(() => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: head }));
    // Advance HEAD without re-running step-check -> stale receipt refused.
    writeFileSync(join(dir, "a.txt"), "two\n");
    git("add", "a.txt");
    git("commit", "-q", "-m", "advance");
    assert.throws(
      () => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: verify.headShaOf(dir) }),
      /verification receipt is stale/,
    );
    // Dirty tracked file refused.
    writeFileSync(join(dir, "a.txt"), "three\n");
    assert.throws(
      () => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: verify.headShaOf(dir) }),
      /worktree has uncommitted changes/,
    );
  });

  test("review-prep.ts splits large >7KB diffs into chunks and preserves failed test receipt across preflight", async () => {
    const reviewPrep = await load(join(BUILD, "review-prep.ts"));
    assert.deepEqual(reviewPrep.parseNumstat("12\t3\tsrc/a.ts\n-\t-\tbin.png\n"), [
      { file: "src/a.ts", lines: 15 },
      { file: "bin.png", lines: 0 },
    ]);

    const chunkDir = mkdtempSync(join(tmpdir(), "rev-chunks-"));
    const hugeDiff = `diff --git a/a.ts b/a.ts\n+${"a".repeat(3500)}\n+${"b".repeat(4500)}\ndiff --git a/b.ts b/b.ts\n+ok\n`;
    const split = reviewPrep.splitDiffChunks(hugeDiff, chunkDir);
    assert.ok(split.length >= 2);
    for (const c of split) assert.ok(c.bytes <= 7_000, `chunk ${c.path} exceeded 7KB: ${c.bytes}`);

    const origin = mkdtempSync(join(tmpdir(), "rev-origin-"));
    const { dir, git } = tempRepo();
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git("remote", "add", "origin", origin);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/a.ts"), "export const oldHelper = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("push", "-q", "origin", "main");
    git("checkout", "-q", "-b", "feat-1");
    writeFileSync(join(dir, "src/a.ts"), "export const newHelper = 1;\n");
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(join(dir, "tmp/ticket-99.md"), "# #99 Migrate\n\n### Done when\n- oldHelper gone\n");
    git("add", "src/a.ts");
    git("commit", "-q", "-m", "migrate");

    const baseSha = git("rev-parse", "origin/main").trim();
    const feedDir = join(dir, ".git", "outputty-feed");
    mkdirSync(feedDir, { recursive: true });
    writeFileSync(
      join(feedDir, `base-failures-${baseSha.slice(0, 12)}.json`),
      JSON.stringify([{ summary: "published-types.test.ts: pre-existing TS2503 Temporal" }]),
    );

    // Prior failed test receipt on HEAD stays failed even if review-prep preflight passes.
    const verify = await load(join(BUILD, "lib/verify.ts"));
    verify.updateReceipt(dir, { ok: false, tested: false });
    const prepared = await reviewPrep.prepareReview({
      pr: 0,
      ticket: 99,
      base: "main",
      cwd: dir,
      rgZero: ["oldHelper"],
    });
    assert.equal(prepared.preflightOk, true);
    assert.equal(verify.readReceipt(dir).ok, false);
    assert.equal(prepared.totalLines, 2);
    const briefText = readFileSync(prepared.briefFile, "utf8");
    const preflightText = readFileSync(prepared.preflightFile, "utf8");
    assert.match(briefText, /0 matches \(PASS\)/);
    assert.match(briefText, /## One-Turn Bundle Load \(paste into 1 codemode call\)/);
    assert.match(briefText, /## Known Base Failures/);
    assert.match(briefText, /pre-existing TS2503 Temporal/);
    assert.match(preflightText, /Deterministic Preflight Results/);
    assert.match(preflightText, /pre-existing TS2503 Temporal/);
    assert.ok(prepared.headSha && prepared.headSha.length >= 7);
    const inlineText = readFileSync(prepared.inlineBundleFile, "utf8");
    assert.match(inlineText, /## Inline Diff/);
    assert.match(inlineText, /\+export const newHelper = 1;/);

    // Incremental --since <prevHead> diffs only newly added fix commits.
    const prevHead = prepared.headSha;
    writeFileSync(join(dir, "src/b.ts"), "export const fix = 2;\n");
    git("add", "src/b.ts");
    git("commit", "-q", "-m", "fix finding");
    const inc = await reviewPrep.prepareReview({ pr: 0, ticket: 99, base: "main", cwd: dir, since: prevHead });
    assert.equal(inc.since, prevHead);
    assert.deepEqual(
      inc.files.map((f) => f.file),
      ["src/b.ts"],
    );
    assert.match(readFileSync(inc.briefFile, "utf8"), new RegExp(`Incremental diff since ${prevHead}`));

    // Worktrees inherit main repo's .pi/setup.local.json and buildChildEnv sets CI=true.
    const setupLib = await load(join(SKILLS_LIB, "setup.ts"));
    const envLib = await load(join(SKILLS_LIB, "env.ts"));
    mkdirSync(join(dir, ".pi"), { recursive: true });
    writeFileSync(
      join(dir, ".pi/setup.local.json"),
      JSON.stringify({
        limits: { compactAtTokens: 350000, reviewerMaxTurns: 14 },
        agents: { reviewer: { model: "fast/m" } },
      }),
    );
    const wt = join(mkdtempSync(join(tmpdir(), "rev-wt-")), "ticket-99");
    git("worktree", "add", "-q", "-b", "wt-99", wt);
    const wtSetup = setupLib.loadRepoSetup(wt);
    assert.deepEqual(wtSetup.limits, { compactAtTokens: 350000 });
    assert.equal(setupLib.resolveAgentConfig(wtSetup, "reviewer").model, "fast/m");
    assert.equal(envLib.buildChildEnv(wt, { PATH: "/usr/bin" }).CI, "true");
    // pnpm's verifyDepsBeforeRun is off (it reinstalls through a symlinked node_modules); explicit values win.
    assert.equal(envLib.buildChildEnv(wt, { PATH: "/usr/bin" }).pnpm_config_verify_deps_before_run, "false");
    const keep = { PATH: "/usr/bin", pnpm_config_verify_deps_before_run: "true" };
    assert.equal(envLib.buildChildEnv(wt, keep).pnpm_config_verify_deps_before_run, "true");
    assert.equal(envLib.hasSymlinkedNodeModules(wt), false);
    symlinkSync(join(dir, "tmp"), join(wt, "node_modules"));
    assert.equal(envLib.hasSymlinkedNodeModules(wt), true);

    // computeDiffDocStats detects docstring stripping on surviving files and unwrap buildKickoffBrief bundles target files + scoped drift.
    const verifyMod = await load(join(BUILD, "lib/verify.ts"));
    const strippedDiff = [
      "diff --git a/src/types.ts b/src/types.ts",
      "--- a/src/types.ts",
      "+++ b/src/types.ts",
      "-/** doc 1 */",
      "-/** doc 2 */",
      "-/** doc 3 */",
      "+export type X = number;",
    ].join("\n");
    const ds = verifyMod.computeDiffDocStats(strippedDiff);
    assert.equal(ds.docsRemoved, 3);
    assert.deepEqual(ds.docStrippedFiles, [{ file: "src/types.ts", net: -3 }]);

    const unwrapMod = await load(join(BUILD, "unwrap.ts"));
    writeFileSync(join(dir, "prd.md"), "# PRD\n");
    const kickoff = unwrapMod.buildKickoffBrief({
      ticket: 99,
      title: "Migrate",
      body: "### Outcomes\n- **Positive:** newHelper works\n- **Negative:** oldHelper gone\n\n## Next\n- Area: `core/helpers`\n- Base: `main`\n",
      worktree: dir,
      base: "main",
      ticketFile: join(dir, "tmp/ticket-99.md"),
      codingBar: ["prd.md"],
      cfg: wtSetup,
    });
    assert.match(kickoff, /# Build Kickoff: #99 Migrate/);
    assert.match(kickoff, /Area: core\/helpers/);
    assert.match(kickoff, /## Fresh Specs & Coding Bar/);
    assert.match(kickoff, /oldHelper gone/);
    assert.doesNotMatch(kickoff, /Scoped Drift Since Drafted/);
    // The kickoff carries a runnable one-turn codemode batch read of ticket + fresh specs/coding bar.
    const snippet = /## First Read \(one codemode turn\)[\s\S]*?```js\n([\s\S]*?)\n```/.exec(kickoff)?.[1] ?? "";
    assert.match(snippet, /Promise\.allSettled/);
    const AsyncFn = Object.getPrototypeOf(async () => {}).constructor;
    const seen: string[] = [];
    const tools = {
      read: async ({ path }: { path: string }) => (
        seen.push(path),
        path.endsWith("ticket-99.md") ? Promise.reject("ENOENT") : "x"
      ),
    };
    const out = await new AsyncFn("tools", snippet)(tools);
    assert.deepEqual(seen, [join(dir, "tmp/ticket-99.md"), join(dir, "prd.md")]);
    assert.match(out, /ticket-99\.md\nENOENT/);
    assert.match(out, /prd\.md\nx/);

    // tmp/preflight-plan.md and tmp/review-verify.mjs are auto-discovered and embedded in preflight.md / inline-bundle.md.
    const stepCheckMod = await load(join(BUILD, "step-check.ts"));
    writeFileSync(join(dir, "tmp/preflight-plan.md"), "## Rewrite Design\nClean rewrite of helper.\n");
    writeFileSync(join(dir, "tmp/review-verify.mjs"), 'console.log("CHECK 1: FAIL"); process.exit(1);\n');
    const scFail = stepCheckMod.runStepCheck({ cwd: dir, base: "main" });
    assert.equal(scFail.reviewVerifyOk, false);
    assert.equal(scFail.ok, false);
    const rpFail = await reviewPrep.prepareReview({ pr: 0, ticket: 99, base: "main", cwd: dir });
    assert.equal(rpFail.reviewVerifyOk, false);
    assert.equal(rpFail.preflightOk, false);
    assert.equal(rpFail.preflightPlanFile, join(dir, "tmp/preflight-plan.md"));
    assert.match(readFileSync(rpFail.preflightFile, "utf8"), /## Pre-flight Plan \(/);
    assert.match(readFileSync(rpFail.preflightFile, "utf8"), /Clean rewrite of helper/);
    assert.match(readFileSync(rpFail.preflightFile, "utf8"), /## Review Verify Script \(FAIL:/);
    assert.match(readFileSync(rpFail.preflightFile, "utf8"), /CHECK 1: FAIL/);

    writeFileSync(join(dir, "tmp/review-verify.mjs"), 'console.log("CHECK 1: PASS");\n');
    const scPass = stepCheckMod.runStepCheck({ cwd: dir, base: "main" });
    assert.equal(scPass.reviewVerifyOk, true);
    assert.equal(scPass.ok, true);
    const rpPass = await reviewPrep.prepareReview({ pr: 0, ticket: 99, base: "main", cwd: dir });
    assert.equal(rpPass.reviewVerifyOk, true);
    assert.equal(rpPass.preflightOk, true);
    assert.match(readFileSync(rpPass.inlineBundleFile, "utf8"), /## Pre-flight Plan \(/);
    assert.match(readFileSync(rpPass.inlineBundleFile, "utf8"), /## Review Verify Script \(PASS:/);
    assert.match(readFileSync(rpPass.inlineBundleFile, "utf8"), /CHECK 1: PASS/);
  });

  test("non-JS/Python/Go repos run end to end via .pi/setup.json + .pi/setup.local.json without inheriting unconfigured checks", async () => {
    const setupLib = await load(join(SKILLS_LIB, "setup.ts"));
    const origin = mkdtempSync(join(tmpdir(), "py-origin-"));
    const dir = mkdtempSync(join(tmpdir(), "py-repo-"));
    const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
    git(origin, "init", "-q", "--bare");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "remote", "add", "origin", origin);

    mkdirSync(join(dir, ".venv/bin"), { recursive: true });
    mkdirSync(join(dir, "app"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    mkdirSync(join(dir, ".pi/skills/python"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), "tmp/\n");
    writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "py-sample"\n');
    writeFileSync(join(dir, "app/core.py"), "def old_api():\n    return 1\n");
    writeFileSync(join(dir, "tests/test_core.py"), "def test_ok():\n    assert True\n");
    writeFileSync(join(dir, ".pi/skills/python/SKILL.md"), "---\nname: python\ndescription: Python rules\n---\n");

    const makeExe = (name, body) => {
      const p = join(dir, ".venv/bin", name);
      writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
      chmodSync(p, 0o755);
    };
    makeExe("ruff", "if (!process.argv.some((a) => a.endsWith('core.py'))) process.exit(2); console.log('ruff ok');");
    makeExe("pyright", "console.log('0 errors, 0 warnings');");
    makeExe(
      "pytest",
      "if (!process.argv.some((a) => a.endsWith('test_core.py'))) process.exit(2); console.log('1 passed');",
    );

    const detectScript = join(ROOT, "cli/init/detect.ts");
    const detected = JSON.parse(node(detectScript, ["--cwd", dir], { cwd: dir }));
    assert.equal(detected.hasConfig, false);
    assert.equal(detected.ecosystem, "python");
    assert.deepEqual(detected.codingSkills, [".pi/skills/python/SKILL.md"]);
    assert.deepEqual(detected.suggestedSetup.worktree.link, [".venv"]);

    writeFileSync(
      join(dir, ".pi/setup.json"),
      JSON.stringify({
        ...detected.suggestedSetup,
        sourceRoots: ["app/"],
      }),
    );
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base python");
    const drafted = git(dir, "rev-parse", "HEAD").trim();
    git(dir, "push", "-q", "origin", "main");

    // Explicit checks in .pi/setup.json must NOT inherit undetected/dropped detected checks.
    const explicitOnly = mkdtempSync(join(tmpdir(), "explicit-checks-"));
    mkdirSync(join(explicitOnly, ".pi"), { recursive: true });
    writeFileSync(join(explicitOnly, "pyproject.toml"), "");
    mkdirSync(join(explicitOnly, ".venv/bin"), { recursive: true });
    writeFileSync(join(explicitOnly, ".venv/bin/ruff"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(explicitOnly, ".pi/setup.json"), JSON.stringify({ checks: { lint: "custom-lint {files}" } }));
    writeFileSync(join(explicitOnly, ".pi/setup.local.json"), JSON.stringify({ limits: { compactAtTokens: 123_000 } }));
    const mergedSetup = setupLib.loadRepoSetup(explicitOnly);
    assert.equal(mergedSetup.checks.format, undefined);
    assert.equal(mergedSetup.checks.lint, "custom-lint {files}");
    assert.equal(mergedSetup.limits.compactAtTokens, 123_000);

    writeFileSync(
      join(dir, "ticket.md"),
      "## Problem\n\nUpdate core.\n\n### Outcomes\n\n- **Positive:** new_api works.\n- **Negative:** old_api removed.\n\n## Next\n\n- Area: `app/core`\n- Base: `main`\n",
    );
    writeFileSync(
      join(dir, "class.json"),
      JSON.stringify({
        stack: false,
        lines: 10,
        layers: [{ title: "py change", complexity: "simple" }],
        reason: "small python change",
      }),
    );

    const unwrapped = JSON.parse(
      node(
        join(BUILD, "unwrap.ts"),
        [
          "77",
          "--base",
          "main",
          "--no-claim",
          "--body-file",
          join(dir, "ticket.md"),
          "--classification-file",
          join(dir, "class.json"),
        ],
        { cwd: dir },
      ),
    );
    assert.equal(unwrapped.ecosystem, "python");
    assert.equal(unwrapped.configSource, "config");
    assert.deepEqual(unwrapped.codingSkills, [".pi/skills/python/SKILL.md"]);
    assert.ok(existsSync(join(unwrapped.worktree, ".venv/bin/pytest")));

    const stepCheck = await load(join(BUILD, "step-check.ts"));
    git(unwrapped.worktree, "checkout", "-q", "-b", "feat-py");
    writeFileSync(join(unwrapped.worktree, "app/core.py"), "def new_api():\n    return 2\n");
    git(unwrapped.worktree, "add", "app/core.py");
    git(unwrapped.worktree, "commit", "-q", "-m", "rename api");

    const checked = stepCheck.runStepCheck({
      cwd: unwrapped.worktree,
      base: "main",
      typecheck: true,
      tests: ["tests/test_core.py"],
      rgZero: ["old_api"],
    });
    assert.equal(checked.ok, true);
    assert.equal(checked.linted, true);
    assert.equal(checked.typechecked, true);
    assert.equal(checked.tested, true);
    assert.equal(checked.rgZeroOk, true);
    assert.match(checked.testOutput ?? "", /1 passed/);

    const reviewPrep = await load(join(BUILD, "review-prep.ts"));
    const prepared = await reviewPrep.prepareReview({
      pr: 0,
      ticket: 77,
      base: "main",
      cwd: unwrapped.worktree,
      rgZero: ["old_api"],
    });
    assert.equal(prepared.preflightOk, true);
    const briefText = readFileSync(prepared.briefFile, "utf8");
    assert.match(briefText, /Ecosystem: python \(config\)/);
    assert.match(briefText, /pyright/);
    assert.match(briefText, /ruff check/);
    assert.match(briefText, /rg -n 'old_api' app\/ -> 0 matches \(PASS\)/);
  });

  test("pick.ts and formatDiffHunks execute cleanly", async () => {
    const { formatDiffHunks } = await load(join(BUILD, "review-prep.ts"));
    const hunksOut = formatDiffHunks(
      "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n+const x = 1;\ndiff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1,1 +1,2 @@\n+doc line\n",
    );
    assert.match(hunksOut, /^src\/a\.ts:1-3 \+1\/-0 @@$/m);
    assert.doesNotMatch(hunksOut, /README\.md/);
    const { orchestrateBuildPick } = await load(join(BUILD, "pick.ts"));
    await assert.rejects(() => orchestrateBuildPick({ feature: "feat", tickets: [] }), /usage: outputty build pick/);
  });
});

test("unknown CLI options exit 2 with a one-line error and the valid options, not a parseArgs stack trace", () => {
  const unwrap = spawnSync("node", [join(BUILD, "unwrap.ts"), "7", "--bogus"], { encoding: "utf8" });
  assert.equal(unwrap.status, 2);
  assert.match(unwrap.stderr, /^Unknown option '--bogus'\nValid options: --base <value>, .*--no-claim, .*--help\n$/);
  assert.doesNotMatch(unwrap.stderr, /ERR_PARSE_ARGS|at parseArgs|node:internal/);
});

test("forensic restorations: runtime ecosystem detect, preserve failing receipts across --since, and safe ensureWorktree", async () => {
  const setupMod = await load(join(SKILLS_LIB, "setup.ts"));
  const verifyMod = await load(join(BUILD, "lib/verify.ts"));
  const shellMod = await load(join(SKILLS_LIB, "shell.ts"));

  // 1. Runtime auto-detection finds Python .venv tools without .pi/setup.json.
  const pyDir = mkdtempSync(join(tmpdir(), "outputty-py-detect-"));
  try {
    mkdirSync(join(pyDir, ".venv/bin"), { recursive: true });
    writeFileSync(join(pyDir, "pyproject.toml"), "[project]\nname = 'demo'\n");
    for (const bin of ["ruff", "pyright", "pytest"]) writeFileSync(join(pyDir, ".venv/bin", bin), "#!/bin/sh\n");
    const cfg = setupMod.loadRepoSetup(pyDir);
    assert.equal(cfg.ecosystem, "python");
    assert.deepEqual(cfg.worktree.link, [".venv"]);
    assert.equal(cfg.checks.format, "ruff format {files}");
    assert.deepEqual(cfg.checks.typecheck, ["pyright"]);
    assert.equal(cfg.checks.testTargeted, "pytest -q {tests}");
  } finally {
    rmSync(pyDir, { recursive: true, force: true });
  }

  // 2. updateReceipt(..., preserve=true) preserves prior lint/format/typecheck failures when incremental patch omits them.
  const wt = mkdtempSync(join(tmpdir(), "outputty-receipt-pres-"));
  const bare = mkdtempSync(join(tmpdir(), "outputty-receipt-bare-"));
  try {
    execFileSync("git", ["init", "-q", "--bare", bare]);
    execFileSync("git", ["init", "-q", "-b", "main", wt]);
    execFileSync("git", ["-C", wt, "config", "user.email", "t@t.dev"]);
    execFileSync("git", ["-C", wt, "config", "user.name", "t"]);
    execFileSync("git", ["-C", wt, "remote", "add", "origin", bare]);
    writeFileSync(join(wt, "a.txt"), "hello\n");
    execFileSync("git", ["-C", wt, "add", "."]);
    execFileSync("git", ["-C", wt, "commit", "-qm", "base"]);
    execFileSync("git", ["-C", wt, "push", "-q", "-u", "origin", "main"]);

    verifyMod.updateReceipt(wt, { ok: false, linted: false, formatted: false });
    const afterIncremental = verifyMod.updateReceipt(wt, { ok: true }, true);
    assert.equal(afterIncremental?.linted, false);
    assert.equal(afterIncremental?.formatted, false);
    assert.equal(afterIncremental?.ok, false);

    // 3. ensureWorktree attaches an existing branch without resetting its unpushed commit.
    execFileSync("git", ["-C", wt, "checkout", "-qb", "plan-keep"]);
    writeFileSync(join(wt, "keep.txt"), "precious\n");
    execFileSync("git", ["-C", wt, "add", "keep.txt"]);
    execFileSync("git", ["-C", wt, "commit", "-qm", "unpushed plan work"]);
    const keepSha = execFileSync("git", ["-C", wt, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    execFileSync("git", ["-C", wt, "checkout", "-q", "main"]);

    const attached = shellMod.ensureWorktree(wt, "plan-keep", "main");
    const afterSha = execFileSync("git", ["-C", attached, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    assert.equal(afterSha, keepSha, "ensureWorktree must not reset existing branch with unpushed commits");
  } finally {
    rmSync(wt, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});
