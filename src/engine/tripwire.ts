import { createHash } from "node:crypto";
import { hashRange } from "../language/hash.js";
import type { SymbolRef } from "./declarations.js";
import type { GovernedSpan, MappedIntent } from "./intents.js";
import type { Mapping } from "./mapping.js";
import type { ResolvedReference } from "./resolve.js";

/** A line range of a real file, repository-relative, with the hash of its lines. */
export interface HashedRange {
  file: string;
  start: number;
  end: number;
  hash: string;
}

/** An intent's governed spans, marked and derived, and their joint hash. */
export interface IntentPrint {
  intent: MappedIntent;
  spans: (HashedRange & { from: GovernedSpan["from"] })[];
  hash: string;
}

/** A stage's code: its anchor's parts, or the symbol it maps to; `reference` is the first stage that names it. */
export interface StagePrint {
  reference: ResolvedReference;
  /** The symbol, for a stage that maps to one. */
  symbol: SymbolRef | null;
  ranges: HashedRange[];
  hash: string;
}

/** What the tripwire compares with the base mapping: intents by slug, stages by the code they map to. */
export interface Fingerprints {
  intents: Map<string, IntentPrint>;
  stages: Map<string, StagePrint>;
}

export function fingerprints(mapping: Mapping): Fingerprints {
  const hashed = (file: string, start: number, end: number): HashedRange | null => {
    const scan = mapping.catalog.get(file)?.scan;
    return scan ? { file, start, end, hash: hashRange(scan.lineHashes, start, end) } : null;
  };

  const intents = new Map<string, IntentPrint>();
  for (const intent of mapping.intents.intents) {
    if (intents.has(intent.slug)) continue;
    const spans = intent.spans.flatMap((span) => {
      const range = hashed(span.file, span.start, span.end);
      return range ? [{ ...range, from: span.from }] : [];
    });
    intents.set(intent.slug, { intent, spans, hash: independentOwnersHash(mapping, intent, spans) ?? joint(spans) });
  }

  const stages = new Map<string, StagePrint>();
  for (const reference of mapping.references) {
    if (!reference.call || (reference.role !== "stage" && reference.role !== "input") || reference.implementation?.state !== "implemented") continue;
    for (const target of reference.targets) {
      if (target.kind === "anchor") {
        const key = `${target.file}&${target.in ?? ""}&${target.name}`;
        if (stages.has(key)) continue;
        const parts = (mapping.catalog.get(target.file)?.scan.markers ?? []).filter((marker) => marker.kind === "anchor" && marker.name === target.name && marker.in === target.in && marker.span);
        const ranges = parts.flatMap((marker) => hashed(target.file, marker.span!.start.line, lastLine(marker.span!)) ?? []);
        if (ranges.length > 0) stages.set(key, { reference, symbol: null, ranges, hash: joint(ranges) });
        continue;
      }
      const symbol = target.kind === "declaration" ? target.symbol : target.kind === "symbol" ? { file: target.file, id: target.id } : null;
      if (!symbol) continue;
      const key = `${symbol.file}#${symbol.id}`;
      const found = stages.has(key) ? null : mapping.index.symbol(symbol);
      const range = found && hashed(symbol.file, found.symbol.range.start.line, lastLine(found.symbol.range));
      if (range) stages.set(key, { reference, symbol, ranges: [range], hash: joint([range]) });
    }
  }
  return { intents, stages };
}

/** A relocation of independent declarations leaves their local enforcement in place. */
function independentOwnersHash(mapping: Mapping, intent: MappedIntent, spans: IntentPrint["spans"]): string | null {
  const file = spans[0]?.file;
  if (!file || spans.length < 2 || spans.length !== intent.points.length ||
    spans.some((span) => span.file !== file || span.from !== "marker")) return null;

  const hashes = new Map(spans.map(({ start, end, hash }) => [`${start}:${end}`, hash]));
  const ordered: { owner: string; start: number; end: number; hash: string }[] = [];
  let siblingGroup: string | undefined;
  for (const point of intent.points) {
    const { marker } = point;
    if (point.file !== file || !marker.span || !marker.in || marker.rule === "module") return null;
    const owner = mapping.index.symbol({ file, id: marker.in })?.symbol;
    if (!owner || !(owner.kind === "method" || (owner.kind === "function" && owner.parent === null))) return null;
    const group = JSON.stringify([owner.kind, owner.parent]);
    if (siblingGroup !== undefined && group !== siblingGroup) return null;
    siblingGroup = group;
    const start = marker.span.start.line;
    const end = lastLine(marker.span);
    if (marker.line < owner.range.start.line || start < owner.range.start.line || end < start || end > lastLine(owner.range)) return null;
    const hash = hashes.get(`${start}:${end}`);
    if (!hash) return null;
    ordered.push({ owner: owner.id, start, end, hash });
  }
  if (new Set(ordered.map(({ owner }) => owner)).size < 2) return null;
  ordered.sort((a, b) => (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : a.start - b.start || a.end - b.end));
  return createHash("sha256").update(JSON.stringify(["intent-local-owners/1", file, ordered.map(({ owner, hash }) => [owner, hash])])).digest("hex");
}

function joint(ranges: readonly HashedRange[]): string {
  return createHash("sha256")
    .update(ranges.map((range) => `${range.file}:${range.hash}`).join("\n"))
    .digest("hex");
}

function lastLine(range: { end: { line: number; col: number } }): number {
  return range.end.col === 1 ? range.end.line - 1 : range.end.line;
}
