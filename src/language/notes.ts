import { readSlots } from "../parser/slots.js";
import type { CodeNote, NoteCategory } from "./contract.js";

export const NOTE_CATEGORIES = ["note", "security", "vulnerability"] as const;

/** The categories of an alarm: a note or an intent that carries one is counted for the human and never hidden. */
export const ALARM_CATEGORIES = ["security", "vulnerability"] as const;
export type AlarmCategory = (typeof ALARM_CATEGORIES)[number];

export function isNoteCategory(value: string): value is NoteCategory {
  return NOTE_CATEGORIES.some((category) => category === value);
}

/** Whether the categories include an alarm category: the one question every reader of an alarm asks. */
export function hasAlarm(categories: readonly string[] | undefined): boolean {
  return alarmOf(categories) !== null;
}

/** The first alarm category among the categories, in written order; `null` when none is one. */
export function alarmOf(categories: readonly string[] | undefined): AlarmCategory | null {
  return (categories ?? []).find((category): category is AlarmCategory => (ALARM_CATEGORIES as readonly string[]).includes(category)) ?? null;
}

/**
 * A note's categories: its `categories`, or, for a note read before they existed, its one `category` (none for
 * `note`).
 */
export function noteCategories(note: { category?: string; categories?: readonly string[] }): readonly string[] {
  return note.categories ?? (note.category && note.category !== "note" ? [note.category] : []);
}

/** Whether a note is in the `note --category` filter's category: an alarm category it carries, or `note` for none. */
export function inNoteCategory(note: { category?: string; categories?: readonly string[] }, category: NoteCategory): boolean {
  const categories = noteCategories(note);
  return category === "note" ? !hasAlarm(categories) : categories.includes(category);
}

/** A note's slots as the source writes them, `categories` first, then `entities`; `""` when it carries none. */
export function noteSlots(note: { category?: string; categories?: readonly string[]; entities?: readonly string[] }): string {
  const categories = noteCategories(note);
  const entities = note.entities ?? [];
  return [categories.length ? `{categories: ${categories.join(", ")}}` : "", entities.length ? `{entities: ${entities.join(", ")}}` : ""].filter(Boolean).join(" ");
}

const TAG = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i;

export function noteTag(text: string): string | null {
  const tag = text.trim();
  return tag.length <= 48 && TAG.test(tag) ? tag.toLowerCase().replaceAll("_", "-") : null;
}

function commentBody(line: string, lineComment: string): string {
  const trimmed = line.trim();
  return trimmed.startsWith(lineComment) ? trimmed.slice(lineComment.length).trimStart() : "";
}

/** Recognize a note header even if malformed, so it cannot become another comment's continuation. */
export function startsNote(line: string, lineComment: string): boolean {
  return /^pal-note(?=[:\s]|$)/.test(commentBody(line, lineComment));
}

/** One note line as `readNote` reads it: what `CodeNote` holds, and what is wrong with its slots. */
export type ReadNote = Pick<CodeNote, "tags" | "text" | "category" | "categories" | "entities"> & {
  /** `E605`: what breaks the slot grammar; the note is still read, with its valid names. */
  readonly problem?: string;
  /** `W602`: the older form as written (`{category:security}`), which reads as `{categories: security}`. */
  readonly oldForm?: string;
};

/** `{category:x}`, the older form of a note's category, before any slot. */
const OLD_FORM = /^\{\s*category\s*:\s*([a-z][a-z0-9_]*)\s*\}/;

/**
 * Reads a `pal-note: [tags] [{categories: a, b}] [{entities: X, Y}] <text>` line. `null` when it is no note (its tags
 * break the tag rule); a note whose slot does not parse is still a note, with a `problem` (`E605`).
 */
export function readNote(line: string, lineComment: string): ReadNote | null {
  const match = /^pal-note:\s+\[([^\]]+)\]\s+(\S.*)$/.exec(commentBody(line, lineComment));
  if (!match) return null;
  const tags = new Set<string>();
  for (const written of match[1]!.split(",")) {
    const tag = noteTag(written);
    if (tag === null) return null;
    tags.add(tag);
  }
  let rest = match[2]!;
  const old = OLD_FORM.exec(rest);
  if (old) rest = rest.slice(old[0].length).trimStart();
  const read = readSlots(rest);
  const problems = read.problems.map(({ message }) => message);
  if (old && read.categories) problems.push("`{category:…}` and `{categories: …}` are both written: write `{categories: …}` only.");
  const categories = read.categories?.map(({ name }) => name) ?? (old && old[1] !== "note" ? [old[1]!] : old ? [] : undefined);
  const entities = read.entities?.map(({ name }) => name);
  const text = rest.slice(read.end).trim();
  const category: NoteCategory | undefined = categories === undefined ? undefined : alarmOf(categories) ?? "note";
  return {
    tags: [...tags],
    // A note whose slots are its whole line keeps them as its text: a note always says something.
    text: text === "" ? match[2]!.trim() : text,
    ...(category !== undefined ? { category } : {}),
    ...(categories !== undefined ? { categories } : {}),
    ...(entities !== undefined ? { entities } : {}),
    ...(problems.length ? { problem: problems[0]! } : {}),
    ...(old ? { oldForm: old[0] } : {}),
  };
}
