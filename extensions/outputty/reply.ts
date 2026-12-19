const CONTEXT_CHARS = 4000;
const RECENT_REPLIES = 3;

/** The reply that closed the session's latest turn, which the summary page shows above everything else. */
export interface SessionReply {
  text: string;
  /** When the session wrote it, as an ISO time. */
  at: string;
}

/** One entry of a session's branch, as `ctx.sessionManager.getBranch()` gives it. */
export interface BranchEntry {
  type: string;
  timestamp: string;
  message?: { role: string; content?: unknown };
}

/** Minimal model descriptor from Pi's ExtensionContext. */
export interface ModelInfo {
  provider: string;
  id: string;
}

/** Live session context sent to piqado when it handles a `context_request`. */
export interface SessionContextPayload {
  text: string;
  firstUserMessage?: string;
  recentReplies: string[];
  activeModel?: string;
  availableModels: string[];
}

/** Minimal ExtensionContext subset needed to extract session context. */
export interface ContextSource {
  sessionManager: {
    getBranch(): readonly BranchEntry[];
  };
  model?: ModelInfo;
  modelRegistry?: {
    getAvailable(): readonly ModelInfo[];
  };
}

/**
 * Reads the reply that closed the session's latest turn, its executive summary and recap included, so the summary page
 * opens with exactly what the session last told the user.
 */
export function latestReply(entries: readonly BranchEntry[]): SessionReply | undefined {
  return entries
    .flatMap((entry) =>
      entry.type === "message" && entry.message?.role === "assistant"
        ? [
            {
              text: messageText(entry.message.content).trim(),
              at: entry.timestamp,
            },
          ]
        : [],
    )
    .filter((reply) => reply.text)
    .at(-1);
}

/** Reads the text of a message's content, a string or a list of blocks. */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type?: string; text?: string } => Boolean(block && typeof block === "object"))
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

/**
 * Reads the session's first user message, its last 3 assistant replies, and active/available model IDs
 * for `piqado`'s `context_request` RPC.
 */
export function sessionContext(ctx: ContextSource): SessionContextPayload {
  const messages = ctx.sessionManager
    .getBranch()
    .filter((entry) => entry.type === "message" && entry.message)
    .map((entry) => ({
      role: entry.message!.role,
      text: messageText(entry.message!.content).trim(),
    }))
    .filter((message) => message.text);

  const firstUser = messages.find((message) => message.role === "user")?.text.slice(0, CONTEXT_CHARS);
  const recentReplies = messages
    .filter((message) => message.role === "assistant")
    .slice(-RECENT_REPLIES)
    .map((message) => message.text.slice(0, CONTEXT_CHARS));

  const lines: string[] = [];
  if (firstUser) lines.push(`user: ${firstUser}`);
  for (const reply of recentReplies) lines.push(`assistant: ${reply}`);

  const activeModel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
  const availableModels = (ctx.modelRegistry?.getAvailable() ?? []).map((model) => `${model.provider}/${model.id}`);

  return {
    text: lines.join("\n\n"),
    ...(firstUser ? { firstUserMessage: firstUser } : {}),
    recentReplies,
    ...(activeModel ? { activeModel } : {}),
    availableModels,
  };
}
