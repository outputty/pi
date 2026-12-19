import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

  test("a plan session for a ticket starts pi on Neon and sends /skill:plan with its Why and What", () => {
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
    assert.deepEqual(started.args, ["--name", "plan-1769", "--model", "antigravity/gemini-4-neon"]);
    assert.equal(started.prompt, "/skill:plan 1769 Why: a ruling is open. What: decide it.");
    // A ticket with neither a send-back comment nor a Problem line has no reason to give.
    const dir = mkdtempSync(join(tmpdir(), "empty-ticket-"));
    writeFileSync(join(dir, "t.json"), JSON.stringify({ title: "T", body: "", comments: [] }));
    assert.throws(
      () => session(["plan", "--ticket", "1769", "--agents", "x", "--ticket-file", join(dir, "t.json")]),
      /needs --why and --what/,
    );
  });

  test("a builder takes the lowest free number, in the agents tab, on Neon at medium thinking, with /skill:build as the first message", () => {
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
      "antigravity/gemini-4-neon",
      "--thinking",
      "medium",
    ]);
    assert.equal(started.prompt, "/skill:build 5 Feature branch: feature/x GO-AHEAD feature/x");

    // Simple and standard tickets route to faster Hydrogen; high stays on Neon.
    const fast = session([
      "build",
      "--ticket",
      "5",
      "--feature",
      "feature/x",
      "--complexity",
      "standard",
      "--agents",
      "x",
    ]);
    assert.deepEqual(fast.args, [
      "--name",
      "shop-builder-1",
      "--model",
      "antigravity/gemini-4-hydrogen",
      "--thinking",
      "medium",
    ]);
    const hard = session(["build", "--ticket", "5", "--feature", "feature/x", "--complexity", "high", "--agents", "x"]);
    assert.deepEqual(hard.args, [
      "--name",
      "shop-builder-1",
      "--model",
      "antigravity/gemini-4-neon",
      "--thinking",
      "medium",
    ]);
  });

  test("a plan tab forked from a headless planner's run starts pi with --fork and asks only what the run left open", () => {
    const started = session(["plan", "--ticket", "2145", "--fork", "/runs/planner/session.jsonl", "--agents", "x"]);
    assert.equal(started.name, "plan-2145");
    assert.equal(started.placement, "tab");
    assert.deepEqual(started.args, [
      "--name",
      "plan-2145",
      "--model",
      "antigravity/gemini-4-neon",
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

  test("a session whose agent exists is not started again, and a new orchestrator starts on Hydrogen", () => {
    assert.equal(session(["orchestrator", "--agents", "shop-orchestrator"]).status, "exists");
    const started = session(["orchestrator", "--agents", "x"]);
    assert.equal(started.name, "shop-orchestrator");
    assert.deepEqual(started.args, ["--name", "shop-orchestrator", "--model", "antigravity/gemini-4-hydrogen"]);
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

  test("research starts on Neon at high thinking and proto starts on Hydrogen", () => {
    const research = session(["research", "--slug", "cache", "--topic", "query caching", "--agents", "x"]);
    assert.deepEqual(research.args, [
      "--name",
      "research-cache",
      "--model",
      "antigravity/gemini-4-neon",
      "--thinking",
      "high",
    ]);
    const proto = session(["proto", "--slug", "export", "--idea", "csv export", "--agents", "x"]);
    assert.deepEqual(proto.args, ["--name", "proto-export", "--model", "antigravity/gemini-4-hydrogen"]);
  });

  test("a build loop names no ticket, so the build takes every buildable one, and it needs its feature branch", () => {
    const started = session(["build-loop", "--feature", "feature/x", "--agents", "x"]);
    assert.equal(started.worktree, "build-loop");
    assert.equal(started.prompt, "/skill:build Feature branch: feature/x");
    assert.deepEqual(started.args.slice(2), ["--model", "antigravity/gemini-4-neon", "--thinking", "medium"]);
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

  test("a PR body in the template's shape passes, and one missing a part is refused by name before anything is pushed", async () => {
    const layer = await load(join(BUILD, "layer.mjs"));
    assert.deepEqual(layer.missingParts(readFileSync(join(ROOT, ".github/PULL_REQUEST_TEMPLATE.md"), "utf8")), []);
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
          join(BUILD, "layer.mjs"),
          ["publish", "--base", "main", "--title", "t", "--body-file", join(dir, "pr.md")],
          { cwd: dir },
        ),
      /lacks ## Problem, ## Assumptions, How to verify:, ## Attempted, ## Next/,
    );
  });

  test("a merge only merges: it links a stack first, merges it once and closes the ticket its top PR names", () => {
    const layer = readFileSync(join(BUILD, "layer.mjs"), "utf8");
    // The builder typechecked and tested its branch and the review passed it; a gate at merge took 2-13 minutes a PR.
    assert.doesNotMatch(layer, /gate/i);
    // #2277's stack merge refused layers a bare `gh pr create` opened: the merge links the chain first.
    assert.match(layer, /if \(flags\.stack\) linkStack\(chainFrom\(prs, top\.headRefName, target\), target\);/);
    // GitHub leaves a ticket open when its PR merges into a feature branch, so the merge closes the one the top PR names.
    assert.match(layer, /const tickets = \[ticketClosedBy\(top\.body\)\];/);
    assert.doesNotMatch(readFileSync(join(BUILD, "../references/branches-and-prs.md"), "utf8"), /gh pr create/);
  });

  test("a merged PR finishes the ticket its body closes, which GitHub leaves open on a feature branch", async () => {
    const layer = await load(join(BUILD, "layer.mjs"));
    assert.equal(layer.ticketClosedBy("Fix.\n\nCloses #1575 <!-- top PR only -->"), 1575);
    assert.equal(layer.ticketClosedBy("resolves #12"), 12);
    assert.equal(layer.ticketClosedBy("Mentions #9 only"), null);
    assert.equal(layer.ticketClosedBy(""), null);
    const layerSource = readFileSync(join(BUILD, "layer.mjs"), "utf8");
    assert.match(layerSource, /"issue", "close"|"issue",\s*"close"/);
  });

  test("the ledger keeps one line per ticket, in ticket order, and rewrites its section of a PR body", async () => {
    const ledger = await load(join(BUILD, "ledger.mjs"));
    let text = ledger.upsertLine("", 9, "second");
    text = ledger.upsertLine(text, 3, "first");
    text = ledger.upsertLine(text, 9, "second, revised");
    assert.equal(text, "- #3 first\n- #9 second, revised\n");
    assert.equal(ledger.replaceSection("Body\n", "Built", text), "Body\n\n## Built\n\n" + text);
    assert.equal(
      ledger.replaceSection("Body\n\n## Built\n\nold\n\n## Next\n\nx\n", "Built", text),
      "Body\n\n## Built\n\n" + text + "\n## Next\n\nx\n",
    );
    assert.ok(!existsSync(join(BUILD, "reconcile.mjs")));
    assert.ok(!existsSync(join(BUILD, "lib/reconcile.mjs")));
    assert.ok(!existsSync(join(BUILD, "lib/closing.mjs")));
    assert.ok(!existsSync(join(BUILD, "lib/pr-body.mjs")));
    assert.ok(!existsSync(join(BUILD, "lib/ledger.mjs")));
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
    const text =
      "- Drafted against: `abc1234`\nSee `src/a.ts:12`, `src/a.ts`, `README.md`, `layer.query`, `@outputty/pi`, `origin/main`, `prototype/x` and `--flag`.";
    assert.equal(body.draftedAgainst(text), "abc1234");
    assert.deepEqual(body.pathsIn(text), ["src/a.ts", "README.md"]);
    assert.deepEqual(body.pathsIn("- Base: `feature/kernel`\nSee `src/a.ts`."), ["src/a.ts"]);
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

  test("show me tickets lists the features with a buildable ticket now, the most buildable first", async () => {
    const order = await load(join(TRACKER, "lib/order.mjs"));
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
    const ticket = await load(join(TRACKER, "lib/ticket.mjs"));
    assert.equal(ticket.featureLabel("feature/consistency-pass"), "feature:consistency-pass");
    assert.throws(() => ticket.featureLabel("feature/"), /needs the feature it targets/);
    // A ticket filed with no feature would show in no feature's list, so the script refuses it before any gh call.
    assert.throws(
      () => node(join(TRACKER, "tickets.mjs"), ["file", "--title", "t", "--body-file", "issue.md"]),
      /file --title <t> --body-file <f> --feature <branch>/,
    );
  });
});

describe("the build picks tickets by facts a script reads", () => {
  test("each ticket is one builder; one sharing a path with a ticket started before it waits, and it says why it skips the rest", async () => {
    const { orchestratePick } = await load(join(BUILD, "lib/pick.mjs"));
    const ticket = (number, over = {}) => ({
      number,
      closed: false,
      onFeature: false,
      openBlockers: [],
      gone: [],
      paths: ["src/" + number + ".ts"],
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
      ticket(7, { paths: ["src/7.ts", "prd.md", "trd.md", "glossary.md", "code.md", "README.md", "docs/spec.md"] }),
      ticket(8, { paths: ["src/8.ts", "prd.md", "trd.md", "glossary.md", "code.md", "README.md", "docs/spec.md"] }),
    ]);
    assert.deepEqual(picked.take, [1, 7, 8]);
    assert.equal(picked.batches, undefined);
    assert.deepEqual(
      picked.skip.map((entry) => [entry.ticket, entry.reason, entry.why]),
      [
        [2, "overlap", "src/1.ts is also in #1, which starts first"],
        [3, "done", "closed, or its PR merged into the feature branch"],
        [4, "blocked", "open blockers #9"],
        [5, "outdated", "src/save.ts gone from the feature branch"],
        [6, "done", "closed, or its PR merged into the feature branch"],
      ],
    );
  });
});

describe("every script a skill names exists", () => {
  test("the build and tracker skills name only scripts that sit in a scripts or references folder", () => {
    const folders = [BUILD, TRACKER, HERDR];
    const skills = ["build", "tracker"];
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

  test("a reply's JSON is read through prose, and model-call exposes only Gemini models", async () => {
    const call = await load(join(BUILD, "lib/model-call.mjs"));
    assert.deepEqual(call.parseAnswer('Sure:\n```json\n{"verdict":"PASS","findings":[]}\n```'), {
      verdict: "PASS",
      findings: [],
    });
    assert.deepEqual(call.MODELS, {
      hydrogen: "antigravity/gemini-4-hydrogen",
      neon: "antigravity/gemini-4-neon",
    });
    assert.match(
      readFileSync(join(BUILD, "lib/model-call.mjs"), "utf8"),
      /Do not call any tools or inspect files; answer strictly from the prompt and output only the JSON object\./,
    );
  });

  test("classifyIssue caches by ticket digest and skips askModel on deterministic labels or cache hits", async () => {
    const { classifyIssue } = await load(join(BUILD, "classify.mjs"));
    const commonDir = mkdtempSync(join(tmpdir(), "classify-cache-"));
    let calls = 0;
    const fakeAsk = () => {
      calls++;
      return {
        stack: true,
        lines: 1500,
        layers: [
          { title: "L1", complexity: "standard" },
          { title: "L2", complexity: "high" },
        ],
        reason: "two layers",
      };
    };
    const issue = { title: "Refactor X", body: "Change A and B", labels: [{ name: "stack" }] };
    const first = classifyIssue({ ticket: 99, issue, commonDir, ask: fakeAsk });
    const second = classifyIssue({ ticket: 99, issue, commonDir, ask: fakeAsk });
    assert.equal(calls, 1);
    assert.equal(first.stack, true);
    assert.equal(second.source, "cache");
    assert.deepEqual(second.layers, first.layers);

    // Changing the issue body invalidates the cache.
    classifyIssue({ ticket: 99, issue: { ...issue, body: "Changed body" }, commonDir, ask: fakeAsk });
    assert.equal(calls, 2);

    // Deterministic no-stack + high skips askModel completely.
    const fast = classifyIssue({
      ticket: 100,
      issue: { title: "Small high", body: "...", labels: [{ name: "no-stack" }, { name: "high" }] },
      commonDir,
      ask: fakeAsk,
    });
    assert.equal(calls, 2);
    assert.deepEqual([fast.stack, fast.layers[0].complexity], [false, "high"]);
  });

  test("unwrap stops on stale drift and otherwise classifies and creates the ticket worktree", () => {
    const origin = mkdtempSync(join(tmpdir(), "unwrap-origin-"));
    const dir = mkdtempSync(join(tmpdir(), "unwrap-work-"));
    const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
    git(origin, "init", "-q", "--bare");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "remote", "add", "origin", origin);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/app.ts"), "export const v = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    const drafted = git(dir, "rev-parse", "HEAD").trim();
    git(dir, "push", "-q", "origin", "main");

    writeFileSync(
      join(dir, "ticket.md"),
      `- Base: \`main\`\n- Drafted against: \`${drafted}\`\n\n## Files\n\n- \`src/app.ts\`\n`,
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
        join(BUILD, "unwrap.mjs"),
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
    assert.equal(unwrapped.stale, false);
    assert.equal(unwrapped.classification.stack, false);
    assert.ok(existsSync(unwrapped.worktree));
    assert.match(unwrapped.worktree, /\.worktrees\/ticket-42$/);
    assert.ok(existsSync(unwrapped.ticketFile));
    assert.match(readFileSync(unwrapped.ticketFile, "utf8"), /# #42 Ticket 42/);

    writeFileSync(join(dir, "stale.md"), "- Base: main\n\n## Files\n\n- `src/app.ts`\n");
    const stale = JSON.parse(
      node(join(BUILD, "unwrap.mjs"), ["43", "--base", "main", "--no-claim", "--body-file", join(dir, "stale.md")], {
        cwd: dir,
      }),
    );
    assert.equal(stale.stale, true);
    assert.equal(stale.worktree, undefined);
  });

  test("step-check.mjs collects dirty files and affected tsconfig projects cleanly", async () => {
    const stepCheck = await load(join(BUILD, "step-check.mjs"));
    const { dir, git } = tempRepo();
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
    const verify = await load(join(BUILD, "lib/verify.mjs"));
    const receipt = verify.readReceipt(dir);
    assert.equal(receipt.head, verify.headShaOf(dir));
    assert.equal(receipt.typechecked, true);
    assert.deepEqual(receipt.rgZeroPassed, ["legacyHelper"]);
  });

  test("env.mjs resolves .nvmrc Node bins, coding bar, test layout, and excludes symlinked node_modules", async () => {
    const envLib = await load(join(BUILD, "lib/env.mjs"));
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

  test("layer.mjs verifyBeforeMerge blocks dirty worktrees and stale HEAD receipts", async () => {
    const layer = await load(join(BUILD, "layer.mjs"));
    const verify = await load(join(BUILD, "lib/verify.mjs"));
    const { dir, git } = tempRepo();
    const head = verify.headShaOf(dir);
    assert.doesNotThrow(() => layer.verifyBeforeMerge(dir, { headRefName: "main", headRefOid: head }));
    verify.updateReceipt(dir, { ok: true });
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

  test("review-prep.mjs parses numstat and bundles diff chunks, brief, todos.md, and preflight", async () => {
    const reviewPrep = await load(join(BUILD, "review-prep.mjs"));
    assert.deepEqual(reviewPrep.parseNumstat("12\t3\tsrc/a.ts\n-\t-\tbin.png\n"), [
      { file: "src/a.ts", lines: 15 },
      { file: "bin.png", lines: 0 },
    ]);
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
    const prepared = reviewPrep.prepareReview({ pr: 0, ticket: 99, base: "main", cwd: dir, rgZero: ["oldHelper"] });
    assert.equal(prepared.preflightOk, true);
    assert.equal(prepared.totalLines, 2);
    assert.equal(prepared.chunks.length, 1);
    assert.match(readFileSync(prepared.chunks[0].path, "utf8"), /newHelper/);
    assert.match(readFileSync(prepared.briefFile, "utf8"), /0 matches \(PASS\)/);
    assert.match(readFileSync(prepared.briefFile, "utf8"), /Diff Chunks/);
    assert.match(readFileSync(prepared.briefFile, "utf8"), /Coding Bar & Specs/);
    assert.match(readFileSync(prepared.preflightFile, "utf8"), /Deterministic Preflight Results/);
    assert.ok(existsSync(prepared.todosFile));
    assert.match(readFileSync(prepared.diffFile, "utf8"), /newHelper/);
  });
});
