import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadOptions } from "../plugins/lang.js";
import { CONFIG_FILE } from "../config/config.js";
import { type Diagnostic, diagnostic } from "../model/codes.js";
import { CommitFiles, type CommitEntry, isRepository, resolveCommit } from "./git.js";
import { buildMapping, type Mapping } from "./mapping.js";
import { BASE_CACHE_DIR, BASE_SCHEMA as SCHEMA, CommitScans, pruneCache, VERSION } from "./scans.js";
import { loadWorkspace } from "./workspace.js";
import { useDerivedStore } from "./derived.js";
import { useStoredSites } from "./site-table.js";

/** What changes are compared against. */
export interface Base {
  /** The selected ref. */
  ref: string;
  /** Its commit sha; `null` without git, before the first commit, or when the ref names no commit. */
  commit: string | null;
  /**
   * The mapping of that commit, read from git with the commit's own
   * `pal.toml`. `null` is the empty base: no git (`W001`), no commit yet, a
   * ref that names no commit (`E005`), or a commit without `pal.toml`.
   */
  mapping: Mapping | null;
  /** Whether it was built from `.pal/cache/base/<commit>.json`. */
  cached: boolean;
  /** `E005` or `W001`. */
  diagnostics: Diagnostic[];
}

export interface BaseOptions extends LoadOptions {
  /** The ref to compare against. Programmatic callers default to HEAD. */
  ref?: string;
  readOnly?: boolean;
}

export { BASE_CACHE_DIR, BASE_CACHE_SIZE } from "./scans.js";

interface CacheEntry {
  schema: string;
  palCli: string;
  commit: string;
  /** `sha256` of the commit's `pal.toml`. */
  config: string;
  entries: [path: string, oid: string][];
  dirs: string[];
  /** Symbolic links, with their targets as written. */
  links: Record<string, string>;
  /** The texts the workspace reads: `pal.toml`, `.gitignore` files, PAL files. */
  texts: Record<string, string>;
  /** The keys of the stored scans its mapping used; the scans themselves are found by each file's object id. */
  scans: string[];
}

/**
 * The base mapping: the ref given, else the configured one,
 * resolved to a commit whose files are read from git, never checked out, and
 * mapped with the same adapters. Cached per commit; its scans are
 * shared through the scan store, so a new commit scans only its changed files.
 */
export async function loadBase(root: string, options: BaseOptions = {}): Promise<Base> {
  const ref = options.ref ?? "HEAD";
  const empty = (commit: string | null, diagnostics: Diagnostic[] = []): Base => ({ ref, commit, mapping: null, cached: false, diagnostics });
  if (!isRepository(root)) return empty(null, [diagnostic("W001", 1, 1)]);

  const commit = resolveCommit(root, ref);
  if (commit === "unborn") return empty(null);
  if (commit === null) {
    const detail = `\`${ref}\` names no commit of this repository.`;
    return empty(null, [diagnostic("E005", 1, 1, detail)]);
  }

  const entry = options.readOnly ? null : readEntry(root, commit);
  const tree = entry
    ? new CommitFiles(
        root,
        commit,
        entry.entries.map(([path, oid]) => ({ path, oid })),
        entry.dirs,
        new Map(Object.entries(entry.texts).map(([path, text]) => [path, Buffer.from(text, "utf8")])),
        new Map(Object.entries(entry.links)),
      )
    : CommitFiles.list(root, commit);
  if (tree === null) return empty(commit);
  if (tree.kind(CONFIG_FILE) !== "file") return empty(commit);

  const workspace = await loadWorkspace(root, { ...options, tree });
  // Read-only (audit): the commit's files are found in the scan store by their object ids, and its derived facts in
  // the fact store when a run made them for the same inputs; nothing is written.
  if (options.readOnly) {
    const scans = new CommitScans(root, tree, true);
    const mapping = buildMapping(workspace, scans);
    useDerivedStore(mapping, root, { keys: scans.keys, contents: scans.contents, readOnly: true });
    useStoredSites(mapping);
    return { ref, commit, mapping, cached: false, diagnostics: [] };
  }
  const scans = new CommitScans(root, tree);
  const mapping = buildMapping(workspace, scans);
  if (!entry) writeEntry(root, tree, mapping, [...scans.keys.values()]);
  return { ref, commit, mapping, cached: entry !== null, diagnostics: [] };
}

function entryPath(root: string, commit: string): string {
  return join(root, BASE_CACHE_DIR, `${commit}.json`);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A valid entry for this commit and `pal-cli` version, marked as used; `null` otherwise. */
function readEntry(root: string, commit: string): CacheEntry | null {
  const path = entryPath(root, commit);
  let entry: CacheEntry;
  try {
    entry = JSON.parse(readFileSync(path, "utf8")) as CacheEntry;
  } catch {
    return null;
  }
  const config = entry.texts?.[CONFIG_FILE];
  if (entry.schema !== SCHEMA || entry.palCli !== VERSION || entry.commit !== commit || config === undefined || entry.config !== sha256(config)) return null;
  if (!Array.isArray(entry.entries) || !Array.isArray(entry.dirs) || typeof entry.links !== "object" || !Array.isArray(entry.scans)) return null;
  const now = new Date();
  utimesSync(path, now, now);
  return entry;
}

/**
 * Writes the entry once, whole or not at all, then prunes the cache
 * (`pruneCache`): the least recently used entries beyond `BASE_CACHE_SIZE`,
 * and the scans no kept entry or the working tree's catalog uses.
 */
function writeEntry(root: string, tree: CommitFiles, mapping: Mapping, scans: string[]): void {
  const config = tree.content(CONFIG_FILE)?.toString("utf8") ?? "";
  const texts: Record<string, string> = {};
  for (const path of [...tree.fetched].sort()) {
    if (!mapping.catalog.has(path)) texts[path] = tree.content(path)!.toString("utf8");
  }
  const entry: CacheEntry = {
    schema: SCHEMA,
    palCli: VERSION,
    commit: tree.commit,
    config: sha256(config),
    entries: tree.entries.map(({ path, oid }: CommitEntry) => [path, oid]),
    dirs: tree.emptyDirs,
    links: Object.fromEntries(tree.links),
    texts,
    scans: scans.sort(),
  };
  const dir = join(root, BASE_CACHE_DIR);
  try {
    mkdirSync(dir, { recursive: true });
    const temporary = join(dir, `.${tree.commit}.${process.pid}.tmp`);
    writeFileSync(temporary, JSON.stringify(entry));
    renameSync(temporary, entryPath(root, tree.commit));
    pruneCache(root, []);
  } catch {
    // The cache is an optimisation: a base that cannot be cached is still correct.
  }
}
