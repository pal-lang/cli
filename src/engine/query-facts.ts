/**
 * Query matches as data: what a tree-sitter query captures in one file (framework entry points, environment reads,
 * dynamic access, program mains), as text and ranges. A file's matches depend only on its content, the language
 * plugin and the query text, so they are stored in `.pal/cache/matches.json.gz` by those, and a file whose content
 * is unchanged is not parsed again. Within a run, a file parsed for one query is not parsed again for the next.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Query, Tree } from "web-tree-sitter";
import { range as rangeOf } from "../language/grammar.js";
import type { Grammar, Range } from "../language/contract.js";
import { adapterIdentity } from "../plugins/lang.js";
import type { Mapping } from "./mapping.js";
import { contentIdOf, readOnlyStore } from "./derived.js";
import { VERSION, writeAtomically } from "./scans.js";
import { count, timed } from "./timing.js";

export const MATCHES_FILE = ".pal/cache/matches.json.gz";
const SCHEMA = "pal-matches/1";

/** One captured node, as the readers of matches use it. */
export interface CapturedNode {
  text: string;
  range: Range;
  /** 0-based row of its start, as tree-sitter gives it. */
  row: number;
  /** Byte offsets, to tell nodes apart and nest them. */
  start: number;
  end: number;
}

export interface MatchFact {
  captures: { name: string; node: CapturedNode }[];
  /** The `#set!` properties of the pattern that matched, when it has any. */
  properties?: Record<string, string | null>;
}

/** The matches of a query in a file; `error` when the query does not compile; `null` with no grammar or no content. */
export type QueryResult = { matches: MatchFact[] } | { error: string } | null;

interface Stored {
  path: string;
  blob: string;
  matches: MatchFact[];
}

/** The stored matches of one repository, shared by every mapping of its working tree in this run. */
class MatchStore {
  readonly #file: string;
  #entries: Map<string, Stored> | null = null;
  #changed = false;
  /** Each path's content id in the latest mapping that used the store: an entry for other content is dropped on save. */
  readonly current = new Map<string, string>();

  constructor(root: string) {
    this.#file = join(root, MATCHES_FILE);
  }

  #load(): Map<string, Stored> {
    if (this.#entries) return this.#entries;
    this.#entries = new Map();
    timed("read cache", () => {
      try {
        const stored = JSON.parse(gunzipSync(readFileSync(this.#file)).toString("utf8")) as { schema?: string; palCli?: string; entries?: Record<string, Stored> };
        if (stored.schema === SCHEMA && stored.palCli === VERSION) for (const [key, entry] of Object.entries(stored.entries ?? {})) this.#entries!.set(key, entry);
      } catch {
        // None yet, or a broken one: every file is parsed.
      }
    });
    return this.#entries;
  }

  get(key: string, blob: string): MatchFact[] | null {
    const entry = this.#load().get(key);
    return entry && entry.blob === blob ? entry.matches : null;
  }

  put(key: string, path: string, blob: string, matches: MatchFact[]): void {
    // A copy: what a reader does with the matches it was given is not stored.
    this.#load().set(key, { path, blob, matches: structuredClone(matches) });
    this.#changed = true;
  }

  /** Writes the store when it gained entries, without those whose file now holds other content. */
  save(): void {
    if (!this.#changed || !this.#entries) return;
    const entries: Record<string, Stored> = {};
    for (const [key, entry] of [...this.#entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const now = this.current.get(entry.path);
      if (now === undefined || now === entry.blob) entries[key] = entry;
    }
    writeAtomically(this.#file, gzipSync(JSON.stringify({ schema: SCHEMA, palCli: VERSION, entries }), { level: 1 }));
    this.#changed = false;
  }
}

const stores = new Map<string, MatchStore>();
function storeFor(root: string): MatchStore {
  let store = stores.get(root);
  if (!store) {
    stores.set(root, store = new MatchStore(root));
    if (stores.size === 1) process.once("exit", () => { for (const one of stores.values()) one.save(); });
  }
  return store;
}

/** Writes what this run added to the stores; also done when the process exits. */
export function saveMatches(): void {
  for (const store of stores.values()) store.save();
}

const compiledQueries = new WeakMap<Grammar, Map<string, Query | Error>>();
function compiled(grammar: Grammar, text: string): Query | Error {
  let byText = compiledQueries.get(grammar);
  if (!byText) compiledQueries.set(grammar, byText = new Map());
  let query = byText.get(text);
  if (query === undefined) {
    try { query = grammar.query(text); } catch (error) { query = error instanceof Error ? error : new Error(String(error)); }
    byText.set(text, query);
  }
  return query;
}

/**
 * The trees parsed in this run, newest last, up to `TREE_TEXT` characters of source in all: the framework plugins ask
 * one query of every file, then the next query of every file, so a tree is kept for the next query instead of parsed
 * again. Past the limit the oldest tree goes.
 */
const TREE_TEXT = 32 * 1024 * 1024;
const trees = new WeakMap<Mapping, { held: Map<string, { tree: Tree; size: number }>; size: number }>();
function treeOf(mapping: Mapping, path: string, grammar: Grammar, content: string): Tree {
  let kept = trees.get(mapping);
  if (!kept) trees.set(mapping, kept = { held: new Map(), size: 0 });
  const known = kept.held.get(path);
  if (known) return known.tree;
  const tree = timed("parse", () => grammar.parse(content));
  count("files parsed for queries");
  kept.held.set(path, { tree, size: content.length });
  kept.size += content.length;
  for (const [oldest, gone] of kept.held) {
    if (kept.size <= TREE_TEXT || oldest === path) break;
    kept.held.delete(oldest);
    kept.size -= gone.size;
    gone.tree.delete();
  }
  return tree;
}

const results = new WeakMap<Mapping, Map<string, QueryResult>>();

/**
 * The matches of `queryText` in the file at `path` with its language's grammar. A file whose content is the one the
 * stored matches were made from is not parsed.
 */
export function fileMatches(mapping: Mapping, path: string, queryText: string): QueryResult {
  let known = results.get(mapping);
  if (!known) results.set(mapping, known = new Map());
  const memo = `${path}\0${queryText}`;
  if (known.has(memo)) return known.get(memo)!;
  const result = computeMatches(mapping, path, queryText);
  known.set(memo, result);
  return result;
}

function computeMatches(mapping: Mapping, path: string, queryText: string): QueryResult {
  const adapter = mapping.index.adapterFor(path);
  const grammar = adapter?.grammarFor?.(path) ?? null;
  if (!adapter || !grammar) return null;
  const identity = adapterIdentity(adapter);
  const blob = contentIdOf(mapping, path);
  const store = identity !== null && blob !== null ? storeFor(mapping.workspace.root) : null;
  const key = store ? createHash("sha256").update([identity, path, queryText].join("\0")).digest("hex") : "";
  if (store) {
    // A read-only run (audit's base commit) reads the store; what a file holds now is for the working tree to say.
    if (!readOnlyStore(mapping)) store.current.set(path, blob!);
    const stored = store.get(key, blob!);
    if (stored) return { matches: structuredClone(stored) };
  }
  const query = compiled(grammar, queryText);
  if (query instanceof Error) return { error: query.message };
  const content = mapping.workspace.tree.read(path)?.toString("utf8");
  if (content === undefined) return null;
  const tree = treeOf(mapping, path, grammar, content);
  const matches = query.matches(tree.rootNode).map((match): MatchFact => {
    const properties = match.setProperties as Record<string, string | null> | undefined;
    return {
      captures: match.captures.map(({ name, node }) => ({
        name,
        node: { text: node.text, range: rangeOf(node), row: node.startPosition.row, start: node.startIndex, end: node.endIndex },
      })),
      ...(properties && Object.keys(properties).length ? { properties: { ...properties } } : {}),
    };
  });
  if (store && !readOnlyStore(mapping)) store.put(key, path, blob!, matches);
  return { matches };
}
