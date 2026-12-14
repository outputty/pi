/**
 * pi-subagents workflow script for parallel PR review fanout.
 * Copy to `.pi/skills/review/scripts/fanout.js` and edit `SPECIALISTS` to match the repo's `.pi/skills/review-*` skills.
 *
 * @example
 * subagent({ workflow: "./.pi/skills/review/scripts/fanout.js", async: false, label: "PR 42 review", args: { pr: "42", ticket: "12", tmpDir: "/tmp/repo-review-pr-42.XXXXXX" } })
 */
const pr = String(args.pr ?? "").trim();
const ticket = String(args.ticket ?? "").trim();
const tmpDir = String(args.tmpDir ?? "").trim();

if (!pr || !ticket || !tmpDir) {
  throw new Error("fanout.js requires args: { pr, ticket, tmpDir }.");
}

const SPECIALISTS = [
  { key: "done-when-breakage", skill: "review-done-when-breakage", label: "done-when+breakage", extra: "" },
  { key: "principles", skill: "review-principles", label: "principles", extra: "" },
  { key: "dx-api", skill: "review-dx-api", label: "dx+api", extra: "" },
  {
    key: "hygiene-style",
    skill: "review-hygiene-style",
    label: "hygiene+style",
    extra: `\nRead the full hunk list at ${tmpDir}/hunks.txt and account for every hunk.`,
  },
];

const sharedHeader = [
  `Review PR ${pr}, ticket ${ticket}.`,
  `Read shared PR/ticket/decisions brief at ${tmpDir}/brief.md and unified diff at ${tmpDir}/diff.patch (do NOT re-run gh pr diff or gh issue view).`,
  "Do NOT edit any file in the worktree and do NOT spawn subagents.",
].join("\n");

const results = await runs.all(
  SPECIALISTS.map((specialist) => ({
    key: specialist.key,
    label: `PR ${pr} ${specialist.label}`,
    agent: "review",
    model: "antigravity-acp/gemini-4-hydrogen",
    skill: specialist.skill,
    task: `Read and follow the ${specialist.skill} skill listed in <available_skills> (do NOT read .pi/skills/review/SKILL.md).\n\n${sharedHeader}${specialist.extra}`,
  })),
);

return results.map((result) => ({
  key: result.key,
  ok: result.ok,
  error: result.error ?? null,
  output: result.output,
}));
