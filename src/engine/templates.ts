/**
 * Templates and literal paths, as hard links. A template engine plugin reads each template (what it pulls in by name,
 * the requests its HTML makes) and finds the host code's renders with its queries; a framework plugin finds the
 * redirects. Core resolves a template name under the roots the code writes, and matches a literal path to the entries
 * the framework found, by the route matching survey uses for tests (`pathParts`): a link is certain only when one entry
 * matches. Literal path sets in code and text files that name an entry's path are generic text facts. Core knows no
 * template syntax, render API or markup. Stored as derived facts, keyed by the template and text files they read.
 */
import { bareParameter, calleeOf, withinModule } from "../language/names.js";
import { posix } from "node:path";
import type { TemplateScan } from "@pal-lang/sdk/tpl-engine";
import { excludedBy } from "../config/files.js";
import type { Source } from "../config/config.js";
import { hostPath, renderCaptures, type Captured } from "../language/template-captures.js";
import { argumentValue, stringValue } from "../language/literals.js";
import type { ReferenceSite } from "../language/contract.js";
import type { LoadedTemplateEngine } from "../plugins/tpl-engine.js";
import { pluginPins } from "../config/config.js";
import { ignoredDirectories, installedIgnoredDirectories } from "../plugins/lang.js";
import type { CatalogFile } from "./catalog.js";
import { derived, type TrackedReads } from "./derived.js";
import { entriesNamed, entryPoints, type EntryPoint, httpOf, pathParts } from "./entry-points.js";
import { FRAMEWORK_CAPTURES } from "../language/contract.js";
import type { Mapping } from "./mapping.js";
import { fileMatches } from "./query-facts.js";
import { certainCalleeMap } from "./ref-graph.js";
import { importedModuleFile } from "./refs.js";
import { textOf } from "./texts.js";
import { conditionsAround, linkConditions } from "./conditions.js";
import { parameterUses } from "./parameters.js";
import { ASSET_EXTENSIONS } from "./survey.js";
import { BRIDGES_FILE, bridgesOf } from "./bridges.js";
import { bridgeLinks } from "./bridge-links.js";
import { count, timed } from "./timing.js";

/** An entry as the facts name it: `file:line:col label`, unique in a mapping. */
export const entryKey = (entry: EntryPoint): string => `${entry.file}:${entry.range.start.line}:${entry.range.start.col} ${entry.label}`;

/** A request to the app as written: matched to the entries its path and method fit; `built` when the path is no literal. */
export interface PathLink {
  /** `form`, `link`, `fetch` in a template; `redirect` or `handed` (a path handed to a template it renders) in code. */
  kind: string;
  method: string | null;
  /** As written. */
  path: string;
  line: number;
  /** The path is built at run time: counted and placed, not followed. */
  built?: true;
  /** The keys of the entries it matches: one is a certain link; several are candidates, none certain. */
  entries: string[];
  /**
   * Several routes of one file matched, and their framework plugin says the first declared serves the path
   * (`matchOrder: "declared"`): `entries` holds that one, and these the keys of the routes it was declared before.
   */
  over?: string[];
  /** The template's conditions around it, as written, outermost first. */
  conditions?: { text: string; line: number }[];
  /** The path was written through a name bound once to it: the name and where it is bound. */
  bound?: { name: string; file: string; line: number };
  /**
   * The request names its entry by the entry's name, written as a literal: `path` is as written, and `entries`
   * are those of the source whose framework gives them that name (one: a certain link; none: it names no entry).
   */
  name?: string;
  /**
   * The path was written through a parameter whose default is a literal path: the parameter and where the default is
   * written. With no `passed`, no call from code passes the parameter and none matches the routine by name only, so
   * the default is what is handed (a certain link). `passed`: the calls that pass their own value, or match by name
   * only; the default is one of the values, not followed (`built`).
   */
  defaulted?: { name: string; file: string; line: number; passed?: string[] };
  /**
   * Built at run time from one value the address starts with: that value as written (`base`) and the literal segments
   * after it (`null` for a segment that is wholly a value; none when the address is the value alone, or the value and a
   * query). What the reader of the site says: the lang plugin's literals in code, the template engine plugin in a page.
   * A declared bridge is matched against it; nothing else reads it.
   */
  based?: Based;
  /** A literal path that reaches no entry of its own source: its segments, as `link` matched them (for a bridge). */
  parts?: (string | null)[];
}

/** The value an address built at run time starts with, as written, and the literal segments after it. */
export interface Based { base: string; parts: (string | null)[] }

export interface TemplatePullFact { kind: string; name: string | null; text: string; line: number; template: string | null; candidates?: string[] }

/**
 * A script or stylesheet a template loads by a literal path: as written, with its line and conditions; `file`: the one
 * file of the repository whose path ends with that path (matched as text), and `read`: whether a plugin reads it.
 */
export interface TemplateLoadFact { kind: string; path: string; line: number; conditions?: { text: string; line: number }[]; through?: string; file?: string; read?: boolean }

export interface TemplateFact {
  path: string;
  source: string;
  engine: string;
  lines: number;
  pulls: TemplatePullFact[];
  requests: PathLink[];
  loads?: TemplateLoadFact[];
}

export interface RenderFact {
  file: string;
  line: number;
  /** The routine the render is written in; `null` at a file's top level. */
  in: string | null;
  source: string;
  engine: string;
  /** The literal name; `null` when it is built at run time. */
  name: string | null;
  text: string;
  /** The template file the name resolves to under the roots; `null` when none, or several (`candidates`). */
  template: string | null;
  candidates?: string[];
  /** Paths handed to the template in the call (`"form_action": "/login"`), each matched. */
  handed: PathLink[];
}

export interface RedirectFact extends PathLink { file: string; in: string | null; source: string }

/** A module-level collection of string literals holding entry paths or prefixes of them. */
export interface PathSetFact { file: string; line: number; name: string; source: string; values: { value: string; entries: string[] }[] }

export interface TemplateFacts {
  templates: TemplateFact[];
  renders: RenderFact[];
  redirects: RedirectFact[];
  /**
   * The code's requests of a source that serves no route and is the `from` of a declared bridge: found as a source with
   * routes has its own found (in `redirects`), kept apart for the bridges, which alone read them.
   */
  outbound?: RedirectFact[];
  roots: { source: string; dir: string; file: string; line: number }[];
  pathSets: PathSetFact[];
}

/** A text file no plugin reads that holds an entry's path literally: the entry keys, with each line. */
export interface DocMention { file: string; line: number; entry: string }

/** The shape of the stored facts: a change to what is computed changes it, so no stored fact of an older shape is read. */
const FACTS = "pal-templates/9";

/** HTTP's own methods (RFC 9110): a call by one of these names through an HTTP library sends that request. */
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

/**
 * The module a call's receiver comes from, as written: the call's head imported from it (`requests.post`), or a
 * parameter or local of the routine whose written type or construction names a class imported from it
 * (`client: httpx.AsyncClient`, `client = httpx.Client()`). `null` when nothing written says.
 */
function outboundModule(mapping: Mapping, file: CatalogFile, site: ReferenceSite): string | null {
  const parts = site.text.split(".");
  if (parts.length < 2) return null;
  const adapter = mapping.index.adapterFor(file.path);
  const fromName = (written: string): string | null => {
    const names = adapter?.typeNames ? adapter.typeNames(written) ?? [] : [written];
    for (const one of names) {
      const head = calleeOf(adapter, one).split(".")[0]!;
      const imported = file.scan.imports.find((item) => item.local === head);
      if (imported && !importedModuleFile(mapping.index, file, imported)) return imported.module;
    }
    return null;
  };
  const head = parts[0]!;
  const imported = file.scan.imports.find((item) => item.local === head);
  if (imported) return importedModuleFile(mapping.index, file, imported) ? null : imported.module;
  const routine = site.in ? file.scan.symbols.find((one) => one.id === site.in) : undefined;
  const param = routine?.params.find((one) => bareParameter(adapter, one.name) === head);
  if (param?.type) return fromName(param.type);
  const bound = (file.scan.localTypes ?? []).filter((one) => one.in === (site.in ?? null) && one.name === head && one.kind !== "value" && one.kind !== "literal");
  for (const one of bound) {
    const module = fromName(one.type);
    if (module) return module;
  }
  return null;
}

const facts = new WeakMap<Mapping, TemplateFacts>();
const mentionFacts = new WeakMap<Mapping, DocMention[]>();

const inside = (outer: { start: { line: number; col: number }; end: { line: number; col: number } }, inner: { start: { line: number; col: number }; end: { line: number; col: number } }): boolean =>
  (outer.start.line < inner.start.line || (outer.start.line === inner.start.line && outer.start.col <= inner.start.col)) &&
  (outer.end.line > inner.end.line || (outer.end.line === inner.end.line && outer.end.col >= inner.end.col));

/** The innermost routine of a file around a range. */
function routineAround(file: CatalogFile, range: Captured["range"]): string | null {
  return file.scan.symbols.filter((symbol) => (symbol.kind === "function" || symbol.kind === "method") && inside(symbol.range, range))
    .sort((a, b) => (b.range.start.line - a.range.start.line) || (b.range.start.col - a.range.start.col))[0]?.id ?? null;
}

/** The routes a request can reach: those of the source with a path an HTTP framework (`http`) wrote as a literal from `/`. */
function routesOf(mapping: Mapping, alias: string): { entry: EntryPoint; key: string; parts: (string | null)[] }[] {
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  // A route mounted under a prefix written as a name (`{settings.API_PREFIX}/x`) has a path no literal can name.
  return entries.filter((entry) => entry.source === alias && entry.kind === "route" && entry.http?.path?.startsWith("/") && entry.http.pathPrefix === undefined)
    .map((entry) => ({ entry, key: entryKey(entry), parts: pathParts(entry) }));
}

/**
 * The entries of a source an HTTP framework gives a name (`EntryCandidate.name`): what a request or a redirect written
 * by a route's name reaches. One is a certain link; several are candidates, none certain.
 */
export function namedEntries(mapping: Mapping, alias: string, name: string): string[] {
  return entriesNamed(mapping, alias, name).filter((entry) => entry.http !== undefined).map(entryKey);
}

/**
 * The entries a request's path and method fit: a written segment matches the same text or a route's parameter; a
 * value written as a whole segment matches a route's parameter only; an empty segment (a trailing `/`) only an empty
 * one. A method written as a value fits any.
 */
export function matchRoutes(routes: readonly { entry: EntryPoint; key: string; parts: (string | null)[] }[], method: string | null, parts: readonly (string | null)[]): string[] {
  return routes.filter(({ entry, parts: route }) => {
    if (route.length !== parts.length) return false;
    if (method !== null && entry.http?.method !== undefined && entry.http.method.toUpperCase() !== method.toUpperCase()) return false;
    return route.every((segment, index) => {
      const asked = parts[index]!;
      if (segment === null) return asked !== "";
      return asked !== null && asked === segment;
    });
  }).map(({ key }) => key);
}

/**
 * Of several routes a path matches: the one the framework serves it with, when its plugin says the first declared wins
 * (`matchOrder: "declared"`) and all are declared in one file; `null` otherwise (several stay candidates).
 */
function declaredFirst(mapping: Mapping, routes: readonly { entry: EntryPoint; key: string }[], keys: readonly string[]): { entries: string[]; over: string[] } | null {
  if (keys.length < 2) return null;
  const matched = keys.map((key) => routes.find((one) => one.key === key)!.entry);
  const first = matched[0]!;
  if (matched.some((entry) => entry.file !== first.file || entry.framework !== first.framework || entry.source !== first.source)) return null;
  // Routes of different methods are not told apart by their order: which one a request reaches is its method's.
  if (new Set(matched.map((entry) => entry.http?.method?.toUpperCase() ?? "")).size > 1) return null;
  const order = mapping.workspace.frameworks?.get(first.source)?.find(({ id }) => id === first.framework)?.http?.matchOrder;
  if (order !== "declared") return null;
  const sorted = keys.map((key, index) => ({ key, entry: matched[index]! })).sort((a, b) => a.entry.range.start.line - b.entry.range.start.line || a.entry.range.start.col - b.entry.range.start.col);
  return { entries: [sorted[0]!.key], over: sorted.slice(1).map((one) => one.key) };
}

/**
 * The entries a request by a literal path reaches, as a template's or a redirect's link is matched (`matchRoutes`, then
 * the framework's route order): `entries` holds the certain one, or the candidates; `over`, the routes the first
 * declared was chosen over. `path` is written from `/`, with no query.
 */
export function matchPath(mapping: Mapping, alias: string, method: string | null, path: string): { entries: string[]; over?: string[] } {
  return matchParts(mapping, alias, method, path.split("/").slice(1));
}

const routeLists = new WeakMap<Mapping, Map<string, ReturnType<typeof routesOf>>>();

/**
 * The entries an address given as segments reaches, as `matchPath` matches a written path: a segment is text, or `null`
 * for a value written as a whole segment (a route's parameter only). `entries` holds the one reached, or the
 * candidates; `over`, the routes the first declared was chosen over.
 */
export function matchParts(mapping: Mapping, alias: string, method: string | null, parts: readonly (string | null)[]): { entries: string[]; over?: string[] } {
  let bySource = routeLists.get(mapping);
  if (!bySource) routeLists.set(mapping, bySource = new Map());
  let routes = bySource.get(alias);
  if (!routes) bySource.set(alias, routes = routesOf(mapping, alias));
  const entries = matchRoutes(routes, method, parts);
  return declaredFirst(mapping, routes, entries) ?? { entries };
}

/** The engines' template files of a source: their extensions under its path, none a language plugin reads, none excluded. */
function templateFiles(mapping: Mapping, source: Source, engines: readonly LoadedTemplateEngine[]): { path: string; engine: LoadedTemplateEngine }[] {
  const extensions = [...new Set(engines.flatMap((engine) => engine.extensions))];
  const config = mapping.workspace.config;
  const tooling = config ? ignoredDirectories(source.languages, pluginPins(config).lang, mapping.workspace.root) : new Set<string>();
  const paths = mapping.workspace.tree.walk(source.path, extensions, (dir) => posix.basename(dir) === ".pal" || posix.basename(dir).startsWith(".") || tooling.has(posix.basename(dir)));
  return paths.filter((path) => !mapping.catalog.has(path) && !source.exclude.some((glob) => excludedBy(path, glob)))
    .map((path) => ({ path, engine: engines.find((engine) => engine.extensions.some((extension) => path.endsWith(extension)))! }));
}

/** The template files of every source, as `templateFacts` reads them: the list keys the stored fact. */
function allTemplateFiles(mapping: Mapping): { source: Source; path: string; engine: LoadedTemplateEngine }[] {
  return (mapping.workspace.config?.sources ?? []).flatMap((source) => {
    const engines = mapping.workspace.templates?.get(source.alias) ?? [];
    return engines.length ? templateFiles(mapping, source, engines).map((one) => ({ source, ...one })) : [];
  });
}

/** Every template fact of the mapping, computed once and stored while the templates and the code are unchanged. */
export function templateFacts(mapping: Mapping): TemplateFacts {
  const known = facts.get(mapping);
  if (known) return known;
  const files = timed("walk", () => allTemplateFiles(mapping));
  // The sources whose code requests are read for a declared bridge though they serve no route: none without the file.
  const calling = bridgeCallers(mapping);
  const made = derived(mapping, "templates", (reads) => timed("graph", () => {
    count("template fact sets built");
    return compute(mapping, files, reads, calling);
  }), undefined, JSON.stringify([FACTS, ...files.map((one) => [one.source.alias, one.path, one.engine.identity]), ...(calling.size ? [{ calling: [...calling].sort() }] : [])]));
  facts.set(mapping, made);
  return made;
}

/** The sources that are the `from` of a bridge the project declares (`pal-bridges.toml`); none without the file. */
function bridgeCallers(mapping: Mapping): Set<string> {
  const bridges = bridgesOf(mapping);
  return new Set(bridges.found ? bridges.bridges.map((bridge) => bridge.from).filter((alias) => (mapping.workspace.config?.sources ?? []).some((source) => source.alias === alias)) : []);
}

/** A request's `based`, checked: a value's text and its segments (text or `null`), on a request with no literal parts. */
function basedOf(request: { parts: unknown; based?: unknown }): Based | undefined {
  const based = request.based as { base?: unknown; parts?: unknown } | undefined;
  if (request.parts !== null || typeof based !== "object" || based === null || typeof based.base !== "string" || !based.base.trim()) return undefined;
  if (!Array.isArray(based.parts) || !based.parts.every((part: unknown) => part === null || typeof part === "string")) return undefined;
  return { base: based.base, parts: based.parts as (string | null)[] };
}

/** A plugin's scan, checked: a broken one reads as no pulls and no requests rather than wrong ones. */
function safeScan(engine: LoadedTemplateEngine, path: string, text: string): TemplateScan {
  try {
    const scan = engine.spec.scan!(path, text);
    const pulls = Array.isArray(scan?.pulls) ? scan.pulls.filter((one) => typeof one?.kind === "string" && Number.isInteger(one.line) && (one.name === null || typeof one.name === "string")) : [];
    const requests = Array.isArray(scan?.requests) ? scan.requests.filter((one) => ["form", "link", "fetch"].includes(one?.kind) && Number.isInteger(one.line) && typeof one.path === "string"
      && (one.parts === null || (Array.isArray(one.parts) && one.parts.every((part: unknown) => part === null || typeof part === "string")))) : [];
    const loads = Array.isArray(scan?.loads) ? scan.loads.filter((one) => (one?.kind === "script" || one?.kind === "style") && typeof one.path === "string" && Number.isInteger(one.line)) : [];
    return { pulls, requests, loads };
  } catch {
    return { pulls: [], requests: [] };
  }
}

function compute(mapping: Mapping, files: readonly { source: Source; path: string; engine: LoadedTemplateEngine }[], reads: TrackedReads, calling: ReadonlySet<string>): TemplateFacts {
  const out: TemplateFacts = { templates: [], renders: [], redirects: [], roots: [], pathSets: [] };
  const { workspace, index } = mapping;
  let allFiles: string[] | undefined;
  const templatePaths = new Set(files.map((one) => one.path));
  const routesBy = new Map<string, ReturnType<typeof routesOf>>();
  const routes = (alias: string) => {
    let found = routesBy.get(alias);
    if (!found) routesBy.set(alias, found = routesOf(mapping, alias));
    return found;
  };
  // A path with no written segment (`/{{ name }}`) is a value: built at run time, as one that starts with a value. One
  // written by an entry's name (and no literal path: never both from one site) reaches the entries of that name.
  // A path built from one value then a literal path keeps both (`based`), for a declared bridge; a literal path that
  // reaches no entry keeps its segments.
  const link = (alias: string, kind: string, method: string | null, path: string, parts: readonly (string | null)[] | null, line: number, name?: string, based?: Based): PathLink => {
    const literal = parts !== null && !(parts.length > 0 && parts.every((part) => part === null));
    if (!literal && name !== undefined) return { kind, method, path, line, name, entries: namedEntries(mapping, alias, name) };
    if (!literal) return { kind, method, path, line, built: true, entries: [], ...(based && parts === null ? { based } : {}) };
    const entries = matchRoutes(routes(alias), method, parts);
    // Several routes of one file, served in the order declared (the framework plugin's matchOrder): the first one.
    const chosen = declaredFirst(mapping, routes(alias), entries);
    return chosen ? { kind, method, path, line, ...chosen } : { kind, method, path, line, entries, ...(entries.length ? {} : { parts: [...parts] }) };
  };
  // A path read in host code: a literal, or a name bound once to one (the lang plugin's texts); anything else is built
  // at run time, kept with its text as written.
  const hostLink = (alias: string, file: CatalogFile, routine: string | null, kind: string, method: string | null, text: string, line: number, at?: { line: number; col: number }): PathLink | null => {
    const made = hostLinkOf(alias, file, routine, kind, method, text, line);
    return made && at ? withConditions(file, routine, at, made) : made;
  };
  // The conditions the code writes around a link, as written (the lang plugin's conditions), outermost first.
  const withConditions = (file: CatalogFile, routine: string | null, at: { line: number; col: number }, made: PathLink): PathLink => {
    const around = linkConditions(conditionsAround(mapping, file.path, routine, at));
    return around.length ? { ...made, conditions: around } : made;
  };
  const hostLinkOf = (alias: string, file: CatalogFile, routine: string | null, kind: string, method: string | null, text: string, line: number): PathLink | null => {
    const adapter = index.adapterFor(file.path);
    let read = hostPath(adapter, text);
    let bound: PathLink["bound"];
    if (read && "built" in read) {
      const found = textOf(mapping, file, routine, text);
      const viaName = found ? hostPath(index.adapterFor(found.file), found.text) : null;
      if (found && viaName === null) return null;
      if (found && viaName) { read = viaName; bound = { name: text.trim(), file: found.file, line: found.line }; }
    }
    if (!read) return null;
    if (!("built" in read)) return { ...link(alias, kind, method, read.path, read.parts, line), ...(bound ? { bound } : {}) };
    const byDefault = !bound ? defaultLink(alias, file, routine, kind, method, text, line) : null;
    if (byDefault) return byDefault;
    return { kind, method, path: read.built, line, built: true, entries: [], ...(bound ? { bound } : {}), ...(read.based ? { based: read.based } : {}) };
  };
  // A parameter of the routine with a literal path as its default: certain when no call from code passes it and none
  // matches the routine by name only (refs' per-parameter facts); else one of its values, not followed.
  const defaultLink = (alias: string, file: CatalogFile, routine: string | null, kind: string, method: string | null, text: string, line: number): PathLink | null => {
    const name = text.trim();
    const symbol = routine !== null ? file.scan.symbols.find((one) => one.id === routine) : undefined;
    const param = symbol?.params.find((one) => one.name === name && one.default !== null && one.variadic === null);
    if (!symbol || !param) return null;
    const value = hostPath(index.adapterFor(file.path), param.default!);
    if (!value || "built" in value) return null;
    const lines = (workspace.tree.read(file.path)?.toString("utf8") ?? "").split("\n");
    const at = lines.slice(symbol.range.start.line - 1, symbol.range.end.line).findIndex((one) => one.includes(param.default!.trim()));
    const where = { name, file: file.path, line: at < 0 ? symbol.range.start.line : symbol.range.start.line + at };
    const used = parameterUses(mapping, { file: file.path, id: symbol.id });
    const row = used?.rows.find((one) => one.name === param.name);
    const passed = [...row?.passed ?? [], ...row?.maybe ?? [], ...used?.byName ?? []];
    if (passed.length) return { kind, method, path: value.path, line, built: true, entries: [], defaulted: { ...where, passed } };
    return { ...link(alias, kind, method, value.path, value.parts, line), defaulted: where };
  };

  for (const source of workspace.config?.sources ?? []) {
    const engines = workspace.templates?.get(source.alias) ?? [];
    const frameworks = workspace.frameworks?.get(source.alias) ?? [];
    const code = [...mapping.catalog.values()].filter((file) => file.source === source.alias && !file.test);
    // Roots and renders: each engine's queries on the code of its host languages.
    const renders: { file: CatalogFile; engine: LoadedTemplateEngine; capture: ReturnType<typeof renderCaptures>["renders"][number] }[] = [];
    const roots: string[] = [];
    for (const engine of engines) {
      for (const file of code) {
        const adapter = index.adapterFor(file.path);
        const query = engine.queries[adapter?.languageId ?? ""];
        if (!query) continue;
        const found = fileMatches(mapping, file.path, query);
        if (!found || "error" in found) continue;
        const { renders: made, roots: written } = renderCaptures(found.matches.map((match) => ({ captures: match.captures.map(({ name, node }) => ({ name, node: { name, ...node } })) })), adapter);
        for (const capture of made) renders.push({ file, engine, capture });
        for (const root of written) {
          // Written as the process sees it: from the project's root, the source's folder or the file's own folder.
          const dir = [root.dir, posix.join(source.path, root.dir), posix.join(posix.dirname(file.path), root.dir)].map((one) => posix.normalize(one).replace(/\/$/, ""))
            .find((one) => !one.startsWith("..") && workspace.tree.kind(one) === "dir");
          if (dir && !roots.includes(dir)) roots.push(dir);
          if (dir) out.roots.push({ source: source.alias, dir, file: file.path, line: root.node.range.start.line });
        }
      }
    }
    const own = files.filter((one) => one.source.alias === source.alias);
    // With no root written, the engines' own folder names (`defaultRoots`, a conventional `templates` folder) wherever
    // the source has one.
    if (!roots.length) {
      const names = new Set(engines.flatMap((engine) => engine.spec.defaultRoots ?? []));
      for (const { path } of own) {
        const parts = path.split("/");
        for (let at = parts.length - 1; at > 0; at--) if (names.has(parts[at - 1]!)) {
          const dir = parts.slice(0, at).join("/");
          if (!roots.includes(dir)) roots.push(dir);
        }
      }
    }
    const resolve = (name: string): { template: string | null; candidates?: string[] } => {
      const hits = [...new Set(roots.map((root) => posix.normalize(posix.join(root, name))).filter((path) => templatePaths.has(path)))];
      return hits.length === 1 ? { template: hits[0]! } : { template: null, ...(hits.length > 1 ? { candidates: hits } : {}) };
    };
    for (const { file, engine, capture } of renders) {
      const routine = routineAround(file, capture.node.range);
      const handed = capture.paths.flatMap(({ text, node }) => {
        // Only a literal path is a link (written there, through a name bound once to it, or through a parameter whose
        // default is one): a string built at run time that is handed in may be no path at all. A default that calls
        // pass their own value for is kept, as one of the values, not followed.
        const made = hostLink(source.alias, file, routine, "handed", null, text, node.range.start.line, capture.node.range.start);
        if (!made || (made.built && !made.defaulted)) return [];
        return [made];
      });
      out.renders.push({
        file: file.path, line: capture.node.range.start.line, in: routineAround(file, capture.node.range), source: source.alias, engine: engine.id,
        name: capture.name, text: capture.text, ...(capture.name !== null ? resolve(capture.name) : { template: null }), handed,
      });
    }
    // The file a loaded path names, when exactly one file of the source ends with it (`/static/js/site.js` is
    // `app/static/js/site.js`): matched as text; no server mount is read. Hidden folders and the folders the tools of
    // every installed language fill (their lang plugins' `ignoredDirectories`: a script's `node_modules` sits beside a
    // Python app's templates) are not searched.
    const loadedFile = (written: string): string | undefined => {
      const bare = written.replace(/[?#].*$/, "").replace(/^\/+/, "");
      if (!bare || bare.startsWith("/") || /^[a-z]+:/i.test(written)) return undefined;
      if (allFiles === undefined) {
        const config = workspace.config;
        const languages = (config?.sources ?? []).flatMap((one) => one.languages);
        const tooling = installedIgnoredDirectories(languages, config ? pluginPins(config).lang : {}, workspace.root);
        allFiles = workspace.tree.walkAll(source.path, (dir) => posix.basename(dir).startsWith(".") || tooling.has(posix.basename(dir))).files;
      }
      const hits = allFiles.filter((one) => one === bare || one.endsWith(`/${bare}`));
      return hits.length === 1 ? hits[0] : undefined;
    };
    allFiles = undefined;
    // The templates: each read by its engine.
    for (const { path, engine } of own) {
      const text = reads.read(path, () => workspace.tree.read(path))?.toString("utf8") ?? "";
      const scan = safeScan(engine, path, text);
      out.templates.push({
        path, source: source.alias, engine: engine.id, lines: text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0,
        pulls: scan.pulls.map((pull) => ({ kind: pull.kind, name: pull.name, text: pull.text, line: pull.line, ...(pull.name !== null ? resolve(pull.name) : { template: null }) })),
        requests: scan.requests.map((request) => ({ ...link(source.alias, request.kind, request.method, request.path, request.parts, request.line, typeof request.name === "string" && request.name ? request.name : undefined, basedOf(request)),
          ...(request.conditions?.length ? { conditions: request.conditions.map(({ text: written, line }) => ({ text: written, line })) } : {}) })),
        ...(scan.loads?.length ? { loads: scan.loads.map((load) => {
          const file = loadedFile(load.path);
          return { kind: load.kind, path: load.path, line: load.line, ...(load.conditions?.length ? { conditions: load.conditions.map(({ text: written, line }) => ({ text: written, line })) } : {}),
            ...(typeof load.through === "string" ? { through: load.through } : {}),
            ...(file ? { file, read: mapping.catalog.has(file) } : {}) };
        }) } : {}),
      });
    }
    // Redirects: each framework's query on the code of its languages.
    for (const framework of frameworks) {
      const queries = framework.redirects;
      for (const file of code) {
        const adapter = index.adapterFor(file.path);
        const query = queries[adapter?.languageId ?? ""];
        if (!query) continue;
        const found = fileMatches(mapping, file.path, query);
        if (!found || "error" in found) continue;
        // Matches on one `@redirect` node are one redirect; a pattern may set the method the client follows it with
        // (`(#set! redirect.method "GET")` on a status that makes it so).
        type Node = (typeof found.matches)[number]["captures"][number]["node"];
        const byNode = new Map<number, { node: Node; target: Node | null; method: string | null; name: Node | null }>();
        for (const match of found.matches) {
          const node = match.captures.find((one) => one.name === FRAMEWORK_CAPTURES.redirect)?.node;
          if (!node) continue;
          const target = match.captures.find((one) => one.name === FRAMEWORK_CAPTURES.redirectPath)?.node ?? null;
          const name = match.captures.find((one) => one.name === FRAMEWORK_CAPTURES.redirectName)?.node ?? null;
          const method = match.properties?.[FRAMEWORK_CAPTURES.redirectMethod] ?? null;
          const known = byNode.get(node.start) ?? { node, target: null, method: null, name: null };
          known.target ??= target;
          known.method ??= method;
          known.name ??= name;
          byNode.set(node.start, known);
        }
        for (const { node, target, method, name } of byNode.values()) {
          if (!target && !name) continue;
          const routine = routineAround(file, node.range);
          // A redirect to an entry by its name, a literal as the file's language plugin reads it.
          const named = name ? stringValue(adapter, name.text) : null;
          const made = named !== null && name ? withConditions(file, routine, node.range.start,
            { kind: "redirect", method, path: (target ?? name).text, line: (target ?? name).range.start.line, name: named, entries: namedEntries(mapping, source.alias, named) })
            : target ? hostLink(source.alias, file, routine, "redirect", method, target.text, target.range.start.line, node.range.start) : null;
          if (!made) continue;
          out.redirects.push({ ...made, file: file.path, in: routine, source: source.alias });
        }
      }
    }
    // Requests the code sends to the app's own paths: a call that leaves the project through a module the lang plugin
    // lists under its `http` effects, by an HTTP method's name, with a path (a literal, or a name bound once to one).
    // Also for a source with no route that is the `from` of a declared bridge: kept apart (`outbound`), for the bridges.
    const routed = routes(source.alias).length > 0;
    if (routed || calling.has(source.alias)) {
      for (const file of code) {
        const adapter = index.adapterFor(file.path);
        const http = adapter?.effects?.["http"];
        if (!http?.length || !adapter?.stringLiteral) continue;
        for (const site of file.scan.referenceSites) {
          if (!site.call || !site.args.length) continue;
          const member = site.text.slice(site.text.lastIndexOf(".") + 1);
          if (!HTTP_METHODS.has(member.toUpperCase()) || member !== member.toLowerCase() && member !== member.toUpperCase()) continue;
          const module = outboundModule(mapping, file, site);
          if (module === null || !http.some((pattern) => withinModule(adapter, module, pattern))) continue;
          const made = hostLink(source.alias, file, site.in, "http", member.toUpperCase(), argumentValue(adapter, site.args[0]!), site.position.line, site.position);
          if (!made) continue;
          if (routed) out.redirects.push({ ...made, file: file.path, in: site.in, source: source.alias });
          else (out.outbound ??= []).push({ ...made, file: file.path, in: site.in, source: source.alias });
        }
      }
    }
    // Literal path sets: a module-level binding that holds two or more string literals that are paths, one at least an
    // entry's path or a prefix of one (a literal ending in `/`).
    const sourceRoutes = routes(source.alias);
    if (sourceRoutes.length) {
      for (const file of code) {
        const adapter = index.adapterFor(file.path);
        if (!adapter?.stringLiteral) continue;
        const bindings = file.scan.symbols.filter((symbol) => symbol.parent === null && symbol.kind === "variable");
        if (!bindings.length) continue;
        const lines = (workspace.tree.read(file.path)?.toString("utf8") ?? "").split("\n");
        for (const symbol of bindings) {
          const text = lines.slice(symbol.range.start.line - 1, symbol.range.end.line).join("\n");
          if (!text.includes("/")) continue;
          // A literal is found by the plugin's own pattern: any delimiter around a `/…` run that the pattern reads whole.
          const values: string[] = [];
          for (const found of text.matchAll(/([^\w\s/\\])(\/[^\n]*?)\1/g)) {
            const value = stringValue(adapter, found[0]);
            if (value === found[2] && !values.includes(value)) values.push(value);
          }
          if (values.length < 2) continue;
          const named = values.map((value) => ({ value, entries: sourceRoutes.filter(({ entry }) => entry.http?.path === value || (value.endsWith("/") && value !== "/" && entry.http!.path!.startsWith(value))).map(({ key }) => key) }));
          if (!named.some((one) => one.entries.length)) continue;
          out.pathSets.push({ file: file.path, line: symbol.range.start.line, name: symbol.name, source: source.alias, values: named });
        }
      }
    }
  }
  return out;
}

/**
 * Text files no plugin reads, under the repository: what `docMentions` searches. Hidden, ignored and tooling folders are
 * left out, and PAL's own files (`pal.toml`, the bridges file, whose declarations the bridges lens lists).
 */
function textFiles(mapping: Mapping): string[] {
  const config = mapping.workspace.config;
  const languages = [...new Set((config?.sources ?? []).flatMap((source) => source.languages))];
  const tooling = config ? ignoredDirectories(languages, pluginPins(config).lang, mapping.workspace.root) : new Set<string>();
  const { files } = mapping.workspace.tree.walkAll(".", (path) => posix.basename(path).startsWith(".") || tooling.has(posix.basename(path)) || path === "pal");
  const templates = new Set(allTemplateFiles(mapping).map((one) => one.path));
  return files.filter((path) => !posix.basename(path).startsWith(".") && !mapping.catalog.has(path) && !templates.has(path) && !path.endsWith(".pal")
    && posix.basename(path) !== "pal.toml" && posix.basename(path) !== BRIDGES_FILE && !ASSET_EXTENSIONS.has(posix.extname(path).toLowerCase()));
}

/** At most this many bytes of a text file are read for paths: a larger one is data, not prose. */
const TEXT_LIMIT = 512 * 1024;

/**
 * Text files no plugin reads that hold an entry's path literally (`/account/login` in `docs/flow.md:42`): plain text, with
 * no knowledge of its format. A path counts when it stands alone: not inside a longer path or word.
 */
export function docMentions(mapping: Mapping): DocMention[] {
  const known = mentionFacts.get(mapping);
  if (known) return known;
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  const byPath = new Map<string, string[]>();
  for (const entry of entries) {
    const path = entry.http?.path;
    if (entry.kind !== "route" || !path?.startsWith("/") || path === "/" || entry.http?.pathPrefix !== undefined) continue;
    byPath.set(path, [...byPath.get(path) ?? [], entryKey(entry)]);
  }
  if (!byPath.size) {
    mentionFacts.set(mapping, []);
    return [];
  }
  const files = timed("walk", () => textFiles(mapping));
  const made = derived(mapping, "doc-mentions", (reads) => timed("graph", () => {
    const out: DocMention[] = [];
    for (const path of files) {
      const content = reads.read(path, () => mapping.workspace.tree.read(path));
      if (!content || content.length > TEXT_LIMIT || content.subarray(0, 8192).includes(0)) continue;
      const lines = content.toString("utf8").split("\n");
      lines.forEach((line, index) => {
        if (!line.includes("/")) return;
        const seen = new Set<string>();
        for (const found of line.matchAll(/(?<![\w./~%-])\/[A-Za-z0-9_.~%{}:\-/]+/g)) {
          const written = found[0].replace(/[.:,)]+$/, "");
          for (const entry of byPath.get(written) ?? []) {
            if (seen.has(entry)) continue;
            seen.add(entry);
            out.push({ file: path, line: index + 1, entry });
          }
        }
      });
    }
    return out;
  }), undefined, JSON.stringify([FACTS, ...files]));
  mentionFacts.set(mapping, made);
  return made;
}


// ---------------------------------------------------------------------------------------------------------------
// Reading the facts: what a routine renders and redirects to, what requests an entry, what a template is linked with.

/** How many certain calls from a routine a render or a redirect is followed: "renders within 4 calls". */
export const RENDER_DEPTH = 4;

interface Indexes {
  byRoutine: Map<string, RenderFact[]>;
  redirectsByRoutine: Map<string, RedirectFact[]>;
  /** The requests of a source that serves no route, kept for a declared bridge (`outbound`), by routine. */
  outboundByRoutine: Map<string, RedirectFact[]>;
  byTemplate: Map<string, TemplateFact>;
  renderedBy: Map<string, RenderFact[]>;
  pulledBy: Map<string, { template: string; pull: TemplatePullFact }[]>;
  /** Certain links into each entry, by its key. */
  into: Map<string, LinkInto[]>;
  entries: Map<string, EntryPoint>;
}

/** A certain link into an entry: from a template's form, link or fetch, or from code (a redirect, a path handed to a template). */
export interface LinkInto {
  kind: string;
  method: string | null;
  path: string;
  /** Where it is written. */
  file: string;
  line: number;
  /** A template's request: the template; code: the routine it is written in. */
  template?: string;
  in?: string | null;
  /** A path handed to a template: the template the render names. */
  via?: string | null;
  conditions?: { text: string; line: number }[];
  /**
   * A bridge link: declared in the bridges file and matched to this entry alone, never a certain link. The bridge's
   * name, its declaration line and the link's; `source` is the calling source.
   */
  bridge?: { name: string; line: number; link: number };
  source?: string;
}

const indexes = new WeakMap<Mapping, Indexes>();

function indexOf(mapping: Mapping): Indexes {
  const known = indexes.get(mapping);
  if (known) return known;
  const all = templateFacts(mapping);
  const made: Indexes = { byRoutine: new Map(), redirectsByRoutine: new Map(), outboundByRoutine: new Map(), byTemplate: new Map(), renderedBy: new Map(), pulledBy: new Map(), into: new Map(), entries: new Map() };
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  for (const entry of entries) made.entries.set(entryKey(entry), entry);
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => map.set(key, [...map.get(key) ?? [], value]);
  for (const render of all.renders) {
    push(made.byRoutine, `${render.file}#${render.in ?? ""}`, render);
    if (render.template) push(made.renderedBy, render.template, render);
    for (const handed of render.handed) if (handed.entries.length === 1) push(made.into, handed.entries[0]!, { kind: "handed", method: handed.method, path: handed.path, file: render.file, line: handed.line, in: render.in, via: render.template });
  }
  for (const redirect of all.redirects) {
    push(made.redirectsByRoutine, `${redirect.file}#${redirect.in ?? ""}`, redirect);
    if (redirect.entries.length === 1) push(made.into, redirect.entries[0]!, { kind: "redirect", method: redirect.method, path: redirect.path, file: redirect.file, line: redirect.line, in: redirect.in });
  }
  for (const one of all.outbound ?? []) push(made.outboundByRoutine, `${one.file}#${one.in ?? ""}`, one);
  for (const template of all.templates) {
    made.byTemplate.set(template.path, template);
    for (const pull of template.pulls) if (pull.template) push(made.pulledBy, pull.template, { template: template.path, pull });
    for (const request of template.requests) if (request.entries.length === 1) {
      push(made.into, request.entries[0]!, { kind: request.kind, method: request.method, path: request.path, file: template.path, line: request.line, template: template.path, ...(request.conditions ? { conditions: request.conditions } : {}) });
    }
  }
  // The bridge links the project declares, marked: `linksInto` keeps the certain links alone (none without the file).
  for (const link of bridgeLinks(mapping)?.links ?? []) for (const one of link.sites) if (one.state === "resolved") {
    const { site } = one;
    push(made.into, one.entries[0]!, { kind: site.kind, method: site.method, path: site.path, file: site.file, line: site.line, ...(site.in !== undefined ? { in: site.in } : { template: site.file }),
      source: site.source, bridge: { name: link.bridge, line: link.bridgeLine, link: link.line } });
  }
  indexes.set(mapping, made);
  return made;
}

/** Whether any source of the mapping has a template engine on. */
export const hasTemplates = (mapping: Mapping): boolean => (mapping.workspace.templates?.size ?? 0) > 0;

/** The template facts of one template file; `null` for a file no engine reads. */
export const templateOf = (mapping: Mapping, path: string): TemplateFact | null => (hasTemplates(mapping) ? indexOf(mapping).byTemplate.get(path) ?? null : null);

/** The renders whose name resolves to a template. */
export const rendersOf = (mapping: Mapping, path: string): RenderFact[] => (hasTemplates(mapping) ? indexOf(mapping).renderedBy.get(path) ?? [] : []);

/** The templates that pull a template in, each with the pull as written. */
export const pullersOf = (mapping: Mapping, path: string): { template: string; pull: TemplatePullFact }[] => (hasTemplates(mapping) ? indexOf(mapping).pulledBy.get(path) ?? [] : []);

/** The entry a key names. */
export const entryOf = (mapping: Mapping, key: string): EntryPoint | null => indexOf(mapping).entries.get(key) ?? null;

/** The certain links into an entry: templates' requests, redirects and paths handed to templates that name it alone. */
export const linksInto = (mapping: Mapping, entry: EntryPoint): LinkInto[] => (entry.http?.path !== undefined && httpOf(mapping, entry.source).length ? (indexOf(mapping).into.get(entryKey(entry)) ?? []).filter((one) => !one.bridge) : []);

/** The bridge links into an entry of any kind: sites a declared bridge matched to it alone (none without the file). */
export const bridgeLinksInto = (mapping: Mapping, entry: EntryPoint): LinkInto[] => (bridgesOf(mapping).found ? (indexOf(mapping).into.get(entryKey(entry)) ?? []).filter((one) => one.bridge !== undefined) : []);

/** The renders and redirects written in one routine's own body. */
export function writtenIn(mapping: Mapping, file: string, routine: string | null): { renders: RenderFact[]; redirects: RedirectFact[] } {
  if (!hasTemplates(mapping) && !httpOf(mapping, null).length) return { renders: [], redirects: [] };
  const index = indexOf(mapping);
  return { renders: index.byRoutine.get(`${file}#${routine ?? ""}`) ?? [], redirects: index.redirectsByRoutine.get(`${file}#${routine ?? ""}`) ?? [] };
}

const calleeMaps = new WeakMap<Mapping, Map<string, ReadonlyMap<string, ReadonlySet<string>>>>();

/**
 * The renders and redirects a routine reaches: in its own body (0 calls), then along certain calls, up to `depth`;
 * nearest first, each with the routines on the way from it. `callees` is what each routine calls with certainty.
 */
export function reachedFrom(mapping: Mapping, start: { file: string; id: string }, callees: ReadonlyMap<string, ReadonlySet<string>>, depth = RENDER_DEPTH):
  { renders: { render: RenderFact; via: string[] }[]; redirects: { redirect: RedirectFact; via: string[] }[] } {
  const out = { renders: [] as { render: RenderFact; via: string[] }[], redirects: [] as { redirect: RedirectFact; via: string[] }[] };
  if (!hasTemplates(mapping) && !httpOf(mapping, null).length) return out;
  const index = indexOf(mapping);
  const first = `${start.file}#${start.id}`;
  const path = new Map<string, string[]>([[first, []]]);
  let frontier = [first];
  for (let level = 0; level <= depth && frontier.length; level++) {
    const next: string[] = [];
    for (const key of frontier) {
      const via = path.get(key)!;
      for (const render of index.byRoutine.get(key) ?? []) out.renders.push({ render, via });
      for (const redirect of index.redirectsByRoutine.get(key) ?? []) out.redirects.push({ redirect, via });
      if (level === depth) continue;
      for (const to of callees.get(key) ?? []) {
        if (path.has(to)) continue;
        path.set(to, [...via, to.slice(to.indexOf("#") + 1)]);
        next.push(to);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * The requests a routine of a source that serves no route sends, kept for a declared bridge (`outbound`): in its own
 * body (0 calls), then along certain calls, up to `depth`, each with the routines on the way. None without a bridges
 * file (no such request is read).
 */
export function outboundFrom(mapping: Mapping, start: { file: string; id: string }, callees: ReadonlyMap<string, ReadonlySet<string>>, depth = RENDER_DEPTH): { redirect: RedirectFact; via: string[] }[] {
  if (!bridgesOf(mapping).found || !templateFacts(mapping).outbound?.length) return [];
  const index = indexOf(mapping);
  const out: { redirect: RedirectFact; via: string[] }[] = [];
  const first = `${start.file}#${start.id}`;
  const path = new Map<string, string[]>([[first, []]]);
  let frontier = [first];
  for (let level = 0; level <= depth && frontier.length; level++) {
    const next: string[] = [];
    for (const key of frontier) {
      const via = path.get(key)!;
      for (const redirect of index.outboundByRoutine.get(key) ?? []) out.push({ redirect, via });
      if (level === depth) continue;
      for (const to of callees.get(key) ?? []) {
        if (path.has(to)) continue;
        path.set(to, [...via, to.slice(to.indexOf("#") + 1)]);
        next.push(to);
      }
    }
    frontier = next;
  }
  return out;
}

/** The requests written in one routine's own body of a source that serves no route, kept for a declared bridge. */
export function outboundIn(mapping: Mapping, file: string, routine: string | null): RedirectFact[] {
  if (!bridgesOf(mapping).found || !templateFacts(mapping).outbound?.length) return [];
  return indexOf(mapping).outboundByRoutine.get(`${file}#${routine ?? ""}`) ?? [];
}

/** What each routine of a source calls with certainty, from the reference graph, once per mapping. */
export function sourceCallees(mapping: Mapping, alias: string): ReadonlyMap<string, ReadonlySet<string>> {
  let bySource = calleeMaps.get(mapping);
  if (!bySource) calleeMaps.set(mapping, bySource = new Map());
  let found = bySource.get(alias);
  // Stored with the other derived facts: a warm run reads the map, not the whole reference graph.
  if (!found) bySource.set(alias, found = derived(mapping, `certain-callees:${alias}`, () => certainCalleeMap(mapping, alias), {
    encode: (map) => Object.fromEntries([...map].map(([key, set]) => [key, [...set]])),
    decode: (stored: Record<string, string[]>) => new Map(Object.entries(stored).map(([key, list]) => [key, new Set(list)])),
  }));
  return found;
}

/** The templates a template pulls in, then theirs, each once, nearest first: what the page is made of. */
export function pulledIn(mapping: Mapping, path: string): string[] {
  const index = indexOf(mapping);
  const out: string[] = [];
  let frontier = [path];
  while (frontier.length) {
    const next: string[] = [];
    for (const one of frontier) for (const pull of index.byTemplate.get(one)?.pulls ?? []) {
      if (pull.template && pull.template !== path && !out.includes(pull.template)) { out.push(pull.template); next.push(pull.template); }
    }
    frontier = next;
  }
  return out;
}

/** Unmatched literal paths: entries whose path differs only by a trailing `/` (`/x` asked, `/x/` routed). */
export function nearEntries(mapping: Mapping, link: PathLink, alias: string): EntryPoint[] {
  if (link.built || link.entries.length || link.name !== undefined) return [];
  // The path as its reader wrote it, without quotes: a lang plugin's literal text (`stringLiteral`) or a tpl-engine's value.
  const bare = link.path.replace(/[?#].*$/, "");
  const other = bare.endsWith("/") ? bare.slice(0, -1) : `${bare}/`;
  return [...indexOf(mapping).entries.values()].filter((entry) => entry.source === alias && entry.kind === "route" && entry.http?.path === other
    && (link.method === null || entry.http.method === undefined || entry.http.method.toUpperCase() === link.method.toUpperCase()));
}
