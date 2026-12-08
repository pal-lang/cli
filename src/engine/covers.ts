/**
 * What an intent's marked range holds: the routines whose first line is in it, each with the framework entry it
 * handles and the guards that entry runs first, as written. A fact of the scan and the framework plugin: a file-level
 * marker (`pal-intent:` over a whole route module) is read as the routines and entries it covers, not inferred.
 */
import { entryPoints, type EntryPoint } from "./entry-points.js";
import type { Mapping } from "./mapping.js";

const ROUTINES = new Set(["function", "method"]);

export interface CoveredRoutine {
  line: number;
  name: string;
  /** The entry this routine is the handler of, and the guards it runs first, each as written. */
  entry?: { label: string; line: number; guards: string[] };
}

export interface Covered { file: string; start: number; end: number; routines: CoveredRoutine[]; entries: number }

/** A guard as written: its name, and the call it is bound to when it is a value (`require_role(ADMIN)`). */
export function writtenGuard(mapping: Mapping, guard: { file: string; id: string }): string {
  const symbol = mapping.catalog.get(guard.file)?.scan.symbols.find((one) => one.id === guard.id);
  const value = symbol && symbol.kind === "variable" && symbol.value ? symbol.value.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim() : null;
  return value ? `${guard.id} = ${value}` : guard.id;
}

/** The routines and entries lines `start`..`end` of a file hold, in line order. */
export function coveredBy(mapping: Mapping, file: string, start: number, end: number): Covered {
  let entries: EntryPoint[] = [];
  try { entries = entryPoints(mapping).entries; } catch { entries = []; }
  const symbols = (mapping.catalog.get(file)?.scan.symbols ?? []).filter((symbol) => ROUTINES.has(symbol.kind) && symbol.range.start.line >= start && symbol.range.start.line <= end)
    .sort((a, b) => a.range.start.line - b.range.start.line || (a.id < b.id ? -1 : 1));
  const routines = symbols.map((symbol): CoveredRoutine => {
    const entry = entries.find((one) => one.handler?.file === file && one.handler.id === symbol.id);
    return { line: symbol.range.start.line, name: symbol.id,
      ...(entry ? { entry: { label: entry.label, line: entry.range.start.line, guards: entry.guards.map((guard) => writtenGuard(mapping, guard)) } } : {}) };
  });
  const inRange = entries.filter((entry) => entry.file === file && entry.range.start.line >= start && entry.range.start.line <= end).length;
  return { file, start, end, routines, entries: inRange };
}
