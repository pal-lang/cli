/**
 * `pal-cli fmt`: rewrites each physical line in the standard layout,
 * keeping the writer's line breaks. A flow line wider than `WIDTH` is split
 * over stage lines, unless an intent governs it. Intent or case text that
 * runs on from its slug's line, or is wider than `WIDTH`, is joined onto that
 * line or refilled below it. It refuses when the file has
 * diagnostics, or when the formatted file would not parse to the same tree and
 * comments.
 */
import type { Diagnostic } from "../model/codes.js";
import type { HeadSlots, LineLayout, ParseResult } from "./ast.js";
import type { Token } from "./lexer.js";
import { parse } from "./parser.js";
import { inGlossaryOrder, slotsText } from "./slots.js";

export type FormatResult =
  | { ok: true; text: string; changed: boolean }
  | { ok: false; reason: "diagnostics"; diagnostics: Diagnostic[] }
  | { ok: false; reason: "meaning"; message: string };

/**
 * The project's glossary, as `fmt` lays out slots by it: the categories of `pal/_categories.pal` and the entities of
 * `pal/_entities.pal`, each in file order. Without it, slots keep their written order.
 */
export interface SlotOrder {
  categories?: readonly string[];
  entities?: readonly string[];
}

export function format(source: string, order: SlotOrder = {}): FormatResult {
  const before = parse(source);
  if (before.diagnostics.length) return { ok: false, reason: "diagnostics", diagnostics: before.diagnostics };

  const text = render(ordered(before, order));
  const after = parse(text);
  if (after.diagnostics.length || meaning(after) !== meaning(before)) {
    return { ok: false, reason: "meaning", message: "The formatted file would not parse to the same tree; nothing was written." };
  }
  if (render(after) !== text) {
    return { ok: false, reason: "meaning", message: "Formatting is not stable for this file; nothing was written." };
  }
  return { ok: true, text, changed: text !== source };
}

/**
 * The tree and comments without positions: what two parses must share to mean the same. A slot is a set: its names
 * in any order, an entity's in any case, so laying them out in the glossary's order and spelling keeps the meaning.
 */
export function meaning(result: ParseResult): string {
  return JSON.stringify({ file: result.file, comments: result.comments.map((comment) => comment.text) }, (key, value: unknown) =>
    key === "pos" ? undefined
      : (key === "categories" || key === "entities") && Array.isArray(value)
        ? (value as { name: string }[]).map(({ name }) => (key === "entities" ? name.toLowerCase() : name)).sort()
        : value,
  );
}

/** Each `!!` line's slots in the glossary's order, entities in its spelling. */
function ordered(result: ParseResult, order: SlotOrder): ParseResult {
  if (!order.categories?.length && !order.entities?.length) return result;
  const layout = result.layout.map((line): LineLayout => line.role === "head" && line.slots ? { ...line, slots: {
    categories: inGlossaryOrder(line.slots.categories, order.categories),
    entities: inGlossaryOrder(line.slots.entities, order.entities, true),
  } } : line);
  return { ...result, layout };
}

function render(result: ParseResult): string {
  const { layout } = result;
  const rendered: string[][] = layout.map(() => []);
  let moved: number | null = null;
  for (let index = 0; index < layout.length; ) {
    const line = layout[index]!;
    const code = logicalEnd(layout, index);
    const text = code === null ? paragraphEnd(layout, index) : null;
    if (code !== null || line.role === "head") moved = null;
    const reasons = code === null && text === null ? reasonsEnd(layout, index) : null;
    if (code !== null) rendered[index] = renderLogical(layout, index, code);
    else if (reasons !== null) rendered[index] = renderReasons(layout, index, reasons);
    else if (text !== null) {
      const paragraph = renderParagraph(layout, index, text, moved);
      rendered[index] = paragraph.lines;
      moved = paragraph.moved ?? moved;
    } else rendered[index] = [renderLine(line)];
    index = (code ?? text ?? reasons ?? index) + 1;
  }
  const separated = separatedIntents(layout, rendered);
  const lines: string[] = [];
  rendered.forEach((out, index) => {
    if (separated.has(index)) {
      while (lines.at(-1) === "") lines.pop();
      lines.push("");
    }
    lines.push(...out);
  });
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/**
 * The `!!` lines that get exactly one blank line above them: an intent that
 * follows another at its indentation, past blank lines only, when either
 * spans several lines. Blank lines are not meaning, so attachment is kept.
 */
function separatedIntents(layout: readonly LineLayout[], rendered: readonly string[][]): Set<number> {
  const blocks: { start: number; end: number; indent: number; lines: number }[] = [];
  for (let start = 0; start < layout.length; start++) {
    const head = layout[start]!;
    if (head.role !== "head" || head.symbol !== "!!") continue;
    let end = start;
    for (let index = start + 1; index < layout.length; index++) {
      const line = layout[index]!;
      if (line.role === "blank") continue;
      if (line.role === "text" || line.role === "reasons" || (line.role === "head" && line.symbol === "??") || (line.role === "comment" && line.indent > head.indent)) end = index;
      else break;
    }
    const lines = rendered.slice(start, end + 1).flat().filter((line) => line !== "").length;
    blocks.push({ start, end, indent: head.indent, lines });
  }
  const separated = new Set<number>();
  blocks.forEach((block, index) => {
    const before = blocks[index - 1];
    if (!before || before.indent !== block.indent || (before.lines < 2 && block.lines < 2)) return;
    if (layout.slice(before.end + 1, block.start).every((line) => line.role === "blank")) separated.add(block.start);
  });
  return separated;
}

/** The soft width of a line, indentation included: a wider flow is split over stage lines, and wider intent or case text is refilled. */
export const WIDTH = 100;

type CodeLine = Extract<LineLayout, { role: "code" }>;
type TextLine = Extract<LineLayout, { role: "head" | "text" }>;

/** The last line of the paragraph starting at `start`: an `!!` or `??` line, or a text line, and the text lines that follow it. `null` for any other line. */
function paragraphEnd(layout: readonly LineLayout[], start: number): number | null {
  const role = layout[start]?.role;
  if (role !== "head" && role !== "text") return null;
  let end = start;
  while (layout[end + 1]?.role === "text") end++;
  return end;
}

/**
 * Intent or case text over its lines. Text that starts on the `!!` or `??`
 * line and goes on below it is joined onto that line when it fits there and
 * does not go on again after a blank line or a comment. Otherwise, when it
 * goes on below or a line is wider than `WIDTH`, that line
 * keeps only its slug or name, and the words are refilled below it, under its
 * `[`. A quoted phrase stays on one line, and a word that would read as a new
 * `??` or `!!` line stays on the line before. Kept as written when a line
 * other than the last has a trailing comment, or the text holds a run of
 * spaces, which refilling would collapse.
 *
 * `moved` is the indent of text moved below its slug earlier in the same
 * intent or case: text that goes on after a blank line or a comment starts
 * there too. The result's `moved` is set when this paragraph moved its text.
 */
function renderParagraph(
  layout: readonly LineLayout[],
  start: number,
  end: number,
  moved: number | null,
): { lines: string[]; moved: number | null } {
  const given = layout.slice(start, end + 1) as TextLine[];
  const lines = given[0]!.role === "text" && moved !== null ? given.map((line) => ({ ...line, indent: moved })) : given;
  const plain = { lines: lines.map(renderLine), moved: null };
  const first = lines[0]!;
  const after = layout.slice(end + 1).find((line) => line.role !== "blank" && line.role !== "comment");
  const resumes = after?.role === "text";
  const runsOn = first.role === "head" && Boolean(first.text) && (lines.length > 1 || resumes);
  if (!runsOn && lines.every((line) => bare(line).length <= WIDTH)) return plain;
  if (lines.slice(0, -1).some((line) => line.comment !== null)) return plain;
  const split = lines.flatMap((line) => (line.text ? line.text.split(" ") : []));
  if (split.some((word) => word === "")) return plain;
  const joined = { ...first, text: split.join(" "), comment: lines.at(-1)!.comment };
  if (runsOn && !resumes && bare(joined).length <= WIDTH) return { lines: [renderLine(joined)], moved: null };

  const out = first.role === "head" ? [bare({ ...first, text: "" })] : [];
  const indent = first.role === "head" ? textIndent({ ...first, text: "" }) : first.indent;
  const pad = " ".repeat(indent);
  let current: string | null = null;
  for (const word of phrases(split)) {
    if (current === null) current = `${pad}${word}`;
    else if (`${current} ${word}`.length <= WIDTH || word.startsWith("??") || word.startsWith("!!") || word.startsWith("^^")) current = `${current} ${word}`;
    else {
      out.push(current);
      current = `${pad}${word}`;
    }
  }
  if (current !== null) out.push(current);
  out[out.length - 1] = `${out.at(-1)}${trailing(lines.at(-1)!.comment)}`;
  return { lines: out, moved: first.role === "head" ? indent : null };
}

/** The words to fill with, a phrase in `"…"` or backticks kept as one. With a quote left open, the words stay single. */
function phrases(words: readonly string[]): string[] {
  const out: string[] = [];
  let open: string | null = null;
  for (const word of words) {
    if (open !== null) out[out.length - 1] += ` ${word}`;
    else out.push(word);
    for (const char of word) if (char === '"' || char === "`") open = open === null ? char : open === char ? null : open;
  }
  return open === null ? out : [...words];
}

/** Where a paragraph's further lines start: under the slug's `[` for an intent; for a case, under its text, or under its `[` when it has none on its line. */
function textIndent(line: TextLine): number {
  if (line.role === "text") return line.indent;
  if (line.symbol === "!!") return line.indent + 3 + (line.target ? line.target.length + 1 : 0);
  return line.text ? line.indent + line.bracket.length + 6 : line.indent + 3;
}

/** A text line without its trailing comment. */
function bare(line: TextLine): string {
  return renderLine({ ...line, comment: null });
}

type ReasonsLine = Extract<LineLayout, { role: "reasons" }>;

/** The last of the consecutive `^^` lines starting at `start`; `null` for any other line. */
function reasonsEnd(layout: readonly LineLayout[], start: number): number | null {
  if (layout[start]?.role !== "reasons") return null;
  let end = start;
  while (layout[end + 1]?.role === "reasons") end++;
  return end;
}

/**
 * An intent's `^^` lines: one line `^^ [a, b, c]` while it fits in `WIDTH`, otherwise one `^^ [slug]` line per
 * reason, the way a short and a long rule text are written. Kept as written when a line other than the last has a
 * trailing comment.
 */
function renderReasons(layout: readonly LineLayout[], start: number, end: number): string[] {
  const lines = layout.slice(start, end + 1) as ReasonsLine[];
  if (lines.slice(0, -1).some((line) => line.comment !== null)) return lines.map(renderLine);
  const first = lines[0]!;
  const slugs = lines.flatMap((line) => line.slugs);
  const comment = lines.at(-1)!.comment;
  const one = renderLine({ ...first, slugs, comment: null });
  if (one.length <= WIDTH) return [`${one}${trailing(comment)}`];
  const out = slugs.map((slug) => renderLine({ ...first, slugs: [slug], comment: null }));
  out[out.length - 1] = `${out.at(-1)}${trailing(comment)}`;
  return out;
}

/** The last physical line of the logical code line starting at `start`: lines join while a `(` is open. `null` for a line that is not code. */
function logicalEnd(layout: readonly LineLayout[], start: number): number | null {
  if (layout[start]?.role !== "code") return null;
  let depth = 0;
  for (let index = start; index < layout.length; index++) {
    const line = layout[index]!;
    if (line.role !== "code") return null;
    for (const token of line.tokens) depth += token.type === "lparen" ? 1 : token.type === "rparen" ? -1 : 0;
    if (depth <= 0) return index;
  }
  return null;
}

/**
 * A logical code line. When it holds a flow and one of its physical lines is
 * wider than `WIDTH`, it is laid out again: the first line keeps the
 * input, the stages fill stage lines up to the width, and a stage wider than
 * a line wraps its arguments. A stage line an intent governs keeps its lines,
 * since splitting it would leave the intent governing part of it.
 */
function renderLogical(layout: readonly LineLayout[], start: number, end: number): string[] {
  const lines = layout.slice(start, end + 1) as CodeLine[];
  const plain = lines.map(renderLine);
  const first = lines[0]!;
  if (lines.every((line) => line.indent + renderTokens(line.tokens, line.stageLine).length <= WIDTH)) return plain;
  if (lines.slice(0, -1).some((line) => line.comment !== null)) return plain;
  const pieces = topLevel(lines.flatMap((line) => line.tokens), "pipe");
  if (first.stageLine ? governed(layout, start) : pieces.length < 2) return plain;

  const out: string[] = [];
  const stagePad = first.stageLine ? first.indent : first.indent + 2;
  if (!first.stageLine) out.push(...wrapped(first.indent, "", pieces[0]!));
  let current: string | null = null;
  for (const stage of pieces.slice(1)) {
    const text = renderTokens(stage, false);
    const alone = `${" ".repeat(stagePad)}| ${text}`;
    if (alone.length > WIDTH) {
      if (current !== null) out.push(current);
      current = null;
      out.push(...wrapped(stagePad, "| ", stage));
    } else if (current !== null && `${current} | ${text}`.length <= WIDTH) {
      current = `${current} | ${text}`;
    } else {
      if (current !== null) out.push(current);
      current = alone;
    }
  }
  if (current !== null) out.push(current);
  out[0] = `${out[0]}${trailing(lines.at(-1)!.comment)}`;
  return out;
}

/** Whether an intent governs the stage line at `index`: the nearest line above it, past comments and blank lines, belongs to an intent. */
function governed(layout: readonly LineLayout[], index: number): boolean {
  for (let above = index - 1; above >= 0; above--) {
    const line = layout[above]!;
    if (line.role === "blank" || line.role === "comment") continue;
    return line.role === "head" || line.role === "text" || line.role === "reasons";
  }
  return false;
}

/** Tokens split at each `type` token outside parentheses; the separators are dropped. */
function topLevel(tokens: readonly Token[], type: Token["type"]): Token[][] {
  const pieces: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.type === "lparen") depth++;
    if (token.type === "rparen") depth--;
    if (depth === 0 && token.type === type) pieces.push([]);
    else pieces.at(-1)!.push(token);
  }
  return pieces;
}

/** A piece on one line when it fits; otherwise its call's arguments wrapped inside the parentheses, four spaces deeper. */
function wrapped(indent: number, lead: string, tokens: readonly Token[]): string[] {
  const pad = " ".repeat(indent);
  const line = `${pad}${lead}${renderTokens([...tokens], false)}`;
  const open = tokens.findIndex((token) => token.type === "lparen");
  if (line.length <= WIDTH || open < 0 || tokens.at(-1)?.type !== "rparen" || closing(tokens, open) !== tokens.length - 1) return [line];
  const args = topLevel(tokens.slice(open + 1, -1), "comma").map((arg) => renderTokens(arg, false));
  const out: string[] = [];
  let current = `${pad}${lead}${renderTokens(tokens.slice(0, open + 1), false)}`;
  let fresh = true;
  args.forEach((arg, index) => {
    const text = `${arg}${index === args.length - 1 ? ")" : ","}`;
    if (fresh) current += text;
    else if (`${current} ${text}`.length <= WIDTH) current += ` ${text}`;
    else {
      out.push(current);
      current = `${" ".repeat(indent + 4)}${text}`;
    }
    fresh = false;
  });
  out.push(current);
  return out;
}

/** The index of the `)` that closes the `(` at `open`. */
function closing(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    if (tokens[index]!.type === "lparen") depth++;
    if (tokens[index]!.type === "rparen" && --depth === 0) return index;
  }
  return -1;
}

/** One physical line in the standard layout. */
export function renderLine(layout: LineLayout): string {
  switch (layout.role) {
    case "blank":
      return "";
    case "comment":
      // A note's continuation keeps the spaces that make it one (`#` and three), as a note in code is written.
      return `${" ".repeat(layout.indent)}#${layout.text ? `${layout.continues ? "   " : " "}${layout.text}` : ""}`;
    case "code":
      return `${" ".repeat(layout.indent)}${renderTokens(layout.tokens, layout.stageLine)}${trailing(layout.comment)}`;
    case "head": {
      const target = layout.target ? `${layout.target} ` : "";
      const text = layout.text ? ` ${layout.text}` : "";
      return `${" ".repeat(layout.indent)}${layout.symbol} ${target}[${layout.bracket}]${renderSlots(layout.slots)}${text}${trailing(layout.comment)}`;
    }
    case "text":
      return `${" ".repeat(layout.indent)}${layout.text}${trailing(layout.comment)}`;
    case "reasons":
      return `${" ".repeat(layout.indent)}^^ [${layout.slugs.join(", ")}]${trailing(layout.comment)}`;
  }
}

/** An `!!` line's slots, `categories` first, each on the line after the `]`: never refilled into the text. */
function renderSlots(slots: HeadSlots | null): string {
  return slots ? ` ${slotsText(slots.categories, slots.entities)}` : "";
}

function trailing(comment: string | null): string {
  if (comment === null) return "";
  return `  #${comment ? ` ${comment}` : ""}`;
}

const TIGHT_AFTER = new Set<Token["type"]>(["lparen", "dot", "dcolon", "amp", "alias"]);
const TIGHT_BEFORE = new Set<Token["type"]>(["rparen", "comma", "dot", "colon"]);

/** One line's tokens with standard spacing; pipes are spaced only on a stage line. */
function renderTokens(tokens: Token[], stageLine: boolean): string {
  let out = "";
  tokens.forEach((token, index) => {
    const previous = tokens[index - 1];
    if (previous && spaced(previous, token, stageLine)) out += " ";
    out += token.value;
  });
  return out;
}

function spaced(previous: Token, token: Token, stageLine: boolean): boolean {
  if (token.type === "pipe" || previous.type === "pipe") return stageLine;
  if (TIGHT_AFTER.has(previous.type)) return false;
  if (TIGHT_BEFORE.has(token.type)) return false;
  if (token.type === "lparen") return previous.type !== "ident";
  if (token.type === "dcolon") return token.spaceBefore || !(previous.type === "ident" || previous.type === "alias");
  return true;
}
