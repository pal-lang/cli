import { excludedBy, matchesGlob } from "../config/files.js";
import type { Source } from "../config/config.js";
import type { RepoFiles } from "../config/files.js";
import type { FileScan, LanguageAdapter } from "../language/contract.js";
import { NO_CACHE, type ScanCache } from "./scans.js";
import { count, timed } from "./timing.js";
import type { Workspace } from "./workspace.js";

export interface CatalogFile {
  /** Repository-relative. */
  path: string;
  /** The alias of the source it belongs to. */
  source: string;
  /** Matches one of the source's `tests` globs: scanned for test units and proof tags, never a resolution target. */
  test: boolean;
  scan: FileScan;
}

/** Every scanned real file, by repository-relative path, sorted. */
export type Catalog = ReadonlyMap<string, CatalogFile>;

/**
 * Scans every file of each source's languages, each with the adapter its extension belongs to: under its `path`, and every
 * file its `tests` globs match, wherever it lies. `exclude` globs and
 * gitignored files are skipped. A file in two sources belongs to the first.
 * A file `scans` holds a scan of is not scanned again; each new scan is given
 * to it.
 */
export function buildCatalog(workspace: Workspace, scans: ScanCache = NO_CACHE): Catalog {
  const files = workspace.tree;
  const found: { path: string; source: Source; adapter: LanguageAdapter; test: boolean; scan: FileScan | null }[] = [];
  const seen = new Set<string>();
  for (const source of workspace.config?.sources ?? []) {
    const adapters = workspace.sourceAdapters.get(source.alias);
    if (!adapters?.all.length) continue;
    for (const path of timed("walk", () => sourceFiles(source, adapters.extensions, files))) {
      if (seen.has(path)) continue;
      const adapter = adapters.forPath(path);
      if (adapter === null) continue;
      seen.add(path);
      const test = isTest(source, path);
      found.push({ path, source, adapter, test, scan: scans.get(path, adapter, test) });
    }
  }
  files.prefetch(found.filter(({ scan }) => scan === null).map(({ path }) => path));
  const catalog = new Map<string, CatalogFile>();
  for (const { path, source, adapter, test, scan } of found) {
    let made = scan;
    if (made === null) {
      const content = files.read(path) ?? new Uint8Array();
      made = timed("parse", () => adapter.scan(path, content, test));
      count("files scanned");
      scans.put(path, adapter, test, content, made);
    }
    catalog.set(path, { path, source: source.alias, test, scan: made });
  }
  return new Map([...catalog].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function isTest(source: Source, path: string): boolean {
  return source.tests.some((glob) => matchesGlob(path, glob));
}

function sourceFiles(source: Source, extensions: readonly string[], files: RepoFiles): string[] {
  const roots = new Set([source.path, ...source.tests.map(globRoot)]);
  const found = new Set<string>();
  for (const root of roots) {
    // `.pal/` holds PAL's own state and the project's local plugins, never the project's code.
    for (const path of files.walk(root, extensions, (dir) => dir === ".pal")) {
      const inside = source.path === "." || path.startsWith(`${source.path}/`);
      if (!inside && !isTest(source, path)) continue;
      if (source.exclude.some((glob) => excludedBy(path, glob))) continue;
      found.add(path);
    }
  }
  count("files listed", found.size);
  return [...found];
}

/** The directory a glob starts in: `backend/tests/**\/*.py` → `backend/tests`. */
export function globRoot(glob: string): string {
  const segments = glob.split("/");
  const fixed = segments.findIndex((segment) => /[*?[\]{}]/.test(segment));
  const dir = segments.slice(0, fixed === -1 ? segments.length - 1 : fixed).join("/");
  return dir === "" ? "." : dir;
}
