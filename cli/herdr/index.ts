import { command as fleet } from "./fleet.ts";
import { command as session } from "./session.ts";

/**
 * Root `herdr` subcommand router.
 *
 * @example
 * subCommands: { herdr: herdrCommand }
 */
export const herdrCommand = {
  meta: { name: "herdr", description: "Manage Herdr sessions and agent fleet" },
  subCommands: {
    fleet,
    session,
  },
};
