import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { notifyOrchestratorFor } from "../../cli/lib/notify.ts";
import { OUTPUTTY_EVENTS, type OutputtyDeps } from "../lib/deps.ts";
import { createGithubPort } from "./client.ts";
import { runGithubPrStack, type GithubPrStackParams } from "./pr-stack.ts";
import { runGithubTicket, type GithubTicketParams } from "./tickets.ts";

export const GITHUB_TICKET_TOOL_NAME = "github_ticket" as const;
export const GITHUB_PR_STACK_TOOL_NAME = "github_pr_stack" as const;

const TICKET_EVENT_BY_ACTION: Partial<Record<string, string>> = {
  create: OUTPUTTY_EVENTS.GITHUB_TICKET_CREATED,
  edit: OUTPUTTY_EVENTS.GITHUB_TICKET_EDITED,
  close: OUTPUTTY_EVENTS.GITHUB_TICKET_CLOSED,
  reopen: OUTPUTTY_EVENTS.GITHUB_TICKET_REOPENED,
  halt: OUTPUTTY_EVENTS.GITHUB_TICKET_HALTED,
  unhalt: OUTPUTTY_EVENTS.GITHUB_TICKET_UNHALTED,
  ready: OUTPUTTY_EVENTS.GITHUB_TICKET_READY,
  block: OUTPUTTY_EVENTS.GITHUB_TICKET_BLOCKED,
};

const PR_STACK_EVENT_BY_ACTION: Partial<Record<string, string>> = {
  publish: OUTPUTTY_EVENTS.GITHUB_PR_STACK_PUBLISHED,
  chain: OUTPUTTY_EVENTS.GITHUB_PR_STACK_CHAINED,
  merge: OUTPUTTY_EVENTS.GITHUB_PR_STACK_MERGED,
};

const textResult = (payload: unknown) => [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }];

function emitTicketEvents(deps: OutputtyDeps, cwd: string, action: string, result: Record<string, unknown>): void {
  deps.bus.emit(OUTPUTTY_EVENTS.GITHUB_ACTION, { tool: GITHUB_TICKET_TOOL_NAME, action, cwd, result });
  if (action === "batch" && Array.isArray(result.results)) {
    for (const item of result.results) {
      if (item && typeof item === "object") {
        const sub = item as Record<string, unknown>;
        const subAction = typeof sub.action === "string" ? sub.action : "";
        const ev = TICKET_EVENT_BY_ACTION[subAction];
        if (ev) deps.bus.emit(ev, { cwd, ...sub });
      }
    }
    return;
  }
  const eventName = TICKET_EVENT_BY_ACTION[action];
  if (eventName) deps.bus.emit(eventName, { cwd, ...result });
}

/**
 * Registers the `github_ticket` and `github_pr_stack` Pi extension tools and emits `pi.events` on every action.
 *
 * @example
 * attachGithub(pi, deps);
 */
export function attachGithub(pi: ExtensionAPI, deps: OutputtyDeps): void {
  const github = deps.github ?? createGithubPort({ env: deps.env });

  pi.registerTool({
    name: GITHUB_TICKET_TOOL_NAME,
    label: "GitHub Ticket",
    description:
      "Manage GitHub issue tickets via @octokit/rest (list, view, create, edit, batch, close, reopen, halt, unhalt, ready, block).",
    promptSnippet: "Manage GitHub issue tickets directly via @octokit/rest",
    promptGuidelines: ["Use `github_ticket` for all GitHub issue operations via @octokit/rest."],
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal("list"),
        Type.Literal("view"),
        Type.Literal("create"),
        Type.Literal("edit"),
        Type.Literal("batch"),
        Type.Literal("close"),
        Type.Literal("reopen"),
        Type.Literal("halt"),
        Type.Literal("unhalt"),
        Type.Literal("ready"),
        Type.Literal("block"),
      ]),
      number: Type.Optional(Type.Integer({ description: "Issue number" })),
      feature: Type.Optional(Type.String({ description: "Feature branch or slug (e.g. feature/foo)" })),
      parked: Type.Optional(Type.Boolean({ description: "Filter parked tickets on list" })),
      state: Type.Optional(Type.Union([Type.Literal("open"), Type.Literal("closed"), Type.Literal("all")])),
      mode: Type.Optional(Type.Union([Type.Literal("tickets"), Type.Literal("features")])),
      title: Type.Optional(Type.String({ description: "Ticket title" })),
      body: Type.Optional(Type.String({ description: "Ticket markdown body" })),
      priority: Type.Optional(Type.String({ description: "Priority: high, medium, or low" })),
      stack: Type.Optional(Type.Boolean({ description: "Add stack label when ready" })),
      blockedBy: Type.Optional(Type.Array(Type.Integer())),
      addLabels: Type.Optional(Type.Array(Type.String())),
      removeLabels: Type.Optional(Type.Array(Type.String())),
      keepLabels: Type.Optional(Type.Boolean()),
      addBlockedBy: Type.Optional(Type.Array(Type.Integer())),
      removeBlockedBy: Type.Optional(Type.Array(Type.Integer())),
      operations: Type.Optional(Type.Array(Type.Any(), { description: "Batch operations for action=batch" })),
      reason: Type.Optional(Type.String({ description: "Close/halt/block reason" })),
      why: Type.Optional(Type.String({ description: "Halt Why explanation" })),
      what: Type.Optional(Type.String({ description: "Halt What needs deciding" })),
      comment: Type.Optional(Type.String({ description: "Optional comment on close/reopen" })),
    }),
    async execute(_id, rawParams, _signal, _onUpdate, ctx) {
      const params = rawParams as GithubTicketParams;
      const cwd = ctx?.cwd || process.cwd();
      try {
        const ghCtx = await github.resolve(cwd);
        const result = await runGithubTicket(ghCtx, params);
        emitTicketEvents(deps, cwd, params.action, result);
        return { content: textResult(result), details: result };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { content: textResult({ error: message }), details: { error: message }, isError: true };
      }
    },
  });

  pi.registerTool({
    name: GITHUB_PR_STACK_TOOL_NAME,
    label: "GitHub PR Stack",
    description: "Manage stacked GitHub pull requests via @octokit/rest (publish, chain, merge).",
    promptSnippet: "Publish, inspect chains, and merge stacked PRs via @octokit/rest",
    promptGuidelines: ["Use `github_pr_stack` for PR stack publish/chain/merge operations via @octokit/rest."],
    parameters: Type.Object({
      action: Type.Union([Type.Literal("publish"), Type.Literal("chain"), Type.Literal("merge")]),
      base: Type.Optional(Type.String({ description: "Target base branch (e.g. feature/foo or main)" })),
      below: Type.Optional(Type.String({ description: "Immediate base branch below this layer" })),
      branch: Type.Optional(Type.String({ description: "PR head branch" })),
      title: Type.Optional(Type.String({ description: "PR title" })),
      body: Type.Optional(Type.String({ description: "PR body" })),
      layer: Type.Optional(Type.Integer({ description: "1-based stack layer index" })),
      stack: Type.Optional(Type.Boolean({ description: "Operate on full PR chain" })),
      top: Type.Optional(Type.String({ description: "Top branch of chain for action=chain" })),
      changed: Type.Optional(Type.String({ description: "Changed branch for restackPlan in action=chain" })),
      pr: Type.Optional(Type.Integer({ description: "PR number for action=merge" })),
      into: Type.Optional(Type.String({ description: "Target feature branch for stacked merge" })),
      mergeMethod: Type.Optional(Type.Union([Type.Literal("merge"), Type.Literal("squash"), Type.Literal("rebase")])),
    }),
    async execute(_id, rawParams, _signal, _onUpdate, ctx) {
      const params = rawParams as GithubPrStackParams;
      const cwd = ctx?.cwd || process.cwd();
      try {
        const ghCtx = await github.resolve(cwd);
        const result = await runGithubPrStack(ghCtx, params);
        if (params.action === "merge") {
          const closed = Array.isArray(result.closed) ? (result.closed as number[]) : [];
          const target = String(result.into ?? params.into ?? "");
          const ref = closed.length ? closed.map((n) => `#${n}`).join(", ") : `PR #${result.merged}`;
          if (notifyOrchestratorFor(cwd, `READY ${ref} PR #${result.merged} merged into ${target}.`)) {
            result.notifiedOrchestrator = true;
          }
        }
        deps.bus.emit(OUTPUTTY_EVENTS.GITHUB_ACTION, {
          tool: GITHUB_PR_STACK_TOOL_NAME,
          action: params.action,
          cwd,
          result,
        });
        const eventName = PR_STACK_EVENT_BY_ACTION[params.action];
        if (eventName) deps.bus.emit(eventName, { cwd, ...result });
        return { content: textResult(result), details: result };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { content: textResult({ error: message }), details: { error: message }, isError: true };
      }
    },
  });
}
