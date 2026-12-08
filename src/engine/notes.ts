import type { CodeNote, NoteCategory } from "../language/contract.js";
import { inNoteCategory, noteCategories } from "../language/notes.js";
import type { CatalogFile } from "./catalog.js";
import { codeFile, symbolId } from "./ids.js";
import type { Mapping } from "./mapping.js";
import { type PalNote, palNotes } from "./pal-notes.js";
import { storyLevelOf, type StoryLevel } from "./filing.js";

export interface LocatedNote {
  /** Kept for older readers: the first alarm category it carries, else `note` when it carries a category. */
  category?: NoteCategory;
  /** Its `{categories: …}` slot's names (the older `{category:x}` as `[x]`); absent when it writes none. */
  categories?: readonly string[];
  /** Its `{entities: …}` slot's names; absent when it writes none. */
  entities?: readonly string[];
  tags: readonly string[];
  text: string;
  file: string;
  line: number;
  col: number;
  symbol: string | null;
  /**
   * A note written in a PAL file: the intent whose block holds it, with its level now; `null` when it is written
   * outside every intent's block. Absent for a note in code (its place in the code is its pin).
   */
  on?: { slug: string; level: StoryLevel } | null;
}

export interface NoteMatch extends LocatedNote {
  matched_tag?: string;
  matched_query?: string;
  match?: "exact" | "close";
}

/** A note written in a PAL file, located: its PAL file's repository path, no symbol, and its pin (`on`). */
export function locatePalNote(mapping: Mapping, note: PalNote): LocatedNote {
  return {
    ...(note.category ? { category: note.category } : {}),
    ...(noteCategories(note).length ? { categories: noteCategories(note) } : {}),
    ...(note.entities?.length ? { entities: note.entities } : {}),
    tags: note.tags, text: note.text, file: note.file, line: note.line, col: note.col, symbol: null,
    on: note.on === null ? null : { slug: note.on, level: storyLevelOf(mapping, note.on)?.storyLevel ?? "decision" },
  };
}

export function locateNote(mapping: Mapping, file: CatalogFile, note: CodeNote): LocatedNote {
  return {
    ...(note.category ? { category: note.category } : {}),
    ...(noteCategories(note).length ? { categories: noteCategories(note) } : {}),
    ...(note.entities?.length ? { entities: note.entities } : {}),
    tags: note.tags, text: note.text, file: codeFile(mapping, file.path), ...note.position,
    symbol: note.in === null ? null : symbolId(mapping, file.path, note.in),
  };
}

/**
 * Every note that matches, in code and in PAL files, exact tags first, then by file, line and column. `includes`: a
 * code note's file; a note in a PAL file is tested by the code its PAL file covers (a file or a folder; the workspace
 * map covers none, `path` ""). `keep`: a note's own test beside the category's (`note --domain`, `--entity` and the
 * categories a project declares).
 */
export function searchNotes(mapping: Mapping, queries: readonly string[], category: NoteCategory | undefined, includes: (file: Pick<CatalogFile, "path" | "source">) => boolean,
  keep?: (note: Pick<CodeNote, "tags" | "category" | "categories" | "entities">) => boolean): NoteMatch[] {
  const matches: NoteMatch[] = [];
  const close = new Map<string, string | null>();
  const add = (note: Pick<CodeNote, "tags" | "category" | "categories" | "entities">, located: () => LocatedNote) => {
    if (category !== undefined && !inNoteCategory(note, category)) return;
    if (keep && !keep(note)) return;
    if (!queries.length) {
      matches.push(located());
      return;
    }
    const exact = queries.find((query) => note.tags.includes(query));
    const tag = exact ?? note.tags.find((candidate) => {
      if (!close.has(candidate)) close.set(candidate, queries.find((query) => closeTag(query, candidate)) ?? null);
      return close.get(candidate) !== null;
    });
    if (tag === undefined) return;
    const query = exact ?? close.get(tag)!;
    matches.push({
      ...located(), matched_tag: tag, match: exact ? "exact" : "close",
      ...(queries.length > 1 && query !== null ? { matched_query: query } : {}),
    });
  };
  for (const file of mapping.catalog.values()) {
    if (!file.scan.notes?.length || !includes(file)) continue;
    for (const note of file.scan.notes) add(note, () => locateNote(mapping, file, note));
  }
  for (const note of palNotes(mapping.workspace)) {
    if (!includes({ path: note.covers ?? "", source: note.source ?? "" })) continue;
    add(note, () => locatePalNote(mapping, note));
  }
  return matches.sort((a, b) =>
    Number(b.match === "exact") - Number(a.match === "exact") || a.file.localeCompare(b.file, "en") || a.line - b.line || a.col - b.col);
}

function closeTag(query: string, tag: string): boolean {
  if (Math.min(query.length, tag.length) < 5) return false;
  const lastWordForms = (value: string): string[] => {
    const at = value.lastIndexOf("-") + 1;
    const prefix = value.slice(0, at);
    const word = value.slice(at);
    const forms = [word];
    const suffix = /(?:ies|ing|ed|es|s)$/.exec(word)?.[0];
    if (suffix && word.length - suffix.length >= 3) {
      const stem = word.slice(0, -suffix.length);
      forms.push(stem);
      if (suffix === "ies") forms.push(stem + "y");
      if (suffix === "ing" || suffix === "ed") forms.push(stem + "e");
    }
    return forms.map((form) => prefix + form);
  };
  const forms = lastWordForms(query);
  return lastWordForms(tag).some((form) => forms.includes(form)) || oneEdit(query, tag);
}

function oneEdit(a: string, b: string): boolean {
  if (a.length > b.length) [a, b] = [b, a];
  if (b.length - a.length > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const skip = a.length === b.length ? 1 : 0;
  return a.slice(i + skip) === b.slice(i + 1);
}
