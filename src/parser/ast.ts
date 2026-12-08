/**
 * The PAL parse tree. It holds meaning only: every node has a `pos`, and two
 * parses mean the same when their trees are equal without `pos`. Layout,
 * comments and diagnostics travel beside the tree in `ParseResult`.
 */
import type { Diagnostic } from "../model/codes.js";
import type { Token } from "./lexer.js";

/** 1-based line and column. */
export interface Pos {
  line: number;
  col: number;
}

export type StageKind = "anchored" | "local" | "shared" | "scoped" | "member";

export interface Omission {
  type: "omission";
  pos: Pos;
}

export interface Literal {
  type: "literal";
  kind: "string" | "number";
  /** The literal as written, quotes included. */
  value: string;
  pos: Pos;
}

/** Prose written as an argument: `apply_discount(ten percent off)`. */
export interface Label {
  type: "label";
  /** The words, separated by single spaces. */
  text: string;
  pos: Pos;
}

/**
 * A name: `&name`, `::name`, `scope::name`, `@alias/path::name`, `value.member`,
 * optionally called with arguments.
 */
export interface Reference {
  type: "ref";
  /** The kind mark written before the name. */
  mark: "&" | "::" | null;
  /** `@alias/dir/file` before the first `::`, when written. */
  alias: string | null;
  /** Names separated by `::`. */
  scope: string[];
  /** The name after the last `::`. */
  name: string;
  /** Names after the first `.`. */
  members: string[];
  /** The reference as written, without arguments: `&create_user`, `session::create`. */
  text: string;
  /** The stage kind its spelling gives. */
  kind: StageKind;
  /** `null` when written without parentheses. */
  args: Argument[] | null;
  pos: Pos;
}

export type Argument = Reference | Literal | Label | Omission;
export type Expression = Flow | Reference | Literal | Omission;

/** One stage of a flow: a reference or an open stage. */
export type Stage = Reference | Omission;

export interface Flow {
  type: "flow";
  input: Reference | Literal | Omission;
  stages: Stage[];
  /** Intents standing between stage lines; each governs the stages of the next stage line. */
  intents: Intent[];
  pos: Pos;
}

export interface Type {
  type: "type";
  /** One path, or alternatives joined by `or`. */
  alternatives: Reference[];
  pos: Pos;
}

/** The runtime type `?`, allowed only on a parameter. */
export interface RuntimeType {
  type: "runtime";
  pos: Pos;
}

export interface Param {
  type: "param";
  name: string;
  valueType: Type | RuntimeType | Omission | null;
  default: Reference | Literal | Omission | null;
  pos: Pos;
}

export interface Field {
  type: "field";
  name: string;
  valueType: Type | Omission;
  default: Reference | Literal | Omission | null;
  pos: Pos;
}

export interface Constant {
  type: "constant";
  name: string;
  value: Reference | Literal | Omission;
  pos: Pos;
}

export interface Statement {
  type: "statement";
  form: "flow" | "assign" | "return";
  /** The assigned name, for `assign`. */
  name: string | null;
  /** `null` only for a bare `return`. */
  expression: Expression | null;
  pos: Pos;
}

/** What an intent governs, as its position or target says. */
export type Attachment =
  | { kind: "owner" }
  /** The next item of the block; `index` is its position in the block's items. */
  | { kind: "item"; index: number }
  /** Stages `first` to `last` of the flow whose stage lines it stands between. */
  | { kind: "stage_line"; first: number; last: number }
  | { kind: "target"; target: string };

export interface ProofCase {
  type: "case";
  name: string;
  /** The text, its lines joined by single spaces: wrapping is layout, not meaning. */
  text: string;
  pos: Pos;
}

/** A name in an intent's `{categories: …}` or `{entities: …}` slot, as written. */
export interface SlotName {
  name: string;
  pos: Pos;
}

/** A decision a rule exists because of, named on its `^^` line. */
export interface Reason {
  type: "reason";
  slug: string;
  pos: Pos;
}

export interface Intent {
  type: "intent";
  slug: string;
  prove: boolean;
  /** Inclusive bounds of `{m,n}`; `max` is `null` when open. */
  count: { min: number; max: number | null } | null;
  /** The directed intent's target as written, without arguments. */
  target: Reference | null;
  /** The text from the head line and the block, its lines joined by single spaces. */
  text: string;
  cases: ProofCase[];
  /** The decisions it exists because of, from its `^^` lines in order; absent when it names none. */
  reasons?: Reason[];
  /** Its `{categories: …}` slot's names in written order; empty when it writes none. Not part of its agreed wording. */
  categories: SlotName[];
  /** Its `{entities: …}` slot's names as written, in written order; empty when it writes none. Not part of its agreed wording. */
  entities: SlotName[];
  attachment: Attachment;
  pos: Pos;
}

export type Rung = "rung-1" | "rung-2" | "rung-3" | "rung-4" | "rung-5" | "rung-6";

interface DeclarationBase {
  name: string;
  /** Names of enclosing declarations and this one, joined by `.`: `CheckoutService.submit_order`. */
  qualifiedName: string;
  /** `null` when the declaration has no block (an implicit `...` body). */
  body: Item[] | null;
  rung: Rung;
  pos: Pos;
}

export interface Routine extends DeclarationBase {
  type: "routine";
  async: boolean;
  params: (Param | Omission)[];
  returns: Type | Omission | null;
}

export interface Class extends DeclarationBase {
  type: "class";
  bases: Reference[];
}

export interface Data extends DeclarationBase {
  type: "data";
}

export interface Protocol extends DeclarationBase {
  type: "protocol";
}

export interface EnumMember {
  type: "member";
  name: string;
  pos: Pos;
}

export interface Enum extends DeclarationBase {
  type: "enum";
}

export type Declaration = Routine | Class | Data | Protocol | Enum;
export type Item = Intent | Declaration | Constant | Statement | Field | EnumMember | Omission;

export interface PalFile {
  type: "file";
  items: Item[];
  /** The rung of the file's top-level statements; `null` when it has none. */
  rung: Rung | null;
}

export interface Comment {
  text: string;
  pos: Pos;
  /**
   * A whole-line comment inside an intent's block (after its `!!` line and indented deeper, before the block ends):
   * that intent's slug. Absent for a trailing comment and for one outside every intent's block. What the engine pins a
   * note written in a PAL file to (`engine/pal-notes.ts`): the parser says where a comment lies, never what it says.
   */
  intent?: string;
}

/**
 * How the formatter writes one physical line. `indent` is the normalised
 * indentation in spaces; the parser knows it because it knows each line's
 * place in the structure.
 */
export type LineLayout =
  | { role: "blank" }
  /**
   * A whole-line comment. `continues`: it goes on the `pal-note:` comment above it (the next line at the same indent,
   * its text two or more spaces after `#`, as a note in code goes on), so `fmt` writes it as `#` and three spaces;
   * absent otherwise.
   */
  | { role: "comment"; indent: number; text: string; continues?: true }
  /** A line of a declaration, statement, field or constant; `stageLine` when it starts with `|`. */
  | { role: "code"; indent: number; tokens: Token[]; stageLine: boolean; comment: string | null }
  /**
   * An `!!` or `??` head line. `slots`: an `!!` line's `{categories: …}` and `{entities: …}` names as written, `null`
   * when it writes neither.
   */
  | { role: "head"; indent: number; symbol: "!!" | "??"; target: string | null; bracket: string; slots: HeadSlots | null; text: string; comment: string | null }
  /** A `^^` line: the reasons of the intent above, as written. */
  | { role: "reasons"; indent: number; slugs: string[]; comment: string | null }
  /** A continuation line of intent or case text. */
  | { role: "text"; indent: number; text: string; comment: string | null };

/** The slots of an `!!` line as `fmt` writes them again: each key's names, empty when the key is not written. */
export interface HeadSlots {
  categories: string[];
  entities: string[];
}

export interface ParseResult {
  file: PalFile;
  comments: Comment[];
  /** One entry per physical line. */
  layout: LineLayout[];
  diagnostics: Diagnostic[];
}
