import { createHash } from "node:crypto";
import type { Mapping } from "../engine/mapping.js";
import type { CodeSymbol, ConditionSite, LanguageAdapter } from "../language/contract.js";
import { callsAtLine, conditionsOn, headerEnd, lineOf, queriesOn } from "../engine/line-facts.js";
import { UNREAD_LINE_COMMENT } from "@pal-lang/sdk/lang";
import { normaliseLine } from "../language/hash.js";
import { comparisonAt, comparisonsOf, literalsOn, numbersOn, type ValueFacts } from "../language/literals.js";
import { namesIn, namesOf } from "../language/names.js";
import { receiverAround } from "../language/scope.js";
import { statedNumbers, wordingTokens } from "./wording-values.js";

/**
 * What the record keeps of code it checked: no text, only short fingerprints. Beside the span's own hash, the part of
 * the span that decides what a rule allows is fingerprinted on its own, so PAL can still tell the human's change
 * (a value the rule states, a comparison, a condition, the call a condition decides with, a test's assertions) from
 * the agent's (any other line). All of it is read through the lang plugin of each file: its conditions, calls and
 * bindings from the scan, its literals, numbers and operators from its facts; core holds no keyword, operator or quote
 * of a language. The earlier text itself is in the project's history (Git), never here.
 */

/** A fact's short hash: 8 hex characters. Facts are only ever compared or looked up, never read back. */
export const factHash = (text: string): string => createHash("sha256").update(`fact\0${text}`).digest("hex").slice(0, 8);
const print = (lines: readonly string[]): string => `#${createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16)}`;

/** A marker line as normalized code keeps it: `pal-intent: slug`, `/pal-intent: slug`. */
const INTENT_MARKER_LINE = /^\s*\/?pal-intent: ([\w-]+)$/;
const MARKER_TEXT = /pal-(?:intent|proof|anchor):.*$/;

/**
 * A quoted symbol the code compares with ("=", "@"), or a distinctive literal: a file name or path (todos.csv), an
 * error code (missing_alg), a coded name (RS256). A value too when the wording names it on its own.
 */
export const distinctive = (value: string): boolean => /^[^\w\s]{1,3}$/.test(value) || (/[A-Za-z]/.test(value) && /^[\w.\/-]{3,40}$/.test(value) &&
  (/\w[./]\w|^\//.test(value) || /[A-Za-z0-9]_[A-Za-z0-9]/.test(value) || /^[A-Za-z]+\d+$/.test(value)));

/**
 * The quoted symbols a code line holds, through the plugin's string literals: a literal whose text is one token of up to
 * 40 characters with no `\\` is a symbol when it is distinctive and written in a form that puts no value inside it;
 * the text of any other literal is read the same way for a literal written inside it (`'filename="todos.csv"'`: a
 * quoted value in a header or a message), by place.
 */
function symbolsAt(adapter: ValueFacts | null | undefined, code: string, offset = 0): { value: string; index: number }[] {
  return literalsOn(adapter, code).flatMap(({ text, index, interpolating }) => !/^[^\\\s]{1,40}$/u.test(text) ? symbolsAt(adapter, text, offset + index)
    : !interpolating && distinctive(text) ? [{ value: text, index: offset + index }] : []);
}

/**
 * The values a code line holds, read through the lang plugin of its file (its numbers, its string literals and its
 * comparisons), each with the comparison written next to it: `>200` for `len(t) > 200`, `200<` for `200 < n`, `403`
 * alone. A changed comparison is then a changed value.
 */
export function lineValues(line: string, adapter?: ValueFacts | null): { value: string; op: string; item: string }[] {
  const code = line.replace(MARKER_TEXT, "");
  return [...numbersOn(adapter, code), ...symbolsAt(adapter, code)].map(({ value, index }) => {
    const found = comparisonAt(adapter, code, index, index + value.length);
    const before = found && !found.after ? found.op : undefined;
    const after = found?.after ? found.op : undefined;
    const op = before ?? (after ? `${after}<-` : "");
    return { value, op, item: `${before ?? ""}${value}${after ? `${after}<-` : ""}` };
  });
}

/**
 * A condition as the record's facts read it: its text as written, the key of its shape (its operators as written, `not
 * and >=`; the record keeps a hash of it) and the names it reads (each dotted name's last part, the language's built-ins
 * and receivers left out).
 */
export interface ReadCondition { text: string; shape: string; names: string[] }

/** A condition of the scan as the record's facts read it, its names through its language's built-ins and receivers. */
export function readCondition(site: ConditionSite, adapter: Pick<LanguageAdapter, "builtins" | "receivers"> | null,
  symbols?: ReadonlyMap<string, CodeSymbol>): ReadCondition {
  // The receiver the routine around the condition declares (`@param.receiver`) is read as the plugin's `receivers` are.
  const declared = symbols ? receiverAround(symbols, site.in) : undefined;
  const stop = new Set([...adapter?.builtins ?? [], ...adapter?.receivers ?? [], ...declared !== undefined ? [declared] : []]);
  // Fingerprinted by its operators as written (`==` and `===` apart), else by its shape's tokens.
  return { text: site.test ?? site.text, shape: (site.operators ?? site.shape ?? []).join(" "),
    names: [...new Set((site.names ?? []).map((name) => name.split(".").at(-1)!).filter((name) => !stop.has(name)))] };
}

/**
 * The conditions a line of a file starts, read by the scan of the file: its clauses (`if`, `elif`, `while`), with
 * `returned` the values a routine returns that have a shape, then the conditions written inside a query string there
 * when the plugin gives them (kind `query`, keyed `q:` so that none equals a clause of code). `live`: whether the line's
 * text is the code the scan read (a recorded text is not, and none is read).
 */
export function lineConditions(ctx: FactContext, file: string, line: number | undefined, live: boolean, returned = false): ReadCondition[] {
  if (!live || line === undefined) return [];
  const adapter = ctx.adapter(file);
  const symbols = ctx.symbols?.(file);
  return [...ctx.conditionsAt(file, line, returned).filter((site) => site.kind !== "return" || !!site.shape?.length).map((site) => readCondition(site, adapter, symbols)),
    ...ctx.queriesAt(file, line).map((site) => { const read = readCondition(site, adapter, symbols); return { ...read, shape: `q:${read.shape}` }; })];
}

/**
 * A condition written over several lines (`if (` then one term per line, then `) {`) joined onto its first line, up to
 * where the scan says its header ends (`end`), so the values on it read as the whole condition's: a header its first
 * line leaves inside the language's brackets (its `call` brackets, opened more than closed), its lines joined by one
 * space, none after an opening bracket or before a closing one. Other lines are kept as they are, the joined ones too.
 */
export function joinConditions(lines: readonly string[], numbers: readonly (number | undefined)[], end: (line: number) => number | null,
  adapter?: Pick<LanguageAdapter, "call"> | null): string[] {
  const { open, close } = namesOf(adapter).call;
  const depth = (text: string) => text.split(open).length - text.split(close).length;
  return lines.map((text, index) => {
    const line = numbers[index];
    const last = line === undefined ? null : end(line);
    if (last === null || depth(text) <= 0) return text;
    let joined = text.trimEnd();
    for (let next = index + 1; next < lines.length && (numbers[next] ?? Infinity) <= last; next++) joined += ` ${lines[next]!.trim()}`;
    return joined.split(/(\s+)/u).filter((part, at, parts) => !(/^\s+$/u.test(part) && (parts[at - 1]?.endsWith(open) || parts[at + 1]?.startsWith(close)))).join("");
  });
}

/**
 * What the record keeps of a function some rule's code reaches, beside its code fingerprint: one entry per condition,
 * sorted (`conds`, the empty list too), the hash of its shape as a rule's own code row keeps it and, after a dot, 4 hex
 * characters of its text (`helperCondition`), and the hashes of its values with their comparison that some rule's
 * wording states (`stated`: `statedValues` of every rule), one per occurrence, sorted. A changed condition or a changed
 * stated value is then told apart from any other edit by the shapes, without its text; a condition only added or only
 * taken out from one changed in place; and, of several conditions of one shape, the one that came by its text's hash.
 * `print`: the one fingerprint of all condition shapes a record kept before (`#` and 8 hex characters), compared with
 * such a record and never written.
 */
export function helperFacts(lines: readonly { text: string; line?: number }[], stated: ReadonlySet<string>, file = "", ctx: FactContext = context): { conds: string[]; values: string[]; print: string } {
  const adapter = ctx.adapter(file);
  // Its clauses and the values it returns with a shape (a helper that answers the question returns its condition).
  const found = lines.flatMap(({ line }) => lineConditions(ctx, file, line, true, true));
  const shapes = found.map(({ shape }) => shape);
  return {
    conds: found.map(helperCondition).sort(),
    values: lines.flatMap(({ text }) => lineValues(text, adapter).map(({ item }) => factHash(item))).filter((hash) => stated.has(hash)).sort(),
    print: `#${factHash([...shapes].sort().join("\n"))}`,
  };
}

/** A helper condition's record entry: its shape's hash, a dot, and 4 hex characters of its text's hash. */
export const helperCondition = ({ shape, text }: { shape: string; text: string }): string => `${factHash(shape)}.${factHash(text).slice(0, 4)}`;
/** A recorded helper condition's shape hash and text hash (`null` in a list written before the text was kept). */
export const conditionParts = (entry: string): { shape: string; text: string | null } => {
  const dot = entry.indexOf(".");
  return dot < 0 ? { shape: entry, text: null } : { shape: entry.slice(0, dot), text: entry.slice(dot + 1) };
};

/** The comparisons a mapping's languages write, by their plugins' `operators` (core's default for one that says nothing). */
const comparisonsIn = new WeakMap<object, string[]>();
function mappingComparisons(mapping: Pick<Mapping, "intents"> & Partial<Pick<Mapping, "catalog" | "index">>): string[] {
  const known = comparisonsIn.get(mapping);
  if (known) return known;
  const adapters = new Set<LanguageAdapter | null>([...mapping.catalog?.values() ?? []].map((file) => mapping.index?.adapterFor(file.path) ?? null));
  if (!adapters.size) adapters.add(null);
  const found = [...new Set([...adapters].flatMap((adapter) => comparisonsOf(adapter?.operators)))].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  comparisonsIn.set(mapping, found);
  return found;
}

/**
 * The values these rules' wording states (numbers, distinctive symbols), where each is stated (the rule, or one of its
 * ?? cases), and every value hash they could have in code: the value or a neighbour of a number, with any comparison.
 */
export function statedValues(mapping: Pick<Mapping, "intents"> & Partial<Pick<Mapping, "catalog" | "index">>, slugs: readonly string[]) {
  const numbers = statedNumbers;
  const named = (text: string) => wordingTokens(text).filter(distinctive);
  const stated = mapping.intents.intents.filter(({ slug }) => slugs.includes(slug)).flatMap(({ slug, intent }) => [
    ...[...numbers(intent.text), ...named(intent.text)].map((value) => ({ value, where: `[${slug}]` })),
    ...intent.cases.flatMap(({ name, text }) => [...numbers(text), ...named(text)].map((value) => ({ value, where: `${slug}/${name}` })))]);
  const near = (value: string) => [value, ...(/^\d+$/.test(value) ? [String(Number(value) - 1), String(Number(value) + 1)] : [])];
  // A value hash is named by the stated values it could be, with any comparison.
  const byHash = new Map<string, { value: string; op: string; item: string }>();
  for (const value of new Set(stated.flatMap(({ value }) => near(value)))) for (const op of ["", ...mappingComparisons(mapping)]) {
    byHash.set(factHash(`${op}${value}`), { value, op, item: `${op}${value}` });
    if (op) byHash.set(factHash(`${value}${op}<-`), { value, op, item: `${value}${op}<-` });
  }
  return { stated, near, byHash };
}

/** Every value hash some rule's wording states (`statedValues` of all rules): the helper values the record keeps. */
export const statedHashes = (mapping: Pick<Mapping, "intents"> & Partial<Pick<Mapping, "catalog" | "index">>): Set<string> =>
  new Set(statedValues(mapping, mapping.intents.intents.map(({ slug }) => slug)).byHash.keys());
/** How a span's facts are read: the assertion pattern of a test file, and whether a line belongs to another rule. */
export interface FactContext {
  assertions(file: string): RegExp | null;
  /** The lang plugin that reads a file: its literals, numbers and operators; `null` for none (core's defaults). */
  adapter(file: string): LanguageAdapter | null;
  /** The calls a line of a file makes, by its scan (`callsOn`); none for a file no scan holds. */
  callsAt(file: string, line: number): string[];
  /** The conditions a line of a file starts, by its scan (`conditionsOn`): its clauses, and with `returned` its returned values. */
  conditionsAt(file: string, line: number, returned?: boolean): ConditionSite[];
  /** A file's symbols by id, by its scan: the routines around a condition, and the receivers they declare. */
  symbols?(file: string): ReadonlyMap<string, CodeSymbol>;
  /** The conditions written inside a query string on a line of a file, when its plugin gives them (`queriesOn`). */
  queriesAt(file: string, line: number): ConditionSite[];
  /** Where a condition a line of a file starts ends its header, when it runs over several lines (`headerEnd`). */
  headerEnd(file: string, line: number): number | null;
  /**
   * Whether a range's text is its file's code as the scan read it, at those lines: only then are the scan's facts of
   * those lines its facts (an older record's text is the code as it was).
   */
  live(file: string, lines: readonly number[], text: string): boolean;
  /**
   * A line a marker of a rule other than `own` governs: that rule's item carries its values and conditions. A stage
   * has no rule of its own (`own` undefined): every marked line there is some rule's item.
   */
  ownedElsewhere(own: string | undefined, file: string, line: number): boolean;
}
const NO_CONTEXT: FactContext = { assertions: () => null, adapter: () => null, callsAt: () => [], conditionsAt: () => [], queriesAt: () => [], headerEnd: () => null, live: () => false,
  ownedElsewhere: () => false };
let context: FactContext = NO_CONTEXT;
/** Set by the command that loaded the mapping, so an older record holding code text is reduced with it on read. */
export function useFactContext(next: FactContext | null): void { context = next ?? NO_CONTEXT; }

/** The fact context of a loaded mapping: its plugins' assertion patterns and its rules' marker spans. Made once per mapping. */
const contexts = new WeakMap<Mapping, FactContext>();
export function mappingFacts(mapping: Mapping): FactContext {
  let made = contexts.get(mapping);
  if (!made) contexts.set(mapping, made = makeFacts(mapping));
  return made;
}
function makeFacts(mapping: Mapping): FactContext {
  const marked = mapping.intents.intents.map(({ slug, spans }) => ({ slug, spans: spans.filter(({ from }) => from === "marker") }));
  const patterns = new Map<string, RegExp | null>();
  // Each file's lines as a code range's text holds them (normalised), read once.
  const normalised = new Map<string, string[] | null>();
  const symbolMaps = new Map<string, ReadonlyMap<string, CodeSymbol>>();
  return {
    assertions: (file) => {
      if (!patterns.has(file)) {
        const source = mapping.index.adapterFor(file)?.assertions;
        try { patterns.set(file, source ? new RegExp(source) : null); } catch { patterns.set(file, null); }
      }
      return patterns.get(file)!;
    },
    adapter: (file) => mapping.index.adapterFor(file) ?? null,
    callsAt: (file, line) => callsAtLine(mapping, file, line),
    conditionsAt: (file, line, returned) => conditionsOn(mapping.catalog.get(file)?.scan, line, returned),
    symbols: (file) => {
      if (!symbolMaps.has(file)) symbolMaps.set(file, new Map((mapping.catalog.get(file)?.scan.symbols ?? []).map((symbol) => [symbol.id, symbol])));
      return symbolMaps.get(file)!;
    },
    queriesAt: (file, line) => queriesOn(mapping.catalog.get(file)?.scan, line),
    headerEnd: (file, line) => headerEnd(mapping.catalog.get(file)?.scan, line, lineOf(mapping, file)),
    live: (file, lines, text) => {
      if (!normalised.has(file)) {
        const comment = mapping.index.adapterFor(file)?.lineComment ?? UNREAD_LINE_COMMENT;
        normalised.set(file, mapping.workspace.tree.read(file)?.toString("utf8").split(/\r?\n/).map((line) => normaliseLine(line, comment) ?? "") ?? null);
      }
      const source = normalised.get(file);
      return !!source && lines.map((line) => source[line - 1] ?? "").join("\n") === text;
    },
    ownedElsewhere: (own, file, line) => marked.some(({ slug, spans }) => slug !== own &&
      spans.some((span) => span.file === file && span.start <= line && line <= span.end)),
  };
}

export type SpanRange = { file: string; hash: string; text?: string };
type Location = { start: number; end: number; lines: number[] };

/**
 * The facts of a span entry (`intent:`, `stage:`, `routine:`, `proof:`) as the record keeps them:
 * - `ranges`: each range's file and hash (no text);
 * - `code`: a fingerprint of its lines without other rules' marker lines, in any order (a moved method, or another
 *   rule's marker written beside it, is no change);
 * - `values`, `conds`, `calls`: hashes of the deciding part, one per occurrence: values with their comparison,
 *   condition shapes, the calls a rule's own code or stage makes, the names conditions use (lines another rule's marker
 *   governs left out);
 * - `asserts`, `assertLines`, `assertTokens`: per proof test its count of assertion lines; a fingerprint of all of
 *   them; how many distinct names and literals they use.
 */
export function spanFacts(key: string, facts: { hash?: string; slugs?: string[]; ranges?: SpanRange[] }, locations: readonly (Location | undefined)[] | undefined,
  ctx: FactContext = context): Record<string, unknown> {
  const ranges = facts.ranges ?? [];
  const slugs = facts.slugs ?? [];
  const own = /^(?:intent|routine):(.+)$/.exec(key)?.[1];
  const proof = key.startsWith("proof:");
  const code: string[][] = [];
  const values: string[] = [];
  const conds: string[] = [];
  const calls: string[] = [];
  const names: string[] = [];
  const asserts: number[] = [];
  const assertLines: string[] = [];
  const assertTokens = new Set<string>();
  ranges.forEach((range, index) => {
    const at = locations?.[index]?.lines;
    // The scan's facts of these lines (calls, conditions) only while the text is the code the scan read.
    const live = !!at && ctx.live(range.file, at, range.text ?? "");
    const adapter = ctx.adapter(range.file);
    const lines = live ? joinConditions((range.text ?? "").split("\n"), at, (line) => ctx.headerEnd(range.file, line), adapter) : (range.text ?? "").split("\n");
    const pattern = proof ? ctx.assertions(range.file) : null;
    let count = 0;
    const block: string[] = [];
    code.push(block);
    lines.forEach((line, offset) => {
      if (!line.trim()) return;
      const marker = INTENT_MARKER_LINE.exec(line)?.[1];
      if (marker === undefined || marker === own || !own) block.push(`${range.file}\0${line.trim()}`);
      const number = at?.[offset];
      if (!proof && number !== undefined && ctx.ownedElsewhere(own, range.file, number)) return;
      values.push(...lineValues(line, adapter).map(({ item }) => factHash(item)));
      if (pattern?.test(line)) {
        count++;
        assertLines.push(line.trim());
        for (const token of assertionTokens(adapter, line)) assertTokens.add(token);
      }
      if (proof) return;
      const found = lineConditions(ctx, range.file, number, live);
      conds.push(...found.map(({ shape }) => factHash(shape)));
      names.push(...found.flatMap((one) => one.names).map(factHash));
      // The calls of the line as the scan holds them (an older record's text is the code as it was: `live`).
      if (!key.startsWith("routine:") && number !== undefined && live) calls.push(...ctx.callsAt(range.file, number).map(factHash));
    });
    if (pattern) asserts.push(count);
  });
  return {
    // 16 hex characters of each hash: enough to tell "same or not".
    hash: typeof facts.hash === "string" ? facts.hash.slice(0, 16) : facts.hash, slugs,
    ranges: ranges.map(({ file, hash }) => ({ file, hash: typeof hash === "string" ? hash.slice(0, 16) : hash })),
    // A routine's other code in any order (a method moved); a rule's own span in its order, its ranges in any.
    ...(own ? { code: print(key.startsWith("routine:") ? code.flat().sort() : code.map((lines) => lines.join("\n")).sort()) } : {}),
    ...(values.length ? { values: values.sort() } : {}),
    ...(conds.length ? { conds: conds.sort() } : {}),
    ...(calls.length ? { calls: calls.sort() } : {}),
    ...(names.length ? { names: [...new Set(names)].sort() } : {}),
    // The distinct names and literals the assertions use: fewer, with as many assertion lines, checks less.
    ...(asserts.length === ranges.length && ranges.length ? { asserts, assertLines: print(assertLines.sort()),
      assertTokens: assertTokens.size } : {}),
  };
}

/**
 * The names and literals an assertion line uses, through its language's plugin: each string literal whole, then the
 * names (`identifier`) and numbers (`numberLiteral`) written outside them.
 */
function assertionTokens(adapter: (ValueFacts & Pick<LanguageAdapter, "identifier">) | null, line: string): string[] {
  const literals = literalsOn(adapter, line);
  let rest = line;
  for (const { whole } of literals) rest = rest.replace(whole, " ");
  return [...literals.map(({ whole }) => whole), ...namesIn(adapter, rest).map(({ text }) => text), ...numbersOn(adapter, rest, false).map(({ value }) => value)];
}

/** Whether a span entry's facts still hold code text (an older record): reduced on read. */
export const holdsText = (facts: { ranges?: SpanRange[] }): boolean => (facts.ranges ?? []).some((range) => typeof range.text === "string");

/**
 * A file's routine list as the record keeps it: each routine id, and each `id\0slug` pair of what a routine uses,
 * holds or is called by, as short hashes. A new routine or a dropped marker is still named, by looking the current
 * ids up; the names themselves are not kept.
 */
export function routineFacts(facts: { file: string; routines: string[]; slugs: string[]; uses?: Record<string, string[]> | string[];
  holds?: Record<string, string[]> | string[]; calledBy?: Record<string, string[]> | string[] }): Record<string, unknown> {
  const pairs = (map: Record<string, string[]> | string[] | undefined) => Array.isArray(map) ? map
    : Object.entries(map ?? {}).flatMap(([id, slugs]) => slugs.map((slug) => factHash(`${id}\0${slug}`))).sort();
  const ids = facts.routines.every((id) => /^[0-9a-f]{8}$/.test(id)) && Array.isArray(facts.uses ?? []) ? facts.routines : facts.routines.map(factHash).sort();
  const [uses, holds, calledBy] = [pairs(facts.uses), pairs(facts.holds), pairs(facts.calledBy)];
  return { file: facts.file, routines: ids, slugs: facts.slugs, ...(uses.length ? { uses } : {}),
    ...(facts.holds !== undefined ? { holds } : {}), ...(calledBy.length ? { calledBy } : {}) };
}

/** The current facts behind a reduced entry, kept in memory beside it (never written): the code as it is now. */
export type LiveRoutines = { file: string; routines: string[]; slugs: string[]; uses: Record<string, string[]>; holds: Record<string, string[]>; calledBy: Record<string, string[]> };
export type ReducedRoutines = { file: string; routines: string[]; slugs: string[]; uses?: string[]; holds?: string[]; calledBy?: string[] };
export const pairHash = (id: string, slug: string): string => factHash(`${id}\0${slug}`);

/** Span facts as the record keeps them, whichever side: a recorded entry is already reduced, a current one is reduced here. */
export type ReducedSpan = { hash?: string; slugs?: string[]; ranges?: { file: string; hash: string }[]; code?: string; values?: string[];
  conds?: string[]; calls?: string[]; names?: string[]; asserts?: number[]; assertLines?: string; assertTokens?: number };
const reducedOf = new WeakMap<object, Record<string, unknown>>();
export function reducedFacts(entry: { key: string; wording: string; locations?: readonly Location[] }): Record<string, unknown> {
  let found = reducedOf.get(entry);
  if (found) return found;
  const facts = JSON.parse(entry.wording) as Record<string, unknown>;
  found = entry.key.startsWith("routines:") && Array.isArray(facts.routines) ? routineFacts(facts as Parameters<typeof routineFacts>[0])
    : Array.isArray(facts.ranges) && holdsText(facts as { ranges?: SpanRange[] }) ? spanFacts(entry.key, facts as Parameters<typeof spanFacts>[1], entry.locations) : facts;
  reducedOf.set(entry, found);
  return found;
}
export const spanOf = (entry: { key: string; wording: string; locations?: readonly Location[] }): ReducedSpan => reducedFacts(entry) as ReducedSpan;
export const routinesOf = (entry: { key: string; wording: string }): ReducedRoutines => reducedFacts(entry) as unknown as ReducedRoutines;

/** What a multiset of fact hashes lost and gained: `gone` in `was` and not `now`, `came` the other way (counted). */
export function factDiff(was: readonly string[] = [], now: readonly string[] = []): { gone: string[]; came: string[] } {
  const count = (list: readonly string[]) => list.reduce((map, item) => map.set(item, (map.get(item) ?? 0) + 1), new Map<string, number>());
  const [a, b] = [count(was), count(now)];
  const minus = (x: Map<string, number>, y: Map<string, number>) => [...x].flatMap(([item, n]) => Array(Math.max(0, n - (y.get(item) ?? 0))).fill(item) as string[]);
  return { gone: minus(a, b), came: minus(b, a) };
}
