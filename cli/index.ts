#!/usr/bin/env node
/** Unified outputty CLI router dispatching build, plan, herdr, init, and research subcommands. */
import { buildCommand } from "./build/index.ts";
import { herdrCommand } from "./herdr/index.ts";
import { initCommand } from "./init/index.ts";
import { isMain, runCli } from "./lib/cli.ts";
import { planCommand } from "./plan/index.ts";
import { command as protoCommand } from "./prototype/proto.ts";
import { researchCommand } from "./research/index.ts";

export const rootCommand = {
  meta: {
    name: "outputty",
    description: "Unified CLI for @outputty/pi build, plan, herdr, init, proto, and research workflows",
  },
  subCommands: {
    build: buildCommand,
    plan: planCommand,
    herdr: herdrCommand,
    init: initCommand,
    proto: protoCommand,
    research: researchCommand,
  },
};

if (isMain(import.meta.url)) await runCli(rootCommand as any);
