import { command as archive } from "./archive.ts";
import { command as checkDraft } from "./check-draft.ts";
import { command as context } from "./context.ts";
import { command as others } from "./others.ts";
import { command as specPr } from "./spec-pr.ts";

/**
 * Root `plan` subcommand router.
 *
 * @example
 * subCommands: { plan: planCommand }
 */
export const planCommand = {
  meta: { name: "plan", description: "Planning workflow helpers and spec PR automation" },
  subCommands: {
    archive,
    "check-draft": checkDraft,
    context,
    others,
    "spec-pr": specPr,
  },
};
