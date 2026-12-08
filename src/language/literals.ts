/**
 * Literal text through the language plugin's contract: a string literal's value and an argument's value.
 * Core knows no quoting or argument syntax; a plugin that gives none gets none read.
 */
import type { LanguageAdapter, NumberLiteral, ShapeToken } from "./contract.js";
import { NUMBER_LITERAL, OPERATORS, STRING_LITERAL } from "@pal-lang/sdk/lang";
import { namesOf } from "./names.js";

/** What literals are read through: an adapter, or the spec it is built from (the same optional facts). */
type LiteralFacts = Pick<LanguageAdapter, "stringLiteral" | "argumentPrefix">;

interface Compiled { pattern: RegExp | null; interpolation: RegExp | null; interpolated: RegExp | null; prefix: RegExp | null }
const compiled = new WeakMap<LiteralFacts, Compiled>();

function compile(adapter: LiteralFacts): Compiled {
  const known = compiled.get(adapter);
  if (known) return known;
  const attempt = (source: string | undefined, flags: string): RegExp | null => {
    if (source === undefined) return null;
    try { return new RegExp(source, flags); } catch { return null; }
  };
  const made = {
    pattern: attempt(adapter.stringLiteral?.pattern, "su"),
    interpolation: attempt(adapter.stringLiteral?.interpolation, "gu"),
    interpolated: attempt(adapter.stringLiteral?.interpolated, "su"),
    prefix: attempt(adapter.argumentPrefix, "u"),
  };
  compiled.set(adapter, made);
  return made;
}

/**
 * A string literal's text without its quotes, each value written inside it replaced by `fill` when given;
 * `null` for anything else, or when the plugin says nothing of string literals.
 */
export function stringValue(adapter: LiteralFacts | null | undefined, text: string, fill?: string): string | null {
  if (!adapter) return null;
  const { pattern, interpolation } = compile(adapter);
  const value = pattern?.exec(text.trim())?.groups?.["text"];
  if (value === undefined) return null;
  return fill !== undefined && interpolation ? value.replace(interpolation, fill) : value;
}

/** The reading of a literal for a plugin that gives no `stringLiteral` (the contract's default, @pal-lang/sdk/lang). */
const DEFAULT_LITERALS: LiteralFacts = { stringLiteral: STRING_LITERAL };

/**
 * A string literal's text, as `stringValue`, where core read literals before the fact existed (a test's title, a
 * constant PAL compares): a plugin without `stringLiteral` is read with core's default.
 */
export function literalText(adapter: LiteralFacts | null | undefined, text: string): string | null {
  return stringValue(adapter?.stringLiteral ? adapter : DEFAULT_LITERALS, text);
}

/**
 * Whether a text is a string literal that puts a value inside it (`` `${name}` ``): written in a form the plugin's
 * `stringLiteral.interpolated` says interpolates, holding its `interpolation`. A plugin that does not say which forms
 * interpolate is read with core's default (a backtick literal holding `${`).
 */
export function interpolates(adapter: LiteralFacts | null | undefined, text: string): boolean {
  const facts = adapter?.stringLiteral?.interpolated !== undefined ? adapter : DEFAULT_LITERALS;
  const { pattern, interpolation, interpolated } = compile(facts);
  if (!interpolated?.test(text.trim())) return false;
  const value = pattern?.exec(text.trim())?.groups?.["text"];
  if (value === undefined || !interpolation) return false;
  interpolation.lastIndex = 0;
  const found = interpolation.test(value);
  interpolation.lastIndex = 0;
  return found;
}

/** An argument's value without what the plugin says precedes it (a keyword argument's name, a spread). */
export function argumentValue(adapter: LiteralFacts | null | undefined, arg: string): string {
  const prefix = adapter ? compile(adapter).prefix : null;
  return (prefix ? arg.replace(prefix, "") : arg).trim();
}

/**
 * The name written in the value a string literal starts with (`settings.API_PREFIX` in
 * `f"{settings.API_PREFIX}/users"`, `API` in `` `${API}/users` ``); `null` when it starts with text, or the value is
 * more than a dotted name.
 */
export function leadingInterpolation(adapter: LanguageAdapter | null | undefined, text: string): string | null {
  if (!adapter) return null;
  const { pattern, interpolation } = compile(adapter);
  const value = pattern?.exec(text.trim())?.groups?.["text"];
  if (value === undefined || !interpolation) return null;
  interpolation.lastIndex = 0;
  const first = interpolation.exec(value);
  interpolation.lastIndex = 0;
  if (!first || first.index !== 0) return null;
  // The value without the marks that delimit it, when that is a dotted name as the language writes one (its
  // `identifier`) standing as written in it.
  const name = first[0].replace(/[\s{}$#@]/g, "");
  return name && first[0].includes(name) && namesOf(adapter).dotted.test(name) ? name : null;
}

/** What a line of code is read through for its values: an adapter (its literals, numbers and operators), or none. */
export type ValueFacts = Pick<LanguageAdapter, "stringLiteral" | "numberLiteral" | "operators">;

interface LineReader {
  inline: RegExp | null;
  interpolated: RegExp | null;
  numbers: RegExp | null;
  named: RegExp | null;
  value: NumberLiteral["value"];
  comparisons: readonly string[];
}
const readers = new WeakMap<ValueFacts, LineReader>();
let noReader: LineReader | null = null;
const COMPARES = new Set<ShapeToken>(["lt", "le", "gt", "ge", "eq", "ne"]);

/** The spellings of the operators that compare (`<`, `>=`, `!==`), longest first: from the plugin's `operators`, else core's default. */
export function comparisonsOf(operators: Readonly<Record<string, ShapeToken | readonly ShapeToken[]>> | undefined): string[] {
  return Object.entries(operators ?? OPERATORS).filter(([, token]) => (typeof token === "string" ? [token] : token).some((one) => COMPARES.has(one)))
    .map(([spelling]) => spelling).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

function readerOf(adapter: ValueFacts | null | undefined): LineReader {
  if (adapter) { const known = readers.get(adapter); if (known) return known; }
  else if (noReader) return noReader;
  const attempt = (source: string | undefined, flags: string): RegExp | null => {
    if (source === undefined) return null;
    try { return new RegExp(source, flags); } catch { return null; }
  };
  const literal = adapter?.stringLiteral;
  const number = adapter?.numberLiteral ?? NUMBER_LITERAL;
  const reader: LineReader = {
    // A plugin that says nothing of literals, or nothing of how one is found on a line, is read as before the fact.
    inline: attempt(literal?.inline ?? STRING_LITERAL.inline, "gdsu"),
    interpolated: attempt(literal ? literal.interpolated ?? STRING_LITERAL.interpolated : STRING_LITERAL.interpolated, "su"),
    numbers: attempt(number.pattern, "gu"),
    named: attempt(number.named, "gu"),
    value: number.value,
    comparisons: comparisonsOf(adapter?.operators),
  };
  if (adapter) readers.set(adapter, reader); else noReader = reader;
  return reader;
}

/**
 * The string literals written on a line of code, by the plugin's `stringLiteral.inline` (else core's default), left to
 * right: each whole as written, its text, where its text starts, and whether it is written in a form that puts values
 * inside it (`stringLiteral.interpolated`: an f-string, a template literal).
 */
export function literalsOn(adapter: ValueFacts | null | undefined, line: string): { whole: string; text: string; index: number; interpolating: boolean }[] {
  const { inline, interpolated } = readerOf(adapter);
  if (!inline) return [];
  inline.lastIndex = 0;
  return [...line.matchAll(inline)].flatMap((match) => {
    const text = match.groups?.["text"];
    const at = match.indices?.groups?.["text"];
    if (text === undefined || !at) return [];
    return [{ whole: match[0], text, index: at[0], interpolating: !!interpolated?.test(match[0]) }];
  });
}

/**
 * The numbers written on a line of code, by the plugin's `numberLiteral` (else core's default), left to right, each as
 * written with where it is; then each number a constant's name states (`numberLiteral.named`: 401 of
 * `HTTP_401_UNAUTHORIZED`), placed where the name starts.
 */
export function numbersOn(adapter: ValueFacts | null | undefined, line: string, withNamed = true): { value: string; index: number }[] {
  const { numbers, named } = readerOf(adapter);
  return [...(numbers ? [...line.matchAll(numbers)].map((match) => ({ value: match[0], index: match.index! })) : []),
    ...(named && withNamed ? [...line.matchAll(named)].flatMap((match) => match[1] === undefined ? [] : [{ value: match[1], index: match.index! }]) : [])];
}

/** A number literal's value as the plugin reads it (`numberLiteral.value`, else core's default): `NaN` for text that is none. */
export function numberValue(adapter: ValueFacts | null | undefined, text: string): number {
  return readerOf(adapter).value(text);
}

/**
 * The comparison written next to a place on a line: right before it (`> 200`, its spelling) or right after it and what
 * follows it up to a space (`200 <` as `<` with `after`). The plugin's comparison spellings, longest first.
 */
export function comparisonAt(adapter: ValueFacts | null | undefined, line: string, start: number, end: number): { op: string; after: boolean } | null {
  const { comparisons } = readerOf(adapter);
  const before = line.slice(0, start).trimEnd();
  const prior = comparisons.find((spelling) => before.endsWith(spelling));
  if (prior !== undefined) return { op: prior, after: false };
  const rest = line.slice(end);
  // What follows the place up to the first space (a closing bracket) may come before the comparison, then space.
  for (let skip = 0; skip <= rest.length; skip++) {
    if (skip > 0 && /\s/u.test(rest[skip - 1]!)) break;
    const from = skip + (/^\s*/u.exec(rest.slice(skip))![0].length);
    const next = comparisons.find((spelling) => rest.startsWith(spelling, from));
    if (next !== undefined) return { op: next, after: true };
  }
  return null;
}

/**
 * A text with each string literal's contents shown as `…`, its quotes and prefixes kept (`send("…", to)`): the literals
 * found by the plugin's `stringLiteral.inline`, else the contract's default. An empty literal is kept as written.
 */
export function elideLiterals(adapter: ValueFacts | null | undefined, text: string): string {
  const { inline } = readerOf(adapter);
  if (!inline) return text;
  inline.lastIndex = 0;
  let out = "";
  let at = 0;
  for (const match of text.matchAll(inline)) {
    const span = match.indices?.groups?.["text"];
    if (!span || span[0] === span[1] || span[0] < at) continue;
    out += `${text.slice(at, span[0])}…`;
    at = span[1];
  }
  return out + text.slice(at);
}
