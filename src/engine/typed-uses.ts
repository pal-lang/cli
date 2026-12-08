/**
 * Typed uses: the places that name a class or other type as a type (a parameter's, return's or variable's annotation,
 * a caught exception), from the lang plugin's `typeSites`, resolved with certainty through the site table. They make
 * no edge of the reference graph and count as no user; `refs --typed` and context's TYPED USES list them. Stored as
 * the derived fact `typed-uses`.
 */
import type { SymbolRef } from "./declarations.js";
import { derived } from "./derived.js";
import type { Mapping } from "./mapping.js";
import { siteRefs } from "./refs.js";

/** One typed use: the file, the enclosing symbol (`null` at top level) and the place. */
export interface TypedUse { file: string; in: string | null; line: number; col: number }

/** By target `file#id`: each use as `[file index, in, line, col]`. */
interface Stored { files: string[]; uses: Record<string, [number, string | null, number, number][]> }

const facts = new WeakMap<Mapping, Stored>();

function stored(mapping: Mapping): Stored {
  let fact = facts.get(mapping);
  if (!fact) facts.set(mapping, fact = derived(mapping, "typed-uses", () => compute(mapping)));
  return fact;
}

function compute(mapping: Mapping): Stored {
  const files: string[] = [];
  const uses: Stored["uses"] = {};
  for (const file of mapping.catalog.values()) {
    const sites = file.scan.typeSites ?? [];
    if (!sites.length) continue;
    const at = files.length;
    let used = false;
    for (const site of sites) {
      const ref = siteRefs(mapping.index, file, site);
      if (ref.kind !== "certain") continue;
      for (const target of new Set(ref.targets.map((one) => `${one.file}#${one.id}`))) {
        (uses[target] ??= []).push([at, site.in, site.position.line, site.position.col]);
        used = true;
      }
    }
    if (used) files.push(file.path);
  }
  return { files, uses };
}

/** The typed uses of a symbol, in file then line order. */
export function typedUses(mapping: Mapping, symbol: SymbolRef): TypedUse[] {
  const fact = stored(mapping);
  return (fact.uses[`${symbol.file}#${symbol.id}`] ?? []).map(([at, inside, line, col]) => ({ file: fact.files[at]!, in: inside, line, col }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.col - b.col));
}
