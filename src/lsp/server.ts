/**
 * `pal-cli lsp serve`: a language server over stdio. Open buffers are
 * mapped in memory and nothing is written but the base cache. It publishes
 * diagnostics for every file and answers semantic tokens, hover, definition,
 * document symbols for PAL files, code lenses, `pal/status`, `pal/decisions`, `pal/context` and `pal/notes`.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createConnection, DiagnosticSeverity, ProposedFeatures, TextDocuments, TextDocumentSyncKind, type Connection, type DocumentSymbol, type InitializeParams, type Location } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { portableReview } from "../workflows/portable-review.js";
import { context } from "../cli/context.js";
import { note } from "../cli/note.js";
import { findRoot } from "../cli/root.js";
import { resultJson } from "../cli/output.js";
import { installedBuild } from "../cli/version.js";
import { CONFIG_FILE } from "../config/config.js";
import { PAL_PROTOCOL } from "./protocol.js";
import { codeLenses, definition, diagnosticsByFile, documentSymbols, hover, type SavedRule, semanticTokens, type Span, TOKEN_MODIFIERS, TOKEN_TYPES } from "./features.js";
import { Session } from "./session.js";

export interface ServeOptions {
  /** `--root`: one root for every folder the client opens. */
  root?: string;
  /** The package version, named with the build in `serverInfo.version`. */
  version?: string;
}

export function serveLsp(options: ServeOptions = {}): Connection {
  const connection = createConnection(ProposedFeatures.all, process.stdin, process.stdout);
  const documents = new TextDocuments(TextDocument);
  const sessions: Session[] = [];
  /** Files with diagnostics published, by root, so that clearing them is published too. */
  const published = new Map<Session, Set<string>>();
  let refreshTokens = false;
  let refreshLenses = false;
  /**
   * Each root's rules as the last save left them (proposed, code changed, doubt), from `decisions --json`: computed
   * once after a saved change, not per lens request. A buffer edit does not change them.
   */
  const saved = new Map<Session, Promise<ReadonlyMap<string, SavedRule> | null>>();
  const savedRules = (session: Session) => {
    let found = saved.get(session);
    if (!found) {
      found = portableReview("decisions", [], { root: session.root, cwd: session.root }).then((result) => {
        const rules = (JSON.parse(resultJson(result)) as { rules?: ({ slug: string } & SavedRule)[] }).rules;
        return rules ? new Map(rules.map(({ slug, standing, changed: edited, doubt }) => [slug, { standing, doubt, ...(edited ? { changed: true } : {}) }])) : null;
      }, () => null);
      saved.set(session, found);
    }
    return found;
  };

  const sessionOf = (uri: string): { session: Session; path: string } | null => {
    if (!uri.startsWith("file:")) return null;
    const absolute = fileURLToPath(uri);
    let best: { session: Session; path: string } | null = null;
    for (const session of sessions) {
      const path = session.pathOf(absolute);
      if (path !== null && (best === null || session.root.length > best.session.root.length)) best = { session, path };
    }
    if (best || options.root !== undefined) return best;
    // A project below a workspace folder: serve the nearest root above the opened file.
    const root = findRoot(dirname(absolute));
    if (!existsSync(join(root, CONFIG_FILE)) || sessions.some((session) => session.root === root)) return null;
    const session = new Session(root);
    sessions.push(session);
    changed(session);
    const path = session.pathOf(absolute);
    return path === null ? null : { session, path };
  };
  const uriOf = (session: Session, path: string) => pathToFileURL(join(session.root, path)).href;
  const location = (session: Session, span: Span): Location => ({ uri: uriOf(session, span.path), range: { start: span.start, end: span.end } });

  const publish = async (session: Session) => {
    const mapping = await session.mapping();
    const lines = (path: string) => (documents.get(uriOf(session, path))?.getText() ?? mapping?.workspace.tree.read(path)?.toString("utf8") ?? "").split(/\r?\n/);
    const byFile = diagnosticsByFile(session.diagnostics(), mapping, lines);
    const before = published.get(session) ?? new Set<string>();
    for (const path of new Set([...before, ...byFile.keys()])) {
      const diagnostics = (byFile.get(path) ?? []).map((item) => ({ range: item.range, severity: item.severity === "error" ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning, code: item.code, source: "pal", message: item.message }));
      await connection.sendDiagnostics({ uri: uriOf(session, path), diagnostics });
    }
    published.set(session, new Set(byFile.keys()));
    if (refreshTokens) await connection.languages.semanticTokens.refresh();
  };
  const changed = (session: Session) => {
    void session.refresh().then(() => publish(session));
  };

  connection.onInitialize((params: InitializeParams) => {
    const folders = params.workspaceFolders?.map((folder) => fileURLToPath(folder.uri)) ?? (params.rootUri ? [fileURLToPath(params.rootUri)] : []);
    const roots = new Set((options.root !== undefined ? [options.root] : folders).map((folder) => findRoot(folder, options.root)));
    for (const root of roots) if (existsSync(join(root, CONFIG_FILE))) sessions.push(new Session(root));
    refreshTokens = params.capabilities.workspace?.semanticTokens?.refreshSupport === true;
    refreshLenses = params.capabilities.workspace?.codeLens?.refreshSupport === true;
    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        definitionProvider: true,
        documentSymbolProvider: true,
        codeLensProvider: { resolveProvider: false },
        // Only PAL files: an editor uses one provider's tokens per file, so answering for code would hide its own language's.
        semanticTokensProvider: { documentSelector: [{ pattern: "**/*.pal" }], legend: { tokenTypes: [...TOKEN_TYPES], tokenModifiers: [...TOKEN_MODIFIERS] }, full: true },
        // The extension compares this number with its own and shows no data when they differ (protocol.ts).
        experimental: { pal: { protocol: PAL_PROTOCOL } },
      },
      serverInfo: { name: "pal-cli", version: [options.version, installedBuild().replace(/^sha256:/, "").slice(0, 12)].filter(Boolean).join(" ") },
    };
  });
  connection.onInitialized(() => {
    for (const session of sessions) changed(session);
  });

  documents.onDidChangeContent(({ document }) => {
    const found = sessionOf(document.uri);
    if (!found) return;
    found.session.buffers.set(found.path, document.getText());
    changed(found.session);
  });
  documents.onDidClose(({ document }) => {
    const found = sessionOf(document.uri);
    if (!found) return;
    found.session.buffers.delete(found.path);
    changed(found.session);
  });
  connection.onDidChangeWatchedFiles(() => {
    for (const session of sessions) changed(session);
    // A save or a record change: the rules' saved states are computed again, and the lenses asked again once they are.
    const had = [...saved.keys()];
    saved.clear();
    if (had.length) void Promise.all(had.map(savedRules)).then(() => { if (refreshLenses) void connection.sendRequest("workspace/codeLens/refresh"); });
  });

  connection.languages.semanticTokens.on(async ({ textDocument }) => {
    const found = sessionOf(textDocument.uri);
    const mapping = found ? await found.session.mapping() : null;
    return { data: mapping && found ? semanticTokens(mapping, found.path) : [] };
  });
  connection.onHover(async ({ textDocument, position }) => {
    const found = sessionOf(textDocument.uri);
    const mapping = found ? await found.session.mapping() : null;
    const result = mapping && found ? hover(mapping, found.path, position) : null;
    return result ? { contents: { kind: "markdown" as const, value: result.markdown }, ...(result.range ? { range: result.range } : {}) } : null;
  });
  connection.onDefinition(async ({ textDocument, position }) => {
    const found = sessionOf(textDocument.uri);
    const mapping = found ? await found.session.mapping() : null;
    return mapping && found ? definition(mapping, found.path, position).map((span) => location(found.session, span)) : [];
  });

  connection.onDocumentSymbol(async ({ textDocument }) => {
    const found = sessionOf(textDocument.uri);
    const mapping = found ? await found.session.mapping() : null;
    return (mapping && found ? documentSymbols(mapping, found.path) : null) as DocumentSymbol[] | null;
  });
  connection.onCodeLens(async ({ textDocument }) => {
    const found = sessionOf(textDocument.uri);
    const mapping = found ? await found.session.mapping() : null;
    if (!mapping || !found) return [];
    const states = await savedRules(found.session);
    return codeLenses(mapping, found.path, found.session.root, states).map(({ range, title, command, arguments: args }) => ({ range, command: { title, command, arguments: args } }));
  });

  /** Saved worklist. The URI selects the root when the client has several projects. */
  connection.onRequest("pal/status", async (params: { uri?: string; target?: string } | undefined) => {
    const session = (params?.uri ? sessionOf(params.uri)?.session : sessions[0]) ?? null;
    if (session === null) return null;
    const result = await portableReview("status", params?.target ? [params.target] : [], {
      root: session.root, cwd: session.root,
    });
    return { ...JSON.parse(resultJson(result)), ...(result.exitCode === 2 ? { problems: result.stderr } : {}) };
  });

  /** Every rule of the project, as `decisions --json` prints it with no target. The URI selects the root. */
  connection.onRequest("pal/decisions", async (params: { uri?: string } | undefined) => {
    const session = (params?.uri ? sessionOf(params.uri)?.session : sessions[0]) ?? null;
    if (session === null) return null;
    const result = await portableReview("decisions", [], { root: session.root, cwd: session.root });
    return { ...JSON.parse(resultJson(result)), ...(result.exitCode === 2 ? { problems: result.stderr } : {}) };
  });

  /**
   * What `context <file>:<line> --json` prints for a line of a file, 1-based, from saved files: the rules that bear on
   * it, their tests, the routine's flows, callers and callees, refusals no rule covers and notes. Without a line, the
   * whole file's. `null` for a file of no PAL project.
   */
  connection.onRequest("pal/context", async (params: { uri?: string; line?: number } | undefined) => {
    const found = params?.uri ? sessionOf(params.uri) : null;
    if (!found) return null;
    const target = params?.line !== undefined ? `${found.path}:${params.line}` : found.path;
    const result = await context(target, { root: found.session.root, cwd: found.session.root, brief: false });
    return { ...JSON.parse(resultJson(result)), ...(result.exitCode === 2 ? { problems: result.stderr } : {}) };
  });

  /**
   * Every code note of the project: what `note --json` lists with no filter, every page, in its item shape, from saved
   * files. `null` for a file of no PAL project.
   */
  connection.onRequest("pal/notes", async (params: { uri?: string } | undefined): Promise<Record<string, unknown> | null> => {
    const session = (params?.uri ? sessionOf(params.uri)?.session : sessions[0]) ?? null;
    if (session === null) return null;
    const notes = new Map<string, { file: string; line: number; col: number }>();
    for (let offset: number | null = 0; offset !== null;) {
      const result = await note(undefined, { root: session.root, cwd: session.root, every: true, offset, limit: 100 });
      const json = JSON.parse(resultJson(result)) as { notes?: { file: string; line: number; col: number }[]; next_offset?: number | null };
      if (result.exitCode !== 0 || !json.notes) return { ...json, problems: result.stderr };
      for (const item of json.notes) if (!notes.has(`${item.file}:${item.line}:${item.col}`)) notes.set(`${item.file}:${item.line}:${item.col}`, item);
      offset = json.next_offset ?? null;
    }
    const all = [...notes.values()].sort((a, b) => a.file.localeCompare(b.file, "en") || a.line - b.line || a.col - b.col);
    return { notes: all, total: all.length };
  });

  documents.listen(connection);
  connection.listen();
  return connection;
}
