import { command as fanOut } from "./fan-out.ts";
import { command as publish } from "./publish.ts";

/**
 * Root `research` subcommand router.
 *
 * @example
 * subCommands: { research: researchCommand }
 */
export const researchCommand = {
  meta: { name: "research", description: "Research orchestration and Mega Fan-Out tools" },
  subCommands: {
    "fan-out": fanOut,
    publish,
  },
};
