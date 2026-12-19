/**
 * Language server JSON-RPC stdio client split strictly into `queries` and void `commands`
 * (zero classes, zero mixed open-and-return methods).
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_LANGUAGE_IDS: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescriptreact",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascriptreact",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
};

export interface LspServerOptions {
  command?: string[];
  languageIds?: Record<string, string>;
}

/** One error or warning reported by the language server for a file. */
export interface Diagnostic {
  range: { start: { line: number; character: number } };
  code?: number | string;
  severity?: number;
  message: string;
}

export interface LanguageServer {
  readonly repo: string;
  readonly queries: {
    uriOf(file: string): string;
    request(method: string, params: unknown): Promise<unknown>;
    diagnostics(file: string): Promise<Diagnostic[]>;
  };
  readonly commands: {
    syncDocument(file: string): void;
    stop(): void;
  };
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

/** Pure query returning the TypeScript 7 `tsc` binary serving `repo`. */
export function typescript7For(repo: string): string {
  const candidates = [join(repo, "node_modules/.bin/tsc"), "tsc"];
  const found = candidates.find((tsc) =>
    /^Version 7\./.test(spawnSync(tsc, ["--version"], { cwd: repo, encoding: "utf8" }).stdout ?? ""),
  );
  if (!found) {
    throw new Error(
      "lsp needs TypeScript 7's tsc in " + repo + "/node_modules/.bin or on PATH; run npm install -g typescript@7",
    );
  }
  return found;
}

/** Starts the configured language server and exposes separate read-only `queries` and void `commands`. */
export async function startLanguageServer(repo: string, options: LspServerOptions = {}): Promise<LanguageServer> {
  const command = options.command?.length ? options.command : [typescript7For(repo), "--lsp", "--stdio"];
  const languageIds = { ...DEFAULT_LANGUAGE_IDS, ...(options.languageIds ?? {}) };
  const child = spawn(command[0], command.slice(1), { cwd: repo });

  let buffer = Buffer.alloc(0);
  let nextId = 1;
  const pending = new Map<number, PendingRequest>();
  const sent = new Map<string, { version: number; text: string }>();

  const send = (message: object) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    child.stdin.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
  };

  const notify = (method: string, params: unknown) => send({ method, params });

  const failAll = (reason: string) => {
    if (pending.size === 0) return;
    const err = new Error(reason);
    for (const waiting of pending.values()) waiting.reject(err);
    pending.clear();
  };

  const nextMessage = (): { id?: number; method?: string; result?: unknown; error?: unknown } | undefined => {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return undefined;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1]);
    if (buffer.length < headerEnd + 4 + length) return undefined;
    const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
    buffer = buffer.subarray(headerEnd + 4 + length);
    return JSON.parse(body) as { id?: number; method?: string; result?: unknown; error?: unknown };
  };

  const settle = (message: { id?: number; method?: string; result?: unknown; error?: unknown }) => {
    if (message.id !== undefined && message.method) {
      send({ id: message.id, result: null });
      return;
    }
    const waiting = message.id === undefined ? undefined : pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id!);
    if (message.error) waiting.reject(new Error(JSON.stringify(message.error)));
    else waiting.resolve(message.result);
  };

  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let message = nextMessage(); message; message = nextMessage()) settle(message);
  });
  child.on("error", (err: Error) => failAll(`lsp server error: ${err.message}`));
  child.on("exit", (code, signal) => failAll(`lsp server exited (${code ?? signal ?? "unknown"})`));

  const uriOf = (file: string) => pathToFileURL(join(repo, file)).href;

  const request = (method: string, params: unknown): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  };

  const syncDocument = (file: string): void => {
    const uri = uriOf(file);
    const text = readFileSync(join(repo, file), "utf8");
    const last = sent.get(file);
    if (last?.text === text) return;
    const version = (last?.version ?? 0) + 1;
    sent.set(file, { version, text });
    const languageId = languageIds[extname(file).toLowerCase()] ?? "plaintext";
    if (!last) notify("textDocument/didOpen", { textDocument: { uri, languageId, version, text } });
    else notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
  };

  await request("initialize", {
    processId: globalThis.process.pid,
    rootUri: pathToFileURL(repo).href,
    capabilities: {
      textDocument: {
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        diagnostic: {},
        hover: { contentFormat: ["markdown", "plaintext"] },
      },
    },
  });
  notify("initialized", {});

  return {
    repo,
    queries: {
      uriOf,
      request,
      async diagnostics(file: string): Promise<Diagnostic[]> {
        syncDocument(file);
        const report = (await request("textDocument/diagnostic", { textDocument: { uri: uriOf(file) } })) as {
          items?: Diagnostic[];
        } | null;
        return report?.items ?? [];
      },
    },
    commands: {
      syncDocument,
      stop() {
        failAll("lsp server stopped");
        child.kill();
      },
    },
  };
}
