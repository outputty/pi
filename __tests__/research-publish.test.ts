import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { orchestrateResearchPublish } from "../cli/research/publish.ts";

describe("outputty research publish", () => {
  test("commits docs/research/<slug>.md, pushes branch, and opens PR via @octokit/rest", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "outputty-research-pub-"));
    try {
      mkdirSync(join(repoDir, "docs", "research"), { recursive: true });
      writeFileSync(join(repoDir, "docs", "research", "my-topic.md"), "# My Topic\n");

      const gitCalls: string[][] = [];
      let createdPr: Record<string, unknown> | undefined;

      const githubPort = {
        async resolve() {
          return {
            owner: "outputty",
            repo: "pi",
            octokit: {
              rest: {
                pulls: {
                  async list() {
                    return { data: [] };
                  },
                  async create(payload: Record<string, unknown>) {
                    createdPr = payload;
                    return {
                      data: {
                        number: 77,
                        title: payload.title,
                        base: { ref: payload.base },
                        head: { ref: payload.head, sha: "abc" },
                        body: payload.body,
                        html_url: "https://github.com/outputty/pi/pull/77",
                      },
                    };
                  },
                },
              },
            } as any,
          };
        },
      };

      const res = await orchestrateResearchPublish({
        slug: "my-topic",
        title: "docs(research): my-topic",
        base: "main",
        cwd: repoDir,
        gitFn: (args) => {
          gitCalls.push([...args]);
          if (args[0] === "rev-parse") return "main\n";
          if (args[0] === "status") return "A  docs/research/my-topic.md\n";
          return "";
        },
        githubPort,
      });

      assert.equal(res.branch, "research/my-topic");
      assert.equal(res.docPath, "docs/research/my-topic.md");
      assert.equal(createdPr?.title, "docs(research): my-topic");
      assert.equal(createdPr?.head, "research/my-topic");
      assert.equal(createdPr?.base, "main");
      assert.deepEqual(gitCalls, [
        ["rev-parse", "--abbrev-ref", "HEAD"],
        ["switch", "-c", "research/my-topic"],
        ["add", "docs/research/my-topic.md"],
        ["status", "--porcelain", "--", "docs/research/my-topic.md"],
        ["commit", "-m", "docs(research): my-topic"],
        ["push", "-u", "origin", "research/my-topic"],
      ]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
