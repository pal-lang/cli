import { contentHash } from "./acceptance.js";
import type { SymbolRef } from "./declarations.js";
import { repoFile, symbolId } from "./ids.js";
import type { MappedIntent } from "./intents.js";
import type { Mapping } from "./mapping.js";
import { enclosingSymbol, lastLine } from "./intents.js";
import { certainCallees, certainCallers } from "./ref-graph.js";
import { importedSymbol } from "./refs.js";
import { codeFile } from "./ids.js";
import type { IntentPrint } from "./tripwire.js";
import { normaliseLine } from "../language/hash.js";

export const MAX_HOPS = 3;
export const MAX_LINKS = 64;

export interface ImpactHop {
  caller: string;
  file: string;
  line: number;
  col: number;
}

interface Evidence {
  intent: MappedIntent;
  path: ImpactHop[];
}

export interface ImpactSeed {
  symbol: SymbolRef;
  hash: string;
  /** The helper's hash without marker lines: a marker written in it while mapping is no change to its code. */
  codeHash: string;
  evidence: Evidence[];
}

const MARKER_LINE = /^\s*\/?pal-(?:intent|anchor|proof): /;
const fileLines = new WeakMap<Mapping, Map<string, string[]>>();

/** A routine's code without blank, comment and marker lines, hashed: what it does, not what is written beside it. */
export function codeHashOf(mapping: Mapping, symbol: SymbolRef): string {
  const file = mapping.catalog.get(symbol.file);
  const found = file?.scan.symbols.find(({ id }) => id === symbol.id);
  if (!file || !found) return "";
  let cache = fileLines.get(mapping);
  if (!cache) fileLines.set(mapping, cache = new Map());
  let lines = cache.get(symbol.file);
  if (!lines) cache.set(symbol.file, lines = (mapping.workspace.tree.read(symbol.file)?.toString("utf8") ?? "").split("\n"));
  // A symbol is a scan's, so its file has a language plugin: the line comment is its.
  const comment = mapping.index.adapterFor(symbol.file)?.lineComment;
  if (comment === undefined) return "";
  return contentHash(lines.slice(found.range.start.line - 1, lastLine(found.range)).flatMap((raw) => {
    const line = normaliseLine(raw, comment);
    return line === null || MARKER_LINE.test(line) ? [] : [line];
  }));
}

export function symbolHash(mapping: Mapping, symbol: SymbolRef): string | undefined {
  return mapping.catalog.get(symbol.file)?.scan.spanHashes[symbol.id];
}

/** `owner`: the span is a whole routine around a marker, so only calls made by that routine itself count, not calls in routines nested in it. */
type Governed<T> = Map<string, { start: number; end: number; value: T; owner?: string }[]>;

/**
 * Where an intent's dependency impact starts: its enforcement markers' spans, or the spans its attachment
 * derives when it has no marker span. A class-attached intent governs its class, but only calls from the
 * code that enforces it can affect it.
 */
export function impactSpans<S extends { from: "marker" | "derived" }>(spans: readonly S[]): readonly S[] {
  return spans.some(({ from }) => from === "marker") ? spans.filter(({ from }) => from === "marker") : spans;
}

function addSpan<T>(governed: Governed<T>, span: { file: string; start: number; end: number }, value: T, owner?: string): void {
  const entry = { start: span.start, end: span.end, value, ...owner === undefined ? {} : { owner } };
  const spans = governed.get(span.file);
  if (spans) spans.push(entry);
  else governed.set(span.file, [entry]);
}

/** The same bounded certain-call paths used for review, without requiring an edit or base. */
export function potentialImpacts(mapping: Mapping, seeds: readonly SymbolRef[]) {
  const governed: Governed<MappedIntent> = new Map();
  for (const intent of mapping.intents.intents) for (const span of impactSpans(intent.spans)) addSpan(governed, span, intent);
  return seeds.map((symbol) => {
    const found = walk(mapping, symbol, governed, ({ slug }) => slug);
    return { symbol, limited: found.limited, evidence: found.evidence.map(({ value: intent, path }) => ({ intent, path })) };
  });
}

const key = (ref: SymbolRef) => JSON.stringify([ref.file, ref.id]);
const ROUTINE_KINDS: ReadonlySet<string> = new Set(["function", "method"]);

/**
 * A value bound at module level by assignment (`PUBLIC_PATHS = {...}`, `LIMIT = 5`, `WINDOW = timedelta(days=7)`):
 * the language plugin's `variable` symbol with no parent. Not a function or class (calls cover those), not a field.
 */
export function isModuleValue(mapping: Mapping, ref: SymbolRef): boolean {
  const file = mapping.catalog.get(ref.file);
  const symbol = file && !file.test ? file.scan.symbols.find(({ id }) => id === ref.id) : undefined;
  return symbol?.kind === "variable" && symbol.parent === null;
}

type Reader = { caller: SymbolRef; top: true; sites: ImpactHop[] };
const readers_ = new WeakMap<Mapping, Map<string, Reader[]>>();
/**
 * Where code reads each module-level value by its plain name: in its own file (`scan.ownNames`), or in a file that
 * imports it by name (`scan.importedNames`, the import resolved to the defining file of the same source). Grouped by
 * the routine the read is in, or the file's top-level code. Built once per mapping.
 */
function readersOf(mapping: Mapping, value: SymbolRef): Reader[] {
  let index = readers_.get(mapping);
  if (!index) {
    readers_.set(mapping, index = new Map());
    for (const file of mapping.catalog.values()) {
      if (file.test) continue;
      const topLevel = new Map(file.scan.symbols.filter((symbol) => symbol.parent === null && symbol.kind === "variable").map((symbol) => [symbol.name, symbol]));
      const imports = new Map(file.scan.imports.filter(({ name }) => name !== null && name !== "*").map((item) => [item.local, item]));
      const reads: { target: SymbolRef; line: number; col: number }[] = [];
      for (const use of file.scan.ownNames ?? []) {
        const symbol = topLevel.get(use.text);
        if (symbol) reads.push({ target: { file: file.path, id: symbol.id }, ...use.position });
      }
      const resolved = new Map<string, SymbolRef | null>();
      for (const use of file.scan.importedNames ?? []) {
        if (!resolved.has(use.text)) {
          const target = importedSymbol(mapping.index, file, imports.get(use.text)!);
          resolved.set(use.text, target && mapping.catalog.get(target.file)?.source === file.source && isModuleValue(mapping, target) ? target : null);
        }
        const target = resolved.get(use.text);
        if (target) reads.push({ target, ...use.position });
      }
      for (const { target, line, col } of reads) {
        const routine = enclosingSymbol(file.scan.symbols, line, ROUTINE_KINDS);
        const caller = routine ? { file: file.path, id: routine.id } : { file: file.path, id: "(top level)" };
        const list = index.get(key(target)) ?? [];
        if (!index.has(key(target))) index.set(key(target), list);
        let reader = list.find((one) => key(one.caller) === key(caller));
        // Only a read in the rule's own code counts (its marked span, or the rest of its marked routine): the search
        // does not go on to the callers of the code that reads it.
        if (!reader) list.push(reader = { caller, top: true, sites: [] });
        reader.sites.push({ caller: routine ? symbolId(mapping, file.path, routine.id) : `${codeFile(mapping, file.path)}#top-level`, file: codeFile(mapping, file.path), line, col });
      }
    }
  }
  return index.get(key(value)) ?? [];
}

/**
 * The code that reads a module-level value by its plain name, by the routine the read is in (or the file's top-level
 * code, `(top level)`): where a change to the value is felt first, as dependency impact walks it.
 */
export function valueReaders(mapping: Mapping, value: SymbolRef): { caller: SymbolRef; sites: { file: string; line: number }[] }[] {
  const readers = readers_.get(mapping) ? readersOf(mapping, value) : readersOfOne(mapping, value);
  return readers.map(({ caller, sites }) => ({ caller, sites: sites.map(({ file, line }) => ({ file: repoFile(mapping, file), line })) }));
}

/**
 * The readers of one module-level value, as `readersOf` finds them, reading only the files that can read it: its own
 * file, and the files that import a name it is bound to. The same rows, in the same order, without the whole index.
 */
function readersOfOne(mapping: Mapping, value: SymbolRef): Reader[] {
  const symbol = mapping.catalog.get(value.file)?.scan.symbols.find(({ id }) => id === value.id);
  if (!symbol || !isModuleValue(mapping, value)) return [];
  const out: Reader[] = [];
  for (const file of mapping.catalog.values()) {
    if (file.test) continue;
    const reads: { line: number; col: number }[] = [];
    if (file.path === value.file) for (const use of file.scan.ownNames ?? []) if (use.text === symbol.name) reads.push(use.position);
    const imports = file.scan.imports.filter(({ name }) => name === symbol.name);
    if (imports.length) {
      const locals = new Map(file.scan.imports.filter(({ name }) => name !== null && name !== "*").map((item) => [item.local, item]));
      const resolved = new Map<string, boolean>();
      for (const use of file.scan.importedNames ?? []) {
        const item = locals.get(use.text);
        if (!item || item.name !== symbol.name) continue;
        if (!resolved.has(use.text)) {
          const target = importedSymbol(mapping.index, file, item);
          resolved.set(use.text, !!target && key(target) === key(value) && mapping.catalog.get(target.file)?.source === file.source);
        }
        if (resolved.get(use.text)) reads.push(use.position);
      }
    }
    for (const { line, col } of reads.sort((a, b) => a.line - b.line || a.col - b.col)) {
      const routine = enclosingSymbol(file.scan.symbols, line, ROUTINE_KINDS);
      const caller = routine ? { file: file.path, id: routine.id } : { file: file.path, id: "(top level)" };
      let reader = out.find((one) => key(one.caller) === key(caller));
      if (!reader) out.push(reader = { caller, top: true, sites: [] });
      reader.sites.push({ caller: routine ? symbolId(mapping, file.path, routine.id) : `${codeFile(mapping, file.path)}#top-level`, file: codeFile(mapping, file.path), line, col });
    }
  }
  return out;
}

/** Start at edited code and stop after a small, deterministic search of incoming calls. */
export function dependencyImpacts(mapping: Mapping, base: Mapping | null, intents: ReadonlyMap<string, IntentPrint>): { seeds: ImpactSeed[]; limited: number; limitedAt?: SymbolRef[] } {
  const governed: Governed<IntentPrint> = new Map();
  const sources = new Set<string>();
  for (const print of intents.values()) for (const span of impactSpans(print.spans)) {
    addSpan(governed, span, print);
    // The rest of a routine that holds the marker is the rule's code too (review reads it as routine code), so a
    // helper called anywhere in it, a catch block's error handler, reaches the rule. Routines nested in it (the
    // routes of an app factory) are their own code: their calls do not reach a rule marked in the factory body.
    const symbols = mapping.catalog.get(span.file)?.scan.symbols ?? [];
    const routine = enclosingSymbol(symbols, span.start, ROUTINE_KINDS);
    if (routine && (routine.range.start.line < span.start || lastLine(routine.range) > span.end)) {
      addSpan(governed, { file: span.file, start: routine.range.start.line, end: lastLine(routine.range) }, print, routine.id);
    }
    const source = mapping.catalog.get(span.file)?.source;
    if (source !== undefined) sources.add(source);
  }
  const seeds: ImpactSeed[] = [];
  let limited = 0;
  // The changed symbols whose search stopped before it reached every caller: named where the limit is reported.
  const limitedAt: SymbolRef[] = [];
  for (const file of mapping.catalog.values()) {
    const before = base?.catalog.get(file.path);
    if (file.test || !sources.has(file.source) || before?.scan === file.scan) continue;
    for (const { id, kind, parent } of file.scan.symbols) {
      // A value bound at module level counts as the code that reads it relies on it, as on a function it calls.
      if (kind !== "function" && kind !== "method" && !(kind === "variable" && parent === null)) continue;
      const old = before?.source === file.source ? before.scan.spanHashes[id] : undefined;
      const hash = file.scan.spanHashes[id];
      if (!hash || old === hash) continue;
      const symbol = { file: file.path, id };
      const found = walk(mapping, symbol, governed, ({ intent }) => intent.slug);
      if (found.limited) { limited++; limitedAt.push(symbol); }
      if (found.evidence.length) seeds.push({
        symbol, hash, codeHash: codeHashOf(mapping, symbol),
        // Which rules reach the helper, and by what path: traced on every run, never recorded.
        evidence: found.evidence.map(({ value: { intent }, path }) => ({ intent, path })),
      });
    }
  }
  return { seeds, limited, limitedAt };
}

function walk<T>(mapping: Mapping, seed: SymbolRef, governed: Governed<T>, identity: (value: T) => string) {
  const seen = new Set([key(seed)]);
  const pending: { symbol: SymbolRef; path: ImpactHop[]; hashes: string[] }[] = [{ symbol: seed, path: [], hashes: [] }];
  const evidence = new Map<string, { value: T; path: ImpactHop[]; hashes: string[] }>();
  let links = 0;
  let limited = false;
  // A module-level value is reached by the code that reads its name, and only there.
  const first = isModuleValue(mapping, seed) ? readersOf(mapping, seed) : null;
  for (const step of pending) {
    const links_: Iterable<{ caller: SymbolRef; sites: readonly { file: string; line: number; col: number; caller?: string }[]; top?: boolean }> =
      step.symbol === seed && first ? first : certainCallers(mapping, step.symbol);
    for (const { caller, sites, top } of links_) {
      if (key(caller) === key(seed)) continue;
      if (step.path.length === MAX_HOPS) {
        if (!seen.has(key(caller))) { limited = true; break; }
        continue;
      }
      // A value's readers are a finite list of the code that names it: read whole, never cut.
      if (!first && links === MAX_LINKS) return { evidence: [...evidence.values()], limited: true };
      links++;
      const id = symbolId(mapping, caller.file, caller.id);
      const pathAt = ({ file, line, col, caller: reader }: (typeof sites)[number]) => [{ caller: reader ?? id, file, line, col }, ...step.path];
      const hashes = [symbolHash(mapping, caller) ?? "", ...step.hashes];
      for (const site of sites) for (const span of governed.get(caller.file) ?? []) {
        if (site.line < span.start || site.line > span.end || (span.owner !== undefined && span.owner !== caller.id)) continue;
        const id = identity(span.value);
        if (!evidence.has(id)) evidence.set(id, { value: span.value, path: pathAt(site), hashes });
      }
      const next = key(caller);
      // Top-level code has no callers to follow.
      if (top || seen.has(next)) continue;
      seen.add(next);
      pending.push({ symbol: caller, path: pathAt(sites[0]!), hashes });
    }
  }
  return { evidence: [...evidence.values()], limited };
}

const CALLABLE: ReadonlySet<string> = new Set(["function", "method"]);

/** Code that relies on an intent or that an intent relies on: one caller or callee, `hops` calls away. */
export interface Dependent {
  slug: string;
  /** `@alias/file::symbol` of the code that relies on the intent. */
  symbol: string;
  file: string;
  line: number;
  hops: number;
}

/** The functions an intent's enforcing code sits in. */
function enforcing(mapping: Mapping, intent: Pick<MappedIntent, "spans">): SymbolRef[] {
  const found = new Map<string, SymbolRef>();
  for (const span of impactSpans(intent.spans)) {
    const symbol = enclosingSymbol(mapping.catalog.get(span.file)?.scan.symbols ?? [], span.start, CALLABLE);
    if (symbol) found.set(key({ file: span.file, id: symbol.id }), { file: span.file, id: symbol.id });
  }
  return [...found.values()];
}

/**
 * The callers that rely on an intent: certain calls, up to three hops, into the functions that enforce it,
 * nearest first. When a rule or flow changes, these are the places that may break. Code the same intent
 * governs is the intent's own code, not a dependent.
 */
export function dependents(mapping: Mapping, intent: MappedIntent, limit = 8): { items: Dependent[]; more: number } {
  const own = (file: string, line: number) => intent.spans.some((span) => span.file === file && span.start <= line && line <= span.end);
  return callersOf(mapping, enforcing(mapping, intent), intent.slug, own, limit);
}

/** The callers that rely on the function at a code location, such as a routine whose flow changed. */
export function dependentsAt(mapping: Mapping, file: string, line: number, label: string, limit = 8): { items: Dependent[]; more: number } {
  const symbol = enclosingSymbol(mapping.catalog.get(file)?.scan.symbols ?? [], line, CALLABLE);
  return symbol ? callersOf(mapping, [{ file, id: symbol.id }], label, () => false, limit) : { items: [], more: 0 };
}

function callersOf(mapping: Mapping, seeds: SymbolRef[], slug: string, own: (file: string, line: number) => boolean, limit: number) {
  const seen = new Set(seeds.map(key));
  const items: Dependent[] = [];
  let pending = seeds;
  for (let hops = 1; hops <= MAX_HOPS && pending.length; hops++) {
    const next: SymbolRef[] = [];
    for (const symbol of pending) for (const { caller, sites } of certainCallers(mapping, symbol)) {
      if (seen.has(key(caller))) continue;
      seen.add(key(caller));
      next.push(caller);
      const site = sites[0]!;
      if (!own(caller.file, site.line)) items.push({ slug, symbol: symbolId(mapping, caller.file, caller.id), file: caller.file, line: site.line, hops });
    }
    pending = next;
  }
  return { items: items.slice(0, limit), more: Math.max(0, items.length - limit) };
}

/**
 * The intents a symbol relies on through the code it calls: certain calls, up to three hops, into code
 * that enforces an intent. A caller inherits these rules: changing how it uses that code can break them,
 * and changing them can break it.
 */
export function reliedOn(mapping: Mapping, symbol: SymbolRef, ownSlugs: ReadonlySet<string> = new Set()): (Dependent & { via: string[]; defined?: number; call?: { file: string; line: number }; root?: { file: string; line: number } })[] {
  const governed = new Map<string, { start: number; end: number; intent: MappedIntent }[]>();
  for (const intent of mapping.intents.intents) for (const span of impactSpans(intent.spans)) {
    if (ownSlugs.has(intent.slug)) continue;
    governed.set(span.file, [...governed.get(span.file) ?? [], { start: span.start, end: span.end, intent }]);
  }
  const found = new Map<string, Dependent & { via: string[]; defined?: number; call?: { file: string; line: number }; root?: { file: string; line: number } }>();
  const seen = new Set([key(symbol)]);
  // `root`: the call in the symbol itself that the path starts from (the route's own permission call).
  let pending: { symbol: SymbolRef; via: string[]; root?: { file: string; line: number } }[] = [{ symbol, via: [] }];
  for (let hops = 1; hops <= MAX_HOPS && pending.length; hops++) {
    const next: typeof pending = [];
    for (const step of pending) for (const { callee, sites } of certainCallees(mapping, step.symbol, true)) {
      if (seen.has(key(callee))) continue;
      seen.add(key(callee));
      const via = [...step.via, symbolId(mapping, callee.file, callee.id)];
      const root = step.root ?? (sites[0] ? { file: repoFile(mapping, sites[0].file), line: sites[0].line } : undefined);
      next.push({ symbol: callee, via, ...(root ? { root } : {}) });
      const code = mapping.catalog.get(callee.file)?.scan.symbols.find(({ id }) => id === callee.id);
      if (!code) continue;
      for (const span of governed.get(callee.file) ?? []) {
        if (span.start > lastLine(code.range) || span.end < code.range.start.line || found.has(span.intent.slug)) continue;
        // The call into the rule's code: its arguments often say what the rule decides here (require_role(user, Role.admin)).
        const call = sites[0] ? { file: repoFile(mapping, sites[0].file), line: sites[0].line } : undefined;
        // `line`: where the intent's marker governs; `defined`: where the code it is marked in starts.
        found.set(span.intent.slug, { slug: span.intent.slug, symbol: via.at(-1)!, file: callee.file, line: span.start, defined: code.range.start.line, hops, via, ...(call ? { call } : {}), ...(root ? { root } : {}) });
      }
    }
    pending = next;
  }
  return [...found.values()].sort((a, b) => a.hops - b.hops || a.slug.localeCompare(b.slug, "en"));
}
