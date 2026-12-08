/**
 * The project's glossary: its categories, the domains that group them and its business entities, read from the three
 * glossary files in `pal/` (`parser/glossary.ts`). A project with none has an empty glossary, the built-in categories
 * aside. The checks across files (`E212`, `W202`, `W203`) need no code; an entity's code symbols (`E213`) need the
 * mapping.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Diagnostic, fileDiagnostic } from "../model/codes.js";
import { editDistance } from "../model/edit-distance.js";
import { BUILTIN_CATEGORIES, GLOSSARY_NAMES, type GlossaryEntry, type GlossaryFile, type GlossaryKind, parseGlossary, shownName } from "../parser/glossary.js";
import type { MappingIndex } from "./mapping.js";
import { resolveFromAlias } from "./resolve.js";

const PAL_ROOT = "pal";
const CATEGORIES_PATH = `${PAL_ROOT}/${GLOSSARY_NAMES.categories}`;
const ENTITIES_PATH = `${PAL_ROOT}/${GLOSSARY_NAMES.entities}`;

/** The glossary files a workspace holds, each read; a kind with no file is absent. */
export type GlossaryFiles = Partial<Record<GlossaryKind, { readonly path: string; readonly file: GlossaryFile }>>;

export interface GlossaryPlace {
  readonly path: string;
  readonly line: number;
}

export interface GlossaryCategory {
  readonly name: string;
  readonly title: string | null;
  /** What a screen shows as its name: the title, or the name in words. */
  readonly shown: string;
  /** `""` for a built-in category no file declares. */
  readonly description: string;
  /** One of the categories every project has (`security`, `vulnerability`). */
  readonly builtin: boolean;
  /** Its head in `pal/_categories.pal`; `null` for a built-in it does not declare. */
  readonly declaredAt: GlossaryPlace | null;
}

export interface GlossaryDomain {
  readonly name: string;
  readonly title: string | null;
  readonly shown: string;
  readonly description: string;
  /** The categories it groups, in written order. */
  readonly categories: readonly string[];
  readonly declaredAt: GlossaryPlace;
}

export interface GlossarySymbol {
  /** The reference as written: `@backend/billing/models::Invoice`. */
  readonly ref: string;
  /** The code file, repository-relative. */
  readonly file: string;
  readonly line: number;
  /** The symbol's id in its file: `Invoice`, `Invoice.total`. */
  readonly symbol: string;
}

export interface GlossaryEntity {
  /** As written. */
  readonly name: string;
  readonly description: string;
  /** The code symbols it is, each resolved; one that does not resolve is left out (`E213`). */
  readonly symbols: readonly GlossarySymbol[];
  /** The references written for it that do not resolve to one symbol (`E213`), as written. */
  readonly unresolved: readonly string[];
  readonly declaredAt: GlossaryPlace;
}

export interface Glossary {
  /** Declared and built-in, in file order, the built-ins it does not declare last. */
  readonly categories: ReadonlyMap<string, GlossaryCategory>;
  /** In file order. */
  readonly domains: ReadonlyMap<string, GlossaryDomain>;
  /** By the lower-case name, in file order. */
  readonly entities: ReadonlyMap<string, GlossaryEntity>;
  /** The domains that list a category, in file order. */
  readonly domainsOf: (category: string) => readonly string[];
  /** Each glossary file's path, `null` when the project has none of that kind. */
  readonly files: { readonly categories: string | null; readonly domains: string | null; readonly entities: string | null };
}

/** The checks across the glossary files that need no code: `E212`, `W202`, `W203`. */
export function checkGlossary(files: GlossaryFiles): Diagnostic[] {
  const out: Diagnostic[] = [];
  const domains = files.domains;
  if (!domains) return out;
  const declared = files.categories?.file.entries ?? [];
  const known = [...declared.map(({ name }) => name), ...BUILTIN_CATEGORIES];
  const listed = new Set<string>();
  for (const domain of domains.file.entries) {
    if (!domain.items.length) {
      out.push(fileDiagnostic("W203", domains.path, domain.pos.line, 1, `\`[${domain.name}]\` groups no category: list its categories below its description, one \`- name\` line each.`));
    }
    for (const item of domain.items) {
      listed.add(item.name);
      if (known.includes(item.name)) continue;
      const near = known.map((name) => [name, editDistance(name, item.name)] as const).filter(([, distance]) => distance <= 2).sort((a, b) => a[1] - b[1])[0]?.[0];
      const where = files.categories?.path ?? "pal/_categories.pal";
      out.push(fileDiagnostic("E212", domains.path, item.pos.line, item.pos.col,
        `\`[${domain.name}]\` lists \`${item.name}\`, which no category is: declare \`[${item.name}]\` in ${where}, or list one that is.${near ? ` Did you mean \`${near}\`?` : ""}`));
    }
  }
  if (files.categories) {
    for (const category of declared) {
      if (listed.has(category.name)) continue;
      out.push(fileDiagnostic("W202", files.categories.path, category.pos.line, 1,
        `\`[${category.name}]\` is under no domain of ${domains.path}: list it under one as \`- ${category.name}\`.`));
    }
  }
  return out;
}

/**
 * The glossary of a mapping, and `E213` for each entity's code symbol that does not resolve to exactly one symbol.
 */
export function buildGlossary(files: GlossaryFiles, index: MappingIndex): { glossary: Glossary; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const place = (path: string, entry: GlossaryEntry): GlossaryPlace => ({ path, line: entry.pos.line });

  const categories = new Map<string, GlossaryCategory>();
  if (files.categories) {
    const { path, file } = files.categories;
    for (const entry of file.entries) {
      categories.set(entry.name, { name: entry.name, title: entry.title, shown: shownName(entry.name, entry.title), description: entry.description,
        builtin: BUILTIN_CATEGORIES.includes(entry.name), declaredAt: place(path, entry) });
    }
  }
  for (const name of BUILTIN_CATEGORIES) {
    if (!categories.has(name)) categories.set(name, { name, title: null, shown: shownName(name, null), description: "", builtin: true, declaredAt: null });
  }

  const domains = new Map<string, GlossaryDomain>();
  if (files.domains) {
    const { path, file } = files.domains;
    for (const entry of file.entries) {
      domains.set(entry.name, { name: entry.name, title: entry.title, shown: shownName(entry.name, entry.title), description: entry.description,
        categories: entry.items.map(({ name }) => name), declaredAt: place(path, entry) });
    }
  }

  const entities = new Map<string, GlossaryEntity>();
  if (files.entities) {
    const { path, file } = files.entities;
    for (const entry of file.entries) {
      const symbols: GlossarySymbol[] = [];
      const unresolved: string[] = [];
      for (const ref of entry.refs) {
        const found = symbolOf(ref.text, ref.alias!, resolveFromAlias(ref, path, index), index);
        if ("symbol" in found) symbols.push(found);
        else {
          unresolved.push(ref.text);
          diagnostics.push(fileDiagnostic("E213", path, ref.pos.line, ref.pos.col, `\`[${entry.name}]\` = \`${ref.text}\`: ${found.problem}`));
        }
      }
      entities.set(entry.name.toLowerCase(), { name: entry.name, description: entry.description, symbols, unresolved, declaredAt: place(path, entry) });
    }
  }

  const listing = new Map<string, string[]>();
  for (const domain of domains.values()) for (const category of domain.categories) listing.set(category, [...(listing.get(category) ?? []), domain.name]);
  return {
    glossary: {
      categories, domains, entities,
      domainsOf: (category) => listing.get(category) ?? [],
      files: { categories: files.categories?.path ?? null, domains: files.domains?.path ?? null, entities: files.entities?.path ?? null },
    },
    diagnostics,
  };
}

/** The one code symbol a reference names, or why it names none, in the resolver's words; exported for its tests. */
export function symbolOf(ref: string, alias: string, result: ReturnType<typeof resolveFromAlias>, index: MappingIndex): GlossarySymbol | { problem: string } {
  if (result.problem) return { problem: result.problem };
  const source = alias.slice(1).split("/")[0]!;
  if (!index.sources.has(source)) return { problem: `no source in \`pal.toml\` has the alias \`${source}\`.` };
  if (!result.targets.length) return { problem: `it resolves to nothing.${result.note ? ` ${result.note}` : ` \`${alias}\` is no module of the source.`}` };
  if (result.targets.length > 1) {
    const places = result.targets.map((target) => { const found = codeOf(target, index); return "file" in found ? `\`${found.file}:${found.line}\`` : `\`${target.kind}\``; });
    return { problem: `it resolves to ${result.targets.length} symbols: ${places.join(", ")}. Name one.` };
  }
  const found = codeOf(result.targets[0]!, index);
  return "file" in found ? { ref, ...found } : found;
}

/** The code symbol one resolved target is, or why it is none. */
function codeOf(target: ReturnType<typeof resolveFromAlias>["targets"][number], index: MappingIndex): Omit<GlossarySymbol, "ref"> | { problem: string } {
  const at = target.kind === "symbol" ? { file: target.file, id: target.id } : target.kind === "declaration" ? target.symbol : null;
  if (target.kind === "declaration" && at === null) return { problem: "it names a PAL declaration that no code defines yet." };
  if (at === null) return { problem: `it names ${target.kind === "import" ? `an import of \`${target.module}\`, outside the project's code` : `a ${target.kind}, not a code symbol`}.` };
  const found = index.symbol(at);
  if (found === null) return { problem: "it resolves to nothing." };
  return { file: found.file, line: found.symbol.range.start.line, symbol: found.symbol.id };
}

/** The order `fmt` and `capture` write slots in: categories in file order with built-ins last, entities in file order. */
export function slotOrder(glossary: Glossary): { categories: string[]; entities: string[] } {
  return { categories: [...glossary.categories.keys()], entities: [...glossary.entities.values()].map(({ name }) => name) };
}

/** The slot order read straight from the glossary files under `root`, for `fmt`, which maps nothing. */
export function readSlotOrder(root: string): { categories: string[]; entities: string[] } {
  const names = (kind: "categories" | "entities"): string[] => {
    const path = join(root, PAL_ROOT, GLOSSARY_NAMES[kind]);
    if (!existsSync(path)) return [];
    try {
      return parseGlossary(readFileSync(path, "utf8"), kind).file.entries.map(({ name }) => name);
    } catch {
      return [];
    }
  };
  const declared = names("categories");
  return { categories: [...declared, ...BUILTIN_CATEGORIES.filter((name) => !declared.includes(name))], entities: names("entities") };
}

/** A name written in a slot, and where. */
export interface SlotUse {
  readonly key: "categories" | "entities";
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly col: number;
  /** What carries it, for the message: `` `[vat]` ``, `` the note `[rounding]` ``. */
  readonly what: string;
}

/**
 * `E406` for a category and `E407` for an entity that the glossary does not hold, at its place. The message names the
 * nearest declared name; with no glossary file of that kind, it says so and where to read how to write one.
 */
export function unknownSlotNames(uses: readonly SlotUse[], glossary: Glossary): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const use of uses) {
    const categories = use.key === "categories";
    const known = categories ? glossary.categories.has(use.name) : glossary.entities.has(use.name.toLowerCase());
    if (known) continue;
    const file = categories ? glossary.files.categories : glossary.files.entities;
    const path = categories ? CATEGORIES_PATH : ENTITIES_PATH;
    const declared = categories ? [...glossary.categories.keys()] : [...glossary.entities.values()].map(({ name }) => name);
    const near = declared.map((name) => [name, editDistance(name.toLowerCase(), use.name.toLowerCase())] as const)
      .filter(([, distance]) => distance <= 2).sort((a, b) => a[1] - b[1])[0]?.[0];
    const what = categories ? "category" : "entity";
    const declare = file === null
      ? `The project has no ${path}: declare \`[${use.name}]\` there first (pal-cli docs writing/glossary).`
      : `Declare \`[${use.name}]\` in ${file}, or name ${categories ? "a category" : "an entity"} it declares.${near ? ` Did you mean \`${near}\`?` : ""}`;
    out.push(fileDiagnostic(categories ? "E406" : "E407", use.file, use.line, use.col, `${use.what} names the ${what} \`${use.name}\`, which the glossary does not hold. ${declare}`));
  }
  return out;
}
