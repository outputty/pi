/** The parts every PR body carries, as `.github/PULL_REQUEST_TEMPLATE.md` lays them out, so the user reads what a PR did. */
const PARTS = ["## Problem", "## Assumptions", "## Solution", "How to verify:", "## Attempted", "## Next"];

/** The template parts a PR body lacks, in template order; empty when it has them all. */
export function missingParts(body) {
  return PARTS.filter((part) => !body.split("\n").some((line) => line.trim().startsWith(part)));
}

/** Refuses a PR body that lacks a part of the template, naming each part it lacks. */
export function requireTemplate(body, pr) {
  const missing = missingParts(body);
  // A body without these parts tells the user nothing of what was done or how to check it.
  if (missing.length)
    throw new Error(
      pr + " lacks " + missing.join(", ") + ": write it in the shape of .github/PULL_REQUEST_TEMPLATE.md",
    );
}
