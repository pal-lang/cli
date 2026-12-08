/**
 * One repository root as the language server sees it: the working tree with
 * the editor's unsaved buffers in front of it, and the mapping of that tree,
 * rebuilt after every change. Only files whose content changed are scanned
 * again, and a file on disk is found in the scan store first; incremental
 * mapping is left to the engine's performance work (M11).
 */
import { statSync } from "node:fs";
import { join, posix } from "node:path";
import { CONFIG_FILE } from "../config/config.js";
import { type Kind, RepoFiles } from "../config/files.js";
import type { FileScan } from "../language/contract.js";
import { buildMapping, type Mapping } from "../engine/mapping.js";
import { type ScanCache, WorkingScans } from "../engine/scans.js";
import { loadWorkspace } from "../engine/workspace.js";
import type { Diagnostic } from "../model/codes.js";

/** The working tree, with each open buffer's text read instead of its file; a buffer without a file is listed too. */
export class BufferedFiles extends RepoFiles {
  readonly #buffers: ReadonlyMap<string, string>;

  constructor(root: string, buffers: ReadonlyMap<string, string>) {
    super(root);
    this.#buffers = buffers;
  }

  override read(path: string): Buffer | null {
    const text = this.#buffers.get(path);
    return text === undefined ? super.read(path) : Buffer.from(text, "utf8");
  }

  protected override listing(dir: string): Map<string, Kind> {
    const listing = super.listing(dir);
    for (const path of this.#buffers.keys()) {
      const segments = path.split("/");
      const depth = dir === "." ? 0 : dir.split("/").length;
      if (segments.length <= depth || (depth > 0 && segments.slice(0, depth).join("/") !== dir)) continue;
      const name = segments[depth]!;
      if (!listing.has(name)) listing.set(name, depth === segments.length - 1 ? "file" : "dir");
    }
    return listing;
  }
}

/** What a scan was made from: the buffer's text, or the file's modification time and size. */
type Stamp = { text: string } | { mtime: number; size: number } | null;

export class Session {
  readonly root: string;
  /** Open buffers by repository path. */
  readonly buffers = new Map<string, string>();
  #mapping: Mapping | null = null;
  /** Configuration errors (`E0xx`) that prevent mapping, when `#mapping` is `null`. */
  #blocking: Diagnostic[] = [];
  #scans = new Map<string, { stamp: Stamp; scan: FileScan }>();
  /** The `pal.toml` the scans were made under: which files are tests depends on it. */
  #config: string | null = null;
  #running: Promise<void> | null = null;
  #dirty = true;

  constructor(root: string) {
    this.root = root;
  }

  /** Maps again after a change; changes that arrive while it maps are taken by one more run. */
  refresh(): Promise<void> {
    this.#dirty = true;
    this.#running ??= (async () => {
      try {
        while (this.#dirty) {
          this.#dirty = false;
          await this.#update();
        }
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }

  /** The mapping of the latest buffers, once pending changes are mapped; `null` when the configuration prevents it. */
  async mapping(): Promise<Mapping | null> {
    if (this.#running || this.#dirty) await this.refresh();
    return this.#mapping;
  }

  /** The diagnostics of the latest mapping, or the configuration errors that prevent one. */
  diagnostics(): readonly Diagnostic[] {
    return this.#mapping ? this.#mapping.diagnostics : this.#blocking;
  }

  /** The repository path of an absolute path inside the root; `null` outside it. */
  pathOf(absolute: string): string | null {
    const relative = posix.relative(this.root.replaceAll("\\", "/"), absolute.replaceAll("\\", "/"));
    return relative === "" || relative.startsWith("..") || posix.isAbsolute(relative) ? null : relative;
  }

  async #update(): Promise<void> {
    const tree = new BufferedFiles(this.root, this.buffers);
    const workspace = await loadWorkspace(this.root, { tree });
    const blocking = workspace.diagnostics.filter((item) => /^E0\d\d$/.test(item.code));
    if (workspace.config === null || blocking.length) {
      this.#mapping = null;
      this.#blocking = blocking.length ? blocking : workspace.diagnostics;
      this.#scans.clear();
    } else {
      const config = tree.read(CONFIG_FILE)?.toString("utf8") ?? null;
      if (config !== this.#config) this.#scans.clear();
      this.#config = config;
      const disk = new WorkingScans(this.root);
      const scans: ScanCache = {
        get: (path, adapter, test) => {
          const cached = this.#scans.get(path);
          if (cached && same(cached.stamp, this.#stamp(path))) return cached.scan;
          return this.buffers.has(path) ? null : disk.get(path, adapter, test);
        },
        put: (path, adapter, test, content, scan) => {
          if (!this.buffers.has(path)) disk.put(path, adapter, test, content, scan);
        },
      };
      this.#mapping = buildMapping(workspace, scans);
      disk.save(this.#mapping.catalog.keys());
      this.#scans = new Map([...this.#mapping.catalog].map(([path, file]) => [path, { stamp: this.#stamp(path), scan: file.scan }]));
      this.#blocking = [];
    }
  }

  #stamp(path: string): Stamp {
    const text = this.buffers.get(path);
    if (text !== undefined) return { text };
    try {
      const stat = statSync(join(this.root, path));
      return { mtime: stat.mtimeMs, size: stat.size };
    } catch {
      return null;
    }
  }
}

function same(a: Stamp, b: Stamp): boolean {
  if (a === null || b === null) return false;
  if ("text" in a) return "text" in b && a.text === b.text;
  return "mtime" in b && a.mtime === b.mtime && a.size === b.size;
}
