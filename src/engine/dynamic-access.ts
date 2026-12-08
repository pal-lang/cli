/**
 * Dynamic access: the sites where a language reaches a name no reference follows (a name in a string, a
 * decorator that registers what it decorates, a method the language calls by itself). Each lang plugin may give
 * `dynamicAccess` queries; core reads only the capture names `@dynamic`, `@dynamic.name` and `@dynamic.target`.
 */
import type { Range } from "../language/contract.js";
import type { SymbolRef } from "./declarations.js";
import type { Mapping } from "./mapping.js";
import { fileMatches } from "./query-facts.js";

export interface DynamicSite {
  file: string;
  line: number;
  /** The site's first line as written, trimmed. */
  text: string;
  /** Names the site may reach: any symbol of the source so named. */
  names: string[];
  /** Definitions the site reaches. */
  targets: SymbolRef[];
  /** Set when the site is the definition itself (a method the language calls by name), not a decorator or a string. */
  self?: true;
}

const computed = new WeakMap<Mapping, Map<string, DynamicSite[]>>();

const inside = (outer: Range, inner: Range): boolean =>
  (outer.start.line < inner.start.line || (outer.start.line === inner.start.line && outer.start.col <= inner.start.col)) &&
  (outer.end.line > inner.end.line || (outer.end.line === inner.end.line && outer.end.col >= inner.end.col));

/** The dynamic sites of one source's product files, computed once per mapping. Queries that do not compile give none. */
export function dynamicSites(mapping: Mapping, alias: string): DynamicSite[] {
  let bySource = computed.get(mapping);
  if (!bySource) computed.set(mapping, bySource = new Map());
  const known = bySource.get(alias);
  if (known) return known;
  const sites: DynamicSite[] = [];
  bySource.set(alias, sites);
  for (const file of mapping.catalog.values()) {
    if (file.source !== alias || file.test) continue;
    const queryText = mapping.index.adapterFor(file.path)?.dynamicAccess;
    const result = queryText === undefined ? null : fileMatches(mapping, file.path, queryText);
    if (!result || !("matches" in result)) continue;
    for (const match of result.matches) {
      const site = match.captures.find((capture) => capture.name === "dynamic")?.node;
      if (!site) continue;
      const names = match.captures.filter((capture) => capture.name === "dynamic.name").map((capture) => capture.node.text);
      const targets = match.captures.filter((capture) => capture.name === "dynamic.target").flatMap(({ node }) => {
        const at = node.range;
        // The innermost symbol of that name whose declaration holds the captured name.
        const symbol = file.scan.symbols.filter((candidate) => candidate.name === node.text && inside(candidate.range, at))
          .sort((a, b) => b.range.start.line - a.range.start.line || b.range.start.col - a.range.start.col)[0];
        return symbol ? [{ file: file.path, id: symbol.id }] : [];
      });
      if (!names.length && !targets.length) continue;
      const own = match.captures.some((capture) => capture.name === "dynamic.target" && capture.node.start >= site.start && capture.node.end <= site.end);
      sites.push({ file: file.path, line: site.row + 1, text: site.text.split("\n")[0]!.trim(), names, targets, ...(own ? { self: true as const } : {}) });
    }
  }
  return sites;
}
