/**
 * What every scanned reference site of a working-tree mapping refers to, resolved once and stored in
 * `.pal/cache/derived/site-refs.json.gz`: the reference graph, the survey and the test reach all ask `siteRefs` about
 * the same sites. A run whose files did not change answers them from the table; after an edit, only the edited
 * files' sites are resolved again, unless the edit changed what resolution reads from other files (`resolutionSurface`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { ReferenceSite } from "../language/contract.js";
import type { CatalogFile } from "./catalog.js";
import { mappingDigest, readOnlyStore, resolutionSurface, scanKeyOf, storeRootOf } from "./derived.js";
import { VERSION, writeAtomically } from "./scans.js";
import type { Mapping } from "./mapping.js";
import { nameMatchOf, nameOnlyRef, resolveSite, type SiteRef, useSiteTable } from "./refs.js";
import { count, timed } from "./timing.js";

/** One site's reference as stored: none, certain targets, a name-only match, or an external import or receiver (`1`). */
type Stored = 0 | ["c", [string, string][]] | ["n", string, string, 0 | 1] | ["l", [string, string][]] | ["e", string, string] | ["e", string, string, 1];

/** Every scanned site of a file, reference sites then type sites, in scan order. */
function sitesOf(file: CatalogFile): readonly ReferenceSite[] {
  return [...file.scan.referenceSites, ...file.scan.typeSites ?? []];
}

function encode(ref: SiteRef): Stored {
  if (ref.kind === "none") return 0;
  if (ref.kind === "external") return ref.receiver ? ["e", ref.file, ref.local, 1] : ["e", ref.file, ref.local];
  if (ref.kind === "name-only" && ref.limited) return ["l", ref.targets.map(({ file, id }) => [file, id])];
  const match = ref.kind === "name-only" ? nameMatchOf(ref) : null;
  if (match) return ["n", match.group, match.name, match.call ? 1 : 0];
  if (ref.kind === "name-only") throw new Error("a name-only reference without its name");
  return ["c", ref.targets.map(({ file, id }) => [file, id])];
}

function decode(mapping: Mapping, stored: Stored): SiteRef {
  if (stored === 0) return { kind: "none" };
  if (stored[0] === "e") return { kind: "external", file: stored[1], local: stored[2], ...(stored[3] === 1 ? { receiver: true as const } : {}) };
  if (stored[0] === "n") return nameOnlyRef(mapping.index, { group: stored[1], name: stored[2], call: stored[3] === 1 });
  if (stored[0] === "l") return { kind: "name-only", targets: stored[1].map(([file, id]) => ({ file, id })), limited: true };
  return { kind: "certain", targets: stored[1].map(([file, id]) => ({ file, id })) };
}

export const SITES_FILE = ".pal/cache/derived/site-refs.json.gz";
const SCHEMA = "pal-sites/7";

interface Bundle {
  schema: string;
  palCli: string;
  /** The mapping digest it was made for: the same digest uses every file's entry as it is. */
  digest: string;
  /** The resolution surface it was made with: the same surface keeps each file whose scan key is unchanged. */
  surface: string;
  files: Record<string, [string, Stored[]]>;
}

/** The bundle read or written in this run, by root: a second mapping of the same tree does not read it again. */
const bundles = new Map<string, Bundle | null>();

function readBundle(root: string): Bundle | null {
  if (bundles.has(root)) return bundles.get(root)!;
  const bundle = timed("read cache", () => {
    try {
      const read = JSON.parse(gunzipSync(readFileSync(join(root, SITES_FILE))).toString("utf8")) as Bundle;
      if (read.schema !== SCHEMA || read.palCli !== VERSION) return null;
      count("derived facts read");
      return read;
    } catch {
      return null;
    }
  });
  bundles.set(root, bundle);
  return bundle;
}

/**
 * The stored references of every site of the mapping: as stored when the mapping is the same; otherwise each file
 * whose scan and resolution surface are unchanged keeps its entry and the other files' sites are resolved again.
 */
function siteEntries(mapping: Mapping, root: string, digest: string): Record<string, [string, Stored[]]> {
  const bundle = readBundle(root);
  if (bundle?.digest === digest) return bundle.files;
  const surface = resolutionSurface(mapping) ?? "";
  const kept = bundle?.surface === surface ? bundle.files : {};
  const files: Record<string, [string, Stored[]]> = {};
  timed("graph", () => {
    for (const file of mapping.catalog.values()) {
      const key = scanKeyOf(mapping, file.path) ?? "";
      const known = kept[file.path];
      if (known && known[0] === key) {
        files[file.path] = known;
        continue;
      }
      count("site files resolved");
      const symbols = new Map(file.scan.symbols.map((symbol) => [symbol.id, symbol]));
      files[file.path] = [key, sitesOf(file).map((site) => encode(resolveSite(mapping.index, file, site, symbols)))];
    }
  });
  const made: Bundle = { schema: SCHEMA, palCli: VERSION, digest, surface, files };
  // A read-only run (audit) keeps what it resolved for this mapping only: the stored table stays the working tree's.
  if (readOnlyStore(mapping)) return files;
  bundles.set(root, made);
  writeAtomically(join(root, SITES_FILE), gzipSync(JSON.stringify(made), { level: 1 }));
  return files;
}

/** Gives a working-tree mapping its table of site references, read or computed the first time a site is asked. */
export function useStoredSites(mapping: Mapping): void {
  let table: { get(file: CatalogFile, site: ReferenceSite): SiteRef | undefined } | null | undefined;
  let loading = false;
  useSiteTable(mapping.index, () => {
    if (table !== undefined || loading) return table ?? null;
    const root = storeRootOf(mapping);
    const digest = mappingDigest(mapping);
    if (root === null || digest === null) return table = null;
    loading = true;
    try {
      const stored = siteEntries(mapping, root, digest);
      // By site object: a site is asked about with the file it was scanned in.
      const where = new Map<ReferenceSite, { path: string; at: number }>();
      for (const file of mapping.catalog.values()) sitesOf(file).forEach((site, at) => where.set(site, { path: file.path, at }));
      const decoded = new Map<ReferenceSite, SiteRef>();
      table = {
        get(file, site) {
          const place = where.get(site);
          if (!place || place.path !== file.path) return undefined;
          let ref = decoded.get(site);
          if (!ref) {
            const one = stored[place.path]?.[1][place.at];
            if (one === undefined) return undefined;
            decoded.set(site, ref = decode(mapping, one));
          }
          return ref;
        },
      };
    } finally {
      loading = false;
    }
    return table;
  });
}
