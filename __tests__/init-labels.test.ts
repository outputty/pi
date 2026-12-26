import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { orchestrateInitLabels, STANDARD_TRACKER_LABELS } from "../cli/init/labels.ts";

describe("outputty init labels", () => {
  test("dry-run plans all standard labels and live run creates missing ones while treating 422 as existing", async () => {
    const preview = await orchestrateInitLabels({ dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.labels.length, STANDARD_TRACKER_LABELS.length);
    assert.ok(preview.labels.every((label) => label.status === "planned"));

    const calls: Array<{ name: string; color: string }> = [];
    const githubPort = {
      async resolve() {
        return {
          owner: "outputty",
          repo: "pi",
          octokit: {
            rest: {
              issues: {
                async createLabel({ name, color }: { name: string; color: string }) {
                  calls.push({ name, color });
                  if (name === "ready") {
                    const err = new Error("already exists") as Error & { status: number };
                    err.status = 422;
                    throw err;
                  }
                },
              },
            },
          } as any,
        };
      },
    };

    const result = await orchestrateInitLabels({ githubPort });
    assert.equal(calls.length, STANDARD_TRACKER_LABELS.length);
    assert.equal(result.labels.find((label) => label.name === "ready")?.status, "exists");
    assert.equal(result.labels.find((label) => label.name === "needs-planning")?.status, "created");
  });
});
