/**
 * The structure `context` prints around any symbol the scan knows, mapped or not: what a routine calls in order
 * (CALLS), who uses it, code and tests apart (CALLERS), the framework entries that reach it (ENTRIES), the tests that
 * reach it, tagged as proof or not (TESTS), and the places that name a type (TYPED USES). Facts of the scan, the
 * reference graph and the site table only: no inference, and where a walk stops at a limit the result says so.
 */
import type { CodeSymbol } from "../language/contract.js";
import { callClass, callKnown, callSites, signatureCalls } from "./calls.js";
import type { SymbolRef } from "./declarations.js";
import { entryPoints } from "./entry-points.js";
import { codeFile, repoFile, symbolId } from "./ids.js";
import { lastLine } from "./intents.js";
import type { Mapping } from "./mapping.js";
import { entriesUp, isWholeClass, membersOf, refLinks, refSide } from "./ref-graph.js";
import { TEST_DEPTH, testsReaching } from "./test-reach.js";
import { typedUses } from "./typed-uses.js";

/** How many calls up the ENTRIES walk goes. */
export const ENTRY_DEPTH = 5;
const ROUTINES = new Set(["function", "method"]);
const TYPES = new Set(["class", "interface", "enum", "type"]);

export interface StructureCall {
  line: number;
  col: number;
  /** The call's dotted text as written. */
  text: string;
  /** The callee's definition; `null` when no one symbol is known. */
  target: { id: string; file: string; line: number } | null;
  /** `certain`: the code says which symbol; `name-only`: only the name matches; `outside`: a library or the
   * language's own; `unresolved`: nothing of that name is known. */
  match: "certain" | "name-only" | "outside" | "unresolved";
  /** For a name-only call: how many symbols have that name; for a certain one, how many it names when more than one. */
  candidates?: number;
  /** A name-only call on a name a built-in type's method also has. */
  builtin_name?: true;
  /** What PAL knows of a call it cannot place on one symbol (`callKnown`). */
  known?: string;
}

/** Calls counted by their written name, most frequent first, then by name. */
/**
 * Calls by their written name, most first. `own`: of `total`, the calls of a name the language itself provides
 * (`str(x)`, `print(x)`, as the lang plugin's builtins say), counted and not named: they say nothing of where code is.
 */
export interface CallNames { total: number; names: { name: string; count: number; known?: string; own?: true }[]; own?: number }

export interface StructureUser {
  /** The user's symbol id in its file, an entry's label, a test's id, or `top-level code`. */
  name: string;
  file: string;
  /** Its first site. */
  line: number;
  match: "certain" | "name-only";
  kind: "symbol" | "entry" | "test" | "module" | "event" | "binding";
  /** An entry that runs the target before its handler (a guard). */
  guard?: true;
  /** Intents marked in the user's code (an entry: in its handler). */
  intents: string[];
  /** Top-level code whose every site is inside a framework entry's own lines (a decorator's dependency list): the
   * entry's row says it, so the row is counted and not listed. */
  in_entry?: true;
}

export interface StructureEntry {
  label: string;
  /** What the framework itself calls the entry, when it gives one. */
  name?: string;
  kind: string;
  method?: string;
  path?: string;
  file: string;
  line: number;
  /** Calls from the entry to the target: 1 when the target is its handler or guard. */
  hops: number;
  /** The entry reaches the target through one of its guards, before its handler. */
  guard: boolean;
  handler: string | null;
}

/** A test function that calls the symbol: `line` is its own first line (as every test place is printed), `called_at`
 * the line of its first call or request. */
export interface StructureTest { file: string; line: number; called_at: number; unit: string; proof: { slug: string; case: string }[] }

export interface Structure {
  /** A routine's call sites in written order, or for a class, what its methods use. */
  /** A routine's calls: `rows` are those into the project (certain or name-only, a name built-in types also have
   * marked `builtin_name`), in written order; the calls that leave it (`outside`: a library, the language's own, or a
   * receiver the code writes holds something outside the project) and those nothing of that name is known for
   * (`unresolved`) are counted by name, most frequent first, as are the name-only ones on a name built-in types also
   * have (`builtin`). `total` counts every call site; `certain`, `name_only`, `builtin.total`, `outside.total` and
   * `unresolved.total` add up to it; `project` counts the rows. `signature`: calls in the routine's signature (a
   * parameter's default), not counted in `total`. */
  calls?: { total: number; project: number; certain: number; name_only: number; rows: StructureCall[]; builtin: CallNames; outside: CallNames; unresolved: CallNames; signature: CallNames; ref: string }
    | { through_methods: true; methods: number; dependencies: number; ref: string };
  /** `builtin_hidden`: users that match only by a name built-in types also have, left out of `code` and `tests` and counted. */
  callers?: { code: { total: number; files: number; rows: StructureUser[] }; tests: { total: number; files: number; rows: StructureUser[] }; builtin_hidden?: number; ref: string; whole?: true };
  entries?: { total: number; rows: StructureEntry[]; depth: number; stopped: boolean };
  tests?: { direct: { total: number; rows: StructureTest[] }; further: { total: number; files: string[] }; depth: number; tagged: number; intents: string[]; ref: string };
  typed?: { total: number; files: { file: string; count: number }[]; ref: string };
  /** A class's fields the scan knows: how many, and the first in line order that refs finds a user of (`path::Class.field`). */
  fields?: { total: number; first: string; ref: string };
}

/** The structure of one symbol of real code. */
export function structureOf(mapping: Mapping, at: SymbolRef, code: CodeSymbol): Structure {
  const ref = symbolId(mapping, at.file, at.id);
  const whole = isWholeClass(mapping, at);
  const members: SymbolRef[] = whole ? membersOf(mapping, at) : [at];
  const out: Structure = {};
  if (ROUTINES.has(code.kind)) out.calls = { ...routineCalls(mapping, at), ref };
  else if (whole) {
    const down = refSide(mapping, at, "down", 0, true, { whole: true });
    out.calls = { through_methods: true, methods: members.length - 1, dependencies: down.total, ref };
  }
  out.callers = { ...callersOf(mapping, at, whole), ref, ...(whole ? { whole: true as const } : {}) };
  const reached = entriesReaching(mapping, at, whole);
  if (reached) out.entries = reached;
  out.tests = { ...testsOf(mapping, members), ref };
  // Who reads a field is a refs question too (`refs path::Class.field --up`): the first field with a user to show.
  if (TYPES.has(code.kind)) {
    const fields = (mapping.index.childSymbols.get(`${at.file}#${at.id}`) ?? []).filter((child) => child.kind === "field")
      .sort((a, b) => a.range.start.line - b.range.start.line || (a.id < b.id ? -1 : 1));
    const used = fields.find((field) => refLinks(mapping, { file: at.file, id: field.id }, "up").length > 0);
    if (used) out.fields = { total: fields.length, first: used.id.slice(used.id.lastIndexOf(".") + 1), ref: `${repoFile(mapping, at.file)}::${used.id}` };
  }
  if (TYPES.has(code.kind)) {
    const typed = typedUses(mapping, at);
    const files = new Map<string, number>();
    for (const use of typed) files.set(use.file, (files.get(use.file) ?? 0) + 1);
    out.typed = { total: typed.length, files: [...files].map(([file, count]) => ({ file: codeFile(mapping, file), count })).sort((a, b) => b.count - a.count || (a.file < b.file ? -1 : 1)), ref };
  }
  return out;
}

/**
 * The framework entries that reach a symbol (a class taken whole) through certain callers in code, at most
 * `ENTRY_DEPTH` calls up, nearest first, each with whether it reaches it through a guard; `undefined` when the
 * workspace has no entries at all.
 */
export function entriesReaching(mapping: Mapping, at: SymbolRef, whole = isWholeClass(mapping, at)): NonNullable<Structure["entries"]> | undefined {
  let entries: ReturnType<typeof entryPoints>["entries"] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  if (!entries.length) return undefined;
  const walk = entriesUp(mapping, at, ENTRY_DEPTH, whole);
  const rows = walk.entries.flatMap(({ entry: node, hops, via }) => {
    const position = node.origin?.position;
    const entry = entries.find((one) => one.file === node.file && position && one.range.start.line === position.line && one.range.start.col === position.col);
    if (!entry) return [];
    const guard = entry.guards.some((one) => one.file === via.file && one.id === via.id) && !(entry.handler?.file === via.file && entry.handler.id === via.id);
    return [{ label: entry.label, ...(entry.name !== undefined ? { name: entry.name } : {}), kind: entry.kind, ...(entry.http?.method !== undefined ? { method: entry.http.method } : {}), ...(entry.http?.path !== undefined ? { path: entry.http.path } : {}),
      file: codeFile(mapping, entry.file), line: entry.range.start.line, hops, guard,
      handler: entry.handler ? entry.handler.id : null }];
  }).sort((a, b) => a.hops - b.hops || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  return { total: rows.length, rows, depth: ENTRY_DEPTH, stopped: walk.stopped };
}

/** A routine's own call sites, in written order, each with its callee's definition or why there is none. */
function routineCalls(mapping: Mapping, at: SymbolRef): Omit<NonNullable<Extract<Structure["calls"], { rows: unknown }>>, "ref"> {
  const file = mapping.catalog.get(at.file);
  const none = { total: 0, names: [] };
  if (!file) return { total: 0, project: 0, certain: 0, name_only: 0, rows: [], builtin: none, outside: none, unresolved: none, signature: none };
  // The calls of a name the language itself provides, by place: counted with the others outside, not named.
  const own = new Set<number>();
  const rows = callSites(mapping.index, file, at.id).map(({ site, ref }): StructureCall => {
    const base = { line: site.position.line, col: site.position.col, text: site.text };
    const place = (target: SymbolRef) => {
      const found = mapping.index.symbol(target);
      return found ? { id: symbolId(mapping, found.file, found.symbol.id), file: codeFile(mapping, found.file), line: found.symbol.range.start.line } : null;
    };
    const placed = callClass(mapping.index, file, site, ref);
    if (placed === "certain" && (ref.kind === "certain")) return { ...base, target: ref.targets.length === 1 ? place(ref.targets[0]!) : null, match: "certain",
      ...(ref.targets.length > 1 ? { candidates: ref.targets.length } : {}) };
    if (ref.kind === "name-only" || placed === "builtin-name") {
      const builtin = placed === "builtin-name";
      const targets = ref.kind === "name-only" ? ref.targets : [];
      return { ...base, target: targets.length === 1 ? place(targets[0]!) : null, match: "name-only", candidates: targets.length,
        ...(builtin ? { builtin_name: true as const } : {}), known: callKnown(mapping, file, site, ref, { candidates: !builtin }) };
    }
    // A library through an import or a receiver it holds, or a name the language itself provides: outside the project.
    const outside = placed === "outside";
    if (outside && ref.kind === "none") own.add(site.position.line * 100000 + site.position.col);
    return { ...base, target: null, match: outside ? "outside" : "unresolved", ...(outside && !(ref.kind === "external" && ref.receiver) ? {} : { known: callKnown(mapping, file, site, ref) }) };
  });
  const named = (keep: (row: StructureCall) => boolean): CallNames => {
    const counts = new Map<string, number>();
    const known = new Map<string, string>();
    for (const row of rows) if (keep(row)) { counts.set(row.text, (counts.get(row.text) ?? 0) + 1); if (row.known && !known.has(row.text)) known.set(row.text, row.known); }
    const names = [...counts].map(([name, count]) => ({ name, count, ...(known.has(name) ? { known: known.get(name)! } : {}) })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { total: names.reduce((n, one) => n + one.count, 0), names };
  };
  const project = rows.filter((row) => row.match === "certain" || row.match === "name-only");
  const signature = new Map<string, number>();
  for (const text of signatureCalls(mapping.index, file, at.id)) signature.set(text, (signature.get(text) ?? 0) + 1);
  const signatureNames = [...signature].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
  return { total: rows.length, project: project.length, certain: rows.filter((row) => row.match === "certain").length,
    name_only: rows.filter((row) => row.match === "name-only" && !row.builtin_name).length, rows: project,
    builtin: named((row) => row.match === "name-only" && row.builtin_name === true), outside: (() => {
      // Every name, as before; a name the language itself provides is marked, and counted apart.
      const isOwn = (row: StructureCall) => own.has(row.line * 100000 + row.col);
      const all = named((row) => row.match === "outside");
      const ownNames = new Set(rows.filter((row) => row.match === "outside" && isOwn(row)).map((row) => row.text));
      const counted = rows.filter((row) => row.match === "outside" && isOwn(row)).length;
      return counted ? { total: all.total, names: all.names.map((one) => (ownNames.has(one.name) ? { ...one, own: true as const } : one)), own: counted } : all;
    })(),
    unresolved: named((row) => row.match === "unresolved"), signature: { total: signatureNames.reduce((n, one) => n + one.count, 0), names: signatureNames } };
}

/** The users of a symbol (a class taken whole), code and tests apart, each with its first site and its intents. */
function callersOf(mapping: Mapping, at: SymbolRef, whole: boolean): { code: { total: number; files: number; rows: StructureUser[] }; tests: { total: number; files: number; rows: StructureUser[] }; builtin_hidden?: number } {
  // A user that matches only by a name built-in types also have (`headers.get` for a `get`) is counted, as refs does.
  const side = refSide(mapping, at, "up", Infinity, true, whole ? { whole: true } : {});
  let entries: ReturnType<typeof entryPoints>["entries"] = [];
  const code: StructureUser[] = [];
  const tests: StructureUser[] = [];
  const files = { code: new Set<string>(), tests: new Set<string>() };
  for (const group of side.files) {
    const path = repoFile(mapping, group.file);
    const test = mapping.catalog.get(path)?.test ?? false;
    for (const user of group.symbols) {
      const first = user.sites[0]!;
      const match = user.match === "certain" ? "certain" as const : "name-only" as const;
      const origin = user.origin;
      let row: StructureUser;
      if (origin?.kind === "entry") {
        if (!entries.length) try { entries = entryPoints(mapping).entries; } catch { entries = []; }
        const entry = entries.find((one) => one.file === path && one.range.start.line === origin.position.line && one.range.start.col === origin.position.col);
        const guard = !!entry && entry.guards.some((one) => one.file === at.file && one.id === at.id) && !(entry.handler?.file === at.file && entry.handler.id === at.id);
        const handler = entry?.handler ? mapping.index.symbol(entry.handler)?.symbol : undefined;
        row = { name: origin.label, file: group.file, line: origin.position.line, match, kind: "entry", ...(guard ? { guard: true as const } : {}),
          intents: handler && entry?.handler ? intentsIn(mapping, entry.handler.file, handler.range.start.line, lastLine(handler.range)) : [] };
      } else if (origin) {
        if (origin.kind === "module" && !entries.length) try { entries = entryPoints(mapping).entries; } catch { entries = []; }
        const inEntry = origin.kind === "module" && user.sites.every((site) => entries.some((one) => one.file === path && one.range.start.line <= site.line && site.line <= lastLine(one.range)));
        row = { name: origin.kind === "module" ? "top-level code" : origin.label, file: group.file, line: first.line, match, kind: origin.kind === "module" ? "module" : origin.kind,
          intents: intentsIn(mapping, path, first.line, first.line), ...(inEntry ? { in_entry: true as const } : {}) };
      } else {
        const id = user.id.slice(user.id.indexOf("::") + 2);
        const symbol = mapping.index.symbol({ file: path, id })?.symbol;
        row = { name: id, file: group.file, line: first.line, match, kind: "symbol", intents: symbol ? intentsIn(mapping, path, symbol.range.start.line, lastLine(symbol.range)) : [] };
      }
      (test ? tests : code).push(row);
      files[test ? "tests" : "code"].add(group.file);
    }
  }
  // Certain users first, then by place.
  const order = (a: StructureUser, b: StructureUser) => Number(a.match !== "certain") - Number(b.match !== "certain") || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  return { code: { total: code.length, files: files.code.size, rows: code.sort(order) }, tests: { total: tests.length, files: files.tests.size, rows: tests.sort(order) },
    ...(side.builtin_hidden ? { builtin_hidden: side.builtin_hidden } : {}) };
}

/** The tests that reach the symbol (a class: it or one of its methods), the direct ones with the proof cases tagged on them. */
export function testsOf(mapping: Mapping, members: readonly SymbolRef[]): Omit<NonNullable<Structure["tests"]>, "ref"> {
  const reached = testsReaching(mapping, members);
  const tags = new Map<string, { slug: string; case: string }[]>();
  for (const intent of mapping.intents.intents) for (const one of intent.cases) for (const test of one.tests) {
    const key = `${test.file}::${test.test}`;
    tags.set(key, [...tags.get(key) ?? [], { slug: intent.slug, case: one.name }]);
  }
  const rows = reached.units.map(({ file, unit, line }): StructureTest => {
    const found = mapping.catalog.get(file)?.scan.testUnits.find((one) => one.id === unit);
    const proof = [unit, ...found?.groups ?? []].flatMap((id) => tags.get(`${file}::${id}`) ?? []);
    return { file: codeFile(mapping, file), line: found?.range.start.line ?? line, called_at: line, unit, proof };
  });
  // Tagged first, then by place.
  rows.sort((a, b) => Number(!a.proof.length) - Number(!b.proof.length) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const direct = new Set(reached.units.map(({ file }) => file));
  const further = reached.files.filter((file) => !direct.has(file)).map((file) => codeFile(mapping, file));
  const tagged = rows.filter((row) => row.proof.length);
  return { direct: { total: rows.length, rows }, further: { total: further.length, files: further }, depth: TEST_DEPTH, tagged: tagged.length,
    intents: [...new Set(tagged.flatMap((row) => row.proof.map(({ slug }) => slug)))] };
}

/** Intents marked in lines `start..end` of a file. */
function intentsIn(mapping: Mapping, path: string, start: number, end: number): string[] {
  return mapping.intents.intents.filter(({ spans }) => spans.some((span) => span.from === "marker" && span.file === path && span.start <= end && start <= span.end)).map(({ slug }) => slug);
}
