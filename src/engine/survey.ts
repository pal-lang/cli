import { withinModule } from "../language/names.js";
import { memberKinds } from "../language/scope.js";
import { posix } from "node:path";
import { excludedBy, matchesGlob } from "../config/files.js";
import { pluginPins, type Source } from "../config/config.js";
import { ignoredDirectories } from "../plugins/lang.js";
import type { CodeSymbol, ComponentReference, ReferenceSite, RefusalKind, SymbolKind } from "../language/contract.js";
import { argumentValue, leadingInterpolation, stringValue } from "../language/literals.js";
import { codeFile, repoFile, symbolId } from "./ids.js";
import { certainCallers as callersOf, entriesWithin, middlewareWithin, nativeReferences } from "./ref-graph.js";
import type { Mapping } from "./mapping.js";
import { errorReturns, entryPoints, restParts, type EntryPoint, guardsOf, familyKey, frameworkCalled } from "./entry-points.js";
import { MODULE_REFERRER, mainEntries } from "./mains.js";
import { testReach } from "./test-reach.js";
import { callClass, callSites } from "./calls.js";
import { type Container, containerOf, containers as declaredContainers } from "./containers.js";
import { importedFile, importedModuleFile, importedSymbol, routineAliases, type SiteRef, siteRefs } from "./refs.js";
import { ENTRY_DEPTH } from "./structure.js";
import { resolveTarget } from "./targets.js";
import { dynamicSites, type DynamicSite } from "./dynamic-access.js";
import type { CatalogFile } from "./catalog.js";
import { type AreaSignals, type SurveyArea, surveyAreas, type SurveyAreas } from "./survey-areas.js";
import { type LoopStep, shortestLoop, surveyStructure, type SurveyStructure } from "./survey-structure.js";
import { fileChurn } from "./git.js";
import { buildWorklist } from "./worklist.js";
import { derived, type TrackedReads } from "./derived.js";
import { blobId } from "./scans.js";
import { refusalsOf, sourceRefusalKinds } from "./refusals.js";
import { environmentReads } from "./environment.js";
import { bridgeLinksInto, docMentions, entryKey, hasTemplates, linksInto, nearEntries, reachedFrom, RENDER_DEPTH, templateFacts } from "./templates.js";
import { bridgesOf } from "./bridges.js";

/** The bridges file's base name, as a row places a declaration (`pal-bridges.toml:20`). */
const bridgesFileName = (mapping: Mapping): string => { const file = bridgesOf(mapping).file; return file.slice(file.lastIndexOf("/") + 1); };

/** One source of `pal-cli survey`. */
/** A structural part of a source: the files of one role, ranked by that role's measure. */
export interface SurveyPart {
  role: "control" | "core" | "shared" | "periphery" | "isolated";
  /**
   * Repository paths, ranked by the part's direct measure, ties by path: control by the files it calls into, core and
   * shared by the files it is called from, the rest by lines. Reach does not rank: a cycle gives its files one value.
   */
  files: string[];
  lines: number;
  entries: number;
  raises: number;
  /** Distinct test files that reach one of its files with certainty. */
  tests: number;
  /** Files with a PAL file, of its files with code (the bootstrap aside). */
  pal: { covered: number; coded: number };
}

/**
 * The files that pass on names they import (facades), from the imports the scan holds: per file, the names it imports
 * from other files of the source that other files import through it (`from facade import x`, or `facade.x` through an
 * import of the module), the files those names are defined in, and the files importing through it.
 */
function reexportsOf(mapping: Mapping, files: readonly CatalogFile[]): Map<string, { names: number; from: number; through: number }> {
  const paths = new Set(files.map((file) => file.path));
  const passed = new Map<string, Map<string, string>>();
  const symbols = new Map<string, ReturnType<typeof importedSymbol>>();
  for (const file of files) {
    const dir = posix.dirname(file.path);
    for (const imported of file.scan.imports) {
      if (imported.name === null || imported.name === "*") continue;
      const at = `${dir}\0${imported.module}\0${imported.name}`;
      if (!symbols.has(at)) symbols.set(at, importedSymbol(mapping.index, file, imported));
      const symbol = symbols.get(at)!;
      if (!symbol || symbol.file === file.path || !paths.has(symbol.file)) continue;
      if (!passed.has(file.path)) passed.set(file.path, new Map());
      passed.get(file.path)!.set(imported.local, symbol.file);
    }
  }
  const through = new Map<string, Set<string>>();
  const used = new Map<string, Set<string>>();
  const mark = (facade: string, by: string, name: string) => {
    if (!through.has(facade)) through.set(facade, new Set());
    through.get(facade)!.add(by);
    if (!used.has(facade)) used.set(facade, new Set());
    used.get(facade)!.add(name);
  };
  // An import resolves the same from every file of one folder: each module and name once per folder.
  const modules = new Map<string, string | null>();
  const wholes = new Map<string, string | null>();
  const facades = new Set(passed.keys());
  for (const file of files) {
    const dir = posix.dirname(file.path);
    for (const imported of file.scan.imports) {
      const at = `${dir}\0${imported.module}`;
      if (!modules.has(at)) modules.set(at, importedModuleFile(mapping.index, file, imported));
      const module = modules.get(at)!;
      if (!module || module === file.path) continue;
      // `from facade import x`: the module named is the facade, and the name one it passes on.
      if (imported.name !== null && imported.name !== "*" && passed.get(module)?.has(imported.name)) { mark(module, file.path, imported.name); continue; }
      // `from pkg import facade` or `import facade`, then `facade.x`: only when the module or name can be a facade.
      const named = `${at}\0${imported.name ?? ""}`;
      if (!wholes.has(named)) wholes.set(named, importedFile(mapping.index, file, imported));
      const whole = wholes.get(named)!;
      if (!whole || !facades.has(whole)) continue;
      const names = whole ? passed.get(whole) : undefined;
      if (!whole || whole === file.path || !names || importedSymbol(mapping.index, file, imported)) continue;
      for (const site of file.scan.referenceSites) {
        const [head, member] = site.text.split(".");
        if (head === imported.local && member && names.has(member)) mark(whole, file.path, member);
      }
    }
  }
  const out = new Map<string, { names: number; from: number; through: number }>();
  for (const [facade, by] of through) {
    const names = [...used.get(facade)!];
    out.set(facade, { names: names.length, from: new Set(names.map((name) => passed.get(facade)!.get(name)!)).size, through: by.size });
  }
  return out;
}

/** The order the parts are walked in: from where work starts to what nothing links. */
export const PART_ORDER: readonly SurveyPart["role"][] = ["control", "core", "shared", "periphery", "isolated"];

/** The parts of a source, from its file rows, its structure and its entries. Pure: the walk only chooses what to print. */
function surveyParts(files: readonly SurveyFile[], structure: SurveyStructure, entries: readonly SurveyEntry[], id: (path: string) => string): SurveyPart[] {
  const isolated = new Set(structure.isolated);
  const roleOf = (file: SurveyFile): SurveyPart["role"] | null => structure.roles[id(file.file)]?.role ?? (isolated.has(id(file.file)) ? "isolated" : null);
  return PART_ORDER.flatMap((role) => {
    const own = files.filter((file) => roleOf(file) === role);
    if (!own.length) return [];
    // A facade (it passes on names it imports) ranks by the files that import through it, not as if unused.
    const measure = (file: SurveyFile) => (role === "control" ? file.calls_into : role === "core" || role === "shared" ? Math.max(file.called_from, file.reexports?.through ?? 0) : file.lines);
    const ranked = [...own].sort((a, b) => measure(b) - measure(a) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    const paths = new Set(own.map((file) => id(file.file)));
    const coded = own.filter((file) => file.definitions > 0 && !file.bootstrap);
    return [{
      role, files: ranked.map((file) => file.file), lines: own.reduce((sum, file) => sum + file.lines, 0),
      entries: entries.filter((entry) => paths.has(entry.file)).length,
      raises: own.reduce((sum, file) => sum + file.raises.length, 0),
      tests: new Set(own.flatMap((file) => file.tests)).size,
      pal: { covered: coded.filter((file) => file.pal).length, coded: coded.length },
    }];
  });
}

export interface SurveySource {
  /** The structural parts, in walking order: what bare survey shows for a source larger than a first slice. */
  parts: SurveyPart[];
  /** The kinds the whole source refuses in (its code, whatever the scope), in the contract's order: a row names a
   * refusal's kind only when there are several. */
  refusal_kinds?: RefusalKind[];
  alias: string;
  language: string;
  /** Set when the source has several languages. */
  languages?: string[];
  path: string;
  /** The source's `tests` globs. */
  tests: string[];
  /** `refs`: distinct callers of the source's symbols, certain and name-only kept apart. */
  totals: { files: number; symbols: number; refs: { certain: number; name_only: number }; pal_files: number; covered_files: number };
  /** By path: the directory of each file relative to the source's `path`, `./` for files at its root. */
  modules: { path: string; files: number; symbols: number; pal_files: number; covered_files: number; uncovered?: string[] }[];
  /**
   * Functions, methods and classes with at least one certain caller, by distinct certain caller files descending (the
   * HUBS lens's order), then by certain callers, then symbol id. `name_only` counts the callers that reach the symbol
   * only by its member name; it is shown beside the certain count and never ranks.
   */
  hubs: SurveyHub[];
  /**
   * Member names defined in at least `COMMON_NAME_CLASSES` classes whose name-only sites outnumber their certain
   * ones (`get`, `id`): name-only matches against them say little, so they are grouped here, by name-only sites.
   */
  common_names: { name: string; classes: number; certain: number; name_only: number }[];
  /** AREAS: entry points grouped along certain calls, with their files, hubs, tests and PAL (see `survey-areas.ts`). */
  areas: SurveyAreas;
  /**
   * STRUCTURE: the file graph (certain references and resolved imports) with cycles collapsed, levels, and each
   * file's role from its reach (see `survey-structure.ts`). Files are `@alias/…`.
   */
  structure: SurveyStructure;
  /**
   * SUGGESTED FIRST SLICES: every area with code, ordered by its names with a sensitive word (most first), then by its
   * kinds of risk signal, then adoptable ones first (small and tested), then by raises, then by centrality (the other
   * files calling into it, as a share of the source), then smaller first, then by the test files that reach it (more
   * first), then by name. A slice inside another follows it (`inside`); the slices of one
   * shared file or of the core come last (`foundation`). Each says why. The order is for choosing what to map first
   * from the bottom up, not a statement of what matters to the business: the human and the agent choose.
   */
  slices: SurveySlice[];
  /** Risk signals per module, with their sources; per area they are on each area. */
  signals: SurveySignals;
  /**
   * Markers already written in the scope's code and the source's tests (`pal-intent:`, `pal-anchor:`, `pal-proof:`),
   * and the product files with intent or anchor markers no PAL file covers yet: capture drafts PAL from them.
   */
  markers: { intents: number; anchors: number; proofs: number; without_pal: string[]; distinct_intents?: number };
  /** Set when the one covered file is the bootstrap, which the source root map covers from `init` on. */
  covered_only_bootstrap?: true;
  /**
   * Where this source's PAL and its code disagree, by `status` worklist kind (`decl_missing`: declared, not in the
   * code), and the rules with no proof case: the facts `pal-cli status` lists one by one.
   */
  pal_differs?: { kind: string; count: number; names: string[] }[];
  unproven?: string[];
  /**
   * CONTAINERS: the packages the project's manifests declare that hold this source's files (the lang plugins'
   * `manifests`), with their declared entries, and the other containers each uses: `declared` in its manifest,
   * `seen` as a certain edge of the file graph. `propagation_cost` is per container when the source has several.
   */
  containers?: SurveyContainer[];
  /** `[survey] owners` of this source, in their order; absent when it has none. */
  owners?: SurveyOwner[];
  /**
   * Static test reach, not coverage: per file of the scope with a function, method or class, the test files that import it,
   * load it by its path, call into it (certainly, or by a name only one method has), or call one of its routes by path,
   * directly or through `depth` - 1 more certain calls, and how many of its symbols they reach. `match` is `name` when
   * only name-only matches reach the file.
   */
  test_reach: { depth: number; files: SurveyTestReach[] };
  /**
   * FILES: one row of facts per product file of the scope, by repository path: its lines and symbols, the files
   * that use it directly (a certain reference or a resolved import), the test files that reach it certainly and
   * those that reach it by a name only, its markers and PAL file, its outbound call sites by effect category (the
   * lang plugins' `effects`) and the names holding a sensitive word.
   */
  files: SurveyFile[];
  /** Files of the scope with a function, method or class that no test file imports or calls, by path. */
  untested: string[];
  /**
   * Files under the source's `path` that no language of the source reads, so PAL sees nothing in them. By
   * extension (`""` for none), each with its top directories; media and archives count together as `assets`.
   * `excluded` matched an `exclude` glob; `ignored` lists what a `.gitignore` ignores (a directory once).
   * Hidden files and directories are left out, and so are the folders the lang plugins name as their tools' output
   * (`ignoredDirectories`: `__pycache__`, `node_modules`).
   */
  not_scanned: SurveyNotScanned;
  /**
   * Functions, methods and classes of the scope with no reference from the source's product code: `entry` counts
   * those only a framework calls (ENTRY POINTS); the others are split below.
   */
  no_callers: { entry: number; language: number; unreferenced: number; not_followed: number };
  /**
   * No certain or name-only reference, no use in an annotation, a base or an import, and no framework or dynamic
   * site reaches them: candidates to check, never "dead" code. By file and position.
   */
  unreferenced: { symbol: string; file: string; range: [number, number]; kind: SymbolKind }[];
  /**
   * Functions and methods only tests call: no reference from the source's product code (certain or by name), no entry
   * runs them and no dynamic site reaches them, and a test calls them with certainty. Each with the test units that
   * call it directly and their test files. By file and position.
   */
  test_only?: { symbol: string; file: string; range: [number, number]; tests: number; test_files: string[] }[];
  /**
   * No reference, but a site may reach them in a way the scan cannot follow: `dynamic` (the lang plugin's
   * `dynamicAccess`: a member named in a string, a registering decorator, a method the language calls), `data` (a member
   * read through module-level data, `settings.issuer_url`) or `base` (a method of a class whose base is outside
   * the source, which may call it). `site` is the first such site.
   */
  not_followed: { symbol: string; file: string; range: [number, number]; kind: SymbolKind; reason: "dynamic" | "data" | "base"; language?: true;
    /** Reached by a site that names this definition (`@dynamic.target`: a registering decorator), not by a name in a string. */
    registered?: true; site: { file: string; line: number; text: string } }[];
  /** The frameworks the source names, in its `frameworks` order. */
  frameworks?: string[];
  /** Sources that name frameworks: what the frameworks call by themselves, by file and position. */
  entry_points?: SurveyEntry[];
  /** Per entry kind, how many entries: by count descending, then kind. */
  entry_kinds?: { kind: string; count: number }[];
  /** Each guard, and how many entries apply it: by entries descending, then guard. */
  guards?: { guard: string; entries: number }[];
  /**
   * A source that names no framework: its entry points are unknown. `suggest` lists the trusted framework plugins
   * whose `detectUse` matches the source; survey never guesses entries.
   */
  entry_points_unknown?: { reason: string; suggest: string[] };
  /** Per guard (a RUNS FIRST dependency), the raises it and what it calls can reach: said once, not per entry. */
  guard_raises?: { guard: string; raises: { file: string; line: number; in: string | null; text: string }[];
    /** The same refusals with their kind. */
    refusals: { file: string; line: number; in: string | null; text: string; kind: RefusalKind }[] }[];
  /** What a framework plugin could not do: a capture that names nothing (its file and line), or the plugin as a whole (line 0). */
  entry_warnings?: { file: string; line: number; framework: string; message: string }[];
  /** The source's templates, when a template engine reads them. */
  templates?: SurveyTemplates;
}

export interface SurveyFile {
  file: string;
  lines: number;
  symbols: number;
  used_by: string[];
  uses: string[];
  /** Other product files of the source whose code certainly calls or reads this file's code: its direct fan-in. */
  called_from: number;
  /** Other product files of the source whose code this file's code certainly calls or reads: its direct fan-out. */
  calls_into: number;
  /**
   * A file that passes on names it imports (a facade): `names`, those it imports from `from` other files of the source
   * that other product files import through it (`from facade import x`, or `facade.x` through an import of it), and
   * `through`, those files. Calls are credited to the defining files, so a facade's own measures may be 0: this says
   * its links. Set when another file imports through it.
   */
  reexports?: { names: number; from: number; through: number };
  /**
   * The error responses its code returns, as the framework plugin recognises them (`refusals`: a response class with
   * a status of 400 or more written in the code): refusals that are no raise. Each with its line and routine.
   */
  returns_error?: { line: number; in: string | null; text: string }[];
  /**
   * In a cycle of the file graph: the shortest loop through this file, as written (each step the import, certain
   * call or other use that links one file to the next); of equally short loops, the one that takes the first file by
   * path at each step.
   */
  loop?: LoopStep[];
  tests: string[];
  tests_by_name: string[];
  /** Functions, methods and classes it defines: a file of constants only (`__version__`) has none, and is no code to adopt. */
  definitions: number;
  /** Test functions that call its code directly with certainty (a helper's calls count): `<test file>::<unit>`. */
  test_functions?: string[];
  /**
   * Test functions that call none of its code but request, by its path, a route its code handles or guards (the
   * framework then runs that code): `<test file>::<unit>`.
   */
  test_requests?: string[];
  markers: { intents: number; anchors: number; proofs: number; distinct_intents?: number };
  pal: boolean;
  /** Call sites through an import of a library the lang plugin's `effects` lists, by the imported module: lines. */
  effects: Record<string, number[]>;
  sensitive: string[];
  /** Set for the source's bootstrap file, which the source root map covers from `init` on. */
  bootstrap?: true;
  /** Environment variables it reads by a literal name, with the first line (the lang plugin's `environmentReads`). */
  environment?: { name: string; line: number }[];
  /** Where the file raises or throws, line and first line of text, when the lang plugin captures them. */
  raises: { line: number; text: string; in: string | null; /** The entry points that can reach it, by label. */ entries?: string[];
    /** The middleware the framework runs around every request that reaches it too (its label and handler's place). */
    every_request?: { label: string; place: string }[];
    /** Test files that reach it and hold its message or the class it raises. */ tests_with_text?: string[];
    /** Other test files that reach it and name or assert only a class the source raises in several places. */ tests_with_class?: string[];
    /** Other test files that reach it and hold only its numeric code (409). */ tests_with_code?: string[];
    /**
     * The rule whose marker governs the line; with `rule_at: "caller"`, a certain call into its function from a marked
     * span; with `rule_at: "route"`, a route whose marked definition runs its function first (a guard).
     */ rule?: string; rule_at?: "caller" | "route";
    /** With `rule_at: "route"`: the other rules whose marked routes name the guard. */ also_rules?: string[] }[];
  /**
   * The same places as `raises`, each with its kind as the lang plugin states it (`raise`, `value` for an error value
   * returned, `abort`, `response`): `raises` holds every refusal too, under its older name, for one release.
   */
  refusals: { line: number; text: string; in: string | null; kind: RefusalKind }[];
}

export interface SurveyContainer {
  name: string;
  dir: string;
  manifest: string;
  files: number;
  member_of?: string;
  entries: { kind: string; name: string; target: string; file: string | null; handler: string | null }[];
  uses: { container: string; declared: boolean; seen: number }[];
  propagation_cost?: number;
}

export interface SurveyHub {
  symbol: string;
  file: string;
  range: [number, number];
  /** Distinct callers: certain ones, and those whose every site matches by name only. */
  certain: number;
  name_only: number;
  /** Distinct files of the certain callers. */
  files: number;
  sites: { certain: number; name_only: number };
  /**
   * The framework entries that reach it within 5 calls, on the impact view's walk (an entry runs its handler and
   * guards, then call sites in code, certain or by a name only one method has): the same number its impact view prints.
   * Computed for the hubs lens and the JSON (`hubEntries`).
   */
  entries?: number;
  /**
   * The middleware the framework runs around every request whose code reaches it within the same walk: by its label and
   * its handler's place. A count of entries leaves them out; this says every request reaches it through them.
   */
  every_request?: { label: string; place: string }[];
  /**
   * A routine the language marks not public whose certain callers lead, through other such routines of its file, to one
   * public routine only: that routine (path::name). The hubs lens by entries lists it under that routine.
   */
  via?: string;
  /**
   * Such a routine whose certain callers lead, through its file's routines not public, to several public routines of
   * its file and nowhere else: those routines (path::name), in place order. The hubs lens by entries lists it under the
   * first of them it shows, a helper of its file's public routines.
   */
  via_any?: string[];
  /** The raises written in its own body (not a routine defined inside it): where it refuses. */
  raises: number;
  /** The intents marked over its lines. */
  intents: number;
}

/** One of the project's named owners (`[survey] owners`): a symbol or a file, as written there. */
export interface SurveyOwner {
  owner: string;
  kind: "symbol" | "file";
  symbol?: string;
  file: string;
  /** Distinct callers from outside the owner: a file's are those from other files. */
  certain: number;
  name_only: number;
  /** Other product files that import it by name (a file owner: any of its symbols). */
  imported_by: number;
  /** Test files that reach it (`test_reach`, at the survey's depth). */
  tests: string[];
  /** Whether a PAL file covers its file, and for a symbol, the PAL declaration mapped to it. */
  pal: { covered: boolean; declaration?: string | null };
}

export interface ResolvedOwner {
  owner: string;
  path: string;
  /** The symbol id in `path`; absent for a file. */
  id?: string;
}

/**
 * `[survey] owners`, checked like any target: each is a real-code symbol or file. One that names nothing, or
 * something else (a PAL file, an intent, a directory), is a warning, and survey leaves it out.
 */
export function surveyOwners(mapping: Mapping): { owners: ResolvedOwner[]; warnings: string[] } {
  const owners: ResolvedOwner[] = [];
  const warnings: string[] = [];
  for (const owner of mapping.workspace.config?.survey?.owners ?? []) {
    const target = resolveTarget(mapping, owner);
    if ("problem" in target) warnings.push(`[survey] owners: \`${owner}\` names no symbol or file: ${target.problem}`);
    else if (target.kind === "symbol") owners.push({ owner, path: target.path, id: target.symbol.id });
    else if (target.kind === "path" && !target.dir) owners.push({ owner, path: target.path });
    else warnings.push(`[survey] owners: \`${owner}\` is ${target.kind === "path" ? "a directory" : target.kind === "pal" ? "a PAL file" : target.kind === "intent" ? "an intent" : "a line"}; an owner is a real-code symbol or file.`);
  }
  return { owners, warnings };
}

/** A suggested first slice holds at most this many files. */
export const ADOPTABLE_FILES = 12;

export interface SurveySlice {
  area: string;
  name: string;
  /** At most `ADOPTABLE_FILES` files, and reached by a test: ranked before larger or untested areas of equal risk. */
  adoptable: boolean;
  files: number;
  /** Kinds of risk signal: guarded, raises, outbound effects, sensitive names, churn. */
  signals: number;
  /** Raise or throw statements in its files. */
  raises: number;
  /** The other files with a certain call into its code (`called_from`), as a share of the source's files in the graph. */
  centrality: number;
  /** Other files of the source whose code certainly calls or names its code: the area's `called_from`. */
  called_from: number;
  tests: number;
  /** Names in its files that hold a sensitive word (the area's `signals.sensitive`). */
  sensitive: number;
  /**
   * A slice whose files all lie in another's (`migration/stats` in `migration`): the area id of the ranked slice it is
   * listed under, which comes right before it. Such a slice is not ranked of its own.
   */
  inside?: string;
  /** A slice of one shared file or of the core cycle (the area's `foundation`): counted apart, after the ranked ones. */
  foundation?: "core" | "shared";
  why: string[];
}

/**
 * The areas in suggested adoption order, with the reasons: the ranked slices first, each followed by the slices that
 * lie inside it (a group is placed by the better of its slices), then the slices of one shared file or of the core.
 */
function suggestedSlices(areas: SurveyAreas, depth: number, total: number, keep: (area: SurveyArea) => boolean): SurveySlice[] {
  const ranked = rankedSlices(areas.areas.filter(keep), depth, total);
  const pathsOf = (id: string) => new Set(areas.areas.find((area) => area.id === id)?.files.flatMap((dir) => dir.files.map((name) => `${dir.dir}${name}`)) ?? []);
  const own = ranked.filter((slice) => !slice.foundation);
  const files = new Map(own.map((slice) => [slice.area, pathsOf(slice.area)]));
  // Inside another: every file of it is one of the other's, and the other is larger (or as large and ranked first).
  const within = (a: SurveySlice, b: SurveySlice) => {
    const x = files.get(a.area)!, y = files.get(b.area)!;
    return a !== b && x.size <= y.size && [...x].every((path) => y.has(path)) && (x.size < y.size || own.indexOf(b) < own.indexOf(a));
  };
  const top = own.filter((slice) => !own.some((other) => within(slice, other)));
  // Under the smallest ranked slice it lies in, ties by rank.
  for (const slice of own) {
    if (top.includes(slice)) continue;
    const parent = top.filter((other) => within(slice, other)).sort((a, b) => files.get(a.area)!.size - files.get(b.area)!.size || own.indexOf(a) - own.indexOf(b))[0]!;
    slice.inside = parent.area;
  }
  // A group (a slice and those inside it) is placed by the first of them in the order.
  const first = new Map(top.map((slice) => [slice.area, own.indexOf(slice)]));
  for (const slice of own) if (slice.inside) first.set(slice.inside, Math.min(first.get(slice.inside)!, own.indexOf(slice)));
  const groups = [...top].sort((a, b) => first.get(a.area)! - first.get(b.area)!);
  return [...groups.flatMap((slice) => [slice, ...own.filter((one) => one.inside === slice.area)]), ...ranked.filter((slice) => slice.foundation)];
}

/** Every area as a slice, in the order of its kinds of risk signal, size and tests, raises, then the files calling into it. */
function rankedSlices(areas: readonly SurveyArea[], depth: number, total: number): SurveySlice[] {
  const short = (symbol: string) => symbol.slice(symbol.indexOf("::") + 2);
  return areas.map((area) => {
    const signals = area.signals;
    const effects = Object.keys(signals?.effects ?? {}).sort();
    // Outbound effects count as one kind, whatever their categories: a third library type is no extra risk.
    const kinds = Number((signals?.guarded.entries ?? 0) > 0) + Number(effects.length > 0) + Number((signals?.sensitive ?? 0) > 0) + Number((signals?.churn ?? 0) > 0)
      + Number((signals?.raises ?? 0) > 0);
    const centrality = total ? area.called_from / total : 0;
    const why = [
      ...(signals?.guarded.entries ? [`behind ${signals.guarded.guards.slice(0, 2).map(short).join(", ")} (runs first)`] : []),
      ...(signals?.raises ? [`${signals.raises} refusal${signals.raises === 1 ? "" : "s"}${signals.raises_in ? ` (${signals.raises_in.raises === signals.raises ? "all" : signals.raises_in.raises} in ${signals.raises_in.in})` : ""}`] : []),
      ...(effects.length ? [`${effects.join(" and ")} calls`] : []),
      ...(signals?.sensitive ? [`${signals.sensitive} name${signals.sensitive === 1 ? "" : "s"} with a sensitive word`] : []),
      ...(signals?.churn ? [`${signals.churn} recent commit${signals.churn === 1 ? "" : "s"}`] : []),
      // A count of files, not a share, and checkable: the other files with a certain call into its code, as a file's
      // CALLED FROM counts them for one file.
      ...(area.called_from ? [`called from ${area.called_from} ${area.called_from === 1 ? "file" : "files"} outside it`] : []),
      // Counted as FILES counts them: certain links, the rest by name.
      ...(() => {
        const certain = Math.min(area.certain_tests, area.tests.length);
        const byName = area.tests.length - certain;
        const extra = byName ? ` (+${byName} by name)` : "";
        return [certain === 1 ? `1 test file reaches it${extra}` : certain ? `${certain} test files reach it${extra}` : byName ? `no test reaches it within ${depth} certain calls (+${byName} by name)` : "no test reaches it"];
      })(),
    ];
    const files = area.files.reduce((sum, dir) => sum + dir.files.length, 0);
    // A first slice a human can review in one sitting: small enough, and with a test that reaches it.
    const adoptable = files <= ADOPTABLE_FILES && area.tests.length > 0;
    if (files > ADOPTABLE_FILES) why.push(`large: ${files} files, split it or start smaller`);
    return { area: area.id, name: area.name, signals: kinds, adoptable, centrality, called_from: area.called_from, tests: area.tests.length, sensitive: signals?.sensitive ?? 0,
      files, raises: signals?.raises ?? 0, ...(area.foundation ? { foundation: area.foundation } : {}), why };
  // First what the adopt guide maps first: the slices holding the most names with a sensitive word (sign-in, roles,
  // secrets); then the risk signals.
  }).sort((a, b) => b.sensitive - a.sensitive || b.signals - a.signals || Number(b.adoptable) - Number(a.adoptable)
    // Then where the code refuses more: raises are where its rules are enforced.
    || b.raises - a.raises
    // Then central: an area more of the source's files call into; then the smaller one, which a reviewer reads first.
    || b.centrality - a.centrality || a.files - b.files || b.tests - a.tests || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Words that mark sensitive data in a name, when `[survey] sensitive` gives none: generic, not a language's. */
export const SENSITIVE_DEFAULT: readonly string[] = ["token", "secret", "cookie", "password"];
/** The churn window, in days. */
export const CHURN_DAYS = 90;

/** Risk signals per module: listed with their reasons, never a score. Sorted by how many signals a module has. */
export interface SurveySignals {
  sources: {
    guarded: string;
    effects: string;
    sensitive: string;
    /** `null` when churn was not asked for (`--churn`) or Git is not available: churn is left out. */
    churn: string | null;
    /** Set when `--churn` was asked for and no Git history could be read. */
    churn_note?: string;
  };
  modules: {
    file: string;
    /** Guards of the entry points whose area reaches this module. */
    guarded: string[];
    effects: Record<string, number>;
    sensitive: string[];
    churn: number | null;
  }[];
}

export interface SurveyNotScanned {
  files: number;
  by_extension: { extension: string; files: number; dirs: { dir: string; files: number }[] }[];
  assets: { files: number; extensions: { extension: string; files: number }[] };
  excluded: { files: number; dirs: { dir: string; files: number }[] };
  ignored: string[];
}

/**
 * Media and archive extensions, which no language reads: images, fonts, audio, video and archives. A short
 * generic list, not a language.
 */
export const ASSET_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".bmp", ".tif", ".tiff", ".avif", ".heic",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac",
  ".mp4", ".webm", ".mov", ".avi", ".mkv",
  ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".jar", ".pdf",
]);

/** NOT SCANNED for one source: what lies under its `path` that the catalog does not hold. */
function notScanned(mapping: Mapping, source: Source, inScope: (path: string) => boolean, read: ReadonlySet<string> = new Set()): SurveyNotScanned {
  const hidden = (path: string) => posix.basename(path).startsWith(".");
  // The folders the source's languages' tools write (the lang plugins' `ignoredDirectories`: a cache such as
  // `__pycache__`, installed packages): no source of the project, never listed.
  const config = mapping.workspace.config;
  const tooling = config ? ignoredDirectories(source.languages, pluginPins(config).lang, mapping.workspace.root) : new Set<string>();
  const { files, ignored } = mapping.workspace.tree.walkAll(source.path, (path) => hidden(path) || tooling.has(posix.basename(path)));
  const top = (path: string) => {
    const parts = relative(source, path).split("/");
    return parts.length > 1 ? `${parts[0]}/` : "./";
  };
  const tallyDirs = (paths: readonly string[]) => [...paths.reduce((counts, path) => counts.set(top(path), (counts.get(top(path)) ?? 0) + 1), new Map<string, number>())]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([dir, count]) => ({ dir, files: count }));
  const byExtension = new Map<string, string[]>();
  const assets = new Map<string, number>();
  const excluded: string[] = [];
  let total = 0;
  for (const path of files) {
    // PAL's own files (the .pal mirror, pal.toml) are no source a language plugin should read.
    if (hidden(path) || mapping.catalog.has(path) || read.has(path) || !inScope(path) || path.endsWith(".pal") || posix.basename(path) === "pal.toml") continue;
    total += 1;
    if (source.exclude.some((glob) => excludedBy(path, glob))) { excluded.push(path); continue; }
    const extension = posix.extname(path).toLowerCase();
    if (ASSET_EXTENSIONS.has(extension)) assets.set(extension, (assets.get(extension) ?? 0) + 1);
    else byExtension.set(extension, [...byExtension.get(extension) ?? [], path]);
  }
  return {
    files: total,
    by_extension: [...byExtension].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))
      .map(([extension, paths]) => ({ extension, files: paths.length, dirs: tallyDirs(paths) })),
    assets: { files: [...assets.values()].reduce((sum, n) => sum + n, 0), extensions: [...assets].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([extension, n]) => ({ extension, files: n })) },
    excluded: { files: excluded.length, dirs: tallyDirs(excluded) },
    ignored: ignored.filter((path) => !hidden(path.replace(/\/$/, "")) && inScope(path.replace(/\/$/, ""))).map((path) => codeFile(mapping, path)),
  };
}

export interface SurveyTestReach {
  file: string;
  tests: string[];
  symbols: { certain: number; name_only: number };
  match: "certain" | "name";
}

export interface SurveyEntry {
  framework: string;
  kind: string;
  label: string;
  /** What the framework itself calls the entry (a route's name, a command's), when it gives one. */
  name?: string;
  method?: string;
  path?: string;
  handler: string | null;
  /** The guards that run first (the dependencies), in the plugin's order; checks of what the handler takes are apart. */
  guards: string[];
  /** What runs first on what the handler takes, not a guard (a body validator), with the kind the framework plugin gives. */
  checks?: { symbol: string; kind: string; file: string; line: number }[];
  file: string;
  line: number;
  /** The handler's own line, when it is defined in the entry's file at another line. */
  handler_line?: number;
  /**
   * When no test reaches it: the test files whose test functions call what its handler calls with certainty, each with
   * how many such test functions, the most first. The tests nearest the entry, not tests of it.
   */
  nearest_tests?: { file: string; tests: number }[];
  /** Test files that reach its handler (by path for a route, else by certain calls), at the survey's depth. */
  tests?: string[];
  /** Raises and throws in its handler and what it calls with certainty, at the survey's depth, not reached through a guard: where it refuses. */
  raises?: { file: string; line: number; in: string | null; text: string }[];
  /** The same refusals with their kind (`raise`, `value`, `abort`, `response`): `raises` holds them too, for one release. */
  refusals?: { file: string; line: number; in: string | null; text: string; kind: RefusalKind }[];
  /** Call sites in its handler that match by name only: the raises list does not follow them (`service(request).revoke()`). */
  name_only_calls?: number;
  /** Call sites in its handler that match only by a name built-in types also have (`payload.get`), counted apart. */
  builtin_name_calls?: number;
  /**
   * The templates its handler renders, in its body or within 4 certain calls (nearest first, each once): the template,
   * where the render is written and the routines on the way.
   */
  renders?: { template: string; file: string; line: number; via: string[] }[];
  /** Where its handler, or what it calls within 4 certain calls, redirects: a literal path matched to one entry, or several, or none; or built at run time. */
  redirects?: { path: string; file: string; line: number; to: string[]; built?: true }[];
  /** Module-level sets of string literals in code that hold its path or a prefix of it, as written. */
  named_in?: { file: string; line: number; name: string; value: string }[];
  /** Text files no plugin reads that hold its path (up to 3 here; `mentions` counts them all). */
  mentioned_in?: { file: string; line: number }[];
  mentions?: number;
  /** How many text files name it, and how many of its family's entries the first of them names (of how many). */
  mentioned_files?: number;
  family_named?: { named: number; of: number };
  /**
   * A route of a source whose templates are read: the links PAL holds that request its path, certain (a literal path
   * matched to it alone) and as one of several candidates; both 0: nothing of this source requests it (tests apart).
   */
  requested?: { certain: number; candidate: number;
    /** The bridge links into it (a declared bridge matched a site to it alone; never certain): how many, and the first, its site and its bridge. */
    bridge?: { links: number; file: string; line: number; name: string; declared: string } };
}

/** What the template engines of a source read: the templates, how they are linked, and what is not followed. */
export interface SurveyTemplates {
  engines: string[];
  /** The folders template names resolve under, as the code writes them. */
  roots: string[];
  files: number;
  /** Templates a render in code names, and those another template pulls in; `neither`: none of the two. */
  rendered: number;
  pulled: number;
  neither: string[];
  renders: { sites: number; resolved: number; built: { file: string; line: number; text: string }[]; unresolved: { file: string; line: number; name: string }[] };
  /** Routes that render a template within 4 certain calls, of all routes. */
  routes_rendering: number;
  routes: number;
  /** By kind (form, link, fetch, redirect, handed): all, matched to one entry, to several, to none, built at run time. */
  /** `by_name`: of `all`, those written by an entry's name, matched to the entries the framework gives that name. */
  requests: { kind: string; all: number; one: number; several: number; none: number; built: number; by_order?: number; by_name?: number }[];
  /** Literal requests no entry matches, each with its place; `near`: an entry whose path differs only by a trailing slash. */
  /** Links that reach no entry: by a literal path no entry has, or (`name`) by an entry's name no entry has. */
  unmatched: { file: string; line: number; kind: string; method: string | null; path: string; name?: string; near?: string }[];
  /** Literal requests several entries match: candidates, none certain. */
  several: { file: string; line: number; kind: string; method: string | null; path: string; entries: string[] }[];
  /** Requests and redirects whose path is built at run time, each with its place. */
  built: { file: string; line: number; kind: string; path: string }[];
  rows: { file: string; lines: number; rendered_by: number; pulled_by: number; pulls: number; requests: number }[];
  /** Literal path sets in code: the binding, its place, and the entries it names. */
  path_sets: { file: string; line: number; name: string; values: number; entries: number }[];
  /**
   * The scripts and stylesheets the templates load by a literal path: the template and line, what, and the one file of
   * the source whose path ends with it, if one does, with whether a plugin reads it.
   */
  loads?: { template: string; line: number; kind: string; path: string; file?: string; read?: boolean }[];
}

export type { LoopStep } from "./survey-structure.js";

/** What a survey covers: every source, one source, or the files under a directory. */
export type SurveyScope = { kind: "all" } | { kind: "source"; alias: string } | { kind: "dir"; path: string };

const ROOT_KINDS = new Set<SymbolKind>(["function", "method", "class"]);
/** A member name defined in this many classes or more, and matched by name more than with certainty, is a common name. */
export const COMMON_NAME_CLASSES = 3;
const MEMBER_KINDS = new Set<SymbolKind>(["method", "field"]);
/** The kinds a raise or throw names as what it raises (a class or an interface of the source): what a refusal's text is matched against, not what owns members. */
const RAISED_KINDS = new Set<SymbolKind>(["class", "interface"]);
const CALLABLE_KINDS = new Set<SymbolKind>(["function", "method"]);
const DATA_KINDS = new Set<SymbolKind>(["variable", "field"]);
/** Which written fact names a link between two files first: an import, then a certain call, then any other use. */
const LINK_ORDER: Record<LoopStep["kind"], number> = { import: 0, call: 1, use: 2 };
/** The referrer id of a file's top-level code. */
const MODULE = "(module)";

interface Reach {
  certain: Set<string>;
  name: Set<string>;
  sites: { certain: number; name_only: number };
}

export interface SurveyOptions {
  /** `[survey] owners`, resolved: see `surveyOwners`. */
  owners?: readonly ResolvedOwner[];
  /** By source alias: the framework plugins that look used and are not named (`init`'s `detectUse` check). */
  suggestedFrameworks?: ReadonlyMap<string, readonly string[]>;
  /** Read Git history for the churn signal (`survey --churn`). Off by default. */
  churn?: boolean;
  /** Test reach: 1 counts what tests call directly; each more follows one more certain call. Default 1. */
  depth?: number;
  /** Count for each hub the entries that reach it (the hubs lens and the JSON): it reads the reference graph. */
  hubEntries?: boolean;
}

/**
 * The survey: per source, its non-test files with their PAL coverage, entry points, hubs by certain callers,
 * test reach, the files no language reads, and the code no reference reaches, split by why. Refs come from the
 * product files of the same source, from a symbol or a file's top-level code; a symbol does not refer to itself.
 */
export function survey(mapping: Mapping, scope: SurveyScope | readonly SurveyScope[], options: SurveyOptions = {}): SurveySource[] {
  const scopes = "kind" in scope ? [scope] : scope;
  const declared = declaredContainers(mapping);
  // PAL against the code, as status lists it; against itself as base, so only mismatches count, not review of changes.
  let worklist: ReturnType<typeof buildWorklist> | null = null;
  try { worklist = buildWorklist(mapping, mapping); } catch { worklist = null; }
  return (mapping.workspace.config?.sources ?? []).flatMap((source) => {
    // Files the language adapter names as test support (fixtures, helpers): PAL describes product code, so they are not counted.
    const support = (mapping.workspace.sourceAdapters.get(source.alias)?.all ?? []).flatMap((adapter) => adapter.testSupport ?? []);
    const all = [...mapping.catalog.values()].filter((file) => file.source === source.alias && !file.test &&
      !support.some((glob) => matchesGlob(file.path, glob)));
    const whole = scopes.some((scope) => scope.kind === "all" || (scope.kind === "source" && scope.alias === source.alias));
    const files = whole ? all : all.filter((file) => scopes.some((scope) =>
      scope.kind === "dir" && (scope.path === "." || file.path === scope.path || file.path.startsWith(`${scope.path}/`))));
    if (!whole && files.length === 0) return [];

    // Per target symbol: who refers to it, certainly or by name only. Per member name: its certain and name-only sites.
    const reach = new Map<string, Reach>();
    const byName = new Map<string, { certain: number; name_only: number }>();
    const reachOf = (target: string) => {
      let found = reach.get(target);
      if (!found) reach.set(target, found = { certain: new Set(), name: new Set(), sites: { certain: 0, name_only: 0 } });
      return found;
    };
    const uniqueCallers = new Map<string, Set<string>>();
    // The code called with certainty at least once (a property read through an attribute is not a call), and what the
    // frameworks run (handlers, what runs first).
    const calledTargets = new Set<string>();
    const frameworkRun = (() => { try { return frameworkCalled(mapping); } catch { return new Set<string>(); } })();
    // Outbound effects: call sites through an import the file's language plugin lists in `effects`, by category.
    const effectSites = new Map<string, Record<string, number>>();
    const effectLines = new Map<string, Record<string, number[]>>();
    // Each library's category, to list a file's effects in the order the plugin lists its categories.
    const effectCategory = new Map<string, string>();
    const effectOf = (file: CatalogFile, local: string): string | null => {
      const adapter = mapping.index.adapterFor(file.path);
      const effects = adapter?.effects;
      const imported = effects ? file.scan.imports.find((item) => item.local === local) : undefined;
      if (!effects || !imported) return null;
      for (const [category, patterns] of Object.entries(effects)) {
        if (patterns.some((pattern) => withinModule(adapter, imported.module, pattern))) return category;
      }
      return null;
    };
    // A site survey makes itself (a dotted site's head, a class's written base) is in no site table: it is resolved
    // once per file, routine, text and call, with the file's symbols read once, not once per site.
    const symbolsOf = new Map<string, Map<string, CodeSymbol>>();
    const madeRefs = new Map<string, SiteRef>();
    const madeSite = (file: CatalogFile, site: ReferenceSite): SiteRef => {
      const key = `${file.path}\0${site.in ?? ""}\0${site.call ? 1 : 0}\0${site.result ? 1 : 0}\0${site.text}`;
      let ref = madeRefs.get(key);
      if (ref) return ref;
      let symbols = symbolsOf.get(file.path);
      if (!symbols) symbolsOf.set(file.path, symbols = new Map(file.scan.symbols.map((symbol) => [symbol.id, symbol])));
      madeRefs.set(key, ref = siteRefs(mapping.index, file, site, symbols));
      return ref;
    };
    // Reads through data whose member no reference follows (`settings.issuer_url`), by member name: the first site.
    const dataReads = new Map<string, { file: string; line: number; text: string }>();
    const headUses: [string, string][] = [];
    // Where each file-to-file link is written, for the loops of a cycle: an import that makes it first, else its first
    // certain call, else its first other use (a read, a type, a base), each by its first line in the file.
    const linkPlaces = new Map<string, { line: number; kind: LoopStep["kind"] }>();
    const placeLink = (from: string, to: string, line: number, kind: LoopStep["kind"]) => {
      if (from === to) return;
      const key = `${from}\0${to}`;
      const known = linkPlaces.get(key);
      if (!known || LINK_ORDER[kind] < LINK_ORDER[known.kind] || (kind === known.kind && line < known.line)) linkPlaces.set(key, { line, kind });
    };
    for (const file of all) {
      for (const site of file.scan.referenceSites) {
        let ref = siteRefs(mapping.index, file, site);
        // A read through data resolved to its head (`ACTION_SPECS.items()`) is a use of the head, not a call of it.
        let viaHead = false;
        // A read through data (`ACTION_SPECS.items()`): the member is not followed, but the head is a certain use of it.
        // A method called through data (`app.state.store.get()`) matches by name, and the head is still used.
        if (ref.kind !== "certain" && site.text.includes(".")) {
          const head = madeSite(file, { ...site, text: site.text.slice(0, site.text.indexOf(".")), call: true, args: [] });
          if (head.kind === "certain" && head.targets.every((target) => DATA_KINDS.has(mapping.index.symbol(target)?.symbol.kind ?? "function"))) {
            if (ref.kind === "none") {
              ref = head;
              viaHead = true;
              const member = site.text.split(".")[1]!;
              if (!dataReads.has(member)) dataReads.set(member, { file: file.path, line: site.position.line, text: site.text });
            } else for (const target of head.targets) {
              headUses.push([`${target.file}#${target.id}`, `${file.path}#${site.in ?? MODULE}`]);
              placeLink(file.path, target.file, site.position.line, "use");
            }
          }
        }
        // A global the language provides (`fetch(url)`, `navigator.share()`), neither defined nor imported here.
        const global = ref.kind === "none" && site.call ? (() => {
          // The site's text is a dotted name (the contract's reference text): its head is the first name.
          const head = site.text.split(".")[0]!;
          const globals = mapping.index.adapterFor(file.path)?.globalEffects;
          return globals && !file.scan.imports.some((item) => item.local === head) && !file.scan.symbols.some((symbol) => symbol.name === head)
            ? Object.entries(globals).find(([, names]) => names.includes(head))?.[0] ? head : null : null;
        })() : null;
        if ((ref.kind === "external" || global) && site.call) {
          const local = ref.kind === "external" ? ref.local : global!;
          const category = ref.kind === "external" ? effectOf(file, local)
            : Object.entries(mapping.index.adapterFor(file.path)?.globalEffects ?? {}).find(([, names]) => names.includes(local))?.[0] ?? null;
          if (category) {
            // By the library the call goes through: a fact the reader can check at the line.
            const module = file.scan.imports.find((item) => item.local === local)?.module ?? local;
            const lines = effectLines.get(file.path) ?? {};
            effectCategory.set(module, category);
            if (!(lines[module] ??= []).includes(site.position.line)) lines[module]!.push(site.position.line);
            effectLines.set(file.path, lines);
            const counts = effectSites.get(file.path) ?? {};
            counts[category] = (counts[category] ?? 0) + 1;
            effectSites.set(file.path, counts);
          }
        }
        if (ref.kind !== "certain" && ref.kind !== "name-only") continue;
        // Top-level code refers too (`SPECS = {…: Spec(…)}`, a module-level decorator argument): the module is the referrer.
        const from = `${file.path}#${site.in ?? MODULE}`;
        const certain = ref.kind === "certain";
        if (!certain) {
          const name = site.text.slice(site.text.lastIndexOf(".") + 1);
          const counts = byName.get(name) ?? { certain: 0, name_only: 0 };
          counts.name_only += 1;
          byName.set(name, counts);
        }
        for (const target of new Set(ref.targets.map((item) => `${item.file}#${item.id}`))) {
          if (target === from || mapping.catalog.get(target.slice(0, target.indexOf("#")))?.source !== source.alias) continue;
          const found = reachOf(target);
          (certain ? found.certain : found.name).add(from);
          // A name only one method of the source has (`store.list` on a local object): areas follow it, as impact does.
          if (!certain && ref.targets.length === 1) {
            if (!uniqueCallers.has(target)) uniqueCallers.set(target, new Set());
            uniqueCallers.get(target)!.add(from);
          }
          found.sites[certain ? "certain" : "name_only"] += 1;
          if (certain && site.call) calledTargets.add(target);
          if (certain) placeLink(file.path, target.slice(0, target.indexOf("#")), site.position.line, site.call && !viaHead ? "call" : "use");
          if (certain) {
            const symbol = mapping.index.symbol({ file: target.slice(0, target.indexOf("#")), id: target.slice(target.indexOf("#") + 1) })?.symbol;
            if (symbol && MEMBER_KINDS.has(symbol.kind)) {
              const counts = byName.get(symbol.name) ?? { certain: 0, name_only: 0 };
              counts.certain += 1;
              byName.set(symbol.name, counts);
            }
          }
        }
      }
    }
    // A name bound to a call of a routine that returns a routine it defines holds that routine: a certain caller of it.
    for (const file of all) for (const alias of routineAliases(mapping.index, file)) {
      const target = `${alias.routine.file}#${alias.routine.id}`;
      if (mapping.catalog.get(alias.routine.file)?.source !== source.alias) continue;
      const found = reachOf(target);
      found.certain.add(`${alias.name.file}#${alias.name.id}`);
      found.sites.certain += 1;
    }
    // Which product files import each symbol by name: a use even where no call or dotted read shows (`SPECS[key]`).
    const importers = new Map<string, Set<string>>();
    for (const file of all) for (const imported of file.scan.imports) {
      const symbol = imported.name !== null && imported.name !== "*" ? importedSymbol(mapping.index, file, imported) : null;
      if (!symbol || symbol.file === file.path) continue;
      const key = `${symbol.file}#${symbol.id}`;
      if (!importers.has(key)) importers.set(key, new Set());
      importers.get(key)!.add(file.path);
      placeLink(file.path, symbol.file, imported.line, "import");
    }
    // A caller that also matches certainly is a certain caller only.
    for (const found of reach.values()) for (const from of found.certain) found.name.delete(from);

    // Uses that are no call or read, which only decide whether code is referenced at all: names in type annotations
    // (the lang plugin's typeSites), a class's written bases, and a by-name import from another file.
    const uses = new Map<string, Set<string>>();
    const use = (target: string, from: string) => {
      if (target === from || mapping.catalog.get(target.slice(0, target.indexOf("#")))?.source !== source.alias) return;
      if (!uses.has(target)) uses.set(target, new Set());
      uses.get(target)!.add(from);
    };
    for (const file of all) {
      for (const site of file.scan.typeSites ?? []) {
        const ref = siteRefs(mapping.index, file, site);
        if (ref.kind === "certain") for (const target of ref.targets) {
          use(`${target.file}#${target.id}`, `${file.path}#${site.in ?? MODULE}`);
          placeLink(file.path, target.file, site.position.line, "use");
        }
      }
      for (const symbol of file.scan.symbols) {
        for (const base of symbol.bases) {
          const ref = madeSite(file, { in: symbol.id, text: base, position: symbol.range.start, end: symbol.range.start, call: true, args: [] });
          if (ref.kind === "certain") for (const target of ref.targets) {
            use(`${target.file}#${target.id}`, `${file.path}#${symbol.id}`);
            placeLink(file.path, target.file, symbol.range.start.line, "use");
          }
        }
      }
    }
    for (const [target, from] of importers) for (const path of from) use(target, `${path}#${MODULE}`);
    for (const [target, from] of headUses) use(target, from);
    // A product file named by its path in a string (`Path(__file__).with_name("terminal_child.py")`, a script run as
    // a subprocess): the naming file uses it.
    for (const file of all) for (const site of file.scan.referenceSites) for (const arg of site.call ? site.args : []) {
      const written = stringValue(mapping.index.adapterFor(file.path), arg);
      if (!written || !/^[\w./-]+\.[A-Za-z0-9]+$/.test(written)) continue;
      const candidates = [posix.normalize(posix.join(posix.dirname(file.path), written)), posix.normalize(written.replace(/^\/+/, "")),
        posix.normalize(posix.join(source.path, written.replace(/^\/+/, "")))];
      const hit = candidates.find((path) => path !== file.path && mapping.catalog.get(path)?.source === source.alias && !mapping.catalog.get(path)!.test);
      if (hit) {
        use(`${hit}#${MODULE}`, `${file.path}#${site.in ?? MODULE}`);
        placeLink(file.path, hit, site.position.line, "use");
      }
    }
    // A top-level definition named elsewhere in its own file (passed as a value: `register(listing)`) is used there.
    for (const file of all) {
      const topLevel = new Map(file.scan.symbols.filter((symbol) => symbol.parent === null).map((symbol) => [symbol.name, symbol]));
      for (const name of file.scan.ownNames ?? []) {
        const symbol = topLevel.get(name.text);
        if (symbol) use(`${file.path}#${symbol.id}`, `${file.path}#${MODULE}`);
      }
    }
    // A component template's bindings (an event handler naming `addTodo`) and native components use what they name.
    const templateUses = new Map<string, Set<string>>();
    // A whole module imported by default (`import ExportButton from "./ExportButton.widget"`, a component file) names
    // no symbol: areas walk from the importer's top level into that file's top level.
    for (const file of all) for (const imported of file.scan.imports) {
      if (imported.name !== "default" && imported.name !== null) continue;
      if (importedSymbol(mapping.index, file, imported)) continue;
      const path = importedModuleFile(mapping.index, file, imported);
      if (!path || path === file.path || mapping.catalog.get(path)?.source !== source.alias) continue;
      const key = `${path}#${MODULE}`;
      if (!templateUses.has(key)) templateUses.set(key, new Set());
      templateUses.get(key)!.add(`${file.path}#${MODULE}`);
    }
    const native = nativeUses(mapping, source.alias);
    for (const file of all) {
      for (const { binding, target, ...where } of [...file.scan.componentReferences ?? [], ...native.byFile[file.path] ?? []]) {
        const to = "symbol" in target ? { file: file.path, id: target.symbol } : importedSymbol(mapping.index, file, target.imported);
        if (!to) continue;
        use(`${to.file}#${to.id}`, `${file.path}#template:${binding.position.line}:${binding.position.col}`);
        // A binding in a separate template file is written there: the component's own file names it by its import.
        if (!("file" in where) || !where.file || where.file === file.path) placeLink(file.path, to.file, binding.position.line, "use");
        else if ("imported" in target) placeLink(file.path, to.file, target.imported.line, "import");
        // Areas walk a component's template as its file's top level: what it names is reached from there.
        if (!templateUses.has(`${to.file}#${to.id}`)) templateUses.set(`${to.file}#${to.id}`, new Set());
        templateUses.get(`${to.file}#${to.id}`)!.add(`${file.path}#${MODULE}`);
      }
    }

    const inScope = new Set(files.map((file) => file.path));
    const pals = mapping.workspace.files.filter((pal) => pal.source === source.alias && inScope.has(pal.covers ?? pal.expected ?? ""));
    const modules = new Map<string, SurveySource["modules"][number]>();
    const moduleOf = (path: string) => {
      const dir = posix.dirname(relative(source, path));
      const key = dir === "." ? "./" : `${dir}/`;
      if (!modules.has(key)) modules.set(key, { path: key, files: 0, symbols: 0, pal_files: 0, covered_files: 0 });
      return modules.get(key)!;
    };
    for (const file of files) {
      const module = moduleOf(file.path);
      module.files += 1;
      module.symbols += file.scan.symbols.length;
      if (mapping.index.coveringPal.has(file.path)) module.covered_files += 1;
      // An empty file (a package __init__.py) has nothing to describe.
      else if (file.scan.symbols.length) (module.uncovered ??= []).push(codeFile(mapping, file.path));
    }
    for (const pal of pals) moduleOf(pal.covers ?? pal.expected!).pal_files += 1;

    const framed = mapping.workspace.frameworks?.has(source.alias) === true;
    const found = framed ? entryPoints(mapping) : null;
    // Program mains come from the lang plugins, with or without a framework.
    // The containers holding this source's files, and the entries their manifests declare in it.
    const holding = new Map<Container, string[]>();
    for (const file of all) {
      const container = containerOf(declared, file.path);
      if (container) holding.set(container, [...holding.get(container) ?? [], file.path]);
    }
    const manifestEntries: EntryPoint[] = [...holding.keys()].flatMap((container) => container.entries.flatMap((entry) => {
      const file = entry.file === null ? undefined : mapping.catalog.get(entry.file);
      if (!file || file.source !== source.alias || file.test) return [];
      const symbol = entry.handler ? file.scan.symbols.find((one) => one.id === entry.handler!.id) : undefined;
      const range = symbol?.range ?? { start: { line: 1, col: 0 }, end: { line: 1, col: 0 } };
      return [{ source: source.alias, framework: "manifest", kind: entry.kind, label: `${entry.name} (${posix.basename(container.manifest)})`,
        handler: entry.handler ?? { file: file.path, id: MODULE_REFERRER }, guards: [], file: file.path, range }];
    }));
    // A program its manifest declares and its main block are one entry: the manifest's name joins the main's label.
    const own: EntryPoint[] = [...(found?.entries ?? []).filter((entry) => entry.source === source.alias), ...mainEntries(mapping, source.alias)];
    for (const entry of manifestEntries) {
      const main = own.find((one) => source.languages.includes(one.framework) && one.kind === entry.kind && one.handler?.file === entry.handler?.file && one.handler?.id === entry.handler?.id);
      if (main) main.label = `${main.label} · ${entry.label}`;
      else own.push(entry);
    }
    const listed = framed || own.length > 0;
    const entries = own.filter((entry) => inScope.has(entry.file));
    const called = new Set(own.flatMap((entry) => [entry.handler, ...entry.guards]).flatMap((ref) => ref ? [`${ref.file}#${ref.id}`] : []));
    const located = (path: string, symbol: CodeSymbol) => ({ symbol: symbolId(mapping, path, symbol.id), file: codeFile(mapping, path), range: [symbol.range.start.line, symbol.range.end.line] as [number, number] });
    const hubs: SurveyHub[] = [];
    // What each hub decides and how far it is felt: the entries that reach it (the impact view's walk), its own raises,
    // the intents marked over it.
    let hubEntries: Map<string, number> | null = null;
    try { hubEntries = framed && options.hubEntries ? entriesWithin(mapping, source.alias, ENTRY_DEPTH) : null; } catch { hubEntries = null; }
    let everyRequest: ReturnType<typeof middlewareWithin> | null = null;
    try { everyRequest = framed && options.hubEntries ? middlewareWithin(mapping, source.alias, ENTRY_DEPTH) : null; } catch { everyRequest = null; }
    // A routine not public reached only through one public routine of its file (its own helpers between): that routine.
    const viaOf = (path: string, symbol: CodeSymbol): string | null => {
      const all = viasOf(path, symbol);
      return all?.length === 1 ? all[0]! : null;
    };
    // Every public routine of its file a routine not public is reached through (its helpers between), when all its
    // certain callers stay in its file; `null` otherwise.
    const viasOf = (path: string, symbol: CodeSymbol): string[] | null => {
      if (symbol.public || !CALLABLE_KINDS.has(symbol.kind)) return null;
      const publics = new Set<string>();
      const seen = new Set<string>();
      let frontier = [`${path}#${symbol.id}`];
      while (frontier.length) {
        const next: string[] = [];
        for (const key of frontier) for (const from of reach.get(key)?.certain ?? []) {
          if (seen.has(from)) continue;
          seen.add(from);
          const fromPath = from.slice(0, from.indexOf("#"));
          const caller = fromPath === path ? mapping.index.symbol({ file: path, id: from.slice(from.indexOf("#") + 1) })?.symbol : undefined;
          if (!caller) return null;
          if (caller.public) publics.add(from);
          else next.push(from);
        }
        frontier = next;
      }
      if (!publics.size) return null;
      const line = (key: string) => mapping.index.symbol({ file: path, id: key.slice(key.indexOf("#") + 1) })?.symbol.range.start.line ?? 0;
      return [...publics].sort((a, b) => line(a) - line(b)).map((one) => symbolId(mapping, path, one.slice(one.indexOf("#") + 1)));
    };
    const markedSpans = new Map<string, { slug: string; start: number; end: number }[]>();
    for (const intent of mapping.intents.intents) for (const span of intent.spans) if (span.from === "marker") markedSpans.set(span.file, [...markedSpans.get(span.file) ?? [], { slug: intent.slug, start: span.start, end: span.end }]);
    const intentsOver = (path: string, start: number, end: number) => new Set((markedSpans.get(path) ?? []).filter((span) => span.start <= end && start <= span.end).map((span) => span.slug)).size;
    const unreferenced: SurveySource["unreferenced"] = [];
    const not_followed: SurveySource["not_followed"] = [];
    const refs = { certain: 0, name_only: 0 };
    const classesByName = new Map<string, Set<string>>();
    for (const file of files) {
      for (const symbol of file.scan.symbols) {
        if (MEMBER_KINDS.has(symbol.kind) && symbol.parent !== null) {
          if (!classesByName.has(symbol.name)) classesByName.set(symbol.name, new Set());
          classesByName.get(symbol.name)!.add(`${file.path}#${symbol.parent}`);
        }
        const key = `${file.path}#${symbol.id}`;
        const found = reach.get(key);
        refs.certain += found?.certain.size ?? 0;
        refs.name_only += found?.name.size ?? 0;
        // Hubs are code: a constant or enum member read everywhere (RiskLevel.HIGH) is data, not a central routine.
        if (found?.certain.size && ROOT_KINDS.has(symbol.kind)) {
          hubs.push({
            ...located(file.path, symbol), certain: found.certain.size, name_only: found.name.size,
            files: new Set([...found.certain].map((from) => from.slice(0, from.indexOf("#")))).size, sites: { ...found.sites },
            ...(hubEntries ? { entries: hubEntries.get(key) ?? 0 } : {}), ...(everyRequest?.get(key)?.length ? { every_request: everyRequest.get(key)! } : {}),
            ...(hubEntries && viaOf(file.path, symbol) ? { via: viaOf(file.path, symbol)! } : {}),
            ...(hubEntries && (viasOf(file.path, symbol)?.length ?? 0) > 1 ? { via_any: viasOf(file.path, symbol)! } : {}),
            raises: refusalsOf(file.scan).filter((one) => one.in === symbol.id).length,
            intents: intentsOver(file.path, symbol.range.start.line, symbol.range.end.line),
          });
        }
      }
    }

    // Code no reference reaches: a framework calls it (entry points), a dynamic site may reach it (not followed),
    // or no reference was found. A use of a member counts for the classes around it, from outside them.
    const referenced = new Set<string>();
    const outsideOf = (key: string, from: string) => from !== key && !from.startsWith(`${key}.`);
    for (const [key, found] of reach) if (found.certain.size || found.name.size) referenced.add(key);
    for (const key of uses.keys()) referenced.add(key);
    const lift = (key: string, from: Iterable<string>) => {
      const file = key.slice(0, key.indexOf("#"));
      for (let id = mapping.index.symbol({ file, id: key.slice(key.indexOf("#") + 1) })?.symbol.parent ?? null; id !== null;) {
        const parent = `${file}#${id}`;
        if ([...from].some((one) => outsideOf(parent, one))) referenced.add(parent);
        id = mapping.index.symbol({ file, id })?.symbol.parent ?? null;
      }
    };
    for (const [key, found] of reach) lift(key, found.certain);
    for (const [key, from] of uses) lift(key, from);
    const dynamic = dynamicSites(mapping, source.alias);
    const byTarget = new Map<string, DynamicSite>();
    const byDynamicName = new Map<string, DynamicSite>();
    for (const site of dynamic) {
      for (const target of site.targets) if (!byTarget.has(`${target.file}#${target.id}`)) byTarget.set(`${target.file}#${target.id}`, site);
      for (const name of site.names) if (!byDynamicName.has(name)) byDynamicName.set(name, site);
    }
    const externalBase = (file: CatalogFile, symbol: CodeSymbol): string | null => {
      const owner = symbol.kind === "method" && symbol.parent !== null ? file.scan.symbols.find((one) => one.id === symbol.parent) : undefined;
      if (!owner || !memberKinds(mapping.index.adapterFor(file.path)).has(owner.kind)) return null;
      return owner.bases.find((base) => madeSite(file, { in: owner.id, text: base, position: owner.range.start, end: owner.range.start, call: true, args: [] }).kind === "external") ?? null;
    };
    const site = (path: string, line: number, text: string) => ({ file: codeFile(mapping, path), line, text });
    let entryOnly = 0;
    let languageCalled = 0;
    for (const file of files) {
      for (const symbol of file.scan.symbols) {
        const key = `${file.path}#${symbol.id}`;
        if (!ROOT_KINDS.has(symbol.kind) || referenced.has(key)) continue;
        // A function nested in a function is its parent's (a dependency a factory returns): only the parent can reach it.
        const parent = symbol.parent === null ? undefined : file.scan.symbols.find((one) => one.id === symbol.parent);
        if (parent && CALLABLE_KINDS.has(parent.kind)) continue;
        // The bootstrap's top-level code is what the runtime starts: an entry, as a framework's handler is.
        if (called.has(key) || (file.path === source.bootstrap && symbol.parent === null)) { entryOnly += 1; continue; }
        const at = located(file.path, symbol);
        // A name in a string (`getattr(obj, "name")`) reads an attribute: it may reach a member, not a module's function.
        const target = byTarget.get(key);
        const reached = target ?? (MEMBER_KINDS.has(symbol.kind) ? byDynamicName.get(symbol.name) : undefined);
        const read = MEMBER_KINDS.has(symbol.kind) ? dataReads.get(symbol.name) : undefined;
        const base = reached || read ? null : externalBase(file, symbol);
        // A method the language calls by itself (a constructor, `__str__`) on a class the code uses is reached, not unknown.
        if (reached?.self && reached.file === file.path && parent && memberKinds(mapping.index.adapterFor(file.path)).has(parent.kind) && referenced.has(`${file.path}#${parent.id}`)) { languageCalled += 1; continue; }
        if (reached) not_followed.push({ ...at, kind: symbol.kind, reason: "dynamic", ...(reached.self ? { language: true as const } : target ? { registered: true as const } : {}), site: site(reached.file, reached.line, reached.text) });
        else if (read) not_followed.push({ ...at, kind: symbol.kind, reason: "data", site: site(read.file, read.line, read.text) });
        else if (base !== null) not_followed.push({ ...at, kind: symbol.kind, reason: "base", site: site(file.path, symbol.range.start.line, `a method of a class based on ${base}, outside the source`) });
        else unreferenced.push({ ...at, kind: symbol.kind });
      }
    }
    // One order wherever a source's hubs are listed (the HUBS lens and this JSON): the most caller files first.
    hubs.sort((a, b) => b.files - a.files || b.certain - a.certain || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
    const common_names = [...classesByName].flatMap(([name, classes]) => {
      const counts = byName.get(name);
      return classes.size >= COMMON_NAME_CLASSES && counts && counts.name_only > counts.certain
        ? [{ name, classes: classes.size, certain: counts.certain, name_only: counts.name_only }] : [];
    }).sort((a, b) => b.name_only - a.name_only || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const entryRows: SurveyEntry[] = entries.map((entry) => ({
      framework: entry.framework, kind: entry.kind, label: entry.label, ...(entry.name !== undefined ? { name: entry.name } : {}),
      ...(entry.http?.method !== undefined ? { method: entry.http.method } : {}), ...(entry.http?.path !== undefined ? { path: entry.http.path } : {}),
      handler: entry.handler ? symbolId(mapping, entry.handler.file, entry.handler.id) : null,
      guards: guardsOf(entry).map((guard) => symbolId(mapping, guard.file, guard.id)),
      ...(entry.checks?.length ? { checks: entry.checks.map((check) => ({ symbol: symbolId(mapping, check.file, check.id), kind: check.kind, file: codeFile(mapping, check.file), line: mapping.index.symbol(check)?.symbol.range.start.line ?? 0 })) } : {}),
      file: codeFile(mapping, entry.file), line: entry.range.start.line,
      // A handler defined elsewhere in the file (a script's `main`, called from its program block): its own line too.
      ...(() => {
        const at = entry.handler && entry.handler.file === entry.file ? mapping.catalog.get(entry.file)?.scan.symbols.find((symbol) => symbol.id === entry.handler!.id)?.range.start.line : undefined;
        return at !== undefined && at !== entry.range.start.line ? { handler_line: at } : {};
      })(),
    }));
    const tally = (values: readonly string[]) => [...values.reduce((counts, value) => counts.set(value, (counts.get(value) ?? 0) + 1), new Map<string, number>())]
      .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
    const suggest = options.suggestedFrameworks?.get(source.alias) ?? [];

    const depth = options.depth ?? 3;
    const callees = new Map<string, Set<string>>();
    for (const [target, found] of reach) for (const from of found.certain) {
      if (!callees.has(from)) callees.set(from, new Set());
      callees.get(from)!.add(target);
    }
    const { byFile: reached, bySymbol: testedBy, unitsBySymbol } = testReach(mapping, source.alias, callees, depth, framed ? (found?.entries ?? []).filter((entry) => entry.source === source.alias && entry.kind === "route") : [],
      (path) => support.some((glob) => matchesGlob(path, glob)));
    // Code only tests call: a function or method no product code refers to (certainly or by name), no entry runs and no
    // dynamic site reaches, that a test unit calls with certainty.
    const test_only: NonNullable<SurveySource["test_only"]> = [];
    for (const file of files) for (const symbol of file.scan.symbols) {
      if (!CALLABLE_KINDS.has(symbol.kind)) continue;
      const key = `${file.path}#${symbol.id}`;
      const known = reach.get(key);
      if (known?.certain.size || known?.name.size || called.has(key) || byTarget.has(key)) continue;
      const units = [...unitsBySymbol.get(key) ?? []].filter(([, one]) => !one.request);
      if (!units.length) continue;
      const testFiles = [...new Set(units.map(([unit]) => unit.slice(0, unit.indexOf("::"))))].sort();
      test_only.push({ ...located(file.path, symbol), tests: units.length, test_files: testFiles.map((path) => codeFile(mapping, path)) });
    }
    // What each certain caller calls: to walk from an entry's handler to the raises it can reach.
    const guardRaises = new Map<string, { file: string; line: number; in: string | null; text: string; kind: RefusalKind }[]>();
    const callsFrom = new Map<string, Set<string>>();
    for (const [target, found] of reach) for (const from of found.certain) callsFrom.set(from, (callsFrom.get(from) ?? new Set()).add(target));
    for (const [index, entry] of entries.entries()) {
      const tests = entry.handler ? [...testedBy.get(`${entry.handler.file}#${entry.handler.id}`) ?? []].sort() : [];
      if (tests.length) entryRows[index]!.tests = tests.map((path) => codeFile(mapping, path));
      // No test reaches it: the tests nearest it, those that call what its handler calls with certainty, by test file
      // with how many test functions there call such a routine directly.
      if (!tests.length && entry.handler) {
        const byTest = new Map<string, Set<string>>();
        // The nearest first: a test of a routine few others call (the handler's own service) before one of a helper
        // every file calls (a timestamp, an audit write); then the most test functions.
        const particular = new Map<string, number>();
        for (const callee of callees.get(`${entry.handler.file}#${entry.handler.id}`) ?? []) {
          const callers = reach.get(callee)?.certain.size ?? 0;
          for (const [unit, one] of unitsBySymbol.get(callee) ?? []) if (!one.request) {
            const test = unit.slice(0, unit.indexOf("::"));
            byTest.set(test, (byTest.get(test) ?? new Set()).add(unit));
            particular.set(test, Math.min(particular.get(test) ?? Infinity, callers));
          }
        }
        const near = [...byTest].map(([test, units]) => ({ file: codeFile(mapping, test), tests: units.size, callers: particular.get(test)! }))
          .sort((a, b) => a.callers - b.callers || b.tests - a.tests || (a.file < b.file ? -1 : 1)).map(({ file, tests: n }) => ({ file, tests: n }));
        if (near.length) entryRows[index]!.nearest_tests = near;
      }
      const walk = (start: string[]) => {
        const seen = new Set(start);
        let frontier = start;
        // The handler itself, then `depth` certain calls from it, as "within N certain calls" says.
        for (let level = 1; level <= depth && frontier.length; level++) {
          frontier = frontier.flatMap((key) => [...callsFrom.get(key) ?? []].filter((to) => !seen.has(to) && seen.add(to) !== undefined));
        }
        return seen;
      };
      // A guard's raises are said once per guard (guard_raises), not under every entry it runs before.
      // A check of what the handler takes (a body validator) is no guard: its raises are the entry's own, as the handler's.
      const guarded = walk(guardsOf(entry).map((one) => `${one.file}#${one.id}`));
      for (const guard of guardsOf(entry)) {
        const key = `${guard.file}#${guard.id}`;
        if (!guardRaises.has(key)) guardRaises.set(key, raisesIn(walk([key])));
      }
      const seen = new Set([...walk([...entry.handler ? [`${entry.handler.file}#${entry.handler.id}`] : [], ...(entry.checks ?? []).map((one) => `${one.file}#${one.id}`)])].filter((key) => !guarded.has(key)));
      if (entry.handler) {
        // The handler's own call sites, each once, as calls and context's CALLS count them.
        const home = mapping.catalog.get(entry.handler.file);
        const kinds = home ? callSites(mapping.index, home, entry.handler.id).map(({ site, ref }) => callClass(mapping.index, home, site, ref)) : [];
        const byName = kinds.filter((kind) => kind === "name-only").length;
        const builtin = kinds.filter((kind) => kind === "builtin-name").length;
        if (byName) entryRows[index]!.name_only_calls = byName;
        if (builtin) entryRows[index]!.builtin_name_calls = builtin;
      }
      const raised = raisesIn(seen);
      if (raised.length) Object.assign(entryRows[index]!, { raises: raised.map(({ kind: _, ...one }) => one), refusals: raised });
    }
    // Templates, redirects, literal path sets and text files that name the entries: hard links only.
    const templated = hasTemplates(mapping) && (mapping.workspace.templates?.has(source.alias) ?? false);
    let mentions: ReturnType<typeof docMentions> = [];
    try { mentions = framed ? docMentions(mapping) : []; } catch { mentions = []; }
    const facts = framed || templated ? templateFacts(mapping) : null;
    const labelOf = new Map((found?.entries ?? []).map((entry) => [entryKey(entry), entry.label]));
    const familySize = new Map<string, number>();
    for (const entry of entries) familySize.set(familyKey(entry, entry.http?.path), (familySize.get(familyKey(entry, entry.http?.path)) ?? 0) + 1);
    const byKey = new Map(entries.map((entry) => [entryKey(entry), entry]));
    // Links that name an entry as one of several candidates: it may be requested there.
    const candidateLinks = new Map<string, number>();
    if (facts) {
      const all = [...facts.templates.flatMap((one) => one.requests), ...facts.redirects, ...facts.renders.flatMap((one) => one.handed)];
      for (const link of all) if (link.entries.length > 1) for (const one of link.entries) candidateLinks.set(one, (candidateLinks.get(one) ?? 0) + 1);
    }
    // Per family, each text file and the entries of the family it names.
    const familyNamed = new Map<string, Map<string, Set<string>>>();
    for (const one of mentions) {
      const entry = byKey.get(one.entry);
      if (!entry) continue;
      const files = familyNamed.get(familyKey(entry, entry.http?.path)) ?? new Map<string, Set<string>>();
      files.set(one.file, (files.get(one.file) ?? new Set()).add(one.entry));
      familyNamed.set(familyKey(entry, entry.http?.path), files);
    }
    for (const [index, entry] of entries.entries()) {
      const row = entryRows[index]!;
      const key = entryKey(entry);
      if (entry.handler && facts) {
        const reached = reachedFrom(mapping, entry.handler, callsFrom, RENDER_DEPTH);
        const renders: NonNullable<SurveyEntry["renders"]> = [];
        for (const { render, via } of reached.renders) if (render.template && !renders.some((one) => one.template === codeFile(mapping, render.template!))) {
          renders.push({ template: codeFile(mapping, render.template), file: codeFile(mapping, render.file), line: render.line, via });
        }
        if (renders.length) row.renders = renders;
        const redirects = reached.redirects.map(({ redirect }) => ({ path: redirect.path, file: codeFile(mapping, redirect.file), line: redirect.line, to: redirect.entries.map((one) => labelOf.get(one) ?? one), ...(redirect.built ? { built: true as const } : {}) }));
        if (redirects.length) row.redirects = redirects;
      }
      const named = (facts?.pathSets ?? []).flatMap((set) => set.values.filter((value) => value.entries.includes(key)).map((value) => ({ file: codeFile(mapping, set.file), line: set.line, name: set.name, value: value.value })));
      if (named.length) row.named_in = named;
      // A route of a source whose templates are read: how many links PAL holds request it (a template's form, link or
      // fetch, a redirect, a path handed to a template, an HTTP request of the code), certain or as one of several
      // candidates. None of either: nothing of this source requests the path (tests apart).
      if (templated && entry.kind === "route" && entry.http?.path?.startsWith("/") && entry.http.pathPrefix === undefined) {
        const bridged = bridgeLinksInto(mapping, entry);
        const first = bridged[0];
        row.requested = { certain: linksInto(mapping, entry).length, candidate: candidateLinks.get(key) ?? 0,
          ...(first?.bridge ? { bridge: { links: bridged.length, file: codeFile(mapping, first.file), line: first.line, name: first.bridge.name, declared: `${bridgesFileName(mapping)}:${first.bridge.link}` } } : {}) };
      }
      // The text files that name it, those naming the most of its family's entries first (a design doc of the journey
      // before an incident note that names one route), then by path and line.
      const mentioned = mentions.filter((one) => one.entry === key);
      if (mentioned.length) {
        const family = familyNamed.get(familyKey(entry, entry.http?.path));
        const named = (file: string) => family?.get(file)?.size ?? 0;
        const ordered = [...mentioned].sort((a, b) => named(b.file) - named(a.file) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
        row.mentioned_in = ordered.slice(0, 3).map((one) => ({ file: one.file, line: one.line }));
        row.mentions = mentioned.length;
        row.mentioned_files = new Set(mentioned.map((one) => one.file)).size;
        row.family_named = { named: named(ordered[0]!.file), of: familySize.get(familyKey(entry, entry.http?.path)) ?? 1 };
      }
    }
    function raisesIn(keys: Iterable<string>) {
      return [...keys].flatMap((key) => {
        const path = key.slice(0, key.indexOf("#"));
        const id = key.slice(key.indexOf("#") + 1);
        const file = mapping.catalog.get(path);
        return refusalsOf(file?.scan).filter((one) => one.in === id).map((one) => ({ file: codeFile(mapping, path), line: one.line, in: one.in, text: one.text, kind: one.kind }));
      }).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line);
    }
    const test_reach: SurveyTestReach[] = [];
    const untested: string[] = [];
    for (const file of files) {
      // A module with no routine or class (a package's re-exports, a constants file) has nothing a test calls.
      if (!file.scan.symbols.some((symbol) => ROOT_KINDS.has(symbol.kind))) continue;
      const found = reached.get(file.path);
      if (!found) { untested.push(codeFile(mapping, file.path)); continue; }
      test_reach.push({
        file: codeFile(mapping, file.path), tests: [...found.tests].sort().map((path) => codeFile(mapping, path)),
        symbols: { certain: found.certain.size, name_only: found.name.size },
        match: found.certain.size || found.imported ? "certain" : "name",
      });
    }

    // The named owners of this source, in their [survey] order: callers from outside, tests, PAL.
    const owners: SurveyOwner[] = (options.owners ?? []).filter((owner) => mapping.catalog.get(owner.path)?.source === source.alias).map((owner) => {
      const keys = owner.id !== undefined ? [`${owner.path}#${owner.id}`]
        : (mapping.catalog.get(owner.path)?.scan.symbols ?? []).map((symbol) => `${owner.path}#${symbol.id}`);
      const outside = (from: string) => owner.id !== undefined || from.slice(0, from.indexOf("#")) !== owner.path;
      const certain = new Set(keys.flatMap((key) => [...reach.get(key)?.certain ?? []].filter(outside)));
      const named = new Set(keys.flatMap((key) => [...reach.get(key)?.name ?? []].filter((from) => outside(from) && !certain.has(from))));
      const tests = owner.id !== undefined ? [...testedBy.get(keys[0]!) ?? []] : [...reached.get(owner.path)?.tests ?? []];
      const covered = mapping.index.coveringPal.has(owner.path);
      return {
        owner: owner.owner, kind: owner.id !== undefined ? "symbol" : "file",
        ...(owner.id !== undefined ? { symbol: symbolId(mapping, owner.path, owner.id) } : {}),
        file: codeFile(mapping, owner.path), certain: certain.size, name_only: named.size,
        imported_by: new Set(keys.flatMap((key) => [...importers.get(key) ?? []]).filter((path) => path !== owner.path)).size,
        tests: tests.sort().map((path) => codeFile(mapping, path)),
        pal: owner.id !== undefined ? { covered, declaration: mapping.index.bySymbol.get(keys[0]!)?.id ?? null } : { covered },
      };
    });
    // The file graph: certain references, other certain uses and resolved imports, among the scope's files.
    const edges = new Map<string, Set<string>>();
    const nameOnly = new Map<string, Set<string>>();
    const sourcePaths = new Set(all.map((file) => file.path));
    const link = (graph: Map<string, Set<string>>, from: string, to: string) => {
      // Links from anywhere in the source: a scoped survey still counts the files outside it that use a file inside it.
      if (from === to || !sourcePaths.has(from) || !sourcePaths.has(to)) return;
      if (!graph.has(from)) graph.set(from, new Set());
      graph.get(from)!.add(to);
    };
    for (const [target, found] of reach) {
      for (const from of found.certain) link(edges, fileOfKey(from), fileOfKey(target));
      for (const from of found.name) link(nameOnly, fileOfKey(from), fileOfKey(target));
    }
    for (const [target, from] of uses) for (const one of from) link(edges, fileOfKey(one), fileOfKey(target));
    // An import links to the file the imported name resolves to, as a call through it does: a module bound through
    // the folder above it (`from pkg import mod`) is a use of that module, and the folder's own file is used only for
    // what it defines or when the import binds it whole. A name the scan cannot place falls back to the module named.
    for (const file of all) for (const imported of file.scan.imports) {
      const path = importedFile(mapping.index, file, imported) ?? importedModuleFile(mapping.index, file, imported);
      if (path === null) continue;
      link(edges, file.path, path);
      placeLink(file.path, path, imported.line, "import");
    }
    // An empty file (a package `__init__.py`) only names its directory: an import of it is no dependency on code.
    const empty = new Set(files.filter((file) => !file.scan.symbols.length && !file.scan.imports.length).map((file) => file.path));
    const graph = surveyStructure({ files: files.filter((file) => !empty.has(file.path)).map((file) => file.path), edges, nameOnly });
    // The direct measures, from certain references alone (tests not counted): the other files whose code calls or
    // reads a file's code, and the other files its code calls or reads. Unlike reach, a cycle does not make them equal.
    // Stored with the other derived facts: a warm run reads it.
    const reexports = new Map(Object.entries(derived(mapping, `reexports:${source.alias}`, () => Object.fromEntries(reexportsOf(mapping, all)))));
    let returned = new Map<string, { line: number; in: string | null; text: string }[]>();
    try { returned = errorReturns(mapping); } catch { returned = new Map(); }
    const callerFiles = new Map<string, Set<string>>();
    const calleeFiles = new Map<string, Set<string>>();
    for (const [target, found] of reach) {
      const to = fileOfKey(target);
      if (!sourcePaths.has(to)) continue;
      for (const from of found.certain) {
        const at = fileOfKey(from);
        if (at === to || !sourcePaths.has(at)) continue;
        if (!callerFiles.has(to)) callerFiles.set(to, new Set());
        callerFiles.get(to)!.add(at);
        if (!calleeFiles.has(at)) calleeFiles.set(at, new Set());
        calleeFiles.get(at)!.add(to);
      }
    }
    // Each cycle's loops, as written: the shortest loop through each of its files, and the cycle's shortest.
    // Whether a line of a file sits inside one of its functions (an import there runs when the function is called).
    const inFunction = (path: string, line: number) => (mapping.catalog.get(path)?.scan.symbols ?? [])
      .some((symbol) => CALLABLE_KINDS.has(symbol.kind) && symbol.range.start.line < line && line <= symbol.range.end.line);
    const loopSteps = (loop: readonly string[], shown: (path: string) => string): LoopStep[] => loop.map((from, index) => {
      const to = loop[(index + 1) % loop.length]!;
      const place = linkPlaces.get(`${from}\0${to}`) ?? { line: 1, kind: "use" as const };
      return { file: shown(from), line: place.line, kind: place.kind, to: shown(to), ...(place.kind === "import" && inFunction(from, place.line) ? { inside: true as const } : {}) };
    });
    const nearestLoop = new Map<string, string[]>();
    const cycleLoops = graph.cycles.map((cycle) => {
      const members = new Set(cycle.files);
      let best: string[] | null = null;
      for (const path of cycle.files) {
        const loop = shortestLoop(path, members, edges);
        if (!loop) continue;
        nearestLoop.set(path, loop);
        if (!best || loop.length < best.length) best = loop;
      }
      // By repository path, as the summary keeps it; `structure` gives it by the source's ids below.
      if (best) cycle.loop = loopSteps(best, (path) => path);
      return best;
    });
    // An import written inside a function (one that runs when called, often to break a load-time cycle): named per cycle.
    for (const cycle of graph.cycles) {
      const members = new Set(cycle.files);
      const local: { file: string; line: number }[] = [];
      for (const path of cycle.files) {
        const file = mapping.catalog.get(path);
        for (const imported of file?.scan.imports ?? []) {
          const to = importedFile(mapping.index, file!, imported);
          if (!to || to === path || !members.has(to)) continue;
          if (inFunction(path, imported.line)) local.push({ file: codeFile(mapping, path), line: imported.line });
        }
      }
      if (local.length) cycle.local_imports = local;
    }
    const roles = new Map(Object.entries(graph.roles));
    const shown = (path: string) => codeFile(mapping, path);
    const structure: SurveyStructure = {
      ...graph,
      cycles: graph.cycles.map((cycle, index) => ({ files: cycle.files.map(shown), ...(cycle.local_imports ? { local_imports: cycle.local_imports } : {}),
        ...(cycleLoops[index] ? { loop: loopSteps(cycleLoops[index]!, shown) } : {}) })),
      levels: graph.levels.map((level) => ({ level: level.level, files: level.files.map(shown) })),
      roles: Object.fromEntries(Object.entries(graph.roles).map(([path, role]) => [shown(path), role])),
      isolated: graph.isolated.map(shown),
    };
    // Containers: which of them the graph sees each one use, and the propagation cost of each when there are several.
    const inSource = [...holding.keys()].sort((a, b) => (a.dir < b.dir ? -1 : 1));
    const ofFile = new Map(files.map((file) => [file.path, containerOf(inSource, file.path)]));
    const seenUses = new Map<Container, Map<Container, number>>();
    for (const [from, targets] of edges) for (const to of targets) {
      const a = ofFile.get(from), b = ofFile.get(to);
      if (!a || !b || a === b) continue;
      if (!seenUses.has(a)) seenUses.set(a, new Map());
      seenUses.get(a)!.set(b, (seenUses.get(a)!.get(b) ?? 0) + 1);
    }
    const containerRows: SurveyContainer[] = inSource.map((container) => {
      const paths = files.filter((file) => ofFile.get(file.path) === container && !empty.has(file.path)).map((file) => file.path);
      const uses = [...new Set([...container.declares, ...[...seenUses.get(container)?.keys() ?? []].map((one) => one.name)])].sort().map((name) => ({
        container: name, declared: container.declares.includes(name), seen: [...seenUses.get(container) ?? []].find(([one]) => one.name === name)?.[1] ?? 0,
      }));
      return {
        name: container.name, dir: container.dir, manifest: container.manifest, files: holding.get(container)!.filter((path) => inScope.has(path)).length,
        ...(container.member_of ? { member_of: container.member_of } : {}),
        entries: container.entries.map((entry) => ({ kind: entry.kind, name: entry.name, target: entry.target, file: entry.file === null ? null : codeFile(mapping, entry.file),
          handler: entry.handler ? symbolId(mapping, entry.handler.file, entry.handler.id) : null })),
        uses,
        ...(inSource.length > 1 ? { propagation_cost: surveyStructure({ files: paths, edges, nameOnly: new Map() }).propagation_cost } : {}),
      };
    });
    const areas = surveyAreas({
      mapping, source, files, entries: listed ? entries : null, roles, total: graph.files,
      containerOf: inSource.length > 1 ? (path) => ofFile.get(path)?.name ?? null : undefined,
      certainCallers: new Map([...new Set([...reach.keys(), ...uniqueCallers.keys(), ...templateUses.keys()])].map((key) =>
        [key, new Set([...reach.get(key)?.certain ?? [], ...uniqueCallers.get(key) ?? [], ...templateUses.get(key) ?? []])])),
      certainCount: (key) => reach.get(key)?.certain.size ?? 0,
      // A routine called with certainty, or run by the framework (a handler, a guard): a property read is not one.
      called: (key) => {
        const kind = mapping.index.symbol({ file: key.slice(0, key.indexOf("#")), id: key.slice(key.indexOf("#") + 1) })?.symbol.kind;
        return (kind === "function" || kind === "method") && (calledTargets.has(key) || frameworkRun.has(key));
      },
      testsOf: (key) => [...testedBy.get(key) ?? []],
      testsOfFile: (path) => [...reached.get(path)?.tests ?? []],
      certainTestsOfFile: (path) => [...reached.get(path)?.certainTests ?? []],
      callerFiles: (path) => callerFiles.get(path) ?? [],
      decides: (key) => {
        const path = fileOfKey(key);
        const id = key.slice(key.indexOf("#") + 1);
        const symbol = mapping.index.symbol({ file: path, id })?.symbol;
        return { raises: refusalsOf(mapping.catalog.get(path)?.scan).filter((one) => one.in === id).length, intents: symbol ? intentsOver(path, symbol.range.start.line, symbol.range.end.line) : 0 };
      },
    });
    // Risk signals, each from its source: guards (entry points), effects (lang plugins), sensitive names
    // ([survey] sensitive or the default), churn (Git history, when there is a repository).
    const words = (mapping.workspace.config?.survey?.sensitive ?? SENSITIVE_DEFAULT).map((word) => word.toLowerCase()).filter(Boolean);
    // Churn reads Git history only when asked: a daily command gives the same output with or without Git.
    const churn = options.churn ? churnOf(mapping) : null;
    const guardedBy = new Map<string, Set<string>>();
    const pathOf = (dir: string, name: string) => posix.join(source.path, dir === "./" ? "" : dir, name);
    for (const area of areas.areas) {
      const guards = area.entries.flatMap((entry) => entry.guards);
      if (!guards.length) continue;
      for (const dir of area.files) for (const name of dir.files) {
        const path = pathOf(dir.dir, name);
        if (!guardedBy.has(path)) guardedBy.set(path, new Set());
        for (const guard of guards) guardedBy.get(path)!.add(guard);
      }
    }
    // The source's own classes by name: a raise of one is matched by that name in a test.
    const projectClasses = new Set(files.flatMap((file) => file.scan.symbols.filter((symbol) => RAISED_KINDS.has(symbol.kind)).map((symbol) => symbol.name)));
    // Rules' marker spans by file: which rule governs a raise's line.
    const spansByFile = new Map<string, { slug: string; start: number; end: number }[]>();
    for (const intent of mapping.intents.intents) for (const span of intent.spans) {
      if (span.from === "marker") spansByFile.set(span.file, [...spansByFile.get(span.file) ?? [], { slug: intent.slug, start: span.start, end: span.end }]);
    }
    // Nested spans (a check marked inside a whole marked handler): the innermost governs the line.
    const ruleAt = (path: string, line: number) => spansByFile.get(path)?.filter((span) => span.start <= line && line <= span.end)
      .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]?.slug;
    // How many raises of the source name each class (the calls on a raise's line): a class raised once is specific.
    const raisedClasses = new Map<string, number>();
    for (const file of files) for (const one of refusalsOf(file.scan)) {
      for (const name of new Set(file.scan.referenceSites.filter((site) => site.call && site.in === one.in && site.position.line === one.line).map((site) => site.text.split(".").at(-1)!))) {
        raisedClasses.set(name, (raisedClasses.get(name) ?? 0) + 1);
      }
    }
    // A raises assertion for one class name, compiled once per pattern and name.
    const assertions = new Map<string, RegExp>();
    const assertionOf = (pattern: string, name: string) => {
      const key = `${pattern}\0${name}`;
      if (!assertions.has(key)) {
        let made: RegExp;
        try { made = new RegExp(pattern.replaceAll("{class}", name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "u"); } catch { made = /(?!)/; }
        assertions.set(key, made);
      }
      return assertions.get(key)!;
    };
    const testTexts = new Map<string, string>();
    const testText = (path: string) => {
      if (!testTexts.has(path)) testTexts.set(path, mapping.workspace.tree.read(path)?.toString("utf8") ?? "");
      return testTexts.get(path)!;
    };
    // Whether a test file's text holds a pattern, answered once per pattern and file: many raises share a class or a
    // code, and their reaching tests with it.
    const holds = new Map<string, boolean>();
    const holdsIn = (pattern: RegExp, path: string) => {
      const key = `${pattern.source}\0${pattern.flags}\0${path}`;
      let found = holds.get(key);
      if (found === undefined) holds.set(key, found = pattern.test(testText(path)));
      return found;
    };
    const words_ = new Map<string, RegExp>();
    const wordOf = (literal: string) => {
      let found = words_.get(literal);
      if (!found) words_.set(literal, found = new RegExp(`(?<![\\w.])${literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`));
      return found;
    };
    const sensitiveOf = (file: CatalogFile) => file.scan.symbols.flatMap((symbol) => [
      ...(words.some((word) => symbol.name.toLowerCase().includes(word)) ? [symbol.id] : []),
      ...symbol.params.filter((param) => words.some((word) => param.name.toLowerCase().includes(word))).map((param) => `${symbol.id}(${param.name})`),
    ]);
    const moduleSignals: SurveySignals["modules"] = files.map((file) => ({
      file: codeFile(mapping, file.path), guarded: [...guardedBy.get(file.path) ?? []].sort(),
      effects: effectSites.get(file.path) ?? {}, sensitive: sensitiveOf(file), churn: churn ? churn.get(file.path) ?? 0 : null,
    })).filter((one) => one.guarded.length || Object.keys(one.effects).length || one.sensitive.length || (one.churn ?? 0) > 0);
    const signalCount = (one: SurveySignals["modules"][number]) => Number(one.guarded.length > 0) + Object.keys(one.effects).length + Number(one.sensitive.length > 0) + Number((one.churn ?? 0) > 0);
    moduleSignals.sort((a, b) => signalCount(b) - signalCount(a) || (a.file < b.file ? -1 : 1));
    const byModule = new Map(moduleSignals.map((one) => [one.file, one]));
    for (const area of areas.areas) {
      const own = area.files.flatMap((dir) => dir.files.map((name) => byModule.get(codeFile(mapping, pathOf(dir.dir, name))))).filter((one) => one !== undefined);
      const effects: Record<string, number> = {};
      for (const one of own) for (const [category, n] of Object.entries(one.effects)) effects[category] = (effects[category] ?? 0) + n;
      const signals: AreaSignals = {
        guarded: { entries: area.entries.filter((entry) => entry.guards.length).length, guards: [...new Set(area.entries.flatMap((entry) => entry.guards))].sort() },
        effects, sensitive: own.reduce((sum, one) => sum + one.sensitive.length, 0),
        churn: churn ? own.reduce((sum, one) => sum + (one.churn ?? 0), 0) : null,
      };
      const raised = area.files.reduce((sum, dir) => sum + dir.files.reduce((n, name) => n + refusalsOf(mapping.catalog.get(pathOf(dir.dir, name))?.scan).length, 0), 0);
      if (raised) signals.raises = raised;
      // The function that holds most of them, when one holds two or more: where its rules most likely are.
      const byFunction = new Map<string, number>();
      for (const dir of area.files) for (const name of dir.files) for (const one of refusalsOf(mapping.catalog.get(pathOf(dir.dir, name))?.scan)) {
        if (one.in) byFunction.set(one.in, (byFunction.get(one.in) ?? 0) + 1);
      }
      const top = [...byFunction].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))[0];
      if (top && top[1] >= 2 && raised > 1) signals.raises_in = { in: top[0], raises: top[1] };
      area.signals = signals;
    }
    // An area with no function or class (a version file, a script run by path) is no slice to adopt.
    const definesCode = (path: string) => (mapping.catalog.get(path)?.scan.symbols ?? []).some((symbol) => symbol.kind !== "variable");
    const slices = suggestedSlices(areas, depth, graph.files,
      (area) => area.files.some((dir) => dir.files.some((name) => definesCode(posix.join(source.path, dir.dir === "./" ? "" : dir.dir, name)))));
    const signals: SurveySignals = {
      sources: {
        guarded: framed ? "entry point guards (framework plugins)" : "none: no framework named",
        effects: "the lang plugins' effects",
        sensitive: mapping.workspace.config?.survey?.sensitive ? `[survey] sensitive words: ${words.join(", ")}` : `default words: ${SENSITIVE_DEFAULT.join(", ")}`,
        churn: churn ? `Git: commits in the last ${CHURN_DAYS} days` : null,
        ...(options.churn && !churn ? { churn_note: "no Git history here" } : {}),
      },
      modules: moduleSignals,
    };
    // FILES: the facts of each file, by repository path.
    const usedBy = new Map<string, Set<string>>();
    for (const [from, targets] of edges) for (const to of targets) { if (!usedBy.has(to)) usedBy.set(to, new Set()); usedBy.get(to)!.add(from); }
    // The entry points that can reach each raise: through their handler, or through a guard they run first.
    const entriesOfRaise = new Map<string, string[]>();
    entryRows.forEach((row, index) => {
      const entry = entries[index]!;
      const viaGuards = guardsOf(entry).flatMap((guard) => guardRaises.get(`${guard.file}#${guard.id}`) ?? []);
      for (const one of [...row.raises ?? [], ...viaGuards]) {
        const key = `${one.file}:${one.line}`;
        const labels = entriesOfRaise.get(key) ?? [];
        if (!labels.includes(row.label)) labels.push(row.label);
        entriesOfRaise.set(key, labels);
      }
    });
    const fileRows: SurveyFile[] = files.map((file) => {
      const reach = reached.get(file.path);
      const certainTests = [...reach?.certainTests ?? []].sort();
      const text = mapping.workspace.tree.read(file.path)?.toString("utf8") ?? "";
      // Where its code refuses, one list: the lang plugin's refusals (a raise, a returned error value, an abort), then
      // the error responses its framework plugins recognise (kind `response`). The framework's are counted apart, as
      // `returns_error`: the governed counts read the lang plugin's alone.
      const refused = [...refusalsOf(file.scan).map((one) => ({ ...one, framework: false })),
        ...(returned.get(file.path) ?? []).map((one) => ({ ...one, kind: "response" as const, framework: true }))];
      const responses = refused.filter((one) => one.framework).map(({ line, in: within, text: said }) => ({ line, in: within, text: said }));
      const markers: { intents: number; anchors: number; proofs: number; distinct_intents?: number } = { intents: 0, anchors: 0, proofs: 0 };
      for (const marker of file.scan.markers) markers[marker.kind === "intent" ? "intents" : marker.kind === "anchor" ? "anchors" : "proofs"] += 1;
      const names = new Set(file.scan.markers.filter((marker) => marker.kind === "intent").map((marker) => marker.name));
      if (names.size !== markers.intents) markers.distinct_intents = names.size;
      return {
        file: file.path, lines: text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0, symbols: file.scan.symbols.length,
        definitions: file.scan.symbols.filter((symbol) => symbol.kind !== "variable").length,
        used_by: [...usedBy.get(file.path) ?? []].sort(), uses: [...edges.get(file.path) ?? []].sort(),
        called_from: callerFiles.get(file.path)?.size ?? 0, calls_into: calleeFiles.get(file.path)?.size ?? 0,
        ...(reexports.has(file.path) ? { reexports: reexports.get(file.path)! } : {}),
        ...(responses.length ? { returns_error: responses } : {}),
        ...(nearestLoop.has(file.path) ? { loop: loopSteps(nearestLoop.get(file.path)!, (path) => path) } : {}),
        tests: certainTests, tests_by_name: [...reach?.tests ?? []].filter((test) => !certainTests.includes(test)).sort(),
        ...(reach?.units.size ? { test_functions: [...reach.units].sort().map((unit) => `${codeFile(mapping, unit.slice(0, unit.indexOf("::")))}${unit.slice(unit.indexOf("::"))}`) } : {}),
        ...(reach?.requests.size ? { test_requests: [...reach.requests].sort().map((unit) => `${codeFile(mapping, unit.slice(0, unit.indexOf("::")))}${unit.slice(unit.indexOf("::"))}`) } : {}),
        ...(() => { const environment = environmentReads(mapping, file); return environment.length ? { environment } : {}; })(),
        markers, pal: mapping.index.coveringPal.has(file.path), raises: refused.filter((one) => !one.framework).map((one) => {
          // A test that reaches the raising code and holds the raise's own text checks it by that text: a hard link,
          // not a guess. Its message (a string, through the lang plugin's `stringLiteral`) or the project's own
          // exception class it raises is `tests_with_text`; a bare numeric code (409), which many raises share, is
          // `tests_with_code` apart.
          const adapter = mapping.index.adapterFor(file.path);
          const sites = file.scan.referenceSites.filter((site) => site.call && site.in === one.in && site.position.line === one.line);
          const values = sites.flatMap((site) => site.args.map((arg) => argumentValue(adapter, arg)));
          const messages = [...new Set(values.map((value) => stringValue(adapter, value)).filter((value): value is string => !!value && value.trim().length >= 3))];
          const codes = [...new Set(values.filter((value) => /^\d{3,}$/.test(value)))];
          // The class raised, when the source defines it: its name is what a test catching it holds.
          const classes = [...new Set(sites.map((site) => site.text.split(".").at(-1)!).filter((name) => projectClasses.has(name)))];

          const reachers = one.in ? [...testedBy.get(`${file.path}#${one.in}`) ?? []] : [...reach?.tests ?? []];
          // A test that asserts the class raised (`pytest.raises(ValueError)`), by its lang plugin's `raisesAssertion`:
          // built-in classes too, as the assertion names the class, not just its word.
          const raisedNames = [...new Set(sites.map((site) => site.text.split(".").at(-1)!))];
          const asserts = (test: string) => {
            const pattern = mapping.index.adapterFor(test)?.raisesAssertion;
            return !!pattern && raisedNames.some((name) => holdsIn(assertionOf(pattern, name), test));
          };
          // A message is specific; a class is only when the source raises it in one place. A class many raises share
          // (HTTPException, ValueError) is said apart, as a bare status code is.
          const specific = raisedNames.some((name) => (raisedClasses.get(name) ?? 0) <= 1);
          const byMessage = reachers.filter((test) => messages.some((message) => testText(test).includes(message)));
          const byClass = reachers.filter((test) => !byMessage.includes(test) && (classes.some((name) => holdsIn(wordOf(name), test)) || asserts(test)));
          const byText = [...byMessage, ...(specific ? byClass : [])].sort();
          // A refusal that is no raise (a returned error value, an abort) names no class to assert: a test that reaches it
          // and holds its lang plugin's `refusalAssertion` line (`assert.Error(`, `.is_err()`) holds it by no more than that.
          const refusalAssertion = one.kind === "raise" ? undefined : (test: string) => {
            const pattern = mapping.index.adapterFor(test)?.refusalAssertion;
            return !!pattern && holdsIn(assertionOf(pattern, ""), test);
          };
          const byAssertion = refusalAssertion ? reachers.filter((test) => !byMessage.includes(test) && !byClass.includes(test) && refusalAssertion(test)) : [];
          const byClassOnly = [...(specific ? [] : byClass), ...byAssertion].sort();
          const byCode = reachers.filter((test) => !byText.includes(test) && !byClassOnly.includes(test) && codes.some((code) => holdsIn(wordOf(code), test))).sort();
          const reachedFrom = entriesOfRaise.get(`${codeFile(mapping, file.path)}:${one.line}`);
          // The rule that governs it: a marker span over its line, else a certain call into its function from inside one
          // (a helper whose checks are marked where it is called).
          const own = ruleAt(file.path, one.line);
          const caller = own ? undefined : one.in ? [...callersOf(mapping, { file: file.path, id: one.in })]
            .flatMap(({ sites }) => sites).map((site) => ruleAt(repoFile(mapping, site.file), site.line)).find(Boolean) : undefined;
          // A guard: a route whose marked definition names this function (in its decorator or parameters) runs it before its
          // handler. Every such rule, most routes first; a guard reached only through an alias or another guard is not one.
          const guarding = own || caller || !one.in ? [] : (() => {
            const name = one.in.split(".").at(-1)!;
            const named = new RegExp(`(?<![\\w.])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`);
            const counts = new Map<string, number>();
            for (const entry of found?.entries ?? []) {
              if (!entry.guards.some((guard) => guard.file === file.path && guard.id === one.in)) continue;
              const slug = ruleAt(entry.file, entry.range.start.line);
              const lines = (mapping.workspace.tree.read(entry.file)?.toString("utf8") ?? "").split("\n").slice(entry.range.start.line - 1, entry.range.end.line);
              if (slug && named.test(lines.join("\n"))) counts.set(slug, (counts.get(slug) ?? 0) + 1);
            }
            return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([slug]) => slug);
          })();
          // The middleware the framework runs around every request whose code reaches it within the same depth.
          const every = framed && one.in ? middlewareWithin(mapping, source.alias, depth).get(`${file.path}#${one.in}`) ?? [] : [];
          return { line: one.line, text: one.text, in: one.in, ...(reachedFrom?.length ? { entries: reachedFrom } : {}), ...(every.length ? { every_request: every } : {}),
            ...(own ? { rule: own } : caller ? { rule: caller, rule_at: "caller" as const }
              : guarding.length ? { rule: guarding[0]!, rule_at: "route" as const, ...(guarding.length > 1 ? { also_rules: guarding.slice(1) } : {}) } : {}), ...(byText.length ? { tests_with_text: byText.map((test) => codeFile(mapping, test)) } : {}),
            ...(byClassOnly.length ? { tests_with_class: byClassOnly.map((test) => codeFile(mapping, test)) } : {}),
            ...(byCode.length ? { tests_with_code: byCode.map((test) => codeFile(mapping, test)) } : {}) };
        }),
        refusals: refused.filter((one) => !one.framework).map(({ line, text: said, in: within, kind }) => ({ line, text: said, in: within, kind })),
        effects: (() => {
          // In the plugin's category order (database before system), so the first libraries shown are the ones it lists first.
          const adapter = mapping.index.adapterFor(file.path);
          const order = [...Object.keys(adapter?.effects ?? {}), ...Object.keys(adapter?.globalEffects ?? {})];
          const rank = (module: string) => { const at = order.indexOf(effectCategory.get(module) ?? ""); return at < 0 ? order.length : at; };
          return Object.fromEntries(Object.entries(effectLines.get(file.path) ?? {}).sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0)));
        })(), sensitive: sensitiveOf(file),
        ...(file.path === source.bootstrap ? { bootstrap: true as const } : {}),
      };
    });
    // Markers already in the code (and its tests), and the product files holding some that no PAL file covers yet.
    const markers: SurveySource["markers"] = { intents: 0, anchors: 0, proofs: 0, without_pal: [] };
    const intentNames = new Set<string>();
    for (const file of mapping.catalog.values()) {
      if (file.source !== source.alias || (!file.test && !inScope.has(file.path))) continue;
      for (const marker of file.scan.markers) markers[marker.kind === "intent" ? "intents" : marker.kind === "anchor" ? "anchors" : "proofs"] += 1;
      if (!file.test && file.scan.markers.some((marker) => marker.kind !== "proof") && !mapping.index.coveringPal.has(file.path)) markers.without_pal.push(codeFile(mapping, file.path));
      for (const marker of file.scan.markers) if (marker.kind === "intent") intentNames.add(marker.name);
    }
    if (intentNames.size) markers.distinct_intents = intentNames.size;
    const inDirs = (path: string) => whole || scopes.some((scope) => scope.kind === "dir" && (scope.path === "." || path === scope.path || path.startsWith(`${scope.path}/`)));

    // The templates the source's engines read: counted as read, and summed for the templates lens.
    const templatesRead = new Set(templated && facts ? facts.templates.filter((one) => one.source === source.alias).map((one) => one.path) : []);
    const templateSummary = templated && facts ? surveyTemplates(mapping, source, facts, entries, entryRows, inDirs) : null;

    const list = [...modules.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const sum = (key: "files" | "symbols" | "pal_files" | "covered_files") => list.reduce((total, module) => total + module[key], 0);
    const parts = surveyParts(fileRows, structure, listed ? entryRows : [], (path) => codeFile(mapping, path));
    // The whole source at the default depth: what the codebase view reads, kept with the other derived facts.
    if (whole && depth === 3) {
      const summary = derived(mapping, `${SUMMARY}:${source.alias}`, () => ({ ...summaryOf(source, sum("files"), sum("symbols"), parts, graph, fileRows,
        listed ? entryRows.map((entry) => repoFile(mapping, entry.file)) : []), ...(test_only.length ? { test_only } : {}) }), undefined, JSON.stringify(native.read));
      if (!summaries.has(mapping)) summaries.set(mapping, new Map());
      summaries.get(mapping)!.set(source.alias, summary);
    }
    return [
      {
        alias: source.alias,
        language: source.language, ...(source.languages.length > 1 ? { languages: source.languages } : {}),
        path: source.path,
        tests: [...source.tests],
        totals: { files: sum("files"), symbols: sum("symbols"), refs, pal_files: sum("pal_files"), covered_files: sum("covered_files") },
        modules: list,
        hubs,
        common_names,
        markers,
        ...(containerRows.length ? { containers: containerRows } : {}),
        // Right after init, the source root map covers only the bootstrap file: say so, or "PAL 1/73" reads as adopted.
        ...(source.bootstrap !== null && sum("covered_files") === 1 && inScope.has(source.bootstrap) && mapping.index.coveringPal.has(source.bootstrap)
          ? { covered_only_bootstrap: true } : {}),
        ...differs(mapping, source, worklist),
        ...(owners.length ? { owners } : {}),
        not_scanned: notScanned(mapping, source, inDirs, templatesRead),
        ...(templateSummary ? { templates: templateSummary } : {}),
        areas,
        structure,
        parts,
        signals,
        slices,
        files: fileRows,
        ...(sourceRefusalKinds(mapping, source.alias).length ? { refusal_kinds: [...sourceRefusalKinds(mapping, source.alias)] } : {}),
        test_reach: { depth, files: test_reach },
        untested,
        no_callers: { entry: entryOnly, language: languageCalled, unreferenced: unreferenced.length, not_followed: not_followed.length },
        unreferenced,
        ...(test_only.length ? { test_only } : {}),
        not_followed,
        ...(listed ? {
          frameworks: [...source.frameworks ?? []],
          entry_points: entryRows,
          ...(guardRaises.size ? { guard_raises: [...guardRaises].filter(([, list]) => list.length).map(([key, list]) => ({ guard: symbolId(mapping, key.slice(0, key.indexOf("#")), key.slice(key.indexOf("#") + 1)), raises: list.map(({ kind: _, ...one }) => one), refusals: list })) } : {}),
          entry_kinds: tally(entryRows.map((entry) => entry.kind)).map(([kind, count]) => ({ kind, count })),
          guards: tally(entryRows.flatMap((entry) => [...new Set(entry.guards)])).map(([guard, entries]) => ({ guard, entries })),
          entry_warnings: (found?.warnings ?? []).filter((warning) => mapping.catalog.get(warning.file)?.source === source.alias || warning.file === source.path)
            .map((warning) => ({ ...warning, file: codeFile(mapping, warning.file) })),
        } : {}),
        ...(framed ? {} : {
          entry_points_unknown: {
            reason: source.frameworks?.length ? `the frameworks named for @${source.alias} did not load (see the diagnostics): ${own.length ? "only program mains are known" : "entry points unknown"}`
              : `no framework named for @${source.alias}: ${own.length ? "only program mains are known" : "entry points unknown"}`,
            suggest: [...suggest],
          },
        }),
      },
    ];
  });
}

/** The derived fact a whole-source survey keeps for the codebase view, by source alias. */
const SUMMARY = "survey-summary-6";

/** One file of a source as the codebase view reads it: survey's own counts and its file-to-file uses. */
export interface SummaryFile {
  file: string;
  lines: number;
  definitions: number;
  raises: number;
  /** Of its raises, those an intent governs (`raises[].rule`): its marker, a marked caller, or a marked route that runs it first. */
  governed: number;
  entries: number;
  /** Test files that reach it with certainty, at the default depth. */
  tests: number;
  pal: boolean;
  bootstrap?: true;
  uses: string[];
  used_by: string[];
  /** Survey's direct measures: other files with a certain call or read into its code, and that its code makes. */
  called_from: number;
  calls_into: number;
  /** In a cycle: its shortest loop, as survey's file row gives it. */
  loop?: LoopStep[];
}

/**
 * What the codebase view reads of a whole-source survey at the default depth: its parts, its structure's cycles and
 * roles, and each file's counts and uses, all as survey computed them, so every number the view prints is survey's.
 * Paths are repository paths.
 */
export interface SurveySummary {
  alias: string;
  language: string;
  languages?: string[];
  path: string;
  frameworks: string[];
  /** Whether the source names its tests (`tests` globs): without them, what no test reaches is unknown. */
  tested: boolean;
  totals: { files: number; symbols: number };
  /** The source's entry points, as survey counts them (`entry_points`). */
  entries: number;
  parts: SurveyPart[];
  basis: SurveyStructure["basis"];
  /** Cycles of the file graph, largest first. */
  cycles: string[][];
  /** Each cycle's shortest loop, in the order of `cycles`, with repository paths. */
  loops: LoopStep[][];
  /** Each cycle's reach and reached by, other files counted (a file does not count itself), in the order of `cycles`. */
  cycleReach: { reach: number; reached_by: number }[];
  /** Each file's part: its structural role, or `isolated`; a file in no part is absent. */
  roles: Record<string, SurveyPart["role"]>;
  files: SummaryFile[];
  /** Survey's `test_only`: the functions and methods only tests call. */
  test_only?: SurveySource["test_only"];
}

function summaryOf(source: Source, files: number, symbols: number, parts: SurveyPart[], graph: SurveyStructure, rows: readonly SurveyFile[], entryFiles: readonly string[]): SurveySummary {
  const entries = new Map<string, number>();
  for (const file of entryFiles) entries.set(file, (entries.get(file) ?? 0) + 1);
  const roles: Record<string, SurveyPart["role"]> = {};
  for (const [file, role] of Object.entries(graph.roles)) roles[file] = role.role;
  for (const file of graph.isolated) roles[file] = "isolated";
  return {
    alias: source.alias, language: source.language, ...(source.languages.length > 1 ? { languages: [...source.languages] } : {}), path: source.path,
    frameworks: [...source.frameworks ?? []], tested: source.tests.length > 0, totals: { files, symbols }, entries: entryFiles.length, parts, basis: graph.basis,
    cycles: graph.cycles.map((cycle) => [...cycle.files]), roles,
    loops: graph.cycles.map((cycle) => cycle.loop ?? []),
    cycleReach: graph.cycles.map((cycle) => { const at = graph.roles[cycle.files[0]!]!; return { reach: at.vfo - 1, reached_by: at.vfi - 1 }; }),
    files: rows.map((row) => ({ file: row.file, lines: row.lines, definitions: row.definitions, raises: row.raises.length, governed: row.raises.filter((one) => one.rule).length, entries: entries.get(row.file) ?? 0,
      tests: row.tests.length, pal: row.pal, ...(row.bootstrap ? { bootstrap: true as const } : {}), uses: row.uses, used_by: row.used_by,
      called_from: row.called_from, calls_into: row.calls_into, ...(row.loop ? { loop: row.loop } : {}) })),
  };
}

/**
 * A source's summary for the codebase view: read from the derived store when a whole-source survey of the same
 * mapping kept it, else surveyed now (and kept, unless the run is read-only).
 */
export function surveySummary(mapping: Mapping, alias: string): SurveySummary | null {
  if (!(mapping.workspace.config?.sources ?? []).some((source) => source.alias === alias)) return null;
  const known = summaries.get(mapping)?.get(alias);
  if (known) return known;
  return derived(mapping, `${SUMMARY}:${alias}`, () => {
    survey(mapping, { kind: "source", alias });
    return summaries.get(mapping)!.get(alias)!;
  }, undefined, JSON.stringify(nativeUses(mapping, alias).read));
}

/**
 * Per file of a source, the uses its native component readers find, and the files beyond the catalog they read (a
 * component's template in its own file) with their content ids: a fact a change to only such a file makes again, and
 * what a fact built from it (the summary) depends on besides the catalog.
 */
function nativeUses(mapping: Mapping, alias: string): { byFile: Record<string, readonly ComponentReference[]>; read: [string, string | null][] } {
  return derived(mapping, `native-references:${alias}`, (reads) => {
    const read = new Map<string, string | null>();
    const recorded: TrackedReads = {
      read(path, reader) {
        const content = reads.read(path, reader);
        if (!mapping.catalog.has(path)) read.set(path, content === null ? null : blobId(content));
        return content;
      },
    };
    const byFile: Record<string, readonly ComponentReference[]> = {};
    for (const file of mapping.catalog.values()) {
      if (file.source !== alias) continue;
      const found = nativeReferences(mapping, file, recorded);
      if (found.length) byFile[file.path] = found;
    }
    return { byFile, read: [...read].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) };
  });
}

/** The summaries this run's surveys made or read, by mapping and source alias. */
const summaries = new WeakMap<Mapping, Map<string, SurveySummary>>();

const churned = new WeakMap<Mapping, Map<string, number> | null>();
/** Commits per repository path in the churn window, once per mapping; `null` without Git. */
/** This source's PAL-to-code mismatches by kind, and its rules with no proof case. */
function differs(mapping: Mapping, source: Source, worklist: ReturnType<typeof buildWorklist> | null): Pick<SurveySource, "pal_differs" | "unproven"> {
  const own = (pal: string | undefined, code: string | undefined) => (code?.startsWith(`@${source.alias}/`) ?? false)
    || (code === undefined && pal !== undefined && (source.pal === "." || pal.startsWith(`${source.pal}/`)));
  const kinds = new Map<string, number>();
  const names = new Map<string, string[]>();
  for (const item of worklist?.implement ?? []) if (own(item.pal?.file, item.code?.file)) {
    kinds.set(item.kind, (kinds.get(item.kind) ?? 0) + 1);
    // What it is about, by name: the PAL declaration, else the code symbol.
    const name = item.pal?.decl?.split("::").at(-1) ?? item.code?.symbol?.split("::").at(-1);
    if (name) names.set(item.kind, [...new Set([...names.get(item.kind) ?? [], name])]);
  }
  const unproven = mapping.intents.intents.filter(({ file, cases, intent, under }) => !cases.length && !intent.prove && !under.length && (source.pal === "." || file.startsWith(`${source.pal}/`)))
    .map(({ slug }) => slug);
  return { ...(kinds.size ? { pal_differs: [...kinds].map(([kind, count]) => ({ kind, count, names: names.get(kind) ?? [] })).sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : 1)) } : {}),
    ...(unproven.length ? { unproven: [...new Set(unproven)] } : {}) };
}

function churnOf(mapping: Mapping): Map<string, number> | null {
  if (!churned.has(mapping)) churned.set(mapping, fileChurn(mapping.workspace.root, CHURN_DAYS));
  return churned.get(mapping)!;
}

const fileOfKey = (key: string) => key.slice(0, key.indexOf("#"));

function relative(source: Source, path: string): string {
  return source.path === "." ? path : path.slice(source.path.length + 1);
}

/** The templates lens of one source: totals, what is not followed and where, and a row per template. */
function surveyTemplates(mapping: Mapping, source: Source, facts: ReturnType<typeof templateFacts>, entries: readonly EntryPoint[], rows: readonly SurveyEntry[], inScope: (path: string) => boolean): SurveyTemplates {
  const own = facts.templates.filter((one) => one.source === source.alias);
  const shown = own.filter((one) => inScope(one.path));
  const renders = facts.renders.filter((one) => one.source === source.alias);
  const rendered = new Set(renders.flatMap((one) => (one.template ? [one.template] : [])));
  const pulled = new Set(own.flatMap((one) => one.pulls.flatMap((pull) => (pull.template ? [pull.template] : []))));
  const labelOf = new Map(entries.map((entry) => [entryKey(entry), entry.label]));
  const routes = entries.filter((entry) => entry.kind === "route");
  const rendering = routes.filter((entry) => rows[entries.indexOf(entry)]?.renders?.length).length;
  const links = [
    ...shown.flatMap((template) => template.requests.map((request) => ({ ...request, file: template.path }))),
    ...facts.redirects.filter((one) => one.source === source.alias && inScope(one.file)),
    ...renders.filter((one) => inScope(one.file)).flatMap((render) => render.handed.map((one) => ({ ...one, file: render.file }))),
  ];
  const kinds = ["form", "link", "fetch", "redirect", "handed", "http"].map((kind) => {
    const list = links.filter((one) => one.kind === kind);
    const byOrder = list.filter((one) => one.entries.length === 1 && one.over?.length).length;
    const byName = list.filter((one) => one.name !== undefined).length;
    return { kind, all: list.length, one: list.filter((one) => one.entries.length === 1).length, several: list.filter((one) => one.entries.length > 1).length,
      none: list.filter((one) => !one.built && !one.entries.length).length, built: list.filter((one) => one.built).length, ...(byOrder ? { by_order: byOrder } : {}), ...(byName ? { by_name: byName } : {}) };
  }).filter((one) => one.all);
  return {
    engines: (mapping.workspace.templates?.get(source.alias) ?? []).map((engine) => engine.id),
    roots: [...new Set(facts.roots.filter((one) => one.source === source.alias).map((one) => one.dir))],
    files: shown.length,
    rendered: shown.filter((one) => rendered.has(one.path)).length,
    pulled: shown.filter((one) => pulled.has(one.path)).length,
    neither: shown.filter((one) => !rendered.has(one.path) && !pulled.has(one.path)).map((one) => codeFile(mapping, one.path)),
    renders: {
      sites: renders.length, resolved: renders.filter((one) => one.template).length,
      built: renders.filter((one) => one.name === null).map((one) => ({ file: codeFile(mapping, one.file), line: one.line, text: one.text })),
      unresolved: renders.filter((one) => one.name !== null && !one.template).map((one) => ({ file: codeFile(mapping, one.file), line: one.line, name: one.name! })),
    },
    routes_rendering: rendering, routes: routes.length,
    requests: kinds,
    unmatched: links.filter((one) => !one.built && !one.entries.length).map((one) => {
      const near = nearEntries(mapping, one, source.alias)[0];
      return { file: codeFile(mapping, one.file), line: one.line, kind: one.kind, method: one.method, path: one.path, ...(one.name !== undefined ? { name: one.name } : {}), ...(near ? { near: `${near.label} (${codeFile(mapping, near.file)}:${near.range.start.line})` } : {}) };
    }),
    several: links.filter((one) => one.entries.length > 1).map((one) => ({ file: codeFile(mapping, one.file), line: one.line, kind: one.kind, method: one.method, path: one.path, entries: one.entries.map((key) => labelOf.get(key) ?? key) })),
    built: links.filter((one) => one.built).map((one) => ({ file: codeFile(mapping, one.file), line: one.line, kind: one.kind, path: one.path })),
    rows: shown.map((one) => ({ file: codeFile(mapping, one.path), lines: one.lines, rendered_by: renders.filter((render) => render.template === one.path).length,
      pulled_by: own.filter((other) => other.pulls.some((pull) => pull.template === one.path)).length, pulls: one.pulls.length, requests: one.requests.length })),
    path_sets: facts.pathSets.filter((one) => one.source === source.alias && inScope(one.file)).map((one) => ({ file: codeFile(mapping, one.file), line: one.line, name: one.name,
      values: one.values.length, entries: new Set(one.values.flatMap((value) => value.entries)).size })),
    loads: shown.flatMap((template) => (template.loads ?? []).map((one) => ({ template: codeFile(mapping, template.path), line: one.line, kind: one.kind, path: one.path,
      ...(one.file ? { file: one.file, read: one.read === true } : {}) }))),
  };
}
