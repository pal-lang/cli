/**
 * The glossary files: `pal/_categories.pal`, `pal/_domains.pal` and `pal/_entities.pal`, the project's closed lists of
 * categories, of the domains that group them and of its business entities. One small grammar for the three, apart from
 * PAL's (`parser.ts` never reads them):
 *
 *   file    := ( blank | comment | entry )*
 *   comment := "#" text                                          a whole line, at any indent
 *   entry   := head body*
 *   head    := "[" name "]" [ " = " ref ( "," ref )* ] [ title ] [ "  # " comment ]     at column 0
 *   body    := description-line | item-line                       indented deeper than the head
 *   item    := "- " category-name                                  the domains file only
 *
 * Entries and items keep their written order: order is meaning, nothing sorts them.
 */
import { diagnostic, type Diagnostic } from "../model/codes.js";
import { NOTE_CATEGORIES } from "../language/notes.js";
import type { Pos, Reference } from "./ast.js";
import { SLUG, physicalLines, splitTextComment } from "./lexer.js";
import { joinText, parseReference } from "./parser.js";
import { WIDTH } from "./format.js";

export type GlossaryKind = "categories" | "domains" | "entities";

/** The file name of each glossary file; each lives only in `pal/`, beside the workspace map. */
export const GLOSSARY_NAMES: Readonly<Record<GlossaryKind, string>> = {
  categories: "_categories.pal",
  domains: "_domains.pal",
  entities: "_entities.pal",
};

/** The categories every project has without declaring them: the alarm categories a note may carry. */
export const BUILTIN_CATEGORIES: readonly string[] = NOTE_CATEGORIES.filter((category) => category !== "note");

/** A business entity's name: a letter, then letters, digits or `_`; unique without regard to case. */
export const ENTITY_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The name a screen shows: the title as written, or the name with `_` as spaces and its first letter upper case. */
export function shownName(name: string, title: string | null): string {
  if (title) return title;
  const spaced = name.replace(/_/g, " ");
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

export interface GlossaryItem {
  /** A category's name, as written. */
  readonly name: string;
  readonly pos: Pos;
}

export interface GlossaryEntry {
  /** As written. */
  readonly name: string;
  /** Categories and domains: the head's text after `]`; `null` when none is written. */
  readonly title: string | null;
  /** Entities: the code symbols it is, as `= @alias/path::Name` names them. */
  readonly refs: readonly Reference[];
  /** The indented lines, joined by single spaces. */
  readonly description: string;
  /** Domains: the categories it groups, in written order. */
  readonly items: readonly GlossaryItem[];
  readonly pos: Pos;
}

/** How the printer writes one physical line. */
export type GlossaryLine =
  | { readonly role: "blank" }
  | { readonly role: "comment"; readonly indent: number; readonly text: string }
  | { readonly role: "head"; readonly name: string; readonly refs: readonly string[]; readonly title: string | null; readonly comment: string | null }
  | { readonly role: "text"; readonly text: string; readonly comment: string | null }
  | { readonly role: "item"; readonly name: string; readonly comment: string | null };

export interface GlossaryFile {
  readonly kind: GlossaryKind;
  readonly entries: readonly GlossaryEntry[];
  /** Whole-line comments, in order. */
  readonly comments: readonly { readonly text: string; readonly pos: Pos }[];
  /** One entry per physical line. */
  readonly layout: readonly GlossaryLine[];
}

export interface GlossaryParse {
  readonly file: GlossaryFile;
  /** `E210` and `E211`, each with its line and column (no file: the caller adds it). */
  readonly diagnostics: readonly Diagnostic[];
}

interface Building {
  name: string;
  title: string | null;
  refs: Reference[];
  description: string;
  items: GlossaryItem[];
  pos: Pos;
}

/** Reads one glossary file. A line that breaks the grammar is `E210` and is left out; the rest is read. */
export function parseGlossary(source: string, kind: GlossaryKind): GlossaryParse {
  const lines = physicalLines(source);
  const layout: GlossaryLine[] = lines.map(() => ({ role: "blank" }));
  const comments: { text: string; pos: Pos }[] = [];
  const diagnostics: Diagnostic[] = [];
  const entries: Building[] = [];
  const named = (entry: Building) => `\`[${entry.name}]\``;
  const malformed = (line: number, col: number, detail: string) => diagnostics.push(diagnostic("E210", line, col, detail));
  // The entry the indented lines below belong to; `skipping` while those of a head that could not be read pass.
  let current: Building | null = null;
  let skipping = false;

  for (const line of lines) {
    const at = line.number;
    const col = line.indent + 1;
    if (line.content === "") continue;
    if (line.content.startsWith("#")) {
      const text = line.content.slice(1).trim();
      layout[at - 1] = { role: "comment", indent: line.indent === 0 ? 0 : 3, text };
      comments.push({ text, pos: { line: at, col } });
      continue;
    }
    if (line.indent === 0) {
      current = null;
      skipping = true;
      if (!line.content.startsWith("[")) {
        malformed(at, col, `\`${line.content}\` is no entry: start an entry with its \`[name]\` at column 1, or indent the line under one as its description.`);
        continue;
      }
      const head = readHead(line.content, kind, at, malformed);
      if (head === null) continue;
      skipping = false;
      current = { ...head, description: "", items: [], pos: { line: at, col: 1 } };
      entries.push(current);
      layout[at - 1] = { role: "head", name: head.name, refs: head.refs.map((ref) => ref.text), title: head.title, comment: head.comment };
      continue;
    }
    if (skipping) continue;
    if (current === null) {
      malformed(at, col, `\`${line.content}\` is indented under no entry: write its entry's \`[name]\` at column 1 above it.`);
      continue;
    }
    if (line.content === "-" || line.content.startsWith("- ")) {
      const { text, comment } = splitTextComment(line.content.slice(1));
      if (kind !== "domains") {
        malformed(at, col, `\`${line.content}\` lists a category, which only a domain in ${GLOSSARY_NAMES.domains} does: write it as words of the description, without \`- \`.`);
        continue;
      }
      if (!SLUG.test(text)) {
        malformed(at, col + 2, `\`${line.content}\` names no category: write \`- name\`, the name in lower snake_case, starting with a letter.`);
        continue;
      }
      current.items.push({ name: text, pos: { line: at, col: col + 2 } });
      layout[at - 1] = { role: "item", name: text, comment };
      continue;
    }
    if (current.items.length) {
      malformed(at, col, `A description line after ${named(current)}'s categories: move it above its first \`- name\` line.`);
      continue;
    }
    const { text, comment } = splitTextComment(line.content);
    current.description = joinText(current.description, text);
    layout[at - 1] = { role: "text", text, comment };
  }

  // One name once per file (an entity's without regard to case), and one category once under a domain.
  const first = new Map<string, Building>();
  const kept: GlossaryEntry[] = [];
  for (const entry of entries) {
    if (!entry.description) {
      malformed(entry.pos.line, 1, `${named(entry)} has no description: write what it means on an indented line below it.`);
    }
    const key = kind === "entities" ? entry.name.toLowerCase() : entry.name;
    const earlier = first.get(key);
    if (earlier) {
      const same = earlier.name === entry.name ? `${named(entry)} is written twice` : `${named(entry)} and \`[${earlier.name}]\` are one name without regard to case`;
      diagnostics.push(diagnostic("E211", entry.pos.line, 1, `${same}: at lines ${earlier.pos.line} and ${entry.pos.line}. Rename or remove one.`));
      continue;
    }
    first.set(key, entry);
    const seen = new Map<string, GlossaryItem>();
    const items: GlossaryItem[] = [];
    for (const item of entry.items) {
      const before = seen.get(item.name);
      if (before) {
        diagnostics.push(diagnostic("E211", item.pos.line, item.pos.col, `\`- ${item.name}\` is listed twice under ${named(entry)}: at lines ${before.pos.line} and ${item.pos.line}. Remove one.`));
        continue;
      }
      seen.set(item.name, item);
      items.push(item);
    }
    kept.push({ name: entry.name, title: entry.title, refs: entry.refs, description: entry.description, items, pos: entry.pos });
  }
  diagnostics.sort((a, b) => a.line - b.line || a.col - b.col);
  return { file: { kind, entries: kept, comments, layout }, diagnostics };
}

/** A head line: `[name]`, then a title (categories, domains) or `= ref, ref` (entities), then a comment. */
function readHead(content: string, kind: GlossaryKind, line: number, malformed: (line: number, col: number, detail: string) => void):
  { name: string; title: string | null; refs: Reference[]; comment: string | null } | null {
  const close = content.indexOf("]");
  if (close === -1) {
    malformed(line, 1, "The `[` has no closing `]`: write the entry's head as `[name]`.");
    return null;
  }
  const name = content.slice(1, close).trim();
  if (kind === "entities" ? !ENTITY_NAME.test(name) : !SLUG.test(name)) {
    malformed(line, 2, kind === "entities"
      ? `\`[${name}]\` is no entity name: a letter, then letters, digits or \`_\` (\`[Invoice]\`).`
      : `\`[${name}]\` is no ${kind === "categories" ? "category" : "domain"} name: lower snake_case, starting with a letter (\`[sign_in]\`).`);
    return null;
  }
  if (kind === "categories" && NOTE_CATEGORIES.includes(name as never) && !BUILTIN_CATEGORIES.includes(name)) {
    malformed(line, 2, `\`[${name}]\` is no category: \`${name}\` is what a note without a category is. Choose another name.`);
    return null;
  }
  const { text, comment } = splitTextComment(content.slice(close + 1));
  const restCol = close + 2 + (content.slice(close + 1).length - content.slice(close + 1).trimStart().length);
  if (kind !== "entities") {
    if (text.startsWith("=")) {
      malformed(line, restCol, `\`${text}\` names code symbols, which only an entity in ${GLOSSARY_NAMES.entities} does: after \`[${name}]\` write a title, or nothing.`);
      return null;
    }
    return { name, title: text || null, refs: [], comment };
  }
  if (text === "") return { name, title: null, refs: [], comment };
  if (!text.startsWith("=")) {
    malformed(line, restCol, `\`${text}\` after \`[${name}]\`: an entity's name is its title. Write its code symbols as \`= @alias/path::Name\`, its description on the lines below.`);
    return null;
  }
  const refs: Reference[] = [];
  const list = text.slice(1);
  let offset = restCol + 1;
  for (const part of list.split(",")) {
    const written = part.trim();
    const col = offset + part.length - part.trimStart().length;
    offset += part.length + 1;
    const ref = written === "" ? null : parseReference(written, line, col);
    if (ref === null && /^none$/i.test(written) && list.trim().toLowerCase() === "none") {
      malformed(line, col, `\`= none\` after \`[${name}]\`: an entity with no home in code has no \`=\`; write \`[${name}]\` alone.`);
      return null;
    }
    if (ref === null) {
      malformed(line, col, written === ""
        ? `\`[${name}]\` names an empty code symbol: write each as \`@alias/path::Name\`, separated by commas.`
        : `\`${written}\` is no code symbol, or a title after one: write each as \`@alias/path::Name\`, separated by commas; an entity's name is its title.`);
      return null;
    }
    refs.push(ref);
  }
  return { name, title: null, refs, comment };
}

export type GlossaryFormat =
  | { ok: true; text: string; changed: boolean }
  | { ok: false; reason: "diagnostics"; diagnostics: readonly Diagnostic[] }
  | { ok: false; reason: "meaning"; message: string };

/**
 * `pal-cli fmt` for a glossary file: each head at column 1, its lines three spaces in, the description kept as written
 * unless a line is wider than `WIDTH` (then refilled), items one a line after it, one blank line between entries,
 * comments where they are. It never reorders entries or items. As for a PAL file, it refuses when the file has
 * diagnostics, or when the result would not read to the same entries and comments or would change again.
 */
export function formatGlossary(source: string, kind: GlossaryKind): GlossaryFormat {
  const before = parseGlossary(source, kind);
  if (before.diagnostics.length) return { ok: false, reason: "diagnostics", diagnostics: before.diagnostics };
  const text = renderGlossary(before.file);
  const after = parseGlossary(text, kind);
  if (after.diagnostics.length || glossaryMeaning(after.file) !== glossaryMeaning(before.file)) {
    return { ok: false, reason: "meaning", message: "The formatted file would not read to the same entries; nothing was written." };
  }
  if (renderGlossary(after.file) !== text) return { ok: false, reason: "meaning", message: "Formatting is not stable for this file; nothing was written." };
  return { ok: true, text, changed: text !== source };
}

/** The entries and comments without positions: what two reads must share to mean the same. */
export function glossaryMeaning(file: GlossaryFile): string {
  return JSON.stringify({ entries: file.entries, comments: file.comments.map((comment) => comment.text) }, (key, value: unknown) =>
    key === "pos" ? undefined : value,
  );
}

const PAD = "   ";

function renderGlossary(file: GlossaryFile): string {
  const out: string[] = [];
  const { layout } = file;
  // Whether a blank line stood between the previous kept line and this one.
  let gap = false;
  let previous: GlossaryLine["role"] | null = null;
  let previousIndent = 0;
  for (let index = 0; index < layout.length; index++) {
    const line = layout[index]!;
    if (line.role === "blank") {
      gap = true;
      continue;
    }
    const topComment = line.role === "comment" && line.indent === 0;
    if (line.role === "head" || topComment) {
      // One blank line before an entry, unless a comment right above it introduces it; one before a comment after an
      // entry; between comments, as written (at most one).
      const afterComment = previous === "comment" && previousIndent === 0;
      if (previous !== null && (gap || !afterComment)) out.push("");
    }
    // Any other line (a description, an item, a comment inside an entry) keeps its place among the entry's lines.
    gap = false;
    if (line.role === "text") {
      let end = index;
      const texts = [line];
      while (layout[end + 1]?.role === "text") texts.push(layout[++end] as Extract<GlossaryLine, { role: "text" }>);
      out.push(...renderDescription(texts));
      index = end;
      previous = "text";
      continue;
    }
    out.push(renderGlossaryLine(line));
    previous = line.role;
    previousIndent = line.role === "comment" ? line.indent : 0;
  }
  return out.length ? `${out.join("\n")}\n` : "";
}

/** Description lines as written, three in; refilled at `WIDTH` when one is wider, unless a line but the last has a comment. */
function renderDescription(lines: readonly Extract<GlossaryLine, { role: "text" }>[]): string[] {
  const plain = lines.map(renderGlossaryLine);
  if (plain.every((line) => line.length <= WIDTH)) return plain;
  if (lines.slice(0, -1).some((line) => line.comment !== null)) return plain;
  const words = lines.flatMap((line) => line.text.split(" "));
  // A run of spaces in the words is kept as written: refilling would collapse it.
  if (words.some((word) => word === "")) return plain;
  const out: string[] = [];
  let current: string | null = null;
  for (const word of words) {
    if (current === null) current = `${PAD}${word}`;
    else if (`${current} ${word}`.length <= WIDTH) current = `${current} ${word}`;
    else {
      out.push(current);
      current = `${PAD}${word}`;
    }
  }
  if (current !== null) out.push(current);
  out[out.length - 1] = `${out.at(-1)}${trailing(lines.at(-1)!.comment)}`;
  return out;
}

function renderGlossaryLine(line: GlossaryLine): string {
  switch (line.role) {
    case "blank":
      return "";
    case "comment":
      return `${" ".repeat(line.indent)}#${line.text ? ` ${line.text}` : ""}`;
    case "head": {
      const refs = line.refs.length ? ` = ${line.refs.join(", ")}` : "";
      return `[${line.name}]${refs}${line.title ? ` ${line.title}` : ""}${trailing(line.comment)}`;
    }
    case "text":
      return `${PAD}${line.text}${trailing(line.comment)}`;
    case "item":
      return `${PAD}- ${line.name}${trailing(line.comment)}`;
  }
}

function trailing(comment: string | null): string {
  if (comment === null) return "";
  return `  #${comment ? ` ${comment}` : ""}`;
}
