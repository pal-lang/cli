/**
 * Facts derived from a whole mapping (framework entry points, a source's reference graph), stored in
 * `.pal/cache/derived/` with the digest of everything they were computed from: `pal.toml`, the plugins, the scan
 * key of every catalogued file (its path, content and plugin), the PAL files and the import aliases, and any other
 * file the computation read, by its content. A run whose inputs give the same digest reads the fact instead of
 * computing it; a fact is computed again when any input differs. Like the scans, they are an optimisation, never a
 * source of truth: a missing or broken entry is computed again. Only a mapping of the working tree that was built
 * through the scan cache has a store; any other mapping computes its facts as before.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { adapterIdentity } from "../plugins/lang.js";
import type { Mapping } from "./mapping.js";
import { blobId, VERSION, writeAtomically } from "./scans.js";
import { count, timed } from "./timing.js";

export const DERIVED_DIR = ".pal/cache/derived";
const SCHEMA = "pal-derived/14";
/** Entries kept per kind: this run's and one back, so switching a branch and back computes nothing. */
const KEPT = 2;

interface Attached {
  root: string;
  keys: ReadonlyMap<string, string>;
  contents: ReadonlyMap<string, string>;
  digest?: string | null;
  /** A read-only run (`audit`): facts are read from the store, and what is computed is kept for this run only. */
  readOnly?: true;
}

const attached = new WeakMap<Mapping, Attached>();

/** Gives a working-tree mapping its store: the scan keys and content ids its catalog was built from. */
export function useDerivedStore(mapping: Mapping, root: string, scans: { keys: ReadonlyMap<string, string>; contents: ReadonlyMap<string, string>; readOnly?: boolean }): void {
  attached.set(mapping, { root, keys: new Map(scans.keys), contents: new Map(scans.contents), ...(scans.readOnly ? { readOnly: true as const } : {}) });
}

/** Whether a mapping's store is read and never written (`audit`). */
export function readOnlyStore(mapping: Mapping): boolean {
  return attached.get(mapping)?.readOnly === true;
}

/** The content id (git's blob id) of a catalogued file as its scan was made from it; `null` without a store. */
export function contentIdOf(mapping: Mapping, path: string): string | null {
  return attached.get(mapping)?.contents.get(path) ?? null;
}

/** A catalogued file's scan key (what it was scanned from, by whom); `null` without a store. */
export function scanKeyOf(mapping: Mapping, path: string): string | null {
  return attached.get(mapping)?.keys.get(path) ?? null;
}

/** The repository root a mapping's store is under; `null` without a store. */
export function storeRootOf(mapping: Mapping): string | null {
  return attached.get(mapping)?.root ?? null;
}

/** The digest every derived fact of this mapping is stored under; `null` without a store. */
export function mappingDigest(mapping: Mapping): string | null {
  const store = attached.get(mapping);
  return store ? digestOf(mapping, store) : null;
}

/**
 * What reference resolution reads beyond the file it resolves in, hashed: each file's path, source, scan key's plugin,
 * symbols (id, name, kind, parent, return type, bases, async), imports and module-level bindings without their lines (a
 * routine's own bindings are read in its file only), and default
 * export, then the PAL files, import aliases, configuration and plugins. An edit inside a function body leaves it
 * unchanged, so the other files' sites keep their resolution.
 */
export function resolutionSurface(mapping: Mapping): string | null {
  const store = attached.get(mapping);
  if (!store || digestOf(mapping, store) === null) return null;
  const hash = createHash("sha256").update(`${SCHEMA}\0${VERSION}\0surface\0`);
  const { config } = mapping.workspace;
  hash.update(JSON.stringify(config ? { ...config, positions: undefined } : null));
  for (const [alias, adapters] of mapping.workspace.sourceAdapters) for (const adapter of adapters.all) hash.update(`\0adapter\0${alias}\0${adapterIdentity(adapter)}`);
  for (const [alias, frameworks] of mapping.workspace.frameworks ?? []) for (const framework of frameworks) hash.update(`\0framework\0${alias}\0${framework.identity}`);
  for (const [alias, engines] of mapping.workspace.templates ?? []) for (const engine of engines) hash.update(`\0tpl-engine\0${alias}\0${engine.identity}`);
  for (const file of mapping.catalog.values()) {
    const { scan } = file;
    hash.update(`\0file\0${JSON.stringify([file.path, file.source, file.test,
      scan.symbols.map(({ id, name, kind, parent, returnType, bases, async }) => [id, name, kind, parent, returnType, bases, async]),
      scan.imports.map(({ local, module, name }) => [local, module, name]),
      (scan.localTypes ?? []).filter((one) => one.in === null).map((one) => [one.name, one.type, one.kind ?? "call"]), scan.defaultExport ?? null])}`);
  }
  for (const file of mapping.workspace.files) hash.update(`\0pal\0${file.path}\0${blobId(mapping.workspace.tree.read(file.path) ?? new Uint8Array())}`);
  hash.update(`\0aliases\0${JSON.stringify([...mapping.index.importAliases])}`);
  return hash.digest("hex");
}

/** What every derived fact of this mapping depends on, hashed; `null` when a file's scan key is not known. */
function digestOf(mapping: Mapping, store: Attached): string | null {
  if (store.digest !== undefined) return store.digest;
  const hash = createHash("sha256").update(`${SCHEMA}\0${VERSION}\0`);
  const { config } = mapping.workspace;
  hash.update(JSON.stringify(config ? { ...config, positions: undefined } : null));
  for (const [alias, adapters] of mapping.workspace.sourceAdapters) {
    for (const adapter of adapters.all) {
      const identity = adapterIdentity(adapter);
      if (identity === null) return store.digest = null;
      hash.update(`\0adapter\0${alias}\0${identity}`);
    }
  }
  for (const [alias, frameworks] of mapping.workspace.frameworks ?? []) for (const framework of frameworks) hash.update(`\0framework\0${alias}\0${framework.identity}`);
  for (const [alias, engines] of mapping.workspace.templates ?? []) for (const engine of engines) hash.update(`\0tpl-engine\0${alias}\0${engine.identity}`);
  for (const path of mapping.catalog.keys()) {
    const key = store.keys.get(path);
    if (key === undefined) return store.digest = null;
    hash.update(`\0scan\0${path}\0${key}`);
  }
  for (const file of mapping.workspace.files) hash.update(`\0pal\0${file.path}\0${blobId(mapping.workspace.tree.read(file.path) ?? new Uint8Array())}`);
  hash.update(`\0aliases\0${JSON.stringify([...mapping.index.importAliases])}`);
  return store.digest = hash.digest("hex");
}

/** Reads files on behalf of a computation, noting each so the fact is reused only while their content is the same. */
export interface TrackedReads {
  read(path: string, reader: () => Buffer | null): Buffer | null;
}

interface Entry<T> {
  schema: string;
  palCli: string;
  kind: string;
  digest: string;
  /** Files read beyond the catalog, with the content id each had (`null`: it could not be read). */
  reads: [string, string | null][];
  value: T;
}

/**
 * Facts computed or read in this run, as stored text, by root, kind and digest: a second mapping of the same tree
 * (verify maps it more than once) reads them without the disk, and gets its own copy, as it would computing them.
 */
const inRun = new Map<string, string>();

function fileName(kind: string, digest: string): string {
  return `${kind.replace(/[^A-Za-z0-9_-]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}.${digest}.json.gz`;
}

function stillRead(reads: readonly [string, string | null][], current: (path: string) => Buffer | null): boolean {
  return reads.every(([path, blob]) => {
    const content = current(path);
    return (content === null ? null : blobId(content)) === blob;
  });
}

/**
 * The fact `kind` of this mapping: read from the store when its inputs are unchanged, else computed with
 * `compute` (which reads any file beyond the catalog through `reads`) and stored. `encode` and `decode` turn the
 * value into JSON and back when it is not plain data. `extra` keys the fact by more than the mapping's inputs: the
 * list of files beyond the catalog it reads, so a file added or removed there computes it again.
 */
export function derived<T, S = T>(mapping: Mapping, kind: string, compute: (reads: TrackedReads) => T,
  codec?: { encode(value: T): S; decode(stored: S): T }, extra?: string): T {
  const store = attached.get(mapping);
  // `extra`: what else the fact depends on that the catalog does not hold (the list of files it reads beyond it).
  const base = store ? digestOf(mapping, store) : null;
  const digest = base !== null && extra !== undefined ? createHash("sha256").update(`${base}\0${extra}`).digest("hex") : base;
  const untracked: TrackedReads = { read: (_path, reader) => reader() };
  if (!store || digest === null) return compute(untracked);
  const memo = `${store.root}\0${kind}\0${digest}`;
  const dir = join(store.root, DERIVED_DIR);
  const file = join(dir, fileName(kind, digest));
  const current = (path: string) => mapping.workspace.tree.read(path);
  const stored = timed("read cache", () => {
    try {
      const text = inRun.get(memo) ?? gunzipSync(readFileSync(file)).toString("utf8");
      const entry = JSON.parse(text) as Entry<S>;
      if (entry.schema !== SCHEMA || entry.palCli !== VERSION || entry.kind !== kind || entry.digest !== digest || !stillRead(entry.reads, current)) return null;
      if (!inRun.has(memo)) {
        inRun.set(memo, text);
        if (!store.readOnly) try { const now = new Date(); utimesSync(file, now, now); } catch { /* the store is an optimisation */ }
      }
      count("derived facts read");
      return entry;
    } catch {
      return null;
    }
  });
  if (stored) return codec ? codec.decode(stored.value) : stored.value as unknown as T;
  count("derived facts computed");
  const reads = new Map<string, string | null>();
  const value = compute({
    read(path, reader) {
      const content = reader();
      if (!mapping.catalog.has(path) && !reads.has(path)) reads.set(path, content === null ? null : blobId(content));
      return content;
    },
  });
  const entry: Entry<S> = { schema: SCHEMA, palCli: VERSION, kind, digest, reads: [...reads], value: codec ? codec.encode(value) : value as unknown as S };
  const text = JSON.stringify(entry);
  inRun.set(memo, text);
  if (store.readOnly) return value;
  // The fastest compression: written after every change, read on every run; a few more bytes on disk.
  writeAtomically(file, gzipSync(text, { level: 1 }));
  prune(dir, kind, file);
  return value;
}

/** Keeps the newest `KEPT` entries of `kind`, the one just written among them. */
function prune(dir: string, kind: string, written: string): void {
  const prefix = fileName(kind, "").replace(/\.json\.gz$/, "");
  let names: string[];
  try { names = readdirSync(dir).filter((name) => name.startsWith(prefix) && name.endsWith(".json.gz")); } catch { return; }
  const others = names.map((name) => join(dir, name)).filter((path) => path !== written).map((path) => {
    try { return { path, used: statSync(path).mtimeMs }; } catch { return { path, used: 0 }; }
  }).sort((a, b) => b.used - a.used);
  for (const { path } of others.slice(KEPT - 1)) rmSync(path, { force: true });
}
