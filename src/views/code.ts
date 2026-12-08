/**
 * What the focused views (flow, access, impact) say about one definition of real code, the same way each time: its
 * place, the intents marked in it (each intent's node as the intents view makes it), the raises in it no intent's
 * marker governs (context's REFUSES), the notes pinned in it, and the review's open items in it. A line belongs to the
 * innermost definition around it, so a routine nested in another is its own code.
 */
import { definitionKinds } from "../language/scope.js";
import type { SymbolRef } from "../engine/declarations.js";
import { enclosingSymbol, lastLine } from "../engine/intents.js";
import type { Mapping } from "../engine/mapping.js";
import { sourceRefusalKinds, unmarkedRefusals } from "../engine/refusals.js";
import { REFUSAL_KIND_WORDS } from "../cli/survey-words.js";
import type { CodeSymbol } from "../language/contract.js";
import { fileNotes, itemPlace, openItems, type ReviewFacts, shell } from "./facts.js";
import { intentNodeMaker } from "./intents.js";
import { plural, type ViewNode, type ViewNote, viewCategories } from "./model.js";

/** The definitions a line of a file belongs to: a routine, or a type that owns members in the file's language. */
export function definitionsIn(mapping: Mapping, path: string): ReadonlySet<string> {
  return definitionKinds(mapping.index.adapterFor(path));
}
export const CALLABLE: ReadonlySet<string> = new Set(["function", "method"]);

/** One definition's code facts. */
export interface CodeFacts {
  code: CodeSymbol;
  /** Its first and last line. */
  lines: [number, number];
  /** The intents with a marker span starting in its own lines, in PAL order, with the span's first line. */
  intents: { slug: string; line: number }[];
  /** `kind`: its kind in words, only when its source refuses in more than one way. */
  refusals: { text: string; place: string; kind?: string }[];
  notes: ViewNote[];
  open: number;
}

export class CodeReader {
  readonly #mapping: Mapping;
  readonly #open = new Map<string, number[]>();
  readonly #notes = new Map<string, ViewNote[]>();
  readonly intent: (slug: string) => ViewNode | null;

  constructor(mapping: Mapping, review: ReviewFacts | null) {
    this.#mapping = mapping;
    for (const item of review ? openItems(review) : []) {
      const place = itemPlace(item);
      if (place) this.#open.set(place.path, [...this.#open.get(place.path) ?? [], place.line]);
    }
    this.intent = review ? intentNodeMaker(mapping, review) : () => null;
  }

  /** The definition `ref` names, or `null`. */
  symbol(ref: SymbolRef): CodeSymbol | null {
    return this.#mapping.catalog.get(ref.file)?.scan.symbols.find((one) => one.id === ref.id) ?? null;
  }

  /** Whose line it is: the innermost definition around it in its file. */
  owner(path: string, line: number): string | null {
    return enclosingSymbol(this.#mapping.catalog.get(path)?.scan.symbols ?? [], line, definitionsIn(this.#mapping, path))?.id ?? null;
  }

  /** The facts of one definition of a file. */
  facts(ref: SymbolRef): CodeFacts | null {
    const code = this.symbol(ref);
    if (!code) return null;
    const lines: [number, number] = [code.range.start.line, lastLine(code.range)];
    // A definition's own lines (a routine nested in it is its own code); a value bound at module level, all of its lines.
    const own = (line: number) => line >= lines[0] && line <= lines[1] && (!definitionsIn(this.#mapping, ref.file).has(code.kind) || this.owner(ref.file, line) === code.id);
    const seen = new Set<string>();
    const intents = this.#mapping.intents.intents.flatMap((intent) => intent.spans.filter((span) => span.from === "marker" && span.file === ref.file && own(span.start))
      .slice(0, 1).map((span) => ({ slug: intent.slug, line: span.start }))).filter((one) => !seen.has(one.slug) && seen.add(one.slug));
    const several = sourceRefusalKinds(this.#mapping, this.#mapping.catalog.get(ref.file)?.source ?? "").length > 1;
    const refusals = unmarkedRefusals(this.#mapping, ref.file, lines).filter(({ line }) => own(line))
      .map(({ line, text, kind }) => ({ text: text.replace(/\s+/g, " ").trim(), place: `${ref.file}:${line}`, ...(several ? { kind: REFUSAL_KIND_WORDS[kind] } : {}) }));
    if (!this.#notes.has(ref.file)) this.#notes.set(ref.file, fileNotes(this.#mapping, ref.file));
    const notes = this.#notes.get(ref.file)!.filter((note) => own(Number(note.place.slice(note.place.lastIndexOf(":") + 1))));
    const open = (this.#open.get(ref.file) ?? []).filter(own).length;
    return { code, lines, intents, refusals, notes, open };
  }

  /** The intents with a marker span inside lines `start`..`end` of a file, whichever definition they are in, in PAL order. */
  intentsWithin(path: string, start: number, end: number): { slug: string; line: number }[] {
    return this.#mapping.intents.intents.flatMap((intent) => intent.spans.filter((span) => span.from === "marker" && span.file === path && span.start >= start && span.end <= end)
      .slice(0, 1).map((span) => ({ slug: intent.slug, line: span.start })));
  }

  /** The states code carries: its open items, its notes in a category, and its raises no intent governs. */
  states(facts: Pick<CodeFacts, "open" | "notes" | "refusals">, refusals = true): string[] {
    const security = facts.notes.filter((note) => viewCategories(note).includes("security")).length;
    const vulnerability = facts.notes.filter((note) => viewCategories(note).includes("vulnerability")).length;
    return [...(facts.open ? [plural(facts.open, "open item")] : []), ...(security ? [plural(security, "security note")] : []),
      ...(vulnerability ? [plural(vulnerability, "vulnerability note")] : []),
      ...(refusals && facts.refusals.length ? [`${plural(facts.refusals.length, "refusal")}, no intent marked`] : [])];
  }
}

/** The id of a definition's node: one per definition in every focused view. */
export const symbolNodeId = (ref: SymbolRef) => `symbol:${ref.file}::${ref.id}`;

/** `context` on a definition: the command that opens its code, intents, callers and tests. */
export const contextCommand = (ref: SymbolRef) => `pal-cli context ${shell(`${ref.file}::${ref.id}`)}`;
