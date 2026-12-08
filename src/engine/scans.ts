/**
 * The scan cache: each scan stored once in `.pal/cache/scans/`, gzipped,
 * keyed by what it was made from, and the working tree's catalog of the
 * content each file holds. Neither is a source of truth: a missing or broken
 * entry is scanned again. A run that stores a scan or changes the catalog
 * deletes what no run can use any more (`pruneCache`).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { adapterIdentity } from "../plugins/lang.js";
import type { FileScan, LanguageAdapter } from "../language/contract.js";
import type { CommitFiles } from "./git.js";
import { count, timed } from "./timing.js";

export const SCAN_DIR = ".pal/cache/scans";
export const CATALOG_FILE = ".pal/cache/catalog.json";
const SCHEMA = "pal-scan/36";
export const VERSION = (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version;
/** How many cached base mappings are kept; the least recently used go first. */
export const BASE_CACHE_SIZE = 16;
export const BASE_CACHE_DIR = ".pal/cache/base";
/** The format of a base entry, `engine/base.ts`'s; here so that pruning drops an entry no build of this version reads. */
export const BASE_SCHEMA = "pal-base/11";
/** A file modified this recently can change again within the same modification time, so the catalog does not vouch for it. */
const SETTLED_MS = 2000;

/** Where the catalog finds a scan it would otherwise make. */
export interface ScanCache {
  /** The stored scan of the file as it is now; `null` when there is none. */
  get(path: string, adapter: LanguageAdapter, test: boolean): FileScan | null;
  /** Stores a scan made from `content`. */
  put(path: string, adapter: LanguageAdapter, test: boolean, content: Uint8Array, scan: FileScan): void;
}

export const NO_CACHE: ScanCache = { get: () => null, put: () => {} };

/** Git's object id of a blob with this content, so a working file and a commit's file share their scan. */
export function blobId(content: Uint8Array): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

function scanKey(identity: string, path: string, test: boolean, blob: string): string {
  return createHash("sha256").update([SCHEMA, VERSION, identity, path, test ? "test" : "code", blob].join("\0")).digest("hex");
}

function scanFile(root: string, key: string): string {
  return join(root, SCAN_DIR, key.slice(0, 2), `${key}.json.gz`);
}

/** Writes whole or not at all: a reader never sees half a file. */
export function writeAtomically(path: string, text: string | Uint8Array): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, text);
    renameSync(temporary, path);
  } catch {
    // The cache is an optimisation: what cannot be stored is scanned again.
  }
}

/**
 * Scans read in this run, by file: a scan is stored under the key of what it was made from, so a second mapping of
 * the same files in one run (verify maps the tree more than once) does not read and unzip them again. A store file
 * replaced or removed since is read again, as a store without this memory would read it.
 */
const readScans = new Map<string, { size: number; mtime: number; scan: FileScan }>();

function readScan(root: string, key: string): FileScan | null {
  const file = scanFile(root, key);
  const known = readScans.get(file);
  if (known) {
    try {
      const { size, mtimeMs } = statSync(file);
      if (size === known.size && mtimeMs === known.mtime) return known.scan;
    } catch {
      // Gone: read below, and find nothing.
    }
    readScans.delete(file);
  }
  return timed("read cache", () => {
    try {
      const bytes = readFileSync(file);
      const scan = JSON.parse(gunzipSync(bytes).toString("utf8")) as FileScan;
      const { mtimeMs } = statSync(file);
      readScans.set(file, { size: bytes.length, mtime: mtimeMs, scan });
      count("scans read");
      return scan;
    } catch {
      return null;
    }
  });
}

/** Scans in the store, found by the content id of each file of one tree. */
abstract class StoredScans implements ScanCache {
  readonly root: string;
  /** The key of each file's scan, by path: the scans this tree's mapping used. */
  readonly keys = new Map<string, string>();
  /** The content id of each file's scan, by path: what facts derived from the file are keyed by. */
  readonly contents = new Map<string, string>();
  /** Whether this tree stored a scan, which may leave an older one unused. */
  protected stored = false;
  /** A read-only run (`audit`) reads the store and writes nothing: what it scans is kept for this run only. */
  readonly readOnly: boolean;

  constructor(root: string, readOnly = false) {
    this.root = root;
    this.readOnly = readOnly;
  }

  get(path: string, adapter: LanguageAdapter, test: boolean): FileScan | null {
    const identity = adapterIdentity(adapter);
    const blob = identity === null ? null : this.blob(path);
    if (identity === null || blob === null) return null;
    const key = scanKey(identity, path, test, blob);
    const scan = readScan(this.root, key);
    if (scan === null) return null;
    this.keys.set(path, key);
    this.contents.set(path, blob);
    return scan;
  }

  put(path: string, adapter: LanguageAdapter, test: boolean, content: Uint8Array, scan: FileScan): void {
    const identity = adapterIdentity(adapter);
    if (identity === null) return;
    const blob = blobId(content);
    this.scanned(path, blob);
    const key = scanKey(identity, path, test, blob);
    this.keys.set(path, key);
    this.contents.set(path, blob);
    if (this.readOnly) return;
    writeAtomically(scanFile(this.root, key), gzipSync(JSON.stringify(scan)));
    this.stored = true;
  }

  /** The content id of the file as it is now; `null` when it cannot be read. */
  protected abstract blob(path: string): string | null;

  /** The content a scan was made from, which may be newer than `blob` saw. */
  protected scanned(_path: string, _blob: string): void {}
}

interface CatalogEntry {
  size: number;
  mtime: number;
  blob: string;
  key: string;
}

/**
 * The working tree's scans. `.pal/cache/catalog.json` holds each file's size,
 * modification time, content id and scan key, so a file whose size and time
 * are unchanged is not read again. A file modified within `SETTLED_MS` of
 * writing the catalog is left out and read again next time.
 */
export class WorkingScans extends StoredScans {
  readonly #known = new Map<string, CatalogEntry>();
  readonly #seen = new Map<string, Omit<CatalogEntry, "key">>();
  readonly #text: string | null;

  constructor(root: string, readOnly = false) {
    super(root, readOnly);
    let text: string | null = null;
    try {
      text = readFileSync(join(root, CATALOG_FILE), "utf8");
      const catalog = JSON.parse(text) as { schema?: string; palCli?: string; files?: Record<string, CatalogEntry> };
      if (catalog.schema === SCHEMA && catalog.palCli === VERSION) for (const [path, entry] of Object.entries(catalog.files ?? {})) this.#known.set(path, entry);
    } catch {
      // No catalog yet, or a broken one: every file is read.
    }
    this.#text = text;
  }

  protected blob(path: string): string | null {
    const file = join(this.root, path);
    let size: number;
    let mtime: number;
    try {
      ({ size, mtimeMs: mtime } = statSync(file));
    } catch {
      return null;
    }
    const known = this.#known.get(path);
    let blob = known && known.size === size && known.mtime === mtime ? known.blob : null;
    if (blob === null) {
      try {
        blob = blobId(readFileSync(file));
      } catch {
        return null;
      }
    }
    this.#seen.set(path, { size, mtime, blob });
    return blob;
  }

  protected override scanned(path: string, blob: string): void {
    if (this.#seen.get(path)?.blob !== blob) this.#seen.delete(path);
  }

  /**
   * Writes the catalog of `paths`, the files the mapping holds, when it
   * differs from the one read. A path this cache was not asked about keeps
   * its entry. When a scan was stored or the catalog changed, the store keeps
   * the scans of this catalog, of the one read (one step back: a branch
   * switched and back scans nothing) and of this run, and deletes the rest.
   */
  save(paths: Iterable<string>): void {
    if (this.readOnly) return;
    const settled = Date.now() - SETTLED_MS;
    const files: Record<string, CatalogEntry> = {};
    for (const path of [...paths].sort()) {
      const seen = this.#seen.get(path);
      const key = this.keys.get(path);
      if (seen === undefined) {
        const known = this.#known.get(path);
        if (known) files[path] = known;
      } else if (key !== undefined && seen.mtime <= settled) files[path] = { ...seen, key };
    }
    const text = JSON.stringify({ schema: SCHEMA, palCli: VERSION, files });
    if (text !== this.#text) writeAtomically(join(this.root, CATALOG_FILE), text);
    if (text !== this.#text || this.stored) pruneCache(this.root, [...[...this.#known.values()].map(({ key }) => key), ...this.keys.values()]);
  }
}

/** A commit's scans: git's object id is the content id, so nothing is read from git for a file already scanned. */
export class CommitScans extends StoredScans {
  readonly #tree: CommitFiles;

  constructor(root: string, tree: CommitFiles, readOnly = false) {
    super(root, readOnly);
    this.#tree = tree;
  }

  protected blob(path: string): string | null {
    const oid = this.#tree.oid(path);
    if (oid === null) return null;
    if (oid.length === 40) return oid;
    const content = this.#tree.read(path);
    return content === null ? null : blobId(content);
  }
}

/**
 * Deletes what no run can use: base entries of another format or version and
 * the least recently used beyond `BASE_CACHE_SIZE`, then every stored scan
 * (and any other file in the store) that neither `kept`, the working tree's
 * catalog nor a kept base entry names.
 */
export function pruneCache(root: string, kept: Iterable<string>): void {
  const keep = new Set(kept);
  try {
    const catalog = JSON.parse(readFileSync(join(root, CATALOG_FILE), "utf8")) as { files?: Record<string, CatalogEntry> };
    for (const entry of Object.values(catalog.files ?? {})) keep.add(entry.key);
  } catch {
    // Without a catalog, only `kept` and the base entries are kept.
  }
  for (const key of keptBaseScans(join(root, BASE_CACHE_DIR))) keep.add(key);
  const store = join(root, SCAN_DIR);
  let dirs: string[];
  try {
    dirs = readdirSync(store);
  } catch {
    return;
  }
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(join(store, dir));
    } catch {
      continue;
    }
    for (const name of names) if (!(name.endsWith(".json.gz") && keep.has(name.slice(0, -".json.gz".length)))) rmSync(join(store, dir, name), { force: true });
  }
}

/** Removes the base entries no run reads and the least recently used beyond `BASE_CACHE_SIZE`; the scan keys of those kept. */
function keptBaseScans(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const entries: { path: string; used: number; scans: string[] }[] = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      const entry = JSON.parse(readFileSync(path, "utf8")) as { schema?: unknown; palCli?: unknown; scans?: unknown };
      if (entry.schema === BASE_SCHEMA && entry.palCli === VERSION && Array.isArray(entry.scans)) {
        entries.push({ path, used: statSync(path).mtimeMs, scans: entry.scans as string[] });
        continue;
      }
    } catch {
      // A broken entry is read by no run.
    }
    rmSync(path, { force: true });
  }
  entries.sort((a, b) => b.used - a.used);
  for (const { path } of entries.slice(BASE_CACHE_SIZE)) rmSync(path, { force: true });
  return entries.slice(0, BASE_CACHE_SIZE).flatMap(({ scans }) => scans);
}
