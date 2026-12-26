import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  orchestrateProtoPublish,
  orchestrateProtoStart,
  orchestrateProtoStubs,
  parseStubDiff,
  updateTicketBase,
} from "../cli/prototype/proto.ts";

describe("outputty proto", () => {
  test("start fetches origin/<base> and switches to prototype/<name>", () => {
    const calls: string[][] = [];
    const res = orchestrateProtoStart({
      name: "my-idea",
      base: "main",
      gitFn: (args) => {
        calls.push([...args]);
        return "";
      },
    });
    assert.equal(res.branch, "prototype/my-idea");
    assert.deepEqual(calls, [
      ["fetch", "origin", "main"],
      ["switch", "-c", "prototype/my-idea", "origin/main"],
    ]);
  });

  test("stubs parses added TODO: stub lines with file and line numbers", () => {
    const diff = [
      "diff --git a/src/foo.ts b/src/foo.ts",
      "+++ b/src/foo.ts",
      "@@ -10,0 +11,3 @@",
      "+const ok = 1;",
      "+// TODO: stub - replace mock with real client",
      "+export { ok };",
    ].join("\n");
    assert.deepEqual(parseStubDiff(diff), [
      { file: "src/foo.ts", line: 12, text: "// TODO: stub - replace mock with real client" },
    ]);
    const res = orchestrateProtoStubs({ gitFn: () => diff });
    assert.equal(res.count, 1);
  });

  test("publish pushes prototype branch and updates - Base: on GitHub ticket", async () => {
    const gitCalls: string[][] = [];
    let updatedBody = "";
    const githubPort = {
      async resolve() {
        return {
          owner: "outputty",
          repo: "pi",
          octokit: {
            rest: {
              issues: {
                async get() {
                  return {
                    data: {
                      number: 123,
                      title: "Test",
                      state: "open",
                      body: "### Outcomes\n\n- Works\n\n## Next\n\n- Base: main\n",
                      labels: [],
                      html_url: "https://github.com/outputty/pi/issues/123",
                    },
                  };
                },
                async listComments() {
                  return { data: [] };
                },
                async update({ body }: { body: string }) {
                  updatedBody = body;
                  return { data: { number: 123, html_url: "https://github.com/outputty/pi/issues/123" } };
                },
              },
            },
          } as any,
        };
      },
    };

    const res = await orchestrateProtoPublish({
      ticket: 123,
      base: "main",
      gitFn: (args) => {
        gitCalls.push([...args]);
        if (args[0] === "rev-parse") return "prototype/my-idea\n";
        if (args[0] === "diff") return "+++ b/a.ts\n@@ -1,0 +1,1 @@\n+// TODO: stub - x\n";
        return "";
      },
      githubPort,
    });

    assert.equal(res.branch, "prototype/my-idea");
    assert.equal(res.pushed, true);
    assert.equal(res.ticketUpdated, 123);
    assert.equal(res.stubs.length, 1);
    assert.equal(updatedBody, "### Outcomes\n\n- Works\n\n## Next\n\n- Base: prototype/my-idea\n");
    assert.equal(updateTicketBase("No base yet", "prototype/x"), "No base yet\n- Base: prototype/x\n");
    assert.deepEqual(gitCalls.slice(0, 2), [
      ["rev-parse", "--abbrev-ref", "HEAD"],
      ["push", "-u", "origin", "prototype/my-idea"],
    ]);
  });
});
