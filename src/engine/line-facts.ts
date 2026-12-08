/**
 * What the scan holds of one line of a file, for the review's readers: the calls it makes, the names it binds and the
 * conditions written on it. Read from the lang plugin's facts (reference sites, refusals, symbols, texts, locals,
 * conditions), never from the line's text.
 */
import type { ConditionSite, FileScan, RefusalSite, ReferenceSite } from "../language/contract.js";
import type { Mapping } from "./mapping.js";
import { refusalsOf } from "./refusals.js";

/** A scan's facts by the line they are written on, built once per scan: a line is then read without a pass of the file. */
interface ByLine { calls: Map<number, ReferenceSite[]>; refusals: Map<number, RefusalSite>; conditions: Map<number, ConditionSite[]>; bound: Map<number, { name: string; literal: string | null; module: boolean }[]> }
const lineIndex = new WeakMap<object, ByLine>();
function byLine(scan: Partial<Pick<FileScan, "referenceSites" | "raises" | "refusals" | "conditions" | "symbols" | "texts" | "localTypes">>): ByLine {
  let found = lineIndex.get(scan);
  if (found) return found;
  const push = <T>(map: Map<number, T[]>, line: number, item: T) => { const list = map.get(line); if (list) list.push(item); else map.set(line, [item]); };
  found = { calls: new Map(), refusals: new Map(), conditions: new Map(), bound: new Map() };
  for (const site of scan.referenceSites ?? []) if (site.call) push(found.calls, site.position.line, site);
  for (const list of found.calls.values()) list.sort((a, b) => a.position.col - b.position.col);
  for (const refusal of refusalsOf(scan)) if (!found.refusals.has(refusal.line)) found.refusals.set(refusal.line, refusal);
  for (const condition of scan.conditions ?? []) push(found.conditions, condition.line, condition);
  const bound = new Map<number, Map<string, { name: string; literal: string | null; module: boolean }>>();
  const add = (line: number, name: string, literal: string | null, module: boolean) => {
    const names = bound.get(line) ?? new Map<string, { name: string; literal: string | null; module: boolean }>();
    bound.set(line, names);
    const known = names.get(name);
    names.set(name, { name, literal: known?.literal ?? literal, module: (known?.module ?? false) || module });
  };
  for (const symbol of scan.symbols ?? []) if (symbol.kind === "variable" || symbol.kind === "field") add(symbol.range.start.line, symbol.name, symbol.value, symbol.parent === null);
  for (const text of scan.texts ?? []) if (!text.name.includes(".")) add(text.line, text.name, text.text, text.in === null);
  for (const local of scan.localTypes ?? []) if (!local.name.includes(".")) add(local.line, local.name, null, local.in === null);
  for (const [line, names] of bound) found.bound.set(line, [...names.values()]);
  lineIndex.set(scan, found);
  return found;
}

/**
 * The calls a line of a file makes (`return allowed(user) and can_manage(user, target)`), by the scan's reference sites:
 * each call's name (its dotted text's last part), left to right; not the refusal itself, the first call a refusal on the
 * line makes from where it starts (`raise Denied(…)`, `throw new Denied(…)`). `source` is the line as written, where
 * the refusal starts.
 */
export function callsOn(scan: Pick<FileScan, "referenceSites" | "raises" | "refusals"> | undefined, line: number, source = ""): string[] {
  if (!scan) return [];
  const index = byLine(scan);
  const sites = index.calls.get(line) ?? [];
  const refused = index.refusals.get(line);
  const from = refused ? Math.max(0, source.indexOf(refused.text.split(/\s/u)[0] ?? "")) + 1 : 0;
  const refusal = refused ? sites.find((site) => site.position.col >= from) : undefined;
  return sites.filter((site) => site !== refusal).map((site) => site.text.split(".").at(-1)!);
}

/** A file's lines as written, read once per mapping: where a refusal starts on its line. */
const linesOfFile = new WeakMap<object, Map<string, string[]>>();
function sourceLine(mapping: Pick<Mapping, "workspace">, file: string, line: number): string {
  let files = linesOfFile.get(mapping);
  if (!files) linesOfFile.set(mapping, files = new Map());
  let lines = files.get(file);
  if (!lines) files.set(file, lines = mapping.workspace.tree.read(file)?.toString("utf8").split(/\r?\n/) ?? []);
  return lines[line - 1] ?? "";
}

/** The calls a line of a mapped file makes (`callsOn`). */
export function callsAtLine(mapping: Pick<Mapping, "workspace" | "catalog">, file: string, line: number): string[] {
  return callsOn(mapping.catalog.get(file)?.scan, line, sourceLine(mapping, file, line));
}

/**
 * The names a line of a file binds, by the scan: a module's or a class's name with its value as written (`symbols`), a
 * name bound once to a literal (`texts`), a local bound to what it holds (`localTypes`); `module` when bound at module
 * level, `literal` the literal when one is known.
 */
export function bindingsAt(scan: Pick<FileScan, "symbols" | "texts" | "localTypes"> | undefined, line: number): { name: string; literal: string | null; module: boolean }[] {
  if (!scan) return [];
  return byLine(scan).bound.get(line) ?? [];
}

/**
 * The conditions written on a line of a file, by the scan's `conditions`: each clause once (an else branch is the same
 * clause, said again), and with `returned` the values a routine returns there (kind `return`). A query's condition
 * (kind `query`) is read apart, by `queriesOn`.
 */
export function conditionsOn(scan: Pick<FileScan, "conditions"> | undefined, line: number, returned = false): ConditionSite[] {
  return scan ? (byLine(scan).conditions.get(line) ?? []).filter((one) => !one.other && (one.kind === undefined || (returned && one.kind === "return"))) : [];
}

/** The conditions written inside a query string on a line of a file (kind `query`), when the plugin gives them. */
export function queriesOn(scan: Pick<FileScan, "conditions"> | undefined, line: number): ConditionSite[] {
  return scan ? (byLine(scan).conditions.get(line) ?? []).filter((one) => one.kind === "query") : [];
}

/**
 * The last line of a clause's header, when it is written over several lines (`if (` and one term per line, then
 * `) {`): the line its body starts on when code comes before the body there, else the line before. `null` when the
 * header is on one line.
 */
export function headerEnd(scan: Pick<FileScan, "conditions"> | undefined, line: number, source: (line: number) => string): number | null {
  let end = line;
  for (const one of conditionsOn(scan, line)) {
    const last = source(one.body.start.line).slice(0, one.body.start.col - 1).trim() ? one.body.start.line : one.body.start.line - 1;
    if (last > end) end = last;
  }
  return end > line ? end : null;
}

/** The line of a mapped file as written (`sourceLine`), for `headerEnd`. */
export function lineOf(mapping: Pick<Mapping, "workspace">, file: string): (line: number) => string {
  return (line) => sourceLine(mapping, file, line);
}
