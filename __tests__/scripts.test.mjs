import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = join(ROOT, "skills/build/scripts");
const TRACKER = join(ROOT, "templates/skills/tracker/references");
const HERDR = join(ROOT, "skills/herdr/scripts");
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

describe("the herdr session script starts each case by its rules", () => {
  const session = (args) => JSON.parse(node(join(HERDR, "session.mjs"), [...args, "--dry-run", "--repo", "shop"]));

  test("a plan session for a ticket starts pi on Opus and sends /skill:plan with its Why and What", () => {
    const started = session([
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
    assert.equal(started.kind, "pi");
    assert.equal(started.name, "plan-1769");
    assert.equal(started.worktree, "plan-1769");
    assert.deepEqual(started.args, ["--name", "plan-1769", "--model", "claude-bridge/claude-opus-5-5"]);
    assert.equal(started.prompt, "/skill:plan 1769 Why: a ruling is open. What: decide it.");
    // A ticket with neither a send-back comment nor a Problem line has no reason to give.
    const dir = mkdtempSync(join(tmpdir(), "empty-ticket-"));
    writeFileSync(join(dir, "t.json"), JSON.stringify({ title: "T", body: "", comments: [] }));
    assert.throws(
      () => session(["plan", "--ticket", "1769", "--agents", "x", "--ticket-file", join(dir, "t.json")]),
      /needs --why and --what/,
    );
  });

  test("a builder takes the lowest free number, in the agents tab, on Sonnet, on Sonnet at low thinking, with /skill:build as the first message", () => {
    const started = session([
      "build",
      "--ticket",
      "5",
      "--feature",
      "feature/x",
      "--go-ahead",
      "--agents",
      "shop-builder-1,shop-orchestrator",
    ]);
    assert.equal(started.name, "shop-builder-2");
    assert.equal(started.placement, "agents");
    assert.equal(started.worktree, "ticket-5");
    assert.deepEqual(started.args, [
      "--name",
      "shop-builder-2",
      "--model",
      "claude-bridge/claude-sonnet-5-5",
      "--thinking",
      "low",
    ]);
    assert.equal(started.prompt, "/skill:build 5 Feature branch: feature/x GO-AHEAD feature/x");
  });

  test("a plan tab forked from a headless planner's run starts pi with --fork and asks only what the run left open", () => {
    const started = session(["plan", "--ticket", "2145", "--fork", "/runs/planner/session.jsonl", "--agents", "x"]);
    assert.equal(started.name, "plan-2145");
    assert.equal(started.placement, "tab");
    assert.deepEqual(started.args, [
      "--name",
      "plan-2145",
      "--model",
      "claude-bridge/claude-opus-5-5",
      "--fork",
      "/runs/planner/session.jsonl",
    ]);
    assert.equal(started.prompt, "/skill:plan 2145 resume");
  });

  test("there is no question case: a builder asks in its own pane", () => {
    assert.throws(() => session(["question", "--agents", "x"]), /unknown case question/);
  });

  test("a plan for a ticket takes its Why and What from the ticket, so its prompt is never bare", async () => {
    const lib = await load(join(HERDR, "lib/plan-session.mjs"));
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
    const lib = await load(join(HERDR, "lib/plan-session.mjs"));
    assert.throws(() => lib.forbidBuildFrom("build", "plan-1769"), /never starts a build/);
    assert.throws(() => lib.forbidBuildFrom("build-loop", "research-x"), /never starts a build/);
    // A builder, the orchestrator and the repo's own session may start builds.
    for (const own of ["shop-builder-1", "shop-orchestrator", "shop", undefined]) lib.forbidBuildFrom("build", own);
    lib.forbidBuildFrom("plan", "plan-1769");
  });

  test("a session whose agent exists is not started again", () => {
    assert.equal(session(["orchestrator", "--agents", "shop-orchestrator"]).status, "exists");
  });

  test("a build loop names no ticket, so the build takes every buildable one, and it needs its feature branch", () => {
    const started = session(["build-loop", "--feature", "feature/x", "--agents", "x"]);
    assert.equal(started.worktree, "build-loop");
    assert.equal(started.prompt, "/skill:build Feature branch: feature/x");
    assert.deepEqual(started.args.slice(2), ["--model", "claude-bridge/claude-sonnet-5-5", "--thinking", "low"]);
    assert.throws(() => session(["build-loop", "--agents", "x"]), /needs --feature/);
  });
});

describe("the build scripts read state and do only what is missing", () => {
  test("a stack's chain, its base and its restack plan come from the PRs' own base branches", async () => {
    const chain = await load(join(BUILD, "lib/chain.mjs"));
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

  test("the gate runs once per commit in a throwaway worktree and stops only a new failure", async () => {
    const { gateAt, gateCommand } = await load(join(BUILD, "lib/gate.mjs"));
    const { dir, git } = tempRepo();
    assert.throws(() => gateCommand(dir), /name the repo's gate with --gate/);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { check: "true" } }));
    assert.equal(gateCommand(dir), "pnpm check");
    const base = git("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "bad"), "");
    git("add", "-A");
    git("commit", "-q", "-m", "head");
    const head = git("rev-parse", "HEAD").trim();
    const command = "test -e bad && echo 'error: bad file' && exit 1; exit 0";
    // PR #2258 merged with its head failing: a failure the base does not print stops the merge.
    const failed = gateAt({ root: dir, sha: head, base, command });
    assert.equal(failed.verdict, "fail");
    assert.deepEqual(failed.newErrors, ["error: bad file"]);
    assert.match(readFileSync(failed.log, "utf8"), /error: bad file/);
    // A head that exits non-zero with no error line, where the base exits 0, is new: a crash must not read as a pass.
    const silent = gateAt({ root: dir, sha: head, base, command: "test -e bad && exit 3; exit 0" });
    assert.equal(silent.verdict, "fail");
    assert.equal(silent.newErrorCount, 1);
    assert.match(silent.newErrors[0], /exit 3 where the base exits 0/);
    // A failure the base prints too is reported, not a reason to hold.
    assert.equal(
      gateAt({ root: dir, sha: head, base, command: "echo 'error: old'; exit 1" }).status,
      "pre-existing only",
    );
    // A pass is recorded, so the merge does not run the gate again on the same commit.
    assert.equal(gateAt({ root: dir, sha: base, base, command }).reused, false);
    assert.equal(gateAt({ root: dir, sha: base, base, command }).reused, true);
    assert.equal(gateAt({ root: dir, sha: head, base, command }).verdict, "fail");
    assert.match(readFileSync(join(BUILD, "layer.mjs"), "utf8"), /gateAt\(\{ root, sha: headRefOid/);
    // A batch's stack closes every ticket its PRs close, which GitHub leaves open on a feature branch.
    assert.match(
      readFileSync(join(BUILD, "layer.mjs"), "utf8"),
      /chainFrom\(prs, top\.headRefName, target\)\.map\(\(pr\) => ticketClosedBy\(pr\.body\)\)/,
    );
    // One merge gate at a time across every worktree of the repo.
    assert.match(readFileSync(join(BUILD, "layer.mjs"), "utf8"), /withLock\(lock, \(\) => gateAndMerge\(/);
    // #2277's stack merge refused layers a bare `gh pr create` opened: the merge links the chain first.
    assert.match(
      readFileSync(join(BUILD, "layer.mjs"), "utf8"),
      /if \(flags\.stack\) linkStack\(chainFrom\(prs, top\.headRefName, target\), target\);/,
    );
    assert.doesNotMatch(
      readFileSync(join(BUILD, "../../ticket/references/branches-and-prs.md"), "utf8"),
      /gh pr create/,
    );
  });

  test("merge gates run one at a time across worktrees, and a lock its dead holder left is taken", async () => {
    const { withLock } = await load(join(BUILD, "lib/lock.mjs"));
    const dir = join(mkdtempSync(join(tmpdir(), "merge-lock-")), "outputty-merge.lock");
    // Six builders gating at once took 4-13 minutes a gate and failed 3-24 test files under load.
    const holder = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { withLock } from ${JSON.stringify(join(BUILD, "lib/lock.mjs"))}; withLock(${JSON.stringify(dir)}, () => { const end = Date.now() + 1500; while (Date.now() < end); })`,
      ],
      { stdio: "ignore" },
    );
    while (!existsSync(join(dir, "pid"))) await new Promise((resolve) => setTimeout(resolve, 20));
    const waitedFor = [];
    const started = Date.now();
    const order = withLock(
      dir,
      () => "second",
      (pid) => waitedFor.push(pid),
    );
    assert.equal(order, "second");
    assert.deepEqual(waitedFor, [holder.pid]);
    assert.ok(Date.now() - started >= 1000, "it waited for the running holder");
    // A holder that died leaves its lock; the next merge takes it at once.
    mkdirSync(dir);
    writeFileSync(join(dir, "pid"), "999999");
    const quick = Date.now();
    assert.equal(
      withLock(dir, () => "taken"),
      "taken",
    );
    assert.ok(Date.now() - quick < 1000);
    assert.equal(existsSync(dir), false);
  });

  test("an error is told from the fork point, so a fix the base gained later makes no error new", async () => {
    const { gateAt } = await load(join(BUILD, "lib/gate.mjs"));
    const { dir, git } = tempRepo();
    writeFileSync(join(dir, "old"), "");
    git("add", "-A");
    git("commit", "-q", "-m", "fork");
    const fork = git("rev-parse", "HEAD").trim();
    // The base moves on with a fix; the branch, forked before it, still prints the old error.
    git("rm", "-q", "old");
    git("commit", "-q", "-m", "fix on the base");
    const base = git("rev-parse", "HEAD").trim();
    git("switch", "-q", "-c", "branch", fork);
    writeFileSync(join(dir, "work"), "");
    git("add", "-A");
    git("commit", "-q", "-m", "branch work");
    const command = "test -e old && echo 'error: old file' && exit 1; exit 0";
    // #2260 L1 read 114 typecheck errors as new after its base gained a fix the branch lacked.
    assert.equal(gateAt({ root: dir, sha: "HEAD", base, command }).status, "pre-existing only");
  });

  test("a test summary whose counts moved is no new error", async () => {
    const { newErrors } = await load(join(BUILD, "lib/errors.mjs"));
    assert.deepEqual(
      newErrors(
        " Tests  1 failed | 13 passed (14)\nFAIL a.test.ts > b",
        " Tests  1 failed | 12 passed (13)\nFAIL a.test.ts > b",
      ),
      [],
    );
    assert.deepEqual(newErrors("FAIL c.test.ts > d", ""), ["FAIL c.test.ts > d"]);
  });

  test("a merged PR finishes the ticket its body closes, which GitHub leaves open on a feature branch", async () => {
    const closing = await load(join(BUILD, "lib/closing.mjs"));
    assert.equal(closing.ticketClosedBy("Fix.\n\nCloses #1575 <!-- top PR only -->"), 1575);
    assert.equal(closing.ticketClosedBy("resolves #12"), 12);
    assert.equal(closing.ticketClosedBy("Mentions #9 only"), null);
    assert.equal(closing.ticketClosedBy(""), null);
    const layer = readFileSync(join(BUILD, "layer.mjs"), "utf8");
    assert.match(layer, /"issue", "close"|"issue",\s*"close"/);
  });

  test("the ledger keeps one line per ticket, in ticket order, and rewrites its section of a PR body", async () => {
    const ledger = await load(join(BUILD, "lib/ledger.mjs"));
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

  test("reconcile gives each ticket of a session a verdict and an action", async () => {
    const lib = await load(join(BUILD, "lib/reconcile.mjs"));
    const pr = (number, state, merged) => ({ number, state, merged });
    const ticket = (state, assignees = [], inLedger = true) => ({ state, assignees, inLedger });
    assert.equal(lib.classifyTicket(ticket("CLOSED"), [pr(1, "MERGED", true)]).verdict, "done");
    assert.equal(lib.classifyTicket(ticket("OPEN"), [pr(1, "MERGED", true)]).verdict, "merged-open");
    assert.equal(lib.classifyTicket(ticket("OPEN"), [pr(2, "OPEN", false)]).verdict, "pr-open");
    assert.equal(lib.classifyTicket(ticket("OPEN", ["me"]), []).verdict, "claimed-no-pr");
    assert.equal(lib.classifyTicket(ticket("OPEN"), []).verdict, "idle");
    assert.equal(lib.classifyTicket(ticket("CLOSED"), [pr(3, "CLOSED", false)]).verdict, "closed-unmerged");
    assert.equal(lib.classifyTicket(ticket("CLOSED", [], false), [pr(1, "MERGED", true)]).verdict, "no-ledger-line");
    assert.deepEqual(lib.sessionTickets("- #9 b\n- #3 a\n", [3, 12], [5]), [3, 5, 9, 12]);
  });

  test("drift calls a ticket stale only for a path that existed at its draft and is gone, not for a branch, an API name or a bare file name", () => {
    const origin = mkdtempSync(join(tmpdir(), "drift-origin-"));
    execFileSync("git", ["init", "-q", "--bare", origin]);
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, "src/plugins"), { recursive: true });
    for (const path of ["src/a.ts", "src/b.ts", "src/plugins/codecs.ts"])
      writeFileSync(join(dir, path), "export {};\n");
    git("add", "-A");
    git("commit", "-q", "-m", "draft");
    const drafted = git("rev-parse", "HEAD").trim();
    git("rm", "-q", "src/b.ts");
    git("commit", "-q", "-m", "drop b");
    git("remote", "add", "origin", origin);
    git("push", "-q", "origin", "HEAD:feature/x");
    const body = [
      "Reads `src/a.ts` and `src/b.ts`; the spike `spike/x-gap` proved `layer.query` fills by VALUES in `codecs.ts`.",
      "- Base: `feature/x`.",
      "- Drafted against: `" + drafted + "`.",
    ].join("\n");
    writeFileSync(join(dir, "ticket.md"), body);
    const report = JSON.parse(
      node(join(BUILD, "drift.mjs"), ["1", "--body-file", join(dir, "ticket.md")], { cwd: dir }),
    );
    assert.deepEqual(report.paths, [
      { path: "src/a.ts", state: "unchanged" },
      { path: "src/b.ts", state: "gone" },
    ]);
    assert.deepEqual(report.reasons, ["src/b.ts is gone"]);
  });

  test("drift reads the draft commit and the paths a ticket names, and classifies each", async () => {
    const body = await load(join(BUILD, "lib/ticket-body.mjs"));
    const text = "- Drafted against: `abc1234`\nSee `src/a.ts:12`, `src/a.ts`, `README.md` and `--flag`.";
    assert.equal(body.draftedAgainst(text), "abc1234");
    assert.deepEqual(body.pathsIn(text), ["src/a.ts", "README.md"]);
    assert.equal(body.classifyPath(false, ""), "gone");
    assert.equal(body.classifyPath(true, " a | 2 +-"), "changed");
    assert.equal(body.classifyPath(true, ""), "unchanged");
    assert.equal(body.baseOf("- Base: `feature/kernel`\n"), "feature/kernel");
    assert.equal(body.baseOf(text), "main");
    assert.deepEqual(body.staleReasons(true, [{ path: "src/a.ts", state: "changed" }]), []);
    assert.deepEqual(body.staleReasons(false, [{ path: "src/a.ts", state: "gone" }]), [
      "drafted against a commit that is not on its Base",
      "src/a.ts is gone",
    ]);
  });
});

describe("the tracker scripts order tickets, refuse a blank send-back and read the board", () => {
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
    const order = await load(join(TRACKER, "lib/order.mjs"));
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
    const body = await load(join(TRACKER, "lib/ticket.mjs"));
    assert.throws(() => body.sendBackComment("a reason", "  "), /needs a Why and a What/);
    assert.equal(body.sendBackComment("r.", "w."), "needs-planning:\n**Why:** r.\n**What:** w.");
    assert.equal(body.planPrompt("7", "r.", "w"), "/skill:plan 7 Why: r. What: w.");
    assert.equal(body.baseOf("- Base: `prototype/x`"), "prototype/x");
    assert.equal(body.baseOf("no base"), "main");
  });

  test("a minimal ticket files ready on its Done when checks, and the build reads its Base, draft commit and files", async () => {
    const ticket = await load(join(TRACKER, "lib/ticket.mjs"));
    const build = await load(join(ROOT, "skills/build/scripts/lib/ticket-body.mjs"));
    const minimal =
      "## Problem\n\nA read declares bad rows with validation().\n\n## Assumptions\n\nNone\n\n## Solution\n\ny\n\n### Done when\n\n- `pnpm check` exits 0.\n\n### Decisions\n\nNone\n\n## Attempted\n\nNone\n\n## Next\n\n- Files: `src/kernel/at-run.ts`\n- Base: `feature/x`\n- Drafted against: `52021fa7b`\n";
    assert.equal(ticket.labelFor(minimal), "ready");
    assert.ok(ticket.hasDoneWhen(minimal));
    assert.equal(ticket.baseOf(minimal), "feature/x");
    assert.equal(build.baseOf(minimal), "feature/x");
    assert.equal(build.draftedAgainst(minimal), "52021fa7b");
    // drift.mjs keeps only the paths that existed at the draft commit, so the branch name drops out there.
    assert.ok(build.pathsIn(minimal).includes("src/kernel/at-run.ts"));
    // A Done when list with no check is the template's own placeholder, not a bar.
    assert.throws(() => ticket.labelFor(minimal.replace("- `pnpm check` exits 0.", "")), /needs its Done when checks/);
  });

  test("a ticket files ready when settled, needs-planning when it lists open questions, and a stub or the bare template is refused", async () => {
    const ticket = await load(join(TRACKER, "lib/ticket.mjs"));
    const template = readFileSync(join(ROOT, "templates/ISSUE_TEMPLATE/task.md"), "utf8");
    assert.throws(() => ticket.labelFor(template), /needs its Done when checks/);
    const settled =
      "## Problem\n\nx\n\n## Assumptions\n\nNone\n\n## Solution\n\ny\n\n### Done when\n\n- `laygo rows` prints 2 rows.\n\n## Next\n\n- Base: `main`\n";
    assert.equal(ticket.labelFor(settled), "ready");
    assert.equal(ticket.labelFor(settled.replace("None", "None open.")), "ready");
    const open = settled.replace("None", "- Which key does the child take?");
    assert.equal(ticket.labelFor(open), "needs-planning");
    assert.deepEqual(ticket.openQuestions(open), ["Which key does the child take?"]);
    // A ticket in the old shape, with no Done when checks, is refused.
    assert.throws(
      () => ticket.labelFor(settled.replace("### Done when", "### How to validate")),
      /needs its Done when checks/,
    );
  });

  test("the board is read from a one-line Board entry and from a bullet-per-id layout", async () => {
    const board = await load(join(TRACKER, "lib/board.mjs"));
    // A one-line Board entry, as a repo's AGENTS.md writes it under **This repo**.
    const parsed = board.parseBoard(
      "- **Board**: `outputty/4` (project id `PVT_kwDOB5XC3c4BhcFm`) · Status field `PVTSSF_lADOB5XC3c4BhcFmzhgX0zk`: Todo `f75ad846` · In Progress `47fc9ee4` · Done `98236657`.",
    );
    assert.equal(parsed.org, "outputty");
    assert.equal(parsed.number, "4");
    assert.equal(board.optionFor(parsed, "in progress"), "47fc9ee4");
    assert.throws(() => board.optionFor(parsed, "done"), /closing the ticket/);
    // Another repo lists the same ids as one bullet each.
    const bullets = [
      "- Owner / repo: `outputty/laygo` (org `outputty`).",
      "- Board: project number `3` (`https://github.com/orgs/outputty/projects/3`), project id `PVT_kwDOB5XC3c4BgwWB`.",
      "- Status field id: `PVTSSF_lADOB5XC3c4BgwWBzhfur8I`.",
      "- Status option ids: Todo `f75ad846`, In Progress `47fc9ee4`, Done `98236657`.",
    ].join("\n");
    const other = board.parseBoard(bullets);
    assert.deepEqual(
      [other.org, other.number, other.projectId, other.fieldId],
      ["outputty", "3", "PVT_kwDOB5XC3c4BgwWB", "PVTSSF_lADOB5XC3c4BgwWBzhfur8I"],
    );
    assert.equal(board.optionFor(other, "todo"), "f75ad846");
    assert.throws(() => board.parseBoard("no board here"), /does not give the board/);
  });
});

describe("the build picks tickets by facts a script reads", () => {
  test("tickets that share a path go into one batch of at most 3, others start their own, and it says why it skips the rest", async () => {
    const { orchestratePick } = await load(join(BUILD, "lib/pick.mjs"));
    const ticket = (number, over = {}) => ({
      number,
      closed: false,
      onFeature: false,
      openBlockers: [],
      gone: [],
      paths: ["src/" + number + ".ts"],
      stack: false,
      ...over,
    });
    // Parallel builders on tickets sharing src/kernel files spent their runs resolving each other's conflicts.
    const picked = orchestratePick([
      ticket(1),
      ticket(2, { paths: ["src/1.ts"] }),
      ticket(3, { closed: true }),
      ticket(4, { openBlockers: [9] }),
      ticket(5, { gone: ["src/save.ts"] }),
      ticket(6, { onFeature: true }),
      ticket(7),
      ticket(8, { paths: ["src/8.ts", "src/1.ts"] }),
      ticket(9, { paths: ["src/1.ts"] }),
      ticket(10, { stack: true }),
      ticket(11, { paths: ["src/10.ts"] }),
    ]);
    assert.deepEqual(picked.batches, [[1, 2, 8], [7], [10]]);
    assert.deepEqual(picked.take, [1, 2, 8, 7, 10]);
    assert.deepEqual(
      picked.skip.map((entry) => [entry.ticket, entry.reason]),
      [
        [3, "done"],
        [4, "blocked"],
        [5, "outdated"],
        [6, "done"],
        [9, "overlap"],
        [11, "overlap"],
      ],
    );
  });
});

describe("every script a skill names exists", () => {
  test("the build, ticket and tracker skills name only scripts that sit in a scripts or references folder", () => {
    const folders = [BUILD, TRACKER, HERDR];
    const skills = ["build", "ticket", "tracker"];
    const files = skills.flatMap((name) =>
      [
        join(ROOT, "skills", name, "SKILL.md"),
        ...(existsSync(join(ROOT, "skills", name, "references"))
          ? readdirSync(join(ROOT, "skills", name, "references"))
              .filter((entry) => entry.endsWith(".md"))
              .map((entry) => join(ROOT, "skills", name, "references", entry))
          : []),
      ].filter((path) => existsSync(path)),
    );
    const known = new Set(folders.flatMap((folder) => readdirSync(folder)));
    const named = new Set(
      files.flatMap((path) => [...readFileSync(path, "utf8").matchAll(/\b([\w-]+\.mjs)\b/g)].map((match) => match[1])),
    );
    assert.deepEqual(
      [...named].filter((name) => !known.has(name)),
      [],
    );
  });
});

describe("the build classifies a ticket", () => {
  test("each classification is kept in the git directory, so a later build can count review verdicts by rating", async () => {
    const { recordClassification } = await load(join(BUILD, "classify.mjs"));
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
    const classify = await load(join(BUILD, "classify.mjs"));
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
    const classify = await load(join(BUILD, "classify.mjs"));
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

  test("a reply's JSON is read through prose", async () => {
    const call = await load(join(BUILD, "lib/model-call.mjs"));
    assert.deepEqual(call.parseAnswer('Sure:\n```json\n{"verdict":"PASS","findings":[]}\n```'), {
      verdict: "PASS",
      findings: [],
    });
  });
});
