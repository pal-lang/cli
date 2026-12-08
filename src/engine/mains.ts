/**
 * Program mains: the code the runtime runs when a file is the program. Each lang plugin may give `mains`
 * queries; core reads only the capture names `@main` and `@main.handler`, and lists each main as a `command`
 * entry point labelled with its file. Core knows no language.
 */
import type { Range } from "../language/contract.js";
import type { EntryPoint } from "./entry-points.js";
import type { Mapping } from "./mapping.js";
import { derived } from "./derived.js";
import { fileMatches } from "./query-facts.js";
import { siteRefs } from "./refs.js";

/** The referrer id of a file's top-level code: a main that calls no function is the file's own code. */
export const MODULE_REFERRER = "(module)";

const computed = new WeakMap<Mapping, Map<string, EntryPoint[]>>();

/**
 * The program mains of one source's product files, computed once per mapping and stored while their inputs are
 * unchanged (the derived fact `mains:<alias>`). Queries that do not compile give none.
 */
export function mainEntries(mapping: Mapping, alias: string): EntryPoint[] {
  let bySource = computed.get(mapping);
  if (!bySource) computed.set(mapping, bySource = new Map());
  const known = bySource.get(alias);
  if (known) return known;
  const entries = derived(mapping, `mains:${alias}`, () => computeMains(mapping, alias));
  bySource.set(alias, entries);
  return entries;
}

function computeMains(mapping: Mapping, alias: string): EntryPoint[] {
  const entries: EntryPoint[] = [];
  for (const file of mapping.catalog.values()) {
    if (file.source !== alias || file.test) continue;
    const adapter = mapping.index.adapterFor(file.path);
    const result = adapter?.mains === undefined ? null : fileMatches(mapping, file.path, adapter.mains);
    if (!result || !("matches" in result)) continue;
    // Matches of one block are one main; its handler is the first named function of this source.
    const blocks = new Map<number, { range: Range; handlers: string[] }>();
    for (const match of result.matches) {
      const block = match.captures.find((capture) => capture.name === "main")?.node;
      if (!block) continue;
      const found = blocks.get(block.start) ?? { range: block.range, handlers: [] };
      blocks.set(block.start, found);
      for (const capture of match.captures) if (capture.name === "main.handler" && !found.handlers.includes(capture.node.text)) found.handlers.push(capture.node.text);
    }
    for (const { range, handlers } of [...blocks.values()].sort((a, b) => a.range.start.line - b.range.start.line)) {
      const handler = handlers.map((text) => siteRefs(mapping.index, file, { in: null, text, position: range.start, end: range.end, call: true, args: [] }))
        .flatMap((ref) => (ref.kind === "certain" || (ref.kind === "name-only" && ref.targets.length === 1)) && ref.targets.length === 1 ? [ref.targets[0]!] : [])[0];
      entries.push({
        source: alias, framework: adapter!.languageId, kind: "command", label: "main",
        handler: handler ?? { file: file.path, id: MODULE_REFERRER }, guards: [], file: file.path, range,
      });
    }
  }
  return entries;
}
