/**
 * A declared bridge's links matched to the sites the calling source writes, and resolved on the far side. A site is a
 * place where the code or a page writes an address that PAL does not follow by itself: built at run time from one
 * value (`based`: the value as written and the segments after it, as the site's reader gave them) or a literal path
 * that reaches no entry of its own source. A link matches a site by text and segments alone; the far entry is found
 * with the matching core already has (`matchParts`, `entriesNamed`), never by reading an entry here.
 *
 * Stored as a derived fact of its own, keyed by the bridges file's text and the sites it reads. A workspace without
 * the file computes none of it.
 */
import { createHash } from "node:crypto";
import type { AddressPattern } from "./bridge-pattern.js";
import { type Bridge, type BridgeLink, bridgesOf, type Reach } from "./bridges.js";
import { derived } from "./derived.js";
import { entriesNamed, httpOf } from "./entry-points.js";
import type { Mapping } from "./mapping.js";
import { type Based, entryKey, matchParts, type PathLink, templateFacts } from "./templates.js";

/** The shape of the stored fact: a change to what is computed changes it. */
const SHAPE = "pal-bridge-links/2";

/** A place where the calling side writes an address: a page's request, a redirect, a request the code sends, a path handed to a page. */
export interface BridgeSite {
  source: string;
  file: string;
  line: number;
  /** As the site's reader names it (`form`, `fetch`, `redirect`, `http` …): printed only for a source that serves HTTP. */
  kind: string;
  method: string | null;
  /** The address as written. */
  path: string;
  /** In code: the routine it is written in (`null`: the file's top level). */
  in?: string | null;
  /** Read through a name bound once to it: the name and where it is bound. */
  bound?: { name: string; file: string; line: number };
}

/**
 * What one site a link matches reaches. `resolved`: one entry of the far source; `none` and `several`: no entry or
 * several (candidates, none chosen); `unaddressed`: the link gives an address (`to`) and the far source has no
 * addressed entries; `outside`: the far side is not in this setup; `twice`: two links or more match the site, and
 * neither resolves it.
 */
export type ReachState = "resolved" | "none" | "several" | "unaddressed" | "outside" | "twice";

export interface SiteReach {
  site: BridgeSite;
  state: ReachState;
  /** The far address with what the link carried put in place (a value as `{name}`); absent for a link by name. */
  address?: string;
  /** The entry reached (one), or the candidates. */
  entries: string[];
  /** Of several routes served in the order declared: the ones the reached entry was chosen over. */
  over?: string[];
}

/** One declared link of a bridge without a fault: the sites it matches and what each reaches. */
export interface LinkMatch {
  bridge: string;
  /** The bridge's declaration line and the link's. */
  bridgeLine: number;
  line: number;
  sites: SiteReach[];
  /** The link gives an address (`to`) and the far source has no addressed entries: it reaches it only by a name. */
  unaddressed?: true;
  /**
   * No site matches: the nearest fact, how many sites of the calling source start with the link's base at all (with
   * no base: how many write a literal address that reaches no entry of their own source).
   */
  near?: number;
}

/**
 * The built sites of a source no link matches, by the value they start with (`base`: spaces removed, as a link's base
 * is compared; `null`: none PAL reads); `written`: that value as the first site writes it, its runs of white space one.
 */
export interface Undeclared { source: string; base: string | null; written: string | null; count: number; first: BridgeSite }

export interface BridgeLinks {
  /** Each link of each bridge without a fault, in the file's order. */
  links: LinkMatch[];
  /** Sites two links or more match, with those links' lines: resolved by neither. */
  twice: { site: BridgeSite; lines: number[] }[];
  undeclared: Undeclared[];
}

/** A site with the address facts a link is matched against. */
interface Candidate { site: BridgeSite; built: boolean; based?: Based; parts?: (string | null)[] }

/**
 * Every site of every source in the order the facts hold them: the pages' requests, the code's redirects and requests
 * (also a calling source's that serves no route), the paths handed to pages. Kept: what is built at run time, and a
 * literal path that reaches no entry of its own source (not one written by an entry's name).
 */
function candidates(mapping: Mapping): Candidate[] {
  const facts = templateFacts(mapping);
  const out: Candidate[] = [];
  const add = (link: PathLink, site: BridgeSite) => {
    const unmatched = !link.built && !link.entries.length && link.name === undefined && link.parts !== undefined;
    if (!link.built && !unmatched) return;
    out.push({ site: { ...site, ...(link.bound ? { bound: link.bound } : {}) }, built: link.built === true, ...(link.based ? { based: link.based } : {}), ...(unmatched ? { parts: link.parts! } : {}) });
  };
  const siteOf = (link: PathLink, source: string, file: string, routine?: string | null): BridgeSite =>
    ({ source, file, line: link.line, kind: link.kind, method: link.method, path: link.path, ...(routine !== undefined ? { in: routine } : {}) });
  for (const template of facts.templates) for (const request of template.requests) add(request, siteOf(request, template.source, template.path));
  for (const one of [...facts.redirects, ...facts.outbound ?? []]) add(one, siteOf(one, one.source, one.file, one.in));
  for (const render of facts.renders) for (const handed of render.handed) add(handed, siteOf(handed, render.source, render.file, render.in));
  return out.sort((a, b) => (a.site.source < b.site.source ? -1 : a.site.source > b.site.source ? 1 : 0) || (a.site.file < b.site.file ? -1 : a.site.file > b.site.file ? 1 : 0) || a.site.line - b.site.line);
}

const bare = (text: string): string => text.replace(/\s+/g, "");

/**
 * A pattern's segments against a site's: literal text matches the same text; `{name}` one segment, text or a value,
 * carried; `{name...}`, last, one segment or more, carried. `null` when they do not match.
 */
function carried(pattern: AddressPattern, parts: readonly (string | null)[]): Map<string, (string | null)[]> | null {
  const out = new Map<string, (string | null)[]>();
  for (const [index, segment] of pattern.segments.entries()) {
    if (segment.kind === "rest") {
      const rest = parts.slice(index);
      // An empty segment (a trailing `/`) only ends the rest.
      if (!rest.length || rest.slice(0, -1).some((part) => part === "") || rest[0] === "") return null;
      out.set(segment.name, rest);
      return out;
    }
    if (index >= parts.length) return null;
    const part = parts[index]!;
    if (segment.kind === "text") {
      if (part !== segment.text) return null;
    } else {
      if (part === "") return null;
      out.set(segment.name, [part]);
    }
  }
  return pattern.segments.length === parts.length ? out : null;
}

/** The far address: `to`'s segments with what was carried put in place; a value is printed `{name}`. */
function filled(to: AddressPattern, values: ReadonlyMap<string, (string | null)[]>): { parts: (string | null)[]; text: string } {
  const parts: (string | null)[] = [];
  const words: string[] = [];
  for (const segment of to.segments) {
    if (segment.kind === "text") { parts.push(segment.text); words.push(segment.text); continue; }
    for (const value of values.get(segment.name) ?? []) { parts.push(value); words.push(value ?? `{${segment.name}}`); }
  }
  return { parts, text: `/${words.join("/")}` };
}

/** Whether a site's file is one of a link's `within` files or folders (every site when none is given). */
const within = (link: BridgeLink, file: string): boolean => !link.within.length || link.within.some((one) => one === "." || file === one || file.startsWith(`${one}/`));

/** Whether a link matches a site: the base as written (spaces aside) and the segments, or a literal address from `/`. */
function matches(pattern: AddressPattern, candidate: Candidate): Map<string, (string | null)[]> | null {
  if (pattern.base !== null) {
    if (!candidate.based || bare(candidate.based.base) !== pattern.base) return null;
    return carried(pattern, candidate.based.parts);
  }
  return candidate.parts ? carried(pattern, candidate.parts) : null;
}

/** What a matched site reaches on the far side. */
function reach(mapping: Mapping, bridge: Bridge, link: BridgeLink, site: BridgeSite, values: ReadonlyMap<string, (string | null)[]>): SiteReach {
  if (bridge.reach !== "setup") return { site, state: "outside", entries: [] };
  if (link.toName !== null) {
    const keys = entriesNamed(mapping, bridge.to, link.toName).map(entryKey);
    return { site, state: keys.length === 1 ? "resolved" : keys.length ? "several" : "none", entries: keys };
  }
  if (!link.toPattern) return { site, state: "none", entries: [] };
  const address = filled(link.toPattern, values);
  // By address only on a far source whose frameworks address their entries (the facet); else nothing is matched.
  if (!httpOf(mapping, bridge.to).length) return { site, state: "unaddressed", address: address.text, entries: [] };
  const found = matchParts(mapping, bridge.to, site.method, address.parts);
  return { site, address: address.text, state: found.entries.length === 1 ? "resolved" : found.entries.length ? "several" : "none", entries: found.entries,
    ...(found.over?.length ? { over: found.over } : {}) };
}

/** The built sites no link matched, by source and the value they start with; a source's groups by count, then base. */
function undeclaredOf(all: readonly Candidate[], matched: ReadonlySet<Candidate>, order: readonly string[]): Undeclared[] {
  const groups = new Map<string, Undeclared>();
  for (const one of all) {
    if (!one.built || matched.has(one)) continue;
    const base = one.based ? bare(one.based.base) : null;
    const key = `${one.site.source}\0${base ?? ""}\0${base === null ? "none" : "base"}`;
    const known = groups.get(key);
    if (known) known.count++;
    else groups.set(key, { source: one.site.source, base, written: one.based ? one.based.base.replace(/\s+/g, " ").trim() : null, count: 1, first: one.site });
  }
  const rank = (alias: string) => { const at = order.indexOf(alias); return at < 0 ? order.length : at; };
  return [...groups.values()].sort((a, b) => rank(a.source) - rank(b.source) || (a.base === null ? 1 : 0) - (b.base === null ? 1 : 0) || b.count - a.count
    || ((a.base ?? "") < (b.base ?? "") ? -1 : (a.base ?? "") > (b.base ?? "") ? 1 : 0));
}

function compute(mapping: Mapping, all: readonly Candidate[]): BridgeLinks {
  const bridges = bridgesOf(mapping);
  const order = (mapping.workspace.config?.sources ?? []).map((source) => source.alias);
  // Each link of a bridge without a fault, with the sites it matches.
  const found: { bridge: Bridge; link: BridgeLink; hits: { candidate: Candidate; values: Map<string, (string | null)[]> }[] }[] = [];
  for (const bridge of bridges.bridges) {
    if (bridge.faulty) continue;
    for (const link of bridge.links) {
      if (!link.fromPattern) continue;
      const hits = all.filter((one) => one.site.source === bridge.from && within(link, one.site.file))
        .flatMap((candidate) => { const values = matches(link.fromPattern!, candidate); return values ? [{ candidate, values }] : []; });
      found.push({ bridge, link, hits });
    }
  }
  // A site two links match is resolved by neither.
  const lines = new Map<Candidate, number[]>();
  for (const { link, hits } of found) for (const { candidate } of hits) lines.set(candidate, [...lines.get(candidate) ?? [], link.line]);
  const links: LinkMatch[] = found.map(({ bridge, link, hits }) => {
    const sites = hits.map(({ candidate, values }) => (lines.get(candidate)!.length > 1 ? { site: candidate.site, state: "twice" as const, entries: [] } : reach(mapping, bridge, link, candidate.site, values)));
    const unaddressed = bridge.reach === "setup" && link.toPattern !== null && link.toName === null && !httpOf(mapping, bridge.to).length;
    const pattern = link.fromPattern!;
    const near = sites.length ? undefined : all.filter((one) => one.site.source === bridge.from
      && (pattern.base !== null ? one.based !== undefined && bare(one.based.base) === pattern.base : one.parts !== undefined)).length;
    return { bridge: bridge.name, bridgeLine: bridge.line, line: link.line, sites, ...(unaddressed ? { unaddressed: true as const } : {}), ...(near !== undefined ? { near } : {}) };
  });
  const twice = [...lines].filter(([, at]) => at.length > 1).map(([candidate, at]) => ({ site: candidate.site, lines: at }));
  return { links, twice, undeclared: undeclaredOf(all, new Set(lines.keys()), order) };
}

const memo = new WeakMap<Mapping, BridgeLinks | null>();

/**
 * The declared links of the workspace's bridges file, matched and resolved, once per mapping and stored while the file's
 * text and the sites it reads are unchanged; `null` without the file (nothing is read or computed).
 */
export function bridgeLinks(mapping: Mapping): BridgeLinks | null {
  if (memo.has(mapping)) return memo.get(mapping)!;
  const bridges = bridgesOf(mapping);
  if (!bridges.found) {
    memo.set(mapping, null);
    return null;
  }
  const all = candidates(mapping);
  const sites = createHash("sha256").update(JSON.stringify(all)).digest("hex");
  const made = derived(mapping, "bridge-links", () => compute(mapping, all), undefined, JSON.stringify([SHAPE, bridges.text, sites]));
  memo.set(mapping, made);
  return made;
}

/** The built sites of every source, by the value they start with, when no bridges file is declared: what a first bridge could name. */
export function undeclaredSites(mapping: Mapping): Undeclared[] {
  const known = bridgeLinks(mapping);
  if (known) return known.undeclared;
  return undeclaredOf(candidates(mapping), new Set(), (mapping.workspace.config?.sources ?? []).map((source) => source.alias));
}

/**
 * What the declared bridges say of one site, for the rows the views and commands print beside it: the bridge, its
 * declaration's line and the link's, what the site reaches (as `SiteReach` says it), and the far side as declared.
 */
export interface SiteBridge {
  bridge: string;
  bridgeLine: number;
  /** The link's line; for a site two links or more match, the first of them (`lines` holds them all). */
  link: number;
  /** The bridges file's base name: how a row places a declaration (`pal-bridges.toml:20`). */
  file: string;
  state: ReachState;
  entries: string[];
  address?: string;
  over?: string[];
  /** The far side: a source alias or a side's name, its reach, and the side's `about` as written. */
  to: string;
  reach: Reach | null;
  about: string | null;
  /** The link names its far entry by its name (`to_name`). */
  toName: string | null;
  /** A site several links match: their lines. */
  lines?: number[];
}

const siteIndex = new WeakMap<Mapping, Map<string, SiteBridge>>();

/** The key a site is found by: its file, line and address as written. */
const siteKey = (site: { file: string; line: number; path: string }): string => `${site.file}\0${site.line}\0${site.path}`;

/**
 * What a declared bridge says of a site written at `file:line` with this address (a page's request, a redirect, a
 * request the code sends); `null` when no link matches it, and always without a bridges file (nothing is read).
 */
export function siteBridge(mapping: Mapping, site: { file: string; line: number; path: string }): SiteBridge | null {
  let index = siteIndex.get(mapping);
  if (!index) {
    index = new Map();
    siteIndex.set(mapping, index);
    const links = bridgeLinks(mapping);
    if (links) {
      const bridges = bridgesOf(mapping);
      const file = bridges.file.slice(bridges.file.lastIndexOf("/") + 1);
      for (const match of links.links) {
        const bridge = bridges.bridges.find((one) => one.name === match.bridge && one.line === match.bridgeLine);
        const link = bridge?.links.find((one) => one.line === match.line);
        if (!bridge || !link) continue;
        const side = bridges.sides.find((one) => one.name === bridge.to);
        for (const one of match.sites) {
          const key = siteKey(one.site);
          if (index.has(key)) continue;
          const twice = one.state === "twice" ? links.twice.find((other) => siteKey(other.site) === key)?.lines : undefined;
          index.set(key, { bridge: bridge.name, bridgeLine: bridge.line, link: link.line, file, state: one.state, entries: one.entries,
            ...(one.address !== undefined ? { address: one.address } : {}), ...(one.over?.length ? { over: one.over } : {}),
            to: bridge.to, reach: bridge.reach, about: bridge.reach === "setup" ? null : side?.about ?? null, toName: link.toName, ...(twice ? { lines: twice } : {}) });
        }
      }
    }
  }
  return index.size ? index.get(siteKey(site)) ?? null : null;
}

/** The totals the lens and the overview say: sites resolved to one entry, sites to sides outside this setup, problems. */
export function bridgeTotals(links: BridgeLinks): { resolved: number; outside: number; problems: number } {
  let resolved = 0, outside = 0, problems = links.twice.length;
  for (const link of links.links) {
    if (!link.sites.length) problems++;
    if (link.unaddressed) problems++;
    for (const one of link.sites) {
      if (one.state === "resolved") resolved++;
      else if (one.state === "outside") outside++;
      else if (one.state === "none" || one.state === "several") problems++;
    }
  }
  return { resolved, outside, problems };
}
