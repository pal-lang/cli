/**
 * Which tests reach each symbol, on survey's measure (`engine/survey.ts` `testReach`): the test files whose units call
 * it, request its route or call a test helper that does, then up to `TEST_DEPTH` certain calls through the code. The
 * test units that call a symbol directly are kept with the line of their first call. Computed once per mapping from
 * the reference graph and stored as the derived fact `test-reach`.
 */
import { posix } from "node:path";
import { matchesGlob } from "../config/files.js";
import { leadingInterpolation, stringValue } from "../language/literals.js";
import type { CatalogFile } from "./catalog.js";
import type { SymbolRef } from "./declarations.js";
import { derived } from "./derived.js";
import { entryPoints, type EntryPoint, httpOf, restParts } from "./entry-points.js";
import type { Mapping } from "./mapping.js";
import { certainCalleeMap } from "./ref-graph.js";
import { importedFile, siteRefs, withConstructors } from "./refs.js";
import { builtinName } from "./calls.js";
import { textOf } from "./texts.js";

/** How many certain calls a test reach follows: survey's default, the measure survey counts a file untested by. */
export const TEST_DEPTH = 3;

/**
 * As stored: the test files, and per symbol (`file#id`) the test files that reach it and the units that call it, each
 * `[file, unit, line, link]` with `link` 1 when the unit only requests a route the symbol runs for (by its path).
 */
interface Stored {
  files: string[];
  symbols: Record<string, [number[], [number, string, number, number][]]>;
}

/** The tests that reach one or more symbols: the test files, and the units that call one directly or request its route. */
export interface ReachingTests {
  files: string[];
  /**
   * `unit` is the runner's id in its file (`TestX::test_y`); `line` is its first call or request; `request`: it calls
   * none of them, but requests a route by its path whose handler or guards they are (a link of its own kind).
   */
  units: { file: string; unit: string; line: number; request?: true }[];
}

const facts = new WeakMap<Mapping, Stored>();

function stored(mapping: Mapping): Stored {
  const known = facts.get(mapping);
  if (known) return known;
  const fact = derived(mapping, "test-reach", () => compute(mapping));
  facts.set(mapping, fact);
  return fact;
}

function compute(mapping: Mapping): Stored {
  const files: string[] = [];
  const fileIndex = new Map<string, number>();
  const indexOf = (path: string) => {
    let at = fileIndex.get(path);
    if (at === undefined) { fileIndex.set(path, at = files.length); files.push(path); }
    return at;
  };
  const symbols: Stored["symbols"] = {};
  let entries: ReturnType<typeof entryPoints>["entries"] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  for (const source of mapping.workspace.config?.sources ?? []) {
    const support = (mapping.workspace.sourceAdapters.get(source.alias)?.all ?? []).flatMap((adapter) => adapter.testSupport ?? []);
    // Test reach by request: only to the routes of a framework that serves HTTP.
    const routes = httpOf(mapping, source.alias).length ? entries.filter((entry) => entry.source === source.alias && entry.kind === "route" && entry.http !== undefined) : [];
    const { bySymbol, unitsBySymbol } = testReach(mapping, source.alias, certainCalleeMap(mapping, source.alias), TEST_DEPTH, routes,
      (path) => support.some((glob) => matchesGlob(path, glob)));
    for (const [key, tests] of bySymbol) {
      const units = [...unitsBySymbol.get(key) ?? []].map(([unit, { line, request }]): [number, string, number, number] => {
        const at = unit.indexOf("::");
        return [indexOf(unit.slice(0, at)), unit.slice(at + 2), line, request ? 1 : 0];
      });
      symbols[key] = [[...tests].map(indexOf).sort((a, b) => a - b), units];
    }
  }
  return { files, symbols };
}

/** The tests that reach any of `symbols`, each test file and unit once, in file then line order. */
export function testsReaching(mapping: Mapping, symbols: readonly SymbolRef[]): ReachingTests {
  const fact = stored(mapping);
  const files = new Set<string>();
  const units = new Map<string, { file: string; unit: string; line: number; request?: true }>();
  for (const symbol of symbols) {
    const found = fact.symbols[`${symbol.file}#${symbol.id}`];
    if (!found) continue;
    for (const at of found[0]) files.add(fact.files[at]!);
    for (const [at, unit, line, link] of found[1]) {
      const file = fact.files[at]!;
      const id = `${file}::${unit}`;
      const known = units.get(id);
      // A call of any of them makes the unit one that calls it; a request only when no call does.
      const request = link === 1 && (!known || known.request === true);
      if (!known || (known.request && !request) || (!!known.request === request && known.line > line)) units.set(id, { file, unit, line, ...(request ? { request: true as const } : {}) });
    }
  }
  const byPlace = (a: { file: string; line: number }, b: { file: string; line: number }) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  return { files: [...files].sort(), units: [...units.values()].sort(byPlace) };
}

/** A route path as a pattern: a segment the framework plugin calls a parameter matches any one segment. */
function pathPattern(entry: EntryPoint): RegExp {
  const parts = restParts(entry).map((part) => part === null ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^/${parts.join("/")}/?$`);
}

/**
 * Test reach by file: the test files, and the symbols reached with certainty or by name only. `callees` is what each
 * product symbol (`file#id`) calls with certainty. Per symbol: the test files that reach it (`bySymbol`), and the test
 * units that call it directly or request its route, each at the line of its first such site (`unitsBySymbol`).
 */
export function testReach(mapping: Mapping, alias: string, callees: ReadonlyMap<string, ReadonlySet<string>>, depth: number, routes: readonly EntryPoint[] = [], support: (path: string) => boolean = () => false) {
  const sourcePath = mapping.workspace.config?.sources.find((one) => one.alias === alias)?.path ?? ".";
  // A test that calls a route by its path (`client.get("/api/todos")`) reaches the route's handler and its guards.
  // One mounted at a prefix written as a name (`settings.API_PREFIX`) is reached by a request that names the same
  // name first (`f"{settings.API_PREFIX}/users/me"`), then the rest of its path.
  // The member names a test requests a path with, as each route's framework plugin names them (`requestMembers`): a
  // call that trims a slash off a string requests nothing. A framework that names none: any call whose first argument
  // is the path.
  const members = (entry: EntryPoint): ReadonlySet<string> | null => {
    const named = mapping.workspace.frameworks?.get(entry.source)?.find(({ id }) => id === entry.framework)?.http?.requestMembers;
    return named?.length ? new Set(named) : null;
  };
  const byPath = routes.filter((entry) => entry.http?.path && (entry.http.path.startsWith("/") || entry.http.pathPrefix !== undefined) && entry.handler)
    .map((entry) => ({ pattern: pathPattern(entry), method: entry.http!.method?.toLowerCase(), handler: entry.handler!, guards: entry.guards, prefix: entry.http!.pathPrefix, members: members(entry) }));
  // A call by a method's name requests that method only. The method names are the framework's own: its request members
  // (`requestMembers`) when they name the methods its routes declare (a test client's `get`, `post`), else those methods
  // (a client whose member is `fetch` names no method).
  const declared = new Set(byPath.flatMap((route) => (route.method ? [route.method] : [])));
  const verbs = (route: (typeof byPath)[number]): ReadonlySet<string> => (route.members && [...route.members].some((one) => declared.has(one)) ? route.members : declared);
  const fileOf = (key: string) => key.slice(0, key.indexOf("#"));
  // `units`: the test units that call its code directly; `requests`: those that only request a route it handles or
  // guards, by the route's path.
  const byFile = new Map<string, { tests: Set<string>; certainTests: Set<string>; certain: Set<string>; name: Set<string>; imported: boolean; units: Set<string>; requests: Set<string> }>();
  // The test unit a site is in: its function, or the innermost `it(...)` around it.
  const unitOf = (test: CatalogFile, site: { in: string | null; position: { line: number; col: number } }) => {
    const inside = (unit: (typeof test.scan.testUnits)[number]) => (unit.range.start.line < site.position.line || (unit.range.start.line === site.position.line && unit.range.start.col <= site.position.col))
      && (site.position.line < unit.range.end.line || (site.position.line === unit.range.end.line && site.position.col <= unit.range.end.col));
    const unit = test.scan.testUnits.filter(inside).sort((a, b) => b.range.start.line - a.range.start.line || b.range.start.col - a.range.start.col)[0];
    // Only a test unit: a fixture or a fake class in a test file is no test function.
    return unit ? `${test.path}::${unit.id}` : null;
  };
  const bySymbol = new Map<string, Set<string>>();
  const tested = (key: string, test: string) => {
    if (!bySymbol.has(key)) bySymbol.set(key, new Set());
    bySymbol.get(key)!.add(test);
  };
  // The test units that call a symbol directly, or only request its route (`request`), each at the line of its first
  // such site; a call outranks a request.
  const unitsBySymbol = new Map<string, Map<string, { line: number; request: boolean }>>();
  const calledBy = (key: string, unit: string | null, line: number, request = false) => {
    if (!unit) return;
    if (!unitsBySymbol.has(key)) unitsBySymbol.set(key, new Map());
    const units = unitsBySymbol.get(key)!;
    const known = units.get(unit);
    if (!known || (known.request && !request) || (known.request === request && known.line > line)) units.set(unit, { line, request });
  };
  const at = (path: string) => {
    let found = byFile.get(path);
    if (!found) byFile.set(path, found = { tests: new Set(), certainTests: new Set(), certain: new Set(), name: new Set(), imported: false, units: new Set(), requests: new Set() });
    return found;
  };
  const product = (path: string) => {
    const file = mapping.catalog.get(path);
    return file !== undefined && file.source === alias && !file.test && !support(path);
  };
  // A call that names a route by its path (`client.get(f"/todos/{id}")`): the handlers of the routes it matches.
  const routeHits = (file: CatalogFile, site: (typeof file.scan.referenceSites)[number]): string[] => {
    if (!site.call || !byPath.length) return [];
    const member = site.text.slice(site.text.lastIndexOf(".") + 1);
    const verb = member.toLowerCase();
    // A value written inside the path (`f"/todos/{id}"`) stands for one segment. A name bound once to a literal
    // (`LOGIN_PATH = "/login"`, the lang plugin's texts) is that literal, as links read it.
    let adapter = mapping.index.adapterFor(file.path);
    let written = site.args[0] ?? "";
    if (stringValue(adapter, written) === null && stringValue(adapter, written, "x") === null) {
      const bound = textOf(mapping, file, site.in, written);
      if (bound) { adapter = mapping.index.adapterFor(bound.file); written = bound.text; }
    }
    const path = stringValue(adapter, written, "x")?.replace(/[?#].*$/, "");
    if (!path) return [];
    const lead = leadingInterpolation(adapter, written);
    const requested = (route: (typeof byPath)[number]) => route.prefix === undefined ? path.startsWith("/") && route.pattern.test(path)
      : lead === route.prefix && path.startsWith("x") && route.pattern.test(path.slice(1) || "/");
    return byPath.filter((route) => (!route.members || (site.text.includes(".") && route.members.has(member))) && requested(route)
      && !(route.method && route.method !== verb && verbs(route).has(verb)))
      // The framework runs the route's guards before its handler: the request reaches them too.
      .flatMap((route) => [route.handler, ...route.guards].map((symbol) => `${symbol.file}#${symbol.id}`));
  };
  // A test helper (`tests/auth_helpers.py::make_app`) is the test's own code: what it calls certainly, or a route it
  // requests by path, the test calls, at no extra depth. Helpers calling helpers are followed too.
  const helperCalls = (key: string, seen: Set<string>): [string, boolean][] => {
    if (seen.has(key)) return [];
    seen.add(key);
    const file = mapping.catalog.get(fileOf(key));
    if (!file) return [];
    const id = key.slice(key.indexOf("#") + 1);
    return file.scan.referenceSites.filter((site) => site.in === id || (site.in ?? "").startsWith(`${id}.`)).flatMap((site): [string, boolean][] => {
      const routed = routeHits(file, site);
      if (routed.length) return routed.map((to) => [to, true]);
      const ref = siteRefs(mapping.index, file, site);
      if (ref.kind !== "certain") return [];
      // A call of a class is a call of its constructor too.
      return (site.call ? withConstructors(mapping.index, ref.targets) : ref.targets).flatMap((target): [string, boolean][] => {
        const to = `${target.file}#${target.id}`;
        return product(target.file) ? [[to, false]] : support(target.file) ? helperCalls(to, seen) : [];
      });
    });
  };
  // What a test helper reaches, by helper: the same for every test site that calls it, so followed once per run. Each
  // with whether the helper only requests its route by path.
  const helperReach = new Map<string, [string, boolean][]>();
  const reachedBy = (key: string) => {
    let found = helperReach.get(key);
    if (!found) helperReach.set(key, found = helperCalls(key, new Set()));
    return found;
  };
  for (const test of mapping.catalog.values()) {
    if (test.source !== alias || !test.test) continue;
    for (const imported of test.scan.imports) {
      const path = importedFile(mapping.index, test, imported);
      if (path !== null && product(path)) {
        const found = at(path);
        found.tests.add(test.path); found.certainTests.add(test.path);
        found.imported = true;
      }
    }
    const direct = new Set<string>();
    for (const site of test.scan.referenceSites) {
      const ref = siteRefs(mapping.index, test, site);
      if (ref.kind !== "certain" && ref.kind !== "name-only") continue;
      // A name built-in types also have (`response.json()`, `payload.get(...)`) through an object no written type
      // describes says nothing of which product file a test reaches: not counted, even by name.
      if (ref.kind === "name-only" && builtinName(mapping.index, test, site)) continue;
      for (const target of ref.kind === "certain" && site.call ? withConstructors(mapping.index, ref.targets) : ref.targets) {
        if (support(target.file) && ref.kind === "certain") {
          const unit = unitOf(test, site);
          for (const [key, request] of reachedBy(`${target.file}#${target.id}`)) {
            const found = at(fileOf(key));
            found.tests.add(test.path); found.certainTests.add(test.path); found.certain.add(key);
            if (unit) (request ? found.requests : found.units).add(unit);
            calledBy(key, unit, site.position.line, request);
            direct.add(key);
            tested(key, test.path);
          }
          continue;
        }
        if (!product(target.file)) continue;
        const key = `${target.file}#${target.id}`;
        const found = at(target.file);
        found.tests.add(test.path);
        if (ref.kind === "certain") {
          found.certainTests.add(test.path);
          const unit = unitOf(test, site);
          if (unit) found.units.add(unit);
          calledBy(key, unit, site.position.line);
        }
        (ref.kind === "certain" ? found.certain : found.name).add(key);
        // A name only one method of the source has (`store.create` on a local store) stays name-only here, but areas
        // and owners count the test for that symbol, as they follow such calls.
        if (ref.kind === "certain" || ref.targets.length === 1) {
          // Only a certain call is a start to follow: a name match (`site.start()` on an outside object) is no link.
          if (ref.kind === "certain") direct.add(key);
          tested(key, test.path);
        }
      }
    }
    // A test that loads a product file by its path in a string (`ssrLoadModule("/src/main.ts")`) reaches the file.
    for (const site of test.scan.referenceSites) {
      for (const arg of site.call ? site.args : []) {
        const written = stringValue(mapping.index.adapterFor(test.path), arg);
        if (!written || !/\.[A-Za-z0-9]+$/.test(written) || written.includes("://")) continue;
        const candidates = [posix.normalize(posix.join(posix.dirname(test.path), written)), posix.normalize(written.replace(/^\/+/, "")),
          posix.normalize(posix.join(sourcePath, written.replace(/^\/+/, "")))];
        const hit = [...mapping.catalog.values()].find((file) => file.source === alias && !file.test &&
          (candidates.includes(file.path) || (written.startsWith("/") && file.path.endsWith(written))));
        if (hit) {
          const found = at(hit.path);
          found.tests.add(test.path); found.certainTests.add(test.path);
          found.imported = true;
          for (const symbol of hit.scan.symbols) tested(`${hit.path}#${symbol.id}`, test.path);
        }
      }
    }
    for (const site of byPath.length ? test.scan.referenceSites : []) {
      for (const key of routeHits(test, site)) {
        const found = at(fileOf(key));
        found.tests.add(test.path); found.certainTests.add(test.path);
        found.certain.add(key);
        const unit = unitOf(test, site);
        if (unit) found.requests.add(unit);
        calledBy(key, unit, site.position.line, true);
        direct.add(key);
        tested(key, test.path);
      }
    }
    // Each further level follows one certain call from what the test reached.
    let frontier = [...direct];
    const seen = new Set(direct);
    for (let level = 1; level < depth && frontier.length; level++) {
      const next: string[] = [];
      for (const from of frontier) for (const to of callees.get(from) ?? []) {
        if (seen.has(to)) continue;
        seen.add(to);
        next.push(to);
        const found = at(fileOf(to));
        found.tests.add(test.path); found.certainTests.add(test.path);
        found.certain.add(to);
        tested(to, test.path);
      }
      frontier = next;
    }
  }
  for (const found of byFile.values()) {
    for (const key of found.certain) found.name.delete(key);
    for (const unit of found.units) found.requests.delete(unit);
  }
  return { byFile, bySymbol, unitsBySymbol };
}
