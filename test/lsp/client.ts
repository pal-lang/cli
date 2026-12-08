import type { TestContext } from "node:test";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stopsBefore } from "../repository.js";
import { createProtocolConnection, StreamMessageReader, StreamMessageWriter, type Diagnostic, type ProtocolConnection } from "vscode-languageserver-protocol/node";

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");

export interface LspClient {
  connection: ProtocolConnection;
  uri(path: string): string;
  open(path: string, text: string, languageId?: string): void;
  /** Replaces the whole buffer, unsaved. */
  change(path: string, text: string): void;
  close(path: string): void;
  /** The next diagnostics published for a file that satisfy `until`. */
  diagnostics(path: string, until?: (diagnostics: Diagnostic[]) => boolean): Promise<Diagnostic[]>;
  /** The latest diagnostics published for a file; `undefined` before any. */
  latest(path: string): Diagnostic[] | undefined;
  request<R>(method: string, params: unknown): Promise<R>;
  /** What the server answered to `initialize`. */
  initialized: { capabilities: Record<string, unknown>; serverInfo?: { name: string; version?: string } };
}

/** `pal-cli lsp serve --stdio` started in `root` and initialised with it as the workspace folder; shut down after the test. */
export async function startServer(t: TestContext, root: string, capabilities: Record<string, unknown> = {}): Promise<LspClient> {
  const child = spawn(process.execPath, [MAIN, "lsp", "serve", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
  const connection = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
  const published = new Map<string, Diagnostic[]>();
  const waiting: { uri: string; until: (diagnostics: Diagnostic[]) => boolean; resolve: (diagnostics: Diagnostic[]) => void }[] = [];
  connection.onNotification("textDocument/publishDiagnostics", (params: { uri: string; diagnostics: Diagnostic[] }) => {
    published.set(params.uri, params.diagnostics);
    for (const waiter of [...waiting]) {
      if (waiter.uri === params.uri && waiter.until(params.diagnostics)) {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.resolve(params.diagnostics);
      }
    }
  });
  connection.onRequest("workspace/semanticTokens/refresh", () => null);
  connection.listen();
  // Once, before the test's repository is removed (stopsBefore), else as the test's own after hook; a server that does
  // not answer the shutdown within two seconds is killed, so no server outlives its test.
  let stopped: Promise<void> | null = null;
  const stop = () => (stopped ??= (async () => {
    const answered = Promise.race([connection.sendRequest("shutdown").then(() => true, () => false), new Promise<boolean>((done) => setTimeout(() => done(false), 2000).unref())]);
    if (await answered) await connection.sendNotification("exit").catch(() => {});
    connection.dispose();
    child.kill();
  })());
  stopsBefore.set(t, [...(stopsBefore.get(t) ?? []), stop]);
  t.after(stop);

  const uri = (path: string) => pathToFileURL(join(root, path)).href;
  const versions = new Map<string, number>();
  const initialized = await connection.sendRequest<LspClient["initialized"]>("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href, workspaceFolders: [{ uri: pathToFileURL(root).href, name: "root" }], capabilities });
  await connection.sendNotification("initialized", {});
  return {
    connection,
    uri,
    open(path, text, languageId = path.endsWith(".pal") ? "pal" : path.endsWith(".py") ? "python" : "typescript") {
      versions.set(path, 1);
      void connection.sendNotification("textDocument/didOpen", { textDocument: { uri: uri(path), languageId, version: 1, text } });
    },
    change(path, text) {
      const version = (versions.get(path) ?? 1) + 1;
      versions.set(path, version);
      void connection.sendNotification("textDocument/didChange", { textDocument: { uri: uri(path), version }, contentChanges: [{ text }] });
    },
    close(path) {
      void connection.sendNotification("textDocument/didClose", { textDocument: { uri: uri(path) } });
    },
    diagnostics(path, until = () => true) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no matching diagnostics for ${path}; latest: ${JSON.stringify(published.get(uri(path)))}`)), 20_000);
        waiting.push({ uri: uri(path), until, resolve: (found) => (clearTimeout(timer), resolve(found)) });
      });
    },
    latest: (path) => published.get(uri(path)),
    request: (method, params) => connection.sendRequest(method, params),
    initialized,
  };
}

/** Semantic tokens decoded against the server's legend: line and character from 0. */
export function decodeTokens(data: number[], types: readonly string[], modifiers: readonly string[]): { line: number; character: number; length: number; type: string; modifiers: string[] }[] {
  const tokens = [];
  let line = 0;
  let character = 0;
  for (let at = 0; at < data.length; at += 5) {
    const [deltaLine, deltaStart, length, type, bits] = data.slice(at, at + 5) as [number, number, number, number, number];
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaStart : deltaStart;
    tokens.push({ line, character, length, type: types[type]!, modifiers: modifiers.filter((_, index) => bits & (1 << index)) });
  }
  return tokens;
}
