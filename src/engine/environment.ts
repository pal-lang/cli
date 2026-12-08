/**
 * Environment reads: where a file reads an environment variable by a literal name. Each lang plugin may give
 * `environmentReads` queries; core reads only the capture names `@env` and `@env.name`. Core knows no language.
 */
import type { CatalogFile } from "./catalog.js";
import type { Mapping } from "./mapping.js";
import { fileMatches } from "./query-facts.js";

const computed = new WeakMap<Mapping, Map<string, { name: string; line: number }[]>>();

/** The environment variables a file reads by name, each with its first line; `[]` without the plugin's queries. */
export function environmentReads(mapping: Mapping, file: CatalogFile): { name: string; line: number }[] {
  let byFile = computed.get(mapping);
  if (!byFile) computed.set(mapping, byFile = new Map());
  const known = byFile.get(file.path);
  if (known) return known;
  const found: { name: string; line: number }[] = [];
  byFile.set(file.path, found);
  const queryText = mapping.index.adapterFor(file.path)?.environmentReads;
  const result = queryText === undefined ? null : fileMatches(mapping, file.path, queryText);
  if (!result || !("matches" in result)) return found;
  const lines = new Map<string, number>();
  for (const match of result.matches) {
    const name = match.captures.find((capture) => capture.name === "env.name")?.node;
    if (!name || !name.text.trim()) continue;
    const line = name.row + 1;
    if (!lines.has(name.text) || lines.get(name.text)! > line) lines.set(name.text, line);
  }
  found.push(...[...lines].map(([name, line]) => ({ name, line })).sort((a, b) => a.line - b.line || (a.name < b.name ? -1 : 1)));
  return found;
}
