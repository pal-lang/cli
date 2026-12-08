/**
 * Lexical rules of PAL: splitting source into physical
 * lines, indentation, comments, and the tokens of code lines. The parser owns
 * structure; this module only cuts text.
 */

export type TokenType =
  | "ident"
  | "number"
  | "string"
  | "omission"
  | "alias"
  | "dcolon"
  | "colon"
  | "arrow"
  | "pipe"
  | "amp"
  | "lparen"
  | "rparen"
  | "comma"
  | "eq"
  | "question"
  | "dot"
  /** An operator or bracket PAL forbids in expressions (`E103`). */
  | "op"
  /** An interpolated or prefixed string (`f"…"`, `` `…` ``, `"${x}"`), forbidden (`E103`). */
  | "interp"
  /** A character PAL has no use for, or an unterminated string (`E102`). */
  | "bad";

export interface Token {
  type: TokenType;
  value: string;
  line: number;
  col: number;
  /** Whether whitespace separates this token from the previous one on its line. */
  spaceBefore: boolean;
}

export interface PhysicalLine {
  /** 1-based. */
  number: number;
  /** The whole line, without its newline. */
  raw: string;
  /** Width of the leading whitespace. */
  indent: number;
  /** Whether that whitespace contains a tab. */
  tab: boolean;
  /** The line after its indentation, trailing whitespace removed. */
  content: string;
}

export const KEYWORDS = new Set(["routine", "async", "class", "data", "enum", "protocol", "return"]);
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const SLUG = /^[a-z][a-z0-9_]*$/;

/** Splits source into physical lines; line endings are normalised to LF. */
export function physicalLines(source: string): PhysicalLine[] {
  const text = source.replace(/\r\n?/g, "\n");
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  return lines.map((raw, index) => {
    const lead = /^[ \t]*/.exec(raw)?.[0] ?? "";
    return { number: index + 1, raw, indent: lead.length, tab: lead.includes("\t"), content: raw.slice(lead.length).trimEnd() };
  });
}

/**
 * Splits prose (intent and case text) from a trailing comment: `#` at the
 * start of the text or after whitespace starts a comment.
 */
export function splitTextComment(text: string): { text: string; comment: string | null } {
  const match = /(^|\s)#/.exec(text);
  if (!match) return { text: text.trim(), comment: null };
  const at = match.index + match[1]!.length;
  return { text: text.slice(0, at).trim(), comment: text.slice(at + 1).trim() };
}

const SINGLE: Record<string, TokenType> = {
  "(": "lparen",
  ")": "rparen",
  ",": "comma",
  "?": "question",
  ".": "dot",
  "|": "pipe",
  "&": "amp",
  ":": "colon",
  "=": "eq",
};

const OPERATORS = ["==", "!=", "<=", ">=", "&&", "||", "=>", "**", "//", "+", "-", "*", "/", "%", "<", ">", "!", "[", "]", "{", "}"];

/**
 * Tokens of one physical line of code, starting at column `startCol`, and the
 * trailing comment: `#` outside a string starts it.
 */
export function tokenize(text: string, line: number, startCol: number): { tokens: Token[]; comment: string | null } {
  const tokens: Token[] = [];
  let i = 0;
  let space = false;
  const push = (type: TokenType, value: string, at: number) => {
    tokens.push({ type, value, line, col: startCol + at, spaceBefore: space || (at === 0 && startCol > 1) });
    space = false;
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (ch === " " || ch === "\t") {
      space = true;
      i++;
      continue;
    }
    if (ch === "#") return { tokens, comment: text.slice(i + 1).trim() };
    const start = i;
    const rest = text.slice(i);

    if (rest.startsWith("...")) {
      push("omission", "...", start);
      i += 3;
    } else if (rest.startsWith("::")) {
      push("dcolon", "::", start);
      i += 2;
    } else if (rest.startsWith("->")) {
      push("arrow", "->", start);
      i += 2;
    } else if (ch === "@") {
      const alias = /^@[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)+/.exec(rest);
      if (alias) {
        push("alias", alias[0], start);
        i += alias[0].length;
      } else {
        push("bad", ch, start);
        i++;
      }
    } else if (/[A-Za-z_]/.test(ch)) {
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest)![0];
      const quote = rest[word.length];
      if (quote === '"' || quote === "'" || quote === "`") {
        const end = closingQuote(text, i + word.length) ?? text.length;
        push("interp", text.slice(start, end), start);
        i = end;
      } else {
        push("ident", word, start);
        i += word.length;
      }
    } else if (/[0-9]/.test(ch)) {
      const number = /^[0-9]+(\.[0-9]+)?/.exec(rest)![0];
      push("number", number, start);
      i += number.length;
    } else if (ch === '"' || ch === "'") {
      const end = closingQuote(text, i);
      if (end === undefined) {
        push("bad", text.slice(start), start);
        i = text.length;
      } else {
        const value = text.slice(start, end);
        push(value.includes("${") ? "interp" : "string", value, start);
        i = end;
      }
    } else if (ch === "`") {
      const end = closingQuote(text, i) ?? text.length;
      push("interp", text.slice(start, end), start);
      i = end;
    } else {
      const op = OPERATORS.find((candidate) => rest.startsWith(candidate) && !(candidate === "|" || candidate === "&"));
      const single = SINGLE[ch];
      if (op && (op.length > 1 || !single)) {
        push("op", op, start);
        i += op.length;
      } else if (single) {
        push(single, ch, start);
        i++;
      } else {
        push("bad", ch, start);
        i++;
      }
    }
  }
  return { tokens, comment: null };
}

/** The index just after the quote that closes the string starting at `open`; `undefined` when it is not closed. */
function closingQuote(text: string, open: number): number | undefined {
  const quote = text[open];
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) return i + 1;
  }
  return undefined;
}
