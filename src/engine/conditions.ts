/**
 * The conditions written around a place in code, as the lang plugin reports them (`conditions`): each as written with
 * its line, outermost first. Printed, never evaluated: what the condition means is the code's.
 */
import { namesIn } from "../language/names.js";
import type { ConditionSite, Position } from "../language/contract.js";
import type { Mapping } from "./mapping.js";

const before = (a: Position, b: Position) => a.line < b.line || (a.line === b.line && a.col <= b.col);

/** The conditions of `routine` in `path` (`null`: top-level code) whose enclosed code holds `at`, outermost first. */
export function conditionsAround(mapping: Mapping, path: string, routine: string | null, at: Position): ConditionSite[] {
  const all = mapping.catalog.get(path)?.scan.conditions ?? [];
  // A clause around code only: a condition with a kind (a returned value, a query's) encloses none.
  return all.filter((one) => !one.kind && one.in === routine && before(one.body.start, at) && before(at, one.body.end))
    .sort((a, b) => a.body.start.line - b.body.start.line || a.body.start.col - b.body.start.col);
}

/** The words for conditions around a place: `inside: if x (path:12), then the other branch of: if y (path:20)`; null when none. */
export function insideWords(path: string, conditions: readonly ConditionSite[]): string | null {
  if (!conditions.length) return null;
  return `inside: ${conditions.map((one) => `${one.other ? "the other branch of: " : ""}${one.text} (${path}:${one.line})`).join(", then ")}`;
}

/** The conditions around a place as a template link carries them: text and line, the other branch said in the text. */
export function linkConditions(conditions: readonly ConditionSite[]): { text: string; line: number }[] {
  return conditions.map((one) => ({ text: `${one.other ? "the other branch of: " : ""}${one.text}`, line: one.line }));
}

const writeIndexes = new WeakMap<Mapping, Map<string, { file: string; line: number }[]>>();

/**
 * Where the code writes each attribute path (`request.state.user_role = …`), as the lang plugins report them (`writes`):
 * by the dotted name, each write's place; product code only, in file and line order.
 */
function writeIndex(mapping: Mapping): Map<string, { file: string; line: number }[]> {
  const known = writeIndexes.get(mapping);
  if (known) return known;
  const out = new Map<string, { file: string; line: number }[]>();
  for (const file of [...mapping.catalog.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    if (file.test) continue;
    for (const one of file.scan.writes ?? []) out.set(one.path, [...out.get(one.path) ?? [], { file: file.path, line: one.line }]);
  }
  writeIndexes.set(mapping, out);
  return out;
}

/**
 * Whether a condition's text holds a dotted name whole: the dotted names it holds (core's default names: a condition
 * may be a template's), one of them the name or starting with it and a `.` (`a.b` holds in `a.b.c`, not in `x.a.b`).
 */
function holds(text: string, name: string): boolean {
  if (!text.includes(name)) return false;
  return namesIn(null, text, true).some((one) => one.text === name || one.text.startsWith(`${name}.`));
}

/**
 * Where the code writes the dotted names a condition holds, matched by name only (the same dotted path written in an
 * assignment), never as certain: `request.state.user_role is written at app/auth.py:40, 72 (matched by name)`.
 * One sentence per name written somewhere; none when no write has the name, or no plugin reports writes.
 */
export function writtenWords(mapping: Mapping, conditions: readonly { text: string }[], said?: Set<string>): string[] {
  const index = writeIndex(mapping);
  if (!index.size) return [];
  // The written paths a condition holds whole, compared as text: core reads no template syntax. A name said once in
  // an output is not said again under the next condition that holds it.
  const names = [...index.keys()].filter((name) => !said?.has(name) && conditions.some((one) => holds(one.text, name))).sort();
  for (const name of names) said?.add(name);
  return names.flatMap((name) => {
    const places = index.get(name)!;
    const byFile = new Map<string, number[]>();
    for (const one of places) byFile.set(one.file, [...byFile.get(one.file) ?? [], one.line]);
    const said = [...byFile].map(([file, lines]) => `${file}:${lines.join(", ")}`);
    return [`${name} is written at ${said.slice(0, 3).join("; ")}${said.length > 3 ? `; … ${said.length - 3} more files` : ""} (a write of the same dotted name, matched by name, not certain)`];
  });
}
