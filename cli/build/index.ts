import { command as baseVerify } from "./base-verify.ts";
import { command as classify } from "./classify.ts";
import { command as closeTicket } from "./close-ticket.ts";
import { command as commit } from "./commit.ts";
import { command as complexity } from "./complexity.ts";
import { command as exec } from "./exec.ts";
import { command as fileFollowup } from "./file-followup.ts";
import { command as friction } from "./friction.ts";
import { command as layer } from "./layer.ts";
import { command as ledger } from "./ledger.ts";
import { command as pick } from "./pick.ts";
import { command as postReport } from "./post-report.ts";
import { command as prDraft } from "./pr-draft.ts";
import { command as reviewPrep } from "./review-prep.ts";
import { command as rgGate } from "./rg-gate.ts";
import { command as stepCheck } from "./step-check.ts";
import { command as unwrap } from "./unwrap.ts";

/**
 * Root `build` subcommand router.
 *
 * @example
 * subCommands: { build: buildCommand }
 */
export const buildCommand = {
  meta: { name: "build", description: "Build workflow, verification, and PR/stack automation" },
  subCommands: {
    "base-verify": baseVerify,
    classify,
    "close-ticket": closeTicket,
    commit,
    complexity,
    exec,
    "file-followup": fileFollowup,
    friction,
    layer,
    ledger,
    pick,
    "post-report": postReport,
    "pr-draft": prDraft,
    "review-prep": reviewPrep,
    "rg-gate": rgGate,
    "step-check": stepCheck,
    unwrap,
  },
};
