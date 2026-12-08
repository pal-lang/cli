/**
 * AREAS: the units an agent adopts one at a time. Entry points of one handler file (or one route family of it)
 * start a group; a group's area is the files of what its handlers reach along certain calls. The walk stops at
 * shared and core files (STRUCTURE): they are the area's `uses`, not its files. Groups that reach the same files
 * are one area. The core and each shared file, which no walk enters, follow as areas of their own. Generic: the
 * graph alone, no framework, no tuned number.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { Source } from "../config/config.js";
import type { CatalogFile } from "./catalog.js";
import { type EntryPoint, restParts, guardsOf } from "./entry-points.js";
import { codeFile, symbolId } from "./ids.js";
import type { Mapping } from "./mapping.js";
import type { FileRole } from "./survey-structure.js";

export interface SurveyArea {
  /** Stable: from the area's sorted entry points (or its directory). */
  id: string;
  /** A label for the reader, not an id: the longest common route prefix, else the handler module, else the directory. */
  name: string;
  /** Entry points by kind: `route 12 · job 1`. Each entry as `<kind> <label>`. */
  entries: { kind: string; label: string; file: string; line: number; guards: string[] }[];
  /** The files of the area (handlers and the files they reach), by directory relative to the source. */
  files: { dir: string; files: string[] }[];
  /** Shared and core files the area reaches, where its walk stopped: by fan-in, most first. */
  uses: string[];
  /**
   * Its hubs, up to six. An area of two or more entries: the functions, methods and classes the most of its
   * entries reach (`entries`), wherever they are defined, each walk going through the area's own files and one call
   * into a shared or core file; reached by two or more of them, the entries' own handlers aside; ties: fewer certain
   * callers in the source first (the more particular to this area). Any other area: its own files' code with two or more certain callers, the most first.
   * `file` and `line` place the definition.
   */
  hubs: { symbol: string; certain: number; entries?: number; file?: string; line?: number }[];
  /**
   * Its deciders, all of them (the text shows the first six): the routines and classes of its walk that refuse (raises in their own body) or hold
   * intents (marked over them), the entries' own handlers aside. Those holding intents first (an agreed decision), then
   * those that only raise; within each, an area of entries by how many of its entries reach each (`entries`), then
   * intents, then raises; any other area by intents, then raises.
   */
  deciders?: { symbol: string; entries?: number; raises: number; intents: number; file: string; line?: number }[];
  /** An area of entries: each of its files with how many of its entries reach it, the most first, then by path. */
  file_reach?: { file: string; entries: number }[];
  /** Of its files, how many another area holds too (`shared` counts the areas of each). */
  shared_files: number;
  /** Other files of the source whose code certainly calls or names the code of its files (tests not counted). */
  called_from: number;
  /** An area no entry starts: the core (the largest cycle) or one shared file, which every walk stops at. */
  foundation?: "core" | "shared";
  /** Test files that reach any of its code (test reach at the survey's depth). */
  tests: string[];
  /** How many of `tests` reach it by a certain link. */
  certain_tests: number;
  /** The same tests by how many of the area's symbols each reaches, most first: the ones that exercise it directly. */
  tests_by_reach: { test: string; symbols: number }[];
  pal: { covered_files: number; files: number };
  /** The highest fan-in among its files, and the share of the source's files that is. */
  reached_by: { files: number; share: number };
  /** Risk signals over the area's files, each from its source (`SurveySignals.sources`). */
  signals?: AreaSignals;
}

export interface AreaSignals {
  /** Entries that apply a guard, and the guards. */
  guarded: { entries: number; guards: string[] };
  /** Outbound call sites by category (the lang plugins' `effects`). */
  effects: Record<string, number>;
  /** Symbols and parameters whose names hold a sensitive word. */
  sensitive: number;
  /** Commits touching its files in the churn window; `null` without Git. */
  churn: number | null;
  /** Raise or throw statements in its files: where the code refuses, so where rules are enforced. */
  raises?: number;
  /** The function holding most of them, when one holds two or more. */
  raises_in?: { in: string; raises: number };
}

export interface SurveyAreas {
  /**
   * `entry points` when the source names frameworks with entries in scope; otherwise `directories`, one area
   * per top directory when there are two or more; with one directory, `structure` (each control file, the core,
   * each shared file), or `none` when no file has an edge, so the source is one area.
   */
  basis: "entry points" | "containers" | "directories" | "structure" | "none";
  areas: SurveyArea[];
  /** Files two or more areas hold (the areas as listed, the core's and each shared file's among them): by how many areas. */
  shared: { file: string; areas: number }[];
}


interface Inputs {
  mapping: Mapping;
  source: Source;
  files: readonly CatalogFile[];
  entries: readonly EntryPoint[] | null;
  /** Target `file#id` → the referrers areas follow: certain ones, and those by a name only one method has. */
  certainCallers: ReadonlyMap<string, ReadonlySet<string>>;
  /** Whether code is called with certainty at least once: an area's hub is a routine called, not a property read. */
  called?: (key: string) => boolean;
  /** Roles by repository path (STRUCTURE); a file with no edge has none. */
  roles: ReadonlyMap<string, FileRole>;
  /** Files in the graph, for the fan-in share. */
  total: number;
  /** With several containers in the source: the container a file belongs to, by name. */
  containerOf?: ((path: string) => string | null) | undefined;
  /** Certain callers only, for the counts shown: a name-only match is never counted as certain. */
  certainCount: (key: string) => number;
  /** Product symbol `file#id` → the test files that reach it. */
  testsOf: (key: string) => readonly string[];
  /** Product file → the test files that reach it, also by import or path (as UNTESTED counts them). */
  testsOfFile: (path: string) => readonly string[];
  /** Product file → the test files that reach it by a certain link, as FILES' TESTS counts them. */
  certainTestsOfFile?: (path: string) => readonly string[];
  /** Product file → the other product files whose code certainly calls or names its code (FILES' called from). */
  callerFiles?: (path: string) => Iterable<string>;
  /** Symbol `file#id` → the raises in its own body and the intents marked over it: what it decides. */
  decides?: (key: string) => { raises: number; intents: number };
}

const fileOf = (key: string) => key.slice(0, key.indexOf("#"));
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A route's path segments before any parameter (as its framework plugin says): `/account/{id}/login` gives `/account`. */
function segments(entry: EntryPoint): string[] {
  const out: string[] = [];
  for (const part of restParts(entry)) {
    if (!part) break;
    out.push(part);
  }
  return out;
}

export function surveyAreas({ mapping, source, files, entries, certainCallers, roles, total, containerOf, certainCount, testsOf, testsOfFile, certainTestsOfFile, callerFiles, decides, called }: Inputs): SurveyAreas {
  const isCalled = (key: string) => called?.(key) ?? true;
  const inScope = new Set(files.map((file) => file.path));
  const relative = (path: string) => (source.path === "." ? path : path.slice(source.path.length + 1));
  const code = (key: string) => {
    const kind = mapping.index.symbol({ file: fileOf(key), id: key.slice(key.indexOf("#") + 1) })?.symbol.kind;
    return kind === "function" || kind === "method" || kind === "class";
  };
  const stops = (path: string) => { const role = roles.get(path)?.role; return role === "shared" || role === "core"; };
  const symbolsOf = (paths: Iterable<string>) => [...paths].flatMap((path) => (mapping.catalog.get(path)?.scan.symbols ?? []).map((symbol) => `${path}#${symbol.id}`)).filter(code);

  const callees = new Map<string, Set<string>>();
  for (const [target, from] of certainCallers) for (const one of from) {
    if (!code(target) && !target.endsWith("#(module)")) continue;
    if (!callees.has(one)) callees.set(one, new Set());
    callees.get(one)!.add(target);
  }
  /**
   * The files of what `starts` (handler symbols) reach along certain calls, all the way down, stopping at a
   * shared or core file other than the handlers' own: that file is used, not entered.
   */
  const walk = (starts: readonly string[], ownFiles: readonly string[]) => {
    const seen = new Set<string>();
    const reached: string[] = [];
    const own = new Set<string>(ownFiles);
    const uses = new Set<string>();
    // The code met in a shared or core file: called, not walked into.
    const met: string[] = [];
    const frontier = [...starts];
    while (frontier.length) {
      const next = frontier.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      const path = fileOf(next);
      if (stops(path) && !ownFiles.includes(path)) { uses.add(path); met.push(next); continue; }
      own.add(path);
      reached.push(next);
      for (const to of callees.get(next) ?? []) if (!seen.has(to)) frontier.push(to);
      // A file's top level reached (a module imported whole) reaches its code too.
      if (next.endsWith("#(module)")) for (const one of symbolsOf([path])) if (!seen.has(one)) frontier.push(one);
    }
    return { own, uses, reached, symbols: reached.filter(code), met: met.filter(code) };
  };

  /**
   * An area of two or more entries, walked one entry at a time: how many of its entries reach each of its files, and
   * its hubs, the code the most of them reach (the entries' own handlers aside), up to six.
   */
  const byEntry = (handlers: readonly string[], starts: readonly string[]) => {
    const files = new Map<string, number>();
    const symbols = new Map<string, number>();
    const walks = new Map<string, ReturnType<typeof walk>>();
    for (const handler of handlers) {
      let one = walks.get(handler);
      if (!one) walks.set(handler, one = walk([handler], starts));
      // The files its walk entered (the handler files every walk starts from count only where it went).
      for (const path of new Set(one.reached.map(fileOf))) files.set(path, (files.get(path) ?? 0) + 1);
      for (const symbol of new Set([...one.symbols, ...one.met])) symbols.set(symbol, (symbols.get(symbol) ?? 0) + 1);
    }
    const own = new Set(handlers);
    const hubs = [...symbols].filter(([symbol, n]) => n >= 2 && !own.has(symbol) && isCalled(symbol))
      .sort(([a, x], [b, y]) => y - x || certainCount(a) - certainCount(b) || byText(a, b)).slice(0, 6);
    // What decides on the way: code that refuses or holds intents, by how many entries reach it, then raises, intents.
    const deciders = [...symbols].filter(([symbol]) => !own.has(symbol)).map(([symbol, n]) => ({ symbol, n, ...decided(symbol) }))
      .filter((one) => one.raises || one.intents)
      .sort((a, b) => Number(b.intents > 0) - Number(a.intents > 0) || b.n - a.n || b.intents - a.intents || b.raises - a.raises || byText(a.symbol, b.symbol));
    return { files, hubs, deciders };
  };
  const decided = (key: string) => decides?.(key) ?? { raises: 0, intents: 0 };
  /** A decider as the JSON gives it: its id, how many entries reach it, its raises and intents, where it is defined. */
  const deciderOf = (key: string, entries?: number) => {
    const found = mapping.index.symbol({ file: fileOf(key), id: key.slice(key.indexOf("#") + 1) })?.symbol;
    return { symbol: symbolId(mapping, fileOf(key), key.slice(key.indexOf("#") + 1)), ...(entries !== undefined ? { entries } : {}), ...decided(key),
      file: codeFile(mapping, fileOf(key)), ...(found ? { line: found.range.start.line } : {}) };
  };

  /** A hub as the JSON gives it: its id, its certain callers, and where it is defined. */
  const hubOf = (key: string, entries?: number) => {
    const found = mapping.index.symbol({ file: fileOf(key), id: key.slice(key.indexOf("#") + 1) })?.symbol;
    return { symbol: symbolId(mapping, fileOf(key), key.slice(key.indexOf("#") + 1)), certain: certainCount(key), ...(entries !== undefined ? { entries } : {}),
      file: codeFile(mapping, fileOf(key)), ...(found ? { line: found.range.start.line } : {}) };
  };

  /**
   * `symbols`: the code the area reaches (all of its files' code when omitted); its tests come from them, and its hubs
   * unless `perEntry` (an area of two or more entries walked one entry at a time) gives them.
   */
  const areaOf = (key: string, name: string, own: readonly EntryPoint[], paths: Iterable<string>, uses: Iterable<string>, owned: readonly string[], reached?: readonly string[],
    perEntry?: ReturnType<typeof byEntry>): SurveyArea => {
    const sorted = [...new Set(paths)].filter((path) => inScope.has(path)).sort(byText);
    const symbols = reached ? [...new Set(reached)] : symbolsOf(sorted);
    const dirs = new Map<string, string[]>();
    for (const path of sorted) {
      const dir = posix.dirname(relative(path));
      const at = dir === "." ? "./" : `${dir}/`;
      dirs.set(at, [...dirs.get(at) ?? [], posix.basename(path)]);
    }
    const fanIn = Math.max(0, ...sorted.map((path) => roles.get(path)?.vfi ?? 0));
    const testsBySymbol = symbols.flatMap((one) => testsOf(one));
    return {
      id: `area-${createHash("sha256").update(key).digest("hex").slice(0, 10)}`, name,
      entries: own.map((entry) => ({ kind: entry.kind, label: entry.label, file: codeFile(mapping, entry.file), line: entry.range.start.line, guards: guardsOf(entry).map((guard) => symbolId(mapping, guard.file, guard.id)) })),
      files: [...dirs].sort(([a], [b]) => byText(a, b)).map(([dir, names]) => ({ dir, files: names })),
      uses: [...new Set(uses)].sort((a, b) => (roles.get(b)?.vfi ?? 0) - (roles.get(a)?.vfi ?? 0) || byText(a, b)).map((path) => codeFile(mapping, path)),
      hubs: perEntry ? perEntry.hubs.map(([one, n]) => hubOf(one, n))
        : symbols.filter((one) => certainCount(one) > 1 && isCalled(one)).sort((a, b) => certainCount(b) - certainCount(a) || byText(a, b)).slice(0, 6).map((one) => hubOf(one)),
      ...(decides ? { deciders: perEntry ? perEntry.deciders.map((one) => deciderOf(one.symbol, one.n))
        : symbols.map((one) => ({ one, ...decided(one) })).filter((row) => row.raises || row.intents)
          .sort((a, b) => Number(b.intents > 0) - Number(a.intents > 0) || b.intents - a.intents || b.raises - a.raises || byText(a.one, b.one)).map((row) => deciderOf(row.one)) } : {}),
      ...(own.length ? { file_reach: sorted.map((path) => ({ file: codeFile(mapping, path), entries: perEntry ? perEntry.files.get(path) ?? 0 : own.length }))
        .sort((a, b) => b.entries - a.entries || byText(a.file, b.file)) } : {}),
      shared_files: 0,
      called_from: (() => {
        const inside = new Set(sorted);
        const from = new Set<string>();
        for (const path of sorted) for (const one of callerFiles?.(path) ?? []) if (!inside.has(one)) from.add(one);
        return from.size;
      })(),
      // The tests that reach its code, and those that import or load its own files, as UNTESTED counts them.
      tests: [...new Set([...testsBySymbol, ...owned.flatMap((path) => testsOfFile(path))])].sort(byText).map((path) => codeFile(mapping, path)),
      // As FILES counts: test files with a certain link into the area's files; the rest reach it by name.
      certain_tests: new Set(sorted.flatMap((path) => certainTestsOfFile?.(path) ?? testsOfFile(path))).size,
      tests_by_reach: [...[...testsBySymbol, ...owned.flatMap((path) => testsOfFile(path).filter((test) => !testsBySymbol.includes(test)))].reduce((counts, test) => counts.set(test, (counts.get(test) ?? 0) + 1), new Map<string, number>())]
        .sort(([a, x], [b, y]) => y - x || byText(a, b)).map(([test, n]) => ({ test: codeFile(mapping, test), symbols: n })),
      // The bootstrap's PAL file is init's, not a decision: it does not count as covered.
      pal: { covered_files: sorted.filter((path) => path !== source.bootstrap && mapping.index.coveringPal.has(path)).length, files: sorted.length },
      reached_by: { files: fanIn, share: total ? fanIn / total : 0 },
    };
  };

  const module = (path: string) => relative(path).replace(/\.[^./]+$/, "");
  const roleOf = (path: string) => roles.get(path)?.role;
  /** The foundation every walk stops at: the core as one area, and each shared file as one, by fan-in. */
  const foundation = (paths: readonly string[]): SurveyArea[] => {
    const core = paths.filter((path) => roleOf(path) === "core").sort(byText);
    const shared = paths.filter((path) => roleOf(path) === "shared").sort((a, b) => (roles.get(b)?.vfi ?? 0) - (roles.get(a)?.vfi ?? 0) || byText(a, b));
    return [
      ...(core.length ? [{ ...areaOf(`structure:core:${core.join(",")}`, cycleName(core.map(module)), [], core, [], core), foundation: "core" as const }] : []),
      ...shared.map((path) => ({ ...areaOf(`structure:shared:${path}`, module(path), [], [path], [], [path]), foundation: "shared" as const })),
    ];
  };
  /** The files of an area, by repository path. */
  const pathsOf = (area: SurveyArea) => area.files.flatMap((dir) => dir.files.map((name) => posix.join(source.path, dir.dir === "./" ? "" : dir.dir, name)));
  /**
   * The areas as listed: names made unique, and what they share counted over them all: each area's files another area
   * holds too, and the files two or more areas hold, by how many.
   */
  const finish = (basis: SurveyAreas["basis"], list: SurveyArea[]): SurveyAreas => {
    const held = new Map<string, number>();
    for (const area of list) for (const path of pathsOf(area)) held.set(path, (held.get(path) ?? 0) + 1);
    for (const area of list) area.shared_files = pathsOf(area).filter((path) => (held.get(path) ?? 0) >= 2).length;
    return { basis, areas: unique(list), shared: [...held].filter(([, n]) => n >= 2).sort(([a, x], [b, y]) => y - x || byText(a, b)).map(([path, n]) => ({ file: codeFile(mapping, path), areas: n })) };
  };

  const usable = (entries ?? []).filter((entry) => entry.kind !== "config" && entry.handler && inScope.has(entry.file));
  if (entries === null || usable.length === 0) {
    // No entry point in scope: one area per container the manifests declare, when there are several.
    if (containerOf) {
      const byContainer = new Map<string, string[]>();
      for (const file of files) {
        const name = containerOf(file.path) ?? "./";
        byContainer.set(name, [...byContainer.get(name) ?? [], file.path]);
      }
      const areas = [...byContainer].sort(([a, x], [b, y]) => y.length - x.length || byText(a, b))
        .map(([name, paths]) => areaOf(`container:${name}`, name, [], paths, [], paths));
      return finish("containers", areas);
    }
    // Otherwise one area per top directory below the source, when there are two or more.
    const dirs = new Map<string, string[]>();
    for (const file of files) {
      const parts = relative(file.path).split("/");
      const dir = parts.length > 1 ? parts[0]! : ".";
      dirs.set(dir, [...dirs.get(dir) ?? [], file.path]);
    }
    if (dirs.size < 2) {
      // One directory: its parts come from STRUCTURE. Each control file (or file nothing reaches) is an area of what
      // it reaches, stopping at shared and core files; the core is one area; each shared file is one. With no edge
      // at all, the source is one area.
      const paths = files.map((file) => file.path);
      // Control files, and files nothing else reaches (the edge of a flat hierarchy), start areas.
      const control = paths.filter((path) => roleOf(path) === "control" || (roleOf(path) === "periphery" && roles.get(path)!.vfi === 1)).sort(byText);
      const parts = foundation(paths);
      if (!control.length && !parts.length) {
        return finish("none", paths.length ? [areaOf("dir:.", "./", [], paths, [], paths)] : []);
      }
      const areas: SurveyArea[] = [];
      for (const path of control) {
        // A file's own top level (a component's template) uses what it names, as its functions call.
        const { own, uses, symbols } = walk([...symbolsOf([path]), `${path}#(module)`], [path]);
        areas.push(areaOf(`structure:control:${path}`, module(path), [], own, uses, [path], symbols));
      }
      areas.push(...parts);
      return finish("structure", areas);
    }
    const areas = [...dirs].sort(([a, x], [b, y]) => y.length - x.length || byText(a, b))
      .map(([dir, paths]) => areaOf(`dir:${dir}`, dir === "." ? "./" : dir, [], paths, [], paths));
    return finish("directories", areas);
  }

  // Groups: the entries of one handler file, or of one route family of it (the first path segment after its
  // routes' common prefix, when two or more routes share it).
  const family = new Map<EntryPoint, string>();
  const byFile = new Map<string, EntryPoint[]>();
  for (const entry of usable) if (entry.kind === "route" && entry.http?.path?.startsWith("/")) byFile.set(entry.handler!.file, [...byFile.get(entry.handler!.file) ?? [], entry]);
  for (const routes of byFile.values()) {
    const paths = routes.map((entry) => segments(entry));
    let common = paths[0]!;
    for (const one of paths.slice(1)) {
      let at = 0;
      while (at < common.length && at < one.length && common[at] === one[at]) at += 1;
      common = common.slice(0, at);
    }
    const counts = new Map<string, number>();
    for (const one of paths) counts.set(one[common.length] ?? "", (counts.get(one[common.length] ?? "") ?? 0) + 1);
    const next = (one: string[]) => ((counts.get(one[common.length] ?? "") ?? 0) >= 2 ? one[common.length] ?? "" : "");
    if (new Set(paths.map(next)).size < 2) continue;
    routes.forEach((entry, index) => family.set(entry, next(paths[index]!)));
  }
  const groups = new Map<string, EntryPoint[]>();
  for (const entry of usable) {
    const key = `${entry.handler!.file}\0${family.get(entry) ?? ""}`;
    groups.set(key, [...groups.get(key) ?? [], entry]);
  }
  // Each group's reach; groups that reach the same files are one area.
  const byReach = new Map<string, { entries: EntryPoint[]; own: Set<string>; uses: Set<string>; starts: string[]; symbols: string[] }>();
  for (const members of groups.values()) {
    const starts = [...new Set(members.map((entry) => entry.handler!.file))].filter((path) => inScope.has(path)).sort(byText);
    const { own, uses, symbols } = walk(members.map((entry) => `${entry.handler!.file}#${entry.handler!.id}`), starts);
    const key = [...own].sort(byText).join("\n");
    const found = byReach.get(key);
    if (found) { found.entries.push(...members); for (const one of uses) found.uses.add(one); found.symbols.push(...symbols); }
    else byReach.set(key, { entries: [...members], own, uses, starts, symbols });
  }
  const areas = [...byReach.values()].map((group) => {
    const own = group.entries.sort((a, b) => byText(a.file, b.file) || a.range.start.line - b.range.start.line);
    const key = own.map((entry) => `${entry.file}:${entry.range.start.line}:${entry.kind}:${entry.label}`).join("\n");
    // Two or more entries: walked one at a time, for what most of them reach (the handler files of all of them are its own).
    const perEntry = own.length >= 2
      ? byEntry(own.map((entry) => `${entry.handler!.file}#${entry.handler!.id}`), [...new Set(own.map((entry) => entry.handler!.file))].filter((path) => inScope.has(path)).sort(byText))
      : undefined;
    return areaOf(key, areaName(own, relative), own, group.own, group.uses, group.starts, group.symbols, perEntry);
  }).sort((a, b) => b.entries.length - a.entries.length || byText(a.name, b.name));
  // The shared and core files no entry area holds are areas of their own, after the entry areas.
  areas.push(...foundation(files.map((file) => file.path)));
  return finish("entry points", areas);

  /** Area names are labels, but two areas never share one: a repeat gets its handler modules, then a number. */
  function unique(list: SurveyArea[]): SurveyArea[] {
    const count = (name: string) => list.filter((area) => area.name === name).length;
    for (const area of list) {
      if (count(area.name) < 2) continue;
      // The handler's folder and module, since handler files are often all `routes.py`.
      const modules = [...new Set(area.entries.map((entry) => entry.file.replace(/^@[^/]+\//, "").split("/").slice(-2).join("/").replace(/\.[^.]+$/, "")))];
      if (modules.length) area.name = `${area.name} (${modules.slice(0, 2).join(", ")}${modules.length > 2 ? ", …" : ""})`;
    }
    const seen = new Map<string, number>();
    for (const area of list) {
      const n = (seen.get(area.name) ?? 0) + 1;
      seen.set(area.name, n);
      if (n > 1) area.name = `${area.name} #${n}`;
    }
    return list;
  }
}

/** The longest common route path prefix (`/account/…` gives `account`), else the handler modules' names. */
function areaName(entries: readonly EntryPoint[], relative: (path: string) => string): string {
  const paths = entries.filter((entry) => entry.kind === "route").map((entry) => segments(entry));
  if (paths.length && paths.length === entries.filter((entry) => entry.kind === "route").length) {
    let common = paths[0]!;
    for (const one of paths.slice(1)) {
      let at = 0;
      while (at < common.length && at < one.length && common[at] === one[at]) at += 1;
      common = common.slice(0, at);
    }
    if (common.length) return common.join("/");
  }
  const files = [...new Set(entries.map((entry) => relative(entry.file)))];
  if (files.length === 1) return posix.basename(files[0]!).replace(/\.[^.]+$/, "");
  // Several modules: their common directory, when they share one.
  let dir = posix.dirname(files[0]!).split("/");
  for (const file of files.slice(1)) {
    const other = posix.dirname(file).split("/");
    let at = 0;
    while (at < dir.length && at < other.length && dir[at] === other[at]) at += 1;
    dir = dir.slice(0, at);
  }
  const modules = files.map((file) => posix.basename(file).replace(/\.[^.]+$/, ""));
  return dir.length && dir[0] !== "." ? `${dir.join("/")} (${modules.length} modules)` : modules.slice(0, 2).join(" + ") + (modules.length > 2 ? ` + ${modules.length - 2} more` : "");
}

/**
 * An import cycle by the folders it spans ("import cycle: devices, identity, operations, workspaces"), or by its
 * modules when they share one folder: four files named service.py say nothing as "service + service".
 */
function cycleName(modules: readonly string[]): string {
  const folders = [...new Set(modules.map((path) => posix.basename(posix.dirname(path))).filter((name) => name && name !== "."))];
  const names = folders.length > 1 ? folders : [...new Set(modules.map((path) => posix.basename(path)))];
  return `import cycle: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` + ${names.length - 4} more` : ""}`;
}
