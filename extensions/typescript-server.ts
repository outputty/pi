/**
 * Talks to TypeScript 7's own language server, `tsc --lsp --stdio`, for one repo.
 *
 * TypeScript 7 ships no tsserver, so servers built on it (vtsls, typescript-language-server) cannot answer for a
 * TypeScript 7 project; this client starts the repo's own `node_modules/.bin/tsc`.
 *
 * @example
 * const server = await TypeScriptServer.start("/repo");
 * const uri = server.open("src/engine.ts");
 * await server.request("textDocument/documentSymbol", { textDocument: { uri } });
 * await server.diagnostics("src/engine.ts"); // [{ range, code: 2322, message: "Type 'string' is not assignable…" }]
 * server.stop();
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Returns the TypeScript 7 `tsc` that serves `repo`: the repo's own, else the global one on PATH.
 *
 * A worktree a build just created has no node_modules yet, so the global install answers until the repo has its own.
 *
 * Raises:
 *   Error: when neither is TypeScript 7, the first with `--lsp`.
 */
export function typescript7For(repo: string): string {
  const candidates = [join(repo, "node_modules/.bin/tsc"), "tsc"];
  // The repo's own tsc comes first, so the server reports what the repo's typecheck reports.
  const found = candidates.find((tsc) =>
    /^Version 7\./.test(spawnSync(tsc, ["--version"], { cwd: repo, encoding: "utf8" }).stdout ?? ""),
  );
  if (!found)
    throw new Error(
      "lsp needs TypeScript 7's tsc in " + repo + "/node_modules/.bin or on PATH; run npm install -g typescript@7",
    );
  return found;
}

/** One error or warning the server reports for a file. */
export interface Diagnostic {
  range: { start: { line: number; character: number } };
  code?: number | string;
  severity?: number;
  message: string;
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export class TypeScriptServer {
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly sent = new Map<string, { version: number; text: string }>();

  readonly repo: string;
  private readonly process: ChildProcessWithoutNullStreams;

  private constructor(repo: string, server: ChildProcessWithoutNullStreams) {
    this.repo = repo;
    this.process = server;
    server.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
  }

  /** Starts the repo's TypeScript 7 `tsc --lsp`, else the global one, and completes the handshake. */
  static async start(repo: string): Promise<TypeScriptServer> {
    const tsc = typescript7For(repo);
    const server = new TypeScriptServer(repo, spawn(tsc, ["--lsp", "--stdio"], { cwd: repo }));
    await server.request("initialize", {
      processId: globalThis.process.pid,
      rootUri: pathToFileURL(repo).href,
      capabilities: {
        textDocument: {
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          diagnostic: {},
          // Markdown hovers fence the signature apart from the doc comment that follows it.
          hover: { contentFormat: ["markdown", "plaintext"] },
        },
      },
    });
    server.notify("initialized", {});
    return server;
  }

  /** Sends one request and resolves its result. */
  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  /** Opens a repo-relative file, or sends its text again when it changed on disk, so the server answers for it as it is now; returns its uri. */
  open(file: string): string {
    const uri = pathToFileURL(join(this.repo, file)).href;
    const text = readFileSync(join(this.repo, file), "utf8");
    const last = this.sent.get(file);
    // A file the server has as it is on disk needs nothing sent.
    if (last?.text === text) return uri;
    const version = (last?.version ?? 0) + 1;
    this.sent.set(file, { version, text });
    if (!last) this.notify("textDocument/didOpen", { textDocument: { uri, languageId: "typescript", version, text } });
    else this.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
    return uri;
  }

  /** Returns the errors and warnings the server reports for a repo-relative file as it is on disk now. */
  async diagnostics(file: string): Promise<Diagnostic[]> {
    const uri = this.open(file);
    const report = (await this.request("textDocument/diagnostic", { textDocument: { uri } })) as {
      items?: Diagnostic[];
    } | null;
    return report?.items ?? [];
  }

  /** Stops the server process. */
  stop(): void {
    this.process.kill();
  }

  private notify(method: string, params: unknown): void {
    this.send({ method, params });
  }

  private send(message: object): void {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.process.stdin.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
  }

  private receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (let message = this.nextMessage(); message; message = this.nextMessage()) this.settle(message);
  }

  /** Cuts one whole message off the buffer, or returns undefined while it is incomplete. */
  private nextMessage(): { id?: number; method?: string; result?: unknown; error?: unknown } | undefined {
    const headerEnd = this.buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return undefined;
    const length = Number(/Content-Length: (\d+)/i.exec(this.buffer.subarray(0, headerEnd).toString())?.[1]);
    if (this.buffer.length < headerEnd + 4 + length) return undefined;
    const body = this.buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
    this.buffer = this.buffer.subarray(headerEnd + 4 + length);
    return JSON.parse(body);
  }

  private settle(message: { id?: number; method?: string; result?: unknown; error?: unknown }): void {
    // A request from the server, such as a progress token, wants a reply before it goes on.
    if (message.id !== undefined && message.method) return this.send({ id: message.id, result: null });
    const waiting = message.id === undefined ? undefined : this.pending.get(message.id);
    if (!waiting) return;
    this.pending.delete(message.id!);
    if (message.error) return waiting.reject(new Error(JSON.stringify(message.error)));
    waiting.resolve(message.result);
  }
}
