import { command as check } from "./check.ts";
import { command as detect } from "./detect.ts";
import { command as preCommit } from "./pre-commit.ts";

/**
 * Root `init` subcommand router.
 *
 * @example
 * subCommands: { init: initCommand }
 */
export const initCommand = {
  meta: { name: "init", description: "Inspect and initialize repository setup for outputty" },
  subCommands: {
    check,
    detect,
    "pre-commit": preCommit,
  },
};
