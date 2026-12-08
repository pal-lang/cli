/**
 * Where code refuses, as one list: each raise or throw the language plugin reports (`@raise`, kind `raise`), then each
 * refusal it reports with its kind (`@refusal`: an error value returned, a panic or exit, an error response returned),
 * in line order. Core reads every refusal from here, so a language that never raises refuses all the same.
 *
 * And where code refuses and no intent says so: the refusals of a file, or of some of its lines, that lie outside every
 * intent's marked lines. `context` lists them under REFUSES; the views mark them on the code they draw. A fact of the
 * scan and the markers only: the language plugin reports the refusals, the markers say what is governed.
 */
import { REFUSAL_KINDS, type FileScan, type RefusalKind, type RefusalSite } from "../language/contract.js";
import type { Mapping } from "./mapping.js";

export interface Refusal { line: number; text: string; in: string | null; kind: RefusalKind }

const read = new WeakMap<object, readonly RefusalSite[]>();

/**
 * A scan's refusals, read once per scan: each of `raises` as kind `raise`, then each of `refusals`, in line order (a
 * sort that keeps the order of the two lists on one line).
 */
export function refusalsOf(scan: Partial<Pick<FileScan, "raises" | "refusals">> | undefined): readonly RefusalSite[] {
  if (!scan) return [];
  const known = read.get(scan);
  if (known) return known;
  const raises = scan.raises ?? [];
  const refusals = scan.refusals ?? [];
  const list: RefusalSite[] = raises.map((one) => ({ in: one.in, line: one.line, text: one.text, kind: "raise" as const }));
  if (refusals.length) {
    list.push(...refusals.map((one) => ({ in: one.in, line: one.line, text: one.text, kind: one.kind })));
    list.sort((a, b) => a.line - b.line);
  }
  read.set(scan, list);
  return list;
}

/** The refusals of `path` in lines `range` (all, with `null`) that no intent's marker span holds, in line order. */
export function unmarkedRefusals(mapping: Mapping, path: string, range: readonly [number, number] | null): Refusal[] {
  const file = mapping.catalog.get(path);
  if (!file) return [];
  const marked = mapping.intents.intents.flatMap(({ spans }) => spans.filter((span) => span.from === "marker" && span.file === path));
  return refusalsOf(file.scan).filter(({ line }) => (!range || (line >= range[0] && line <= range[1])) && !marked.some((span) => span.start <= line && line <= span.end))
    .map(({ line, text, in: within, kind }) => ({ line, text, in: within ?? null, kind }))
    .sort((a, b) => a.line - b.line);
}

const kindsOf = new WeakMap<object, Map<string, readonly RefusalKind[]>>();

/**
 * The kinds a source refuses in (its code files, tests apart), in the contract's order. A row names a refusal's kind
 * only when its source has more than one: one kind needs no word. Read once per catalog.
 */
export function sourceRefusalKinds(mapping: Mapping, source: string): readonly RefusalKind[] {
  let bySource = kindsOf.get(mapping.catalog);
  if (!bySource) kindsOf.set(mapping.catalog, (bySource = new Map()));
  const known = bySource.get(source);
  if (known) return known;
  const held = new Set([...mapping.catalog.values()].filter((one) => one.source === source && !one.test).flatMap((one) => refusalsOf(one.scan).map(({ kind }) => kind)));
  const kinds = REFUSAL_KINDS.filter((kind) => held.has(kind));
  bySource.set(source, kinds);
  return kinds;
}
