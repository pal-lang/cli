import { posix } from "node:path";
import { excludedBy } from "../config/files.js";
import { repoPath } from "../config/files.js";
import type { CodeSymbol, ComponentReader, ComponentReference, Position, ReferenceSite } from "../language/contract.js";
import type { CatalogFile } from "./catalog.js";
import type { SymbolRef } from "./declarations.js";
import { codeFile, repoFile, sourceOf, symbolId } from "./ids.js";
import type { Mapping } from "./mapping.js";
import { entryPoints } from "./entry-points.js";
import { membersElsewhere } from "./scope.js";
import { memberKinds } from "../language/scope.js";
import { importedSymbol, isConstructor, memberGroup, memberTargets, type NameMatch, nameMatchOf, routineAliases, siteRefs, withConstructors } from "./refs.js";
import { builtinName } from "./calls.js";
import { derived, type TrackedReads } from "./derived.js";
import { count, timed } from "./timing.js";

export type RefDirection = "up" | "down";
export type RefMatch = "certain" | "name";
export interface RefSite {
  file: string;
  line: number;
  col: number;
  kind: "call" | "access" | "event" | "binding" | "entry";
  match: RefMatch;
  /** A name-only call whose name only one method of the source has (auth.verify_csrf): dependency impact follows it. */
  unique?: boolean;
  /**
   * A name-only match on a name the language's built-in types also have (`.get`, `.append`), through an object no
   * written type describes: it may be a dict or a list. Counted apart, listed last, left out unless asked for.
   */
  builtin?: boolean;
}

export interface RefOrigin {
  kind: "test" | "event" | "binding" | "module" | "entry";
  label: string;
  position: Position;
}

type RefNode = SymbolRef & { origin?: RefOrigin };

interface Link {
  symbol: RefNode;
  sites: RefSite[];
}

type Neighbours = Map<string, Link>;

/**
 * One reference as the graph stores it, in the order the source's files and sites were read: who refers, the site,
 * and what it reaches, either the symbols themselves or, for a name-only match, the name (its targets are every
 * method, and for an access every field, of that name: listed once per name, not once per site).
 */
interface Edge {
  from: RefNode;
  site: RefSite;
  to: RefNode[] | NameMatch;
  /** A framework entry or a component binding: a caller only, never followed down. */
  upOnly?: true;
}

/**
 * A source's references, with each symbol's neighbours made on first use: the links into a symbol (`up`) and out of
 * it (`down`), in the order of first reference, each with its sites in reference order.
 */
class Graph {
  readonly #mapping: Mapping;
  readonly #edges: readonly Edge[];
  readonly #byTarget = new Map<string, number[]>();
  readonly #byName = new Map<string, number[]>();
  readonly #byFrom = new Map<string, number[]>();
  readonly #made: Record<RefDirection, Map<string, Neighbours | undefined>> = { up: new Map(), down: new Map() };
  readonly up = { get: (nodeKey: string) => this.#neighbours("up", nodeKey) };
  readonly down = { get: (nodeKey: string) => this.#neighbours("down", nodeKey) };

  constructor(mapping: Mapping, edges: readonly Edge[]) {
    this.#mapping = mapping;
    this.#edges = edges;
    const add = (map: Map<string, number[]>, at: string, index: number) => {
      const list = map.get(at);
      if (list) list.push(index);
      else map.set(at, [index]);
    };
    edges.forEach((edge, index) => {
      if (!edge.upOnly) add(this.#byFrom, key(edge.from), index);
      if (Array.isArray(edge.to)) for (const to of edge.to) add(this.#byTarget, key(to), index);
      else {
        add(this.#byName, `${edge.to.group}\0method\0${edge.to.name}`, index);
        if (!edge.to.call) add(this.#byName, `${edge.to.group}\0field\0${edge.to.name}`, index);
      }
    });
  }

  get edges(): readonly Edge[] {
    return this.#edges;
  }

  #targets(edge: Edge): readonly RefNode[] {
    if (Array.isArray(edge.to)) return edge.to;
    const { group, name, call } = edge.to;
    const found = [...memberTargets(this.#mapping.index, group, "method", name), ...(call ? [] : memberTargets(this.#mapping.index, group, "field", name))];
    return [...new Map(found.map((target) => [key(target), target])).values()];
  }

  #neighbours(direction: RefDirection, nodeKey: string): Neighbours | undefined {
    const made = this.#made[direction];
    if (made.has(nodeKey)) return made.get(nodeKey);
    const neighbours: Neighbours = new Map();
    const link = (to: RefNode, site: RefSite) => {
      const toKey = key(to);
      let found = neighbours.get(toKey);
      if (!found) neighbours.set(toKey, found = { symbol: to, sites: [] });
      found.sites.push(site);
    };
    if (direction === "down") {
      for (const index of this.#byFrom.get(nodeKey) ?? []) {
        const edge = this.#edges[index]!;
        for (const to of this.#targets(edge)) link(to, edge.site);
      }
    } else {
      for (const index of merged(this.#byTarget.get(nodeKey) ?? [], this.#nameEdges(nodeKey))) {
        const edge = this.#edges[index]!;
        link(edge.from, edge.site);
      }
    }
    const result = neighbours.size ? neighbours : undefined;
    made.set(nodeKey, result);
    return result;
  }

  /** The name-only edges that reach the symbol behind `nodeKey`: those of its name, when it is a method or field. */
  #nameEdges(nodeKey: string): readonly number[] {
    const [file, origin, id] = nodeKey.split("\0") as [string, string, string];
    if (origin !== "symbol") return [];
    const home = this.#mapping.catalog.get(file);
    const symbol = home && !home.test ? home.scan.symbols.find((one) => one.id === id) : undefined;
    if (!home || !symbol || (symbol.kind !== "method" && symbol.kind !== "field")) return [];
    // A constructor's users are its class's callers, never a call of that name on an unknown object.
    if (isConstructor(this.#mapping.index, home.path, symbol)) return [];
    return this.#byName.get(`${memberGroup(this.#mapping.index, home)}\0${symbol.kind}\0${symbol.name}`) ?? [];
  }
}

/** Two ascending lists of edge numbers as one, in order. */
function merged(a: readonly number[], b: readonly number[]): number[] {
  if (!b.length) return [...a];
  if (!a.length) return [...b];
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) out.push(j >= b.length || (i < a.length && a[i]! < b[j]!) ? a[i++]! : b[j++]!);
  return out;
}

const graphs = new WeakMap<Mapping, Map<string, Graph>>();
const key = ({ file, id, origin }: RefNode): string => `${file}\0${origin?.kind ?? "symbol"}\0${id}`;
const byPosition = (a: Position, b: Position): number => a.line - b.line || a.col - b.col;
const byText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

function graphFor(mapping: Mapping, source: string): Graph {
  let sources = graphs.get(mapping);
  if (!sources) graphs.set(mapping, sources = new Map());
  const cached = sources.get(source);
  if (cached) return cached;
  const edges = derived(mapping, `graph:${source}`, (reads) => timed("graph", () => {
    count("graphs built");
    return graphEdges(mapping, source, reads);
  }));
  const graph = new Graph(mapping, edges);
  sources.set(source, graph);
  return graph;
}

/**
 * The uses a language's native component readers find in a file: its template in another file of the source (one a
 * component names) is read through `reads`, so a fact built from them is made again when only that file changes.
 */
export function nativeReferences(mapping: Mapping, file: CatalogFile, reads: TrackedReads): readonly ComponentReference[] {
  const source = file.source;
  const config = mapping.workspace.config?.sources.find(({ alias }) => alias === source);
  const read: ComponentReader = (path) => {
    if (path === file.path) return reads.read(path, () => mapping.workspace.tree.read(path))?.toString("utf8") ?? null;
    if (repoPath(path) !== path || sourceOf(mapping, path)?.alias !== source || !config ||
      config.exclude.some((glob) => excludedBy(path, glob))) return null;
    return reads.read(path, () => mapping.workspace.tree.readAssociated(path, config.path))?.toString("utf8") ?? null;
  };
  return mapping.index.adapterFor(file.path)?.componentReferences?.(file.path, file.scan, read) ?? [];
}

/** A source's references, computed from the scans; reads beyond the catalog go through `reads`. */
function graphEdges(mapping: Mapping, source: string, reads: TrackedReads): Edge[] {
  const edges: Edge[] = [];
  for (const file of mapping.catalog.values()) {
    if (file.source !== source) continue;
    const symbols = new Map(file.scan.symbols.map((symbol) => [symbol.id, symbol]));
    for (const site of file.scan.referenceSites) {
      // Outside every routine: a test unit, or the file's top-level code (a callback passed at module level,
      // onMounted(() => …), computed(() => …)). Both are callers.
      const from = site.in === null ? testOrigin(file, site) ?? (file.test ? null : moduleOrigin(file, site)) : { file: file.path, id: site.in };
      if (!from) continue;
      const ref = siteRefs(mapping.index, file, site, symbols);
      if (ref.kind !== "certain" && ref.kind !== "name-only") continue;
      // A name built-in types also have (`actor.get(...)` may be a dict): kept, but marked, counted apart and ranked
      // last, since the object may be no class of the project at all. A receiver the code writes holds something
      // outside the project is no name-only match at all (`external`, refs.ts).
      const builtin = ref.kind === "name-only" && builtinName(mapping.index, file, site);
      const evidence = { ...refSite(mapping, file.path, site, ref.kind === "certain" ? "certain" : "name"),
        ...(builtin ? { builtin: true } : ref.kind === "name-only" && ref.targets.length === 1 ? { unique: true } : {}) };
      // A name-only match reaches the methods (and fields) of that name of the caller's own source and language.
      const byName = ref.kind === "name-only" ? nameMatchOf(ref) : null;
      // A call of a class is a call of the constructor it defines too (the lang plugin's `constructors`).
      const to = byName ?? [...new Map((site.call ? withConstructors(mapping.index, ref.targets) : ref.targets).map((target) => [key(target), target])).values()]
        .filter((target) => mapping.catalog.get(target.file)?.source === source);
      if (Array.isArray(to) && !to.length) continue;
      edges.push({ from, site: evidence, to });
    }
    // A name bound to a call of a routine that returns a routine it defines holds that routine: calling the name runs it.
    for (const alias of routineAliases(mapping.index, file)) {
      if (mapping.catalog.get(alias.routine.file)?.source !== source) continue;
      edges.push({ from: alias.name, site: { file: codeFile(mapping, file.path), line: alias.line, col: 1, kind: "call", match: "certain" }, to: [alias.routine] });
    }
    for (const { binding, target, file: originFile = file.path } of [...file.scan.componentReferences ?? [], ...nativeReferences(mapping, file, reads)]) {
      const to = "symbol" in target ? { file: file.path, id: target.symbol }
        : importedSymbol(mapping.index, file, target.imported);
      if (!to || mapping.catalog.get(to.file)?.source !== source) continue;
      const { line, col } = binding.position;
      const kind = binding.kind ?? "event";
      const from: RefNode = {
        file: originFile, id: `${line}:${col}`,
        origin: { kind, label: binding.label, position: binding.position },
      };
      edges.push({ from, site: { file: codeFile(mapping, originFile), line, col, kind, match: "certain" }, to: [to], upOnly: true });
    }
  }
  // What a framework calls by itself: a route's handler and its guards have the framework as their caller.
  if (mapping.workspace.frameworks?.has(source)) {
    for (const entry of entryPoints(mapping).entries) {
      if (entry.source !== source) continue;
      const { line, col } = entry.range.start;
      const from: RefNode = { file: entry.file, id: `${line}:${col}`, origin: { kind: "entry", label: `${entry.framework} ${entry.kind} ${entry.label}`, position: entry.range.start } };
      const site: RefSite = { file: codeFile(mapping, entry.file), line, col, kind: "entry", match: "certain" };
      for (const to of [entry.handler, ...entry.guards]) {
        if (to && mapping.catalog.get(to.file)?.source === source) edges.push({ from, site, to: [to], upOnly: true });
      }
    }
  }
  return edges;
}

/** Recognized test units supply identity to otherwise ownerless sites. */
function moduleOrigin(file: CatalogFile, site: ReferenceSite): RefNode {
  return { file: file.path, id: "(top level)", origin: { kind: "module", label: "top-level code", position: site.position } };
}

function testOrigin(file: CatalogFile, site: ReferenceSite): RefNode | null {
  if (!file.test) return null;
  const unit = file.scan.testUnits.filter(({ range }) =>
    byPosition(range.start, site.position) <= 0 && byPosition(site.end, range.end) <= 0)
    .sort((a, b) => byPosition(b.range.start, a.range.start) || byPosition(a.range.end, b.range.end))[0];
  if (!unit) return null;
  const position = unit.range.start;
  const duplicate = file.scan.testUnits.some((other) => other !== unit && other.id === unit.id);
  return {
    file: file.path,
    id: duplicate ? `${unit.id}@${position.line}:${position.col}` : unit.id,
    origin: { kind: "test", label: unit.id, position },
  };
}

function refSite(mapping: Mapping, path: string, site: ReferenceSite, match: RefMatch): RefSite {
  return { file: codeFile(mapping, path), line: site.position.line, col: site.position.col, kind: site.call ? "call" : "access", match };
}


export interface RefSymbol {
  id: string;
  origin?: RefOrigin;
  lines: number[];
  /** `certain` when any of its sites is certain (as `RefSide` counts it); each site keeps its own `match`. */
  match: RefMatch;
  sites: RefSite[];
}
export interface RefFile { file: string; count: number; symbols: RefSymbol[] }
/** `certain` and `name_only` split `total`: a neighbour with any certain site is certain. */
/**
 * `builtin_hidden_sites`: name-only sites on a name built-in types also have left out (without --with-name-only);
 * `builtin_hidden`: the users or dependencies left with no other site, so not counted in `total`.
 */
export interface RefSide { total: number; certain: number; name_only: number; builtin_name?: number; builtin_hidden?: number; builtin_hidden_sites?: number; truncated: number; files: RefFile[]; omitted_files?: { file: string; symbols: number; test?: true }[];
  /** With `--code` or `--tests`: which side is listed, and how many of the other side are not shown. */
  only?: RefFilter; not_shown?: number;
  /** A class taken whole (its name and its methods). */
  whole?: true;
  /** With `--certain`: certain links only, and how many name-only ones are not shown. */
  certain_only?: true; name_only_hidden?: number }

function grouped(mapping: Mapping, links: Iterable<Link>, limit: number): RefFile[] {
  const start = (symbol: RefNode) => symbol.origin?.position ?? mapping.index.symbol(symbol)?.symbol.range.start;
  // Product code before tests, then certain calls, then other certain links, then name-only matches: the limit
  // keeps the calls a change goes through, whichever file they are in.
  const isTest = (path: string) => mapping.catalog.get(repoFile(mapping, path))?.test ?? false;
  const called = (link: Link) => Number(link.sites.some((site) => site.kind === "call" && site.match === "certain"));
  const certain = (link: Link) => Number(link.sites.some((site) => site.match === "certain"));
  const builtin = (link: Link) => Number(link.sites.every((site) => site.builtin));
  const ranked = [...links].sort((a, b) => Number(isTest(a.symbol.file)) - Number(isTest(b.symbol.file)) || called(b) - called(a)
    || certain(b) - certain(a) || builtin(a) - builtin(b) || b.sites.length - a.sites.length || byText(a.symbol.file, b.symbol.file) || byText(a.symbol.id, b.symbol.id)).slice(0, limit);
  const buckets = new Map<string, Link[]>();
  for (const link of ranked) buckets.set(link.symbol.file, [...buckets.get(link.symbol.file) ?? [], link]);
  return [...buckets].map(([path, bucket]) => {
    const symbols = bucket.sort((a, b) => called(b) - called(a) || (start(a.symbol)?.line ?? 0) - (start(b.symbol)?.line ?? 0)
      || (start(a.symbol)?.col ?? 0) - (start(b.symbol)?.col ?? 0) || byText(a.symbol.id, b.symbol.id))
      .map(({ symbol, sites }): RefSymbol => {
        const ordered = [...sites].sort((a, b) => byText(a.file, b.file) || a.line - b.line || a.col - b.col);
        return {
          id: symbol.origin ? `${codeFile(mapping, symbol.file)}#${symbol.origin.kind}:${symbol.id}` : symbolId(mapping, symbol.file, symbol.id),
          ...(symbol.origin ? { origin: symbol.origin } : {}),
          lines: [...new Set(ordered.map(({ line }) => line))],
          // Certain when any of its sites is, as the heading counts its neighbours: one certain call makes it a user.
          match: ordered.some(({ match }) => match === "certain") ? "certain" : "name",
          sites: ordered,
        };
      });
    return { file: codeFile(mapping, path), count: symbols.reduce((n, symbol) => n + symbol.sites.length, 0), symbols };
  });
}

const NO_LINKS = { get: (_key: string): Neighbours | undefined => undefined };

function adjacent(mapping: Mapping, symbol: SymbolRef, direction: RefDirection): { get(nodeKey: string): Neighbours | undefined } {
  const source = mapping.catalog.get(symbol.file)?.source;
  return source === undefined ? NO_LINKS : graphFor(mapping, source)[direction];
}

/** Only the users or dependencies in code files (`code`), or only those in test files (`tests`). */
export type RefFilter = "code" | "tests";

export interface SideOptions {
  /** Keep only the links in code files, or only those in test files; the others are counted in `not_shown`. */
  only?: RefFilter;
  /** A class taken whole: the users of its name and the certain users of its methods, or what its methods use. */
  whole?: boolean;
  /** Certain links only (and their certain sites); the name-only ones are counted in `name_only_hidden`. */
  certainOnly?: boolean;
  /** A walk: leave out the links whose every site is a name-only match on a name built-in types also have, counted in `builtin_hidden`. */
  hideBuiltin?: boolean;
}

/** A link's certain sites only, or `null` when it has none. */
function certainPart(link: Link): Link | null {
  const sites = link.sites.filter((site) => site.match === "certain");
  return sites.length ? (sites.length === link.sites.length ? link : { symbol: link.symbol, sites }) : null;
}

/** Whether a link's symbol is in a test file. */
function inTests(mapping: Mapping, link: { symbol: RefNode }): boolean {
  return mapping.catalog.get(link.symbol.file)?.test ?? false;
}

/**
 * A type taken whole: the type, its methods, and the routines declared beside it that name it as their owner
 * (`@owner`), in its file or another file of its scope.
 */
export function membersOf(mapping: Mapping, symbol: SymbolRef): SymbolRef[] {
  const children = mapping.index.childSymbols.get(`${symbol.file}#${symbol.id}`) ?? [];
  const elsewhere = membersElsewhere(mapping.index, symbol.file, symbol.id).filter((one) => one.symbol.kind === "method");
  return [symbol, ...children.filter((child) => child.kind === "method").map((child) => ({ file: symbol.file, id: child.id })),
    ...elsewhere.map((one) => ({ file: one.file, id: one.symbol.id }))];
}

/** The members of a type taken whole declared outside its lines (`@owner`): in its file or another file of its scope. */
export function membersBeside(mapping: Mapping, symbol: SymbolRef): { file: string; symbol: CodeSymbol }[] {
  const code = mapping.index.symbol(symbol)?.symbol;
  if (!code) return [];
  return membersOf(mapping, symbol).slice(1).flatMap((member) => {
    const found = mapping.index.symbol(member)?.symbol;
    const inside = member.file === symbol.file && found && found.range.start.line >= code.range.start.line && found.range.end.line <= code.range.end.line;
    return found && !inside ? [{ file: member.file, symbol: found }] : [];
  });
}

/** Whether a node is the class or one of its members: a class's own code is no user or dependency of it. */
function ownMember(symbol: SymbolRef, node: RefNode): boolean {
  return !node.origin && node.file === symbol.file && (node.id === symbol.id || node.id.startsWith(`${symbol.id}.`));
}

/**
 * A class's links taken whole, each user or dependency once with its sites once: up, the users of its name and the
 * certain users of its methods (a name-only match on a method name may be any class's method); down, what its
 * methods use. The class's own members are left out on both sides.
 */
function wholeLinks(mapping: Mapping, symbol: SymbolRef, direction: RefDirection): Neighbours | undefined {
  const index = adjacent(mapping, symbol, direction);
  const merged: Neighbours = new Map();
  const members = membersOf(mapping, symbol);
  // A member declared in another file of the scope is the class's own code too.
  const elsewhere = new Set(members.filter((member) => member.file !== symbol.file).map((member) => `${member.file}#${member.id}`));
  for (const member of members) {
    for (const [at, link] of index.get(key(member)) ?? []) {
      if (ownMember(symbol, link.symbol) || (!link.symbol.origin && elsewhere.has(`${link.symbol.file}#${link.symbol.id}`))) continue;
      const sites = direction === "up" && member !== symbol ? link.sites.filter((site) => site.match === "certain") : link.sites;
      if (!sites.length) continue;
      const found = merged.get(at);
      if (!found) { merged.set(at, { symbol: link.symbol, sites: [...sites] }); continue; }
      for (const site of sites) if (!found.sites.some((one) => one.file === site.file && one.line === site.line && one.col === site.col)) found.sites.push(site);
    }
  }
  return merged.size ? merged : undefined;
}

/** Whether a symbol is a type that owns members in its language (`memberKinds`) and has methods: refs and context take it whole. */
export function isWholeClass(mapping: Mapping, symbol: SymbolRef): boolean {
  const code = mapping.index.symbol(symbol)?.symbol;
  return !!code && memberKinds(mapping.index.adapterFor(symbol.file)).has(code.kind) && membersOf(mapping, symbol).length > 1;
}

export function refSide(mapping: Mapping, symbol: SymbolRef, direction: RefDirection, limit = 5, hideBuiltin = false, options: SideOptions = {}): RefSide {
  const every = options.whole ? wholeLinks(mapping, symbol, direction) : adjacent(mapping, symbol, direction).get(key(symbol));
  // Code or tests only: the others are counted, not listed.
  const filtered = every && options.only ? new Map([...every].filter(([, link]) => inTests(mapping, link) === (options.only === "tests"))) : every;
  const notShown = every && options.only ? every.size - (filtered?.size ?? 0) : 0;
  // Certain only: a link with no certain site leaves, and is counted.
  const kept = filtered && options.certainOnly ? new Map([...filtered].flatMap(([at, link]) => { const part = certainPart(link); return part ? [[at, part] as const] : []; })) : filtered;
  const nameOnlyHidden = filtered && options.certainOnly ? filtered.size - (kept?.size ?? 0) : 0;
  const all = kept?.size ? kept : undefined;
  // A name-only site on a name built-in types also have (`headers.get`) may be a built-in's: left out when asked, its
  // sites and the links left with none counted. A link with other sites keeps them.
  const hiddenSites = hideBuiltin && all ? [...all.values()].reduce((n, link) => n + link.sites.filter((site) => site.builtin).length, 0) : 0;
  const hidden = hideBuiltin && all ? [...all.values()].filter((link) => link.sites.every((site) => site.builtin)).length : 0;
  const links = hiddenSites && all ? new Map([...all].flatMap(([at, link]) => {
    const sites = link.sites.filter((site) => !site.builtin);
    return sites.length ? [[at, sites.length === link.sites.length ? link : { symbol: link.symbol, sites }] as const] : [];
  })) : all;
  const total = links?.size ?? 0;
  const certain = [...links?.values() ?? []].filter((link) => link.sites.some((site) => site.match === "certain")).length;
  const builtin = [...links?.values() ?? []].filter((link) => link.sites.every((site) => site.builtin)).length;
  const files = links ? grouped(mapping, links.values(), limit) : [];
  // The files the cut links are in, so a caller in another part of the code is not out of sight.
  const shown = new Set(files.flatMap((file) => file.symbols.map((symbol) => symbol.id)));
  const omitted = new Map<string, number>();
  for (const link of links?.values() ?? []) {
    const id = link.symbol.origin ? `${codeFile(mapping, link.symbol.file)}#${link.symbol.origin.kind}:${link.symbol.id}` : symbolId(mapping, link.symbol.file, link.symbol.id);
    if (!shown.has(id)) omitted.set(codeFile(mapping, link.symbol.file), (omitted.get(codeFile(mapping, link.symbol.file)) ?? 0) + 1);
  }
  return { total, certain, name_only: total - certain, ...(builtin ? { builtin_name: builtin } : {}), ...(hiddenSites ? { builtin_hidden: hidden, builtin_hidden_sites: hiddenSites } : {}), truncated: Math.max(0, total - limit), files,
    ...(options.only ? { only: options.only, not_shown: notShown } : {}), ...(options.whole ? { whole: true as const } : {}),
    ...(options.certainOnly ? { certain_only: true as const, name_only_hidden: nameOnlyHidden } : {}),
    // Product code first: a cut caller there is one a change may go through, a test is not.
    ...(omitted.size ? { omitted_files: [...omitted].map(([file, symbols]) => ({ file, symbols, ...(mapping.catalog.get(repoFile(mapping, file))?.test ? { test: true as const } : {}) }))
      .sort((a, b) => Number(a.test ?? false) - Number(b.test ?? false) || b.symbols - a.symbols || byText(a.file, b.file)) } : {}) };
}

export function refWalk(mapping: Mapping, symbol: SymbolRef, direction: RefDirection, limit: number, options: SideOptions = {}) {
  const index = adjacent(mapping, symbol, direction);
  // A class taken whole starts from its members; with code or tests only, the walk goes through those files only.
  const starts = options.whole ? membersOf(mapping, symbol) : [symbol];
  const seen = new Set(starts.map(key));
  const skipped = new Set<string>();
  const builtinSkipped = new Set<string>();
  let frontier = [...seen];
  let level = 0;
  let left = limit;
  const levels: { level: number; files: RefFile[] }[] = [];
  while (frontier.length) {
    level++;
    const next: Neighbours = new Map();
    for (const current of frontier) {
      for (const [id, found] of index.get(current) ?? []) {
        if (seen.has(id)) continue;
        if (options.only && inTests(mapping, found) !== (options.only === "tests")) continue;
        // Certain only: a name-only match is neither listed nor walked through, and is counted.
        const certainLink = options.certainOnly ? certainPart(found) : found;
        if (!certainLink) { skipped.add(id); continue; }
        // A name built-in types also have (`headers.get`): neither listed nor walked through unless asked, and counted.
        const kept = options.hideBuiltin ? certainLink.sites.filter((site) => !site.builtin) : certainLink.sites;
        if (!kept.length) { builtinSkipped.add(id); continue; }
        const link = kept.length === certainLink.sites.length ? certainLink : { symbol: certainLink.symbol, sites: kept };
        const existing = next.get(id);
        // One site once: a call of a class reaches the class and its constructor, two starts of a class taken whole.
        if (existing) {
          if (left > 0) for (const site of link.sites) if (!existing.sites.some((one) => one.file === site.file && one.line === site.line && one.col === site.col)) existing.sites.push(site);
        } else next.set(id, left > 0 ? { ...link, sites: [...link.sites] } : link);
      }
    }
    frontier = [...next.keys()];
    for (const id of frontier) seen.add(id);
    if (left > 0 && next.size > 0) {
      levels.push({ level, files: grouped(mapping, next.values(), left) });
      left = Math.max(0, left - next.size);
    }
  }
  const total = seen.size - starts.length;
  // The name-only matches left out: those the walk met only by name, never by a certain link.
  const hidden = [...skipped].filter((id) => !seen.has(id)).length;
  const builtinHidden = [...builtinSkipped].filter((id) => !seen.has(id)).length;
  return { direction, levels, total, truncated: limit === Infinity ? 0 : total - (limit - left), ...(options.only ? { only: options.only } : {}), ...(options.whole ? { whole: true as const } : {}),
    ...(options.certainOnly ? { certain_only: true as const, name_only_hidden: hidden } : {}), ...(builtinHidden ? { builtin_hidden: builtinHidden } : {}) };
}

/** A framework entry a walk up certain callers met: how many calls from it to the start, and the node it calls there. */
export interface EntryReached { entry: SymbolRef & { origin?: RefOrigin }; hops: number; via: SymbolRef }

/**
 * The framework entries that reach a symbol (a class taken whole: one of its members) through certain callers in
 * code, at most `depth` calls up, nearest first. An entry calls its handler and each of its guards (one call).
 * `stopped`: the walk met its depth with callers left to follow, so an entry further away is not listed.
 */
export function entriesUp(mapping: Mapping, symbol: SymbolRef, depth: number, whole = false): { entries: EntryReached[]; stopped: boolean } {
  const index = adjacent(mapping, symbol, "up");
  const starts = whole ? membersOf(mapping, symbol) : [symbol];
  const seen = new Set(starts.map(key));
  const found = new Map<string, EntryReached>();
  let frontier: SymbolRef[] = starts;
  let stopped = false;
  for (let level = 1; level <= depth && frontier.length; level++) {
    const next: SymbolRef[] = [];
    for (const current of frontier) {
      for (const [at, link] of index.get(key(current)) ?? []) {
        if (link.symbol.origin?.kind === "entry") {
          if (!found.has(at)) found.set(at, { entry: link.symbol, hops: level, via: current });
          continue;
        }
        if (link.symbol.origin || seen.has(at) || inTests(mapping, link) || !link.sites.some((site) => site.match === "certain")) continue;
        if (whole && ownMember(symbol, link.symbol)) continue;
        seen.add(at);
        next.push(link.symbol);
      }
    }
    frontier = next;
    if (level === depth && next.length) stopped = true;
  }
  return { entries: [...found.values()], stopped };
}

/** What each symbol of a source's code calls or names with certainty (`file#id` to `file#id`), from the graph. */
export function certainCalleeMap(mapping: Mapping, source: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const edge of graphFor(mapping, source).edges) {
    if (edge.upOnly || edge.from.origin || !Array.isArray(edge.to) || edge.site.match !== "certain" || mapping.catalog.get(edge.from.file)?.test) continue;
    const from = `${edge.from.file}#${edge.from.id}`;
    for (const to of edge.to) {
      const target = `${to.file}#${to.id}`;
      if (to.origin || target === from) continue;
      let set = out.get(from);
      if (!set) out.set(from, set = new Set());
      set.add(target);
    }
  }
  return out;
}

/** Every link into (`up`) or out of (`down`) a symbol as the graph holds it, for a listing of its own. */
export function refLinks(mapping: Mapping, symbol: SymbolRef, direction: RefDirection): readonly { symbol: SymbolRef & { origin?: RefOrigin }; sites: readonly RefSite[] }[] {
  return [...adjacent(mapping, symbol, direction).get(key(symbol))?.values() ?? []];
}

/** Written, statically resolved same-source calls for dependency impact review. */
export function* certainCallers(mapping: Mapping, target: SymbolRef): Iterable<{ caller: SymbolRef; sites: RefSite[] }> {
  for (const { symbol, sites } of adjacent(mapping, target, "up").get(key(target))?.values() ?? []) {
    if (symbol.origin || mapping.catalog.get(symbol.file)?.test) continue;
    const calls = sites.filter((site) => site.kind === "call" && (site.match === "certain" || site.unique));
    if (calls.length) yield { caller: symbol, sites: calls };
  }
}

/** Written, statically resolved same-source calls a symbol makes: the code it relies on. */
export function* certainCallees(mapping: Mapping, from: SymbolRef, passed = false): Iterable<{ callee: SymbolRef; sites: RefSite[] }> {
  for (const { symbol, sites } of adjacent(mapping, from, "down").get(key(from))?.values() ?? []) {
    if (symbol.origin || mapping.catalog.get(symbol.file)?.test) continue;
    // passed: a routine handed over by name (guard(require_csrf)) runs for this code too, so it relies on it.
    const calls = sites.filter((site) => (site.kind === "call" || (passed && site.kind === "access" && site.match === "certain")) && (site.match === "certain" || site.unique));
    if (calls.length) yield { callee: symbol, sites: calls };
  }
}

/**
 * For each symbol of a source's code, how many framework entries reach it within `depth` calls, on the impact view's
 * walk turned around: an entry runs its handler and each guard (one call), then each further call is a call site in
 * code, certain or by a name only one method has (`certainCallees`). A class counts the entries that reach it or one of
 * its methods. Keyed `file#id`.
 */
/** A middleware the framework runs around every request, as a count names it: its label and its handler's place. */
export interface EveryRequest { label: string; place: string }

const middlewareMaps = new WeakMap<Mapping, Map<string, Map<string, EveryRequest[]>>>();

/**
 * What the middleware the framework runs around every request reaches (a framework plugin's `wraps: "every"`): for each
 * symbol of the source within `depth` certain calls of the middleware's code (its handler, or each method of a handler
 * class, which the framework calls), those middleware. Generic: the entries the plugin reports, walked as entries are.
 */
export function middlewareWithin(mapping: Mapping, source: string, depth: number, callees?: ReadonlyMap<string, ReadonlySet<string>>): Map<string, EveryRequest[]> {
  let bySource = middlewareMaps.get(mapping);
  if (!bySource) middlewareMaps.set(mapping, bySource = new Map());
  const known = bySource.get(`${source}\0${depth}`);
  if (known) return known;
  const out = new Map<string, EveryRequest[]>();
  bySource.set(`${source}\0${depth}`, out);
  let entries: ReturnType<typeof entryPoints>["entries"] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  for (const entry of entries) {
    if (entry.source !== source || entry.kind !== "middleware" || entry.http?.wraps !== "every" || !entry.handler) continue;
    const handler = mapping.index.symbol(entry.handler);
    if (!handler) continue;
    const every: EveryRequest = { label: entry.label, place: `${repoFile(mapping, entry.handler.file)}:${handler.symbol.range.start.line}` };
    // A handler that is a type runs through its methods: those inside it and those declared beside it (`@owner`).
    const methods = [...(mapping.index.childSymbols.get(`${entry.handler.file}#${entry.handler.id}`) ?? []).filter((one) => one.kind === "method" || one.kind === "function").map((one) => `${entry.handler!.file}#${one.id}`),
      ...membersElsewhere(mapping.index, entry.handler.file, entry.handler.id).map((one) => `${one.file}#${one.symbol.id}`)];
    const starts = memberKinds(mapping.index.adapterFor(entry.handler.file)).has(handler.symbol.kind) ? methods : [`${entry.handler.file}#${entry.handler.id}`];
    const seen = new Set<string>();
    let frontier = starts;
    for (let level = 1; level <= depth && frontier.length; level++) {
      const next: string[] = [];
      for (const at of frontier) {
        if (seen.has(at)) continue;
        seen.add(at);
        if (level < depth) next.push(...(callees ? [...callees.get(at) ?? []] : [...certainCallees(mapping, { file: at.slice(0, at.indexOf("#")), id: at.slice(at.indexOf("#") + 1) })].map(({ callee }) => `${callee.file}#${callee.id}`)));
      }
      frontier = next;
    }
    for (const at of seen) out.set(at, [...out.get(at) ?? [], every]);
  }
  return out;
}

export function entriesWithin(mapping: Mapping, source: string, depth: number): Map<string, number> {
  const out = new Map<string, number>();
  const callees = new Map<string, string[]>();
  const calleesOf = (at: string): string[] => {
    let found = callees.get(at);
    if (!found) {
      const ref = { file: at.slice(0, at.indexOf("#")), id: at.slice(at.indexOf("#") + 1) };
      callees.set(at, found = [...certainCallees(mapping, ref)].map(({ callee }) => `${callee.file}#${callee.id}`));
    }
    return found;
  };
  const counted = new Set<string>();
  for (const entry of entryPoints(mapping).entries) {
    if (entry.source !== source) continue;
    // One entry once, as the impact view draws it.
    const id = `${entry.file}\0${entry.range.start.line}:${entry.range.start.col}\0${entry.label}`;
    if (counted.has(id)) continue;
    counted.add(id);
    const seen = new Set<string>();
    let frontier = [entry.handler, ...entry.guards].flatMap((ref) => (ref && mapping.catalog.get(ref.file)?.source === source ? [`${ref.file}#${ref.id}`] : []));
    for (let level = 1; level <= depth && frontier.length; level++) {
      const next: string[] = [];
      for (const at of frontier) {
        if (seen.has(at)) continue;
        seen.add(at);
        if (level < depth) next.push(...calleesOf(at));
      }
      frontier = next;
    }
    const reached = new Set(seen);
    // A method reached reaches its class taken whole.
    for (const at of seen) {
      const file = at.slice(0, at.indexOf("#"));
      const parent = mapping.index.symbol({ file, id: at.slice(at.indexOf("#") + 1) })?.symbol.parent;
      if (parent) reached.add(`${file}#${parent}`);
    }
    for (const at of reached) out.set(at, (out.get(at) ?? 0) + 1);
  }
  return out;
}
