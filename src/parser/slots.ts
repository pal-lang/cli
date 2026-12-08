/**
 * The two slots an intent, its marker and a note may carry after their head, before their text:
 *
 *   slot := "{" key ":" name ( "," name )* "}"
 *   key  := "categories" | "entities"
 *
 * Spaces are free after `{`, around `:` and `,`, and before `}`. A category name follows the slug rule; an entity name
 * is a letter, then letters, digits or `_`, matched against the glossary without regard to case. Each key at most once,
 * in either order. A `{` followed by a word and `:` is always read as a slot; any other `{` stays text. One reader for
 * PAL files, markers and notes, so the grammar has one implementation.
 */
import { SLUG } from "./lexer.js";

export const SLOT_KEYS = ["categories", "entities"] as const;
export type SlotKey = (typeof SLOT_KEYS)[number];

/** A name read from a slot, `offset` counted from the start of the text given to `readSlots`. */
export interface ReadName {
  readonly name: string;
  readonly offset: number;
}

export interface SlotProblem {
  readonly offset: number;
  readonly message: string;
}

export interface ReadSlots {
  /** The names of each key, as written, in written order; `null` when the key is not written. */
  readonly categories: readonly ReadName[] | null;
  readonly entities: readonly ReadName[] | null;
  /** Where the text after the slots starts (past the spaces after the last `}`); `start` when there is no slot. */
  readonly end: number;
  /** What breaks the grammar, each at its place; the valid names are still read. */
  readonly problems: readonly SlotProblem[];
}

/** The form a slot is written in, for messages. */
export const SLOT_FORM = "`{categories: a, b}` or `{entities: X, Y}`";

const ENTITY = /^[A-Za-z][A-Za-z0-9_]*$/;
/** `{`, then a word: a slot when `:` follows, or when the word is a key. */
const OPENING = /^\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(:?)/;

/** Whether the text (from `start`) opens with a slot: `{` followed by a word and `:`, or by a key. */
export function opensSlot(text: string, start = 0): boolean {
  const opening = OPENING.exec(text.slice(skipSpaces(text, start)));
  return opening !== null && (opening[2] === ":" || isKey(opening[1]!));
}

/**
 * Reads zero to two slots from `text`, starting at `start` (spaces first are skipped). Stops at the first thing that
 * opens no slot; that is where the text goes on.
 */
export function readSlots(text: string, start = 0): ReadSlots {
  const found: { categories: ReadName[] | null; entities: ReadName[] | null } = { categories: null, entities: null };
  const problems: SlotProblem[] = [];
  let at = start;
  let end = start;
  while (true) {
    const open = skipSpaces(text, at);
    const opening = OPENING.exec(text.slice(open));
    if (!opening || (opening[2] !== ":" && !isKey(opening[1]!))) break;
    const close = text.indexOf("}", open);
    if (close === -1) {
      problems.push({ offset: open, message: `The slot has no closing \`}\`: write ${SLOT_FORM}.` });
      end = text.length;
      break;
    }
    const word = opening[1]!;
    const inner = text.slice(open + 1, close);
    at = close + 1;
    end = skipSpaces(text, at);
    if (!isKey(word)) {
      const hint = word === "category" ? " Write `{categories: …}`." : word === "entity" ? " Write `{entities: …}`." : "";
      problems.push({ offset: open, message: `\`{${word}: …}\` is no slot: the keys are \`categories\` and \`entities\`.${hint}` });
      continue;
    }
    if (opening[2] !== ":") {
      problems.push({ offset: open, message: `\`${word}\` is not followed by \`:\`: write \`{${word}: a, b}\`.` });
      continue;
    }
    if (found[word] !== null) {
      problems.push({ offset: open, message: `\`{${word}: …}\` is written twice: write each slot once.` });
      continue;
    }
    const names: ReadName[] = [];
    const list = inner.slice(inner.indexOf(":") + 1);
    let offset = open + 1 + inner.indexOf(":") + 1;
    if (list.trim() === "") problems.push({ offset: open, message: `\`{${word}:}\` names no ${word === "categories" ? "category" : "entity"}: write at least one name.` });
    else {
      for (const part of list.split(",")) {
        const name = part.trim();
        const nameAt = offset + part.length - part.trimStart().length;
        offset += part.length + 1;
        if (!validName(word, name)) {
          problems.push({ offset: nameAt, message: name === ""
            ? `\`{${word}: …}\` has an empty name: separate names with one \`,\`.`
            : `\`${name}\` is not a valid ${word === "categories" ? "category: lower snake_case, starting with a letter" : "entity: a letter, then letters, digits or `_`"}.` });
          continue;
        }
        const same = (other: ReadName) => (word === "entities" ? other.name.toLowerCase() === name.toLowerCase() : other.name === name);
        if (names.some(same)) {
          problems.push({ offset: nameAt, message: `\`${name}\` is named twice in \`{${word}: …}\`.` });
          continue;
        }
        names.push({ name, offset: nameAt });
      }
    }
    found[word] = names;
  }
  return { categories: found.categories, entities: found.entities, end, problems };
}

/** The slots in the order `fmt` and `capture` write them, `categories` first; `""` when both are empty. */
export function slotsText(categories: readonly string[], entities: readonly string[]): string {
  return [categories.length ? `{categories: ${categories.join(", ")}}` : "", entities.length ? `{entities: ${entities.join(", ")}}` : ""].filter(Boolean).join(" ");
}

/**
 * Names in the glossary's order: those it declares first, in its order, the others after them as written. Entities
 * are matched without regard to case and take the glossary's spelling.
 */
export function inGlossaryOrder(names: readonly string[], order: readonly string[] | undefined, caseless = false): string[] {
  if (!order?.length) return [...names];
  const key = (name: string) => (caseless ? name.toLowerCase() : name);
  const wanted = new Map(names.map((name) => [key(name), name]));
  const known = order.filter((name) => wanted.has(key(name)));
  const knownKeys = new Set(known.map(key));
  return [...known, ...names.filter((name) => !knownKeys.has(key(name)))];
}

/** Two written sets of one key agree: the same names, in any order (entities without regard to case). */
export function sameNames(a: readonly string[], b: readonly string[], caseless = false): boolean {
  const norm = (names: readonly string[]) => [...new Set(names.map((name) => (caseless ? name.toLowerCase() : name)))].sort().join("\n");
  return norm(a) === norm(b);
}

function isKey(word: string): word is SlotKey {
  return (SLOT_KEYS as readonly string[]).includes(word);
}

function validName(key: SlotKey, name: string): boolean {
  return key === "categories" ? SLUG.test(name) : ENTITY.test(name);
}

function skipSpaces(text: string, at: number): number {
  while (at < text.length && (text[at] === " " || text[at] === "\t")) at++;
  return at;
}
