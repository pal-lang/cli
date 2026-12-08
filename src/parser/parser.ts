/**
 * The PAL parser. Line-oriented recursive descent: indentation
 * makes blocks, each logical line is one item, and the lines deeper than a
 * statement or an intent belong to it. Parsing a logical line stops at its
 * first error, so every line reports at most one code.
 */
import { diagnostic, type Code, type Diagnostic } from "../model/codes.js";
import type {
  Argument,
  Attachment,
  Comment,
  Constant,
  Declaration,
  EnumMember,
  Expression,
  Field,
  Flow,
  Intent,
  Item,
  Label,
  LineLayout,
  Literal,
  Omission,
  Param,
  ParseResult,
  Pos,
  ProofCase,
  Reason,
  Reference,
  SlotName,
  RuntimeType,
  Stage,
  StageKind,
  Statement,
  Type,
} from "./ast.js";
import { KEYWORDS, NAME, SLUG, physicalLines, splitTextComment, tokenize, type PhysicalLine, type Token } from "./lexer.js";
import { fileRung, rungOf } from "./rungs.js";
import { opensSlot, readSlots, SLOT_FORM } from "./slots.js";
import { readNote, startsNote } from "../language/notes.js";

type Owner = "file" | "routine" | "class" | "data" | "protocol" | "enum";

interface Context {
  owner: Owner;
  /** Parameter names of the owning routine, for directed intents. */
  params: string[];
  /** Enclosing declaration names. */
  path: string[];
  /** Normalised indentation of this block's items, in spaces. */
  indent: number;
}

const STATE_IT = "If an intent depends on it, state it in an intent or a label.";
const RUNTIME_TYPE = "`?` is written only as a parameter's type: `name: ?`.";
const RECEIVERS = new Set(["self", "this", "cls"]);
export const FORBIDDEN_WORDS = new Set(["and", "or", "not", "lambda"]);
const DECLARATION_KEYWORDS = new Set(["routine", "class", "data", "enum", "protocol"]);

/** Aborts the current logical line with its one diagnostic. */
class LineError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(diagnostic.message);
  }
}

const fail = (code: Code, at: { line: number; col: number }, detail?: string): never => {
  throw new LineError(diagnostic(code, at.line, at.col, detail));
};

const posOf = (token: Token): Pos => ({ line: token.line, col: token.col });

/** A cursor over the tokens of one logical line. */
class Tokens {
  private index = 0;
  constructor(
    readonly list: Token[],
    private readonly end: Pos,
  ) {}

  peek(offset = 0): Token | undefined {
    return this.list[this.index + offset];
  }

  next(): Token {
    const token = this.list[this.index];
    if (!token) fail("E102", this.end, "The line ends too early.");
    this.index++;
    return token!;
  }

  atEnd(): boolean {
    return this.index >= this.list.length;
  }

  /** Where the next token is, or the end of the line. */
  here(): Pos {
    const token = this.peek();
    return token ? posOf(token) : this.end;
  }

  is(type: Token["type"], value?: string): boolean {
    const token = this.peek();
    return token !== undefined && token.type === type && (value === undefined || token.value === value);
  }

  expect(type: Token["type"], what: string): Token {
    const token = this.peek();
    if (!token || token.type !== type) unexpected(token, this.end, what);
    return this.next();
  }
}

/** Fails on a token the grammar does not allow here, with the code its kind calls for. */
function unexpected(token: Token | undefined, end: Pos, expected: string): never {
  if (!token) return fail("E102", end, `Expected ${expected}; the line ends.`);
  if (token.type === "op") {
    const bracketed = token.value === "[" || token.value === "]";
    const what = bracketed ? "Subscripts and comprehensions (`[`) are" : `\`${token.value}\` is`;
    const hint = bracketed ? " Leave the type out: types are not intents." : "";
    return fail("E103", posOf(token), `${what} not allowed in PAL.${hint} ${STATE_IT}`);
  }
  if (token.type === "interp") return fail("E103", posOf(token), `String interpolation is not allowed in PAL. ${STATE_IT}`);
  if (token.type === "ident" && token.value === "or") return fail("E103", posOf(token), "`or` joins alternatives only in a parameter's or return type.");
  if (token.type === "pipe" && expected === "the end of the line") return fail("E103", posOf(token), "`|` is not a type union in PAL: write alternatives with `or`, e.g. `-> A or B`.");
  if (token.type === "ident" && FORBIDDEN_WORDS.has(token.value)) {
    return fail("E103", posOf(token), `\`${token.value}\` is not allowed in PAL. ${STATE_IT}`);
  }
  if (token.type === "question") return fail("E115", posOf(token), RUNTIME_TYPE);
  return fail("E102", posOf(token), `Expected ${expected}, found \`${token.value}\`.`);
}

export function parse(source: string): ParseResult {
  return new Parser(source).run();
}

class Parser {
  private readonly lines: PhysicalLine[];
  private i = 0;
  private readonly diagnostics: Diagnostic[] = [];
  private readonly comments: Comment[] = [];
  private readonly layout: LineLayout[];
  private readonly reported = new Set<number>();
  /** The last line of the `pal-note:` comment read last (its first line or a continuation), and its indent. */
  private note: { line: number; indent: number } | null = null;

  constructor(source: string) {
    this.lines = physicalLines(source);
    this.layout = this.lines.map(() => ({ role: "blank" }));
  }

  run(): ParseResult {
    const items = this.block(-1, { owner: "file", params: [], path: [], indent: 0 }) ?? [];
    this.commentsAndBlanks(0, 0);
    return {
      file: { type: "file", items, rung: fileRung(items) },
      comments: this.comments.toSorted((a, b) => a.pos.line - b.pos.line || a.pos.col - b.pos.col),
      layout: this.layout,
      diagnostics: this.diagnostics.toSorted((a, b) => a.line - b.line || a.col - b.col),
    };
  }

  // ---------------------------------------------------------------- reporting and line helpers

  /** Records a diagnostic, at most one per line. */
  private report(item: Diagnostic): void {
    if (this.reported.has(item.line)) return;
    this.reported.add(item.line);
    this.diagnostics.push(item);
  }

  private line(index = this.i): PhysicalLine | undefined {
    return this.lines[index];
  }

  private isBlank(line: PhysicalLine): boolean {
    return line.content === "";
  }

  private isComment(line: PhysicalLine): boolean {
    return line.content.startsWith("#");
  }

  /** Whether the lines indented below `line` hold a stage line (after any intents and comments). */
  private stageLinesFollow(line: PhysicalLine): boolean {
    for (let index = this.nextCode(); index !== undefined; index = this.nextCode(index + 1)) {
      const next = this.lines[index]!;
      if (next.indent <= line.indent) return false;
      if (next.content.startsWith("|")) return true;
      if (!next.content.startsWith("!!") && !next.content.startsWith("??") && !next.content.startsWith("^^") && next.indent <= line.indent + 2) return false;
    }
    return false;
  }

  /** Index of the next line that is neither blank nor a comment, from `from`. */
  private nextCode(from = this.i): number | undefined {
    for (let index = from; index < this.lines.length; index++) {
      const line = this.lines[index]!;
      if (!this.isBlank(line) && !this.isComment(line)) return index;
    }
    return undefined;
  }

  /** A whole-line comment; `intent`: the slug of the intent whose block holds it. */
  private comment(line: PhysicalLine, indent: number, intent?: string): void {
    const text = line.content.slice(1).trim();
    this.comments.push({ text, pos: { line: line.number, col: line.indent + 1 }, ...(intent !== undefined ? { intent } : {}) });
    // A note's continuation: the next line at the note's indent, its text two or more spaces after `#` (language/spans.ts).
    const note = this.note;
    const continues = note !== null && note.line === line.number - 1 && note.indent === line.indent && /^ {2,}\S/.test(line.content.slice(1)) && !startsNote(line.content, "#");
    this.note = continues || readNote(line.content, "#") !== null ? { line: line.number, indent: line.indent } : null;
    this.layout[line.number - 1] = { role: "comment", indent, text, ...(continues ? { continues: true as const } : {}) };
  }

  /** Records the comment that ends a line of PAL syntax, if there is one. */
  private trailingComment(line: PhysicalLine, comment: string | null): string | null {
    if (comment !== null) {
      const at = line.content.lastIndexOf("#", line.content.length - comment.length - 1);
      this.comments.push({ text: comment, pos: { line: line.number, col: line.indent + 1 + at } });
    }
    return comment;
  }

  /** Consumes the lines deeper than `indent` that follow, after an error made them meaningless. */
  private skipDeeper(indent: number): void {
    while (this.i < this.lines.length) {
      const line = this.lines[this.i]!;
      if (!this.isBlank(line) && line.indent <= indent) break;
      this.i++;
    }
  }

  // ---------------------------------------------------------------- blocks

  /**
   * Parses the block that follows a header indented at `parentIndent`.
   * Returns `null` when no line is indented deeper: the header has no block.
   */
  private block(parentIndent: number, context: Context): Item[] | null {
    const first = this.nextCode();
    if (first === undefined || this.lines[first]!.indent <= parentIndent) return null;
    const blockIndent = this.lines[first]!.indent;
    const items: Item[] = [];

    for (;;) {
      this.commentsAndBlanks(blockIndent, context.indent);
      const line = this.line();
      if (!line || line.indent <= parentIndent) break;
      if (line.indent !== blockIndent) {
        const where = line.indent > blockIndent ? "deeper than" : "less deep than";
        this.report(diagnostic("E101", line.number, line.indent + 1, `This line is indented ${where} the other items of its block.`));
        this.i++;
        this.skipDeeper(line.indent);
        continue;
      }
      const item = this.item(line, context);
      if (item) items.push(item);
    }

    this.attach(items, context);
    return items;
  }

  /** Consumes blank lines, and comments that belong to the block at `blockIndent`. */
  private commentsAndBlanks(blockIndent: number, indent: number): void {
    while (this.i < this.lines.length) {
      const line = this.lines[this.i]!;
      if (this.isBlank(line)) {
        this.i++;
        continue;
      }
      if (!this.isComment(line)) return;
      const next = this.nextCode(this.i);
      const belongs = line.indent >= blockIndent || (next !== undefined && this.lines[next]!.indent >= blockIndent);
      if (!belongs) return;
      this.comment(line, indent);
      this.i++;
    }
  }

  /** Sets each intent's attachment and checks directed targets. */
  private attach(items: Item[], context: Context): void {
    const targets = new Set<string>(context.params);
    for (const item of items) {
      if (item.type === "statement" && item.expression?.type === "flow") {
        const flow = item.expression;
        if (flow.input.type === "ref") targets.add(flow.input.text);
        for (const stage of flow.stages) if (stage.type === "ref") targets.add(stage.text);
      }
    }

    let leading = true;
    let pending: Intent[] = [];
    items.forEach((item, index) => {
      if (item.type !== "intent") {
        leading = false;
        for (const intent of pending) intent.attachment = { kind: "item", index };
        pending = [];
        return;
      }
      if (item.target) {
        item.attachment = { kind: "target", target: item.target.text };
        if (!targets.has(item.target.text)) {
          this.report(
            diagnostic("E116", item.pos.line, item.pos.col, `\`${item.target.text}\` is not a flow input, stage or parameter of this block.`),
          );
        }
      } else if (leading) {
        item.attachment = { kind: "owner" };
      } else {
        pending.push(item);
      }
    });
    for (const intent of pending) {
      this.report(diagnostic("E102", intent.pos.line, intent.pos.col, "An intent stands above what it governs, and nothing follows this one in its block."));
    }
  }

  // ---------------------------------------------------------------- items

  private item(line: PhysicalLine, context: Context): Item | null {
    if (line.tab) {
      this.report(diagnostic("E101", line.number, 1, "Indent with spaces, not tabs."));
      this.i++;
      this.skipDeeper(line.indent);
      return null;
    }
    const content = line.content;
    if (content.startsWith("!!")) return this.intent(context.indent);
    if (content.startsWith("??") || content.startsWith("^^")) {
      this.report(diagnostic("E106", line.number, line.indent + 1));
      this.i++;
      this.skipDeeper(line.indent);
      return null;
    }
    if (content.startsWith("|")) {
      this.report(diagnostic("E114", line.number, line.indent + 1));
      this.i++;
      this.skipDeeper(line.indent);
      return null;
    }

    const tokens = this.logical(context.indent, false);
    if (!tokens) return null;
    try {
      return this.code(tokens, line, context);
    } catch (error) {
      if (!(error instanceof LineError)) throw error;
      this.report(error.diagnostic);
      this.skipDeeper(line.indent);
      return null;
    }
  }

  /**
   * Reads the logical line starting at the current line: further physical
   * lines join it while a `(` is open. Sets their layout. Returns `null` after
   * reporting `E109`.
   */
  private logical(indent: number, stageLine: boolean): Tokens | null {
    const first = this.line()!;
    const all: Token[] = [];
    let depth = 0;
    let open: Token | undefined;
    let last = first;
    for (let index = this.i; ; index++) {
      const line = this.lines[index];
      if (!line) {
        this.i = index;
        this.report(diagnostic("E109", open!.line, open!.col));
        return null;
      }
      const { tokens, comment } = tokenize(line.content, line.number, line.indent + 1);
      this.layout[line.number - 1] = {
        role: "code",
        indent: index === this.i ? indent : indent + 4,
        tokens,
        stageLine: stageLine && index === this.i,
        comment: this.trailingComment(line, comment),
      };
      for (const token of tokens) {
        if (token.type === "lparen") {
          if (depth === 0) open = token;
          depth++;
        } else if (token.type === "rparen") depth--;
      }
      all.push(...tokens);
      last = line;
      if (depth <= 0) {
        this.i = index + 1;
        break;
      }
    }
    return new Tokens(all, { line: last.number, col: last.indent + last.content.length + 1 });
  }

  /** Dispatches a logical code line on its first tokens. */
  private code(tokens: Tokens, line: PhysicalLine, context: Context): Item {
    const first = tokens.peek();
    const second = tokens.peek(1);
    if (!first) return fail("E102", { line: line.number, col: line.indent + 1 });
    if (context.owner === "enum") return this.enumItem(tokens, first);

    if (first.type === "ident" && first.value === "async") {
      if (second?.type === "ident" && second.value === "routine") return this.declaration(tokens, line, context);
      return fail("E102", posOf(first), "`async` is written only before `routine`.");
    }
    if (first.type === "ident" && DECLARATION_KEYWORDS.has(first.value) && second?.type === "ident") {
      return this.declaration(tokens, line, context);
    }
    if (first.type === "ident" && first.value === "return") {
      if (context.owner === "file") return fail("E113", posOf(first));
      tokens.next();
      const expression = tokens.atEnd() ? null : this.expression(tokens);
      return this.statement("return", null, expression, posOf(first), line, tokens);
    }
    // A lone `...` is an omission, unless stage lines follow it: then it is the open input of a flow written over
    // several lines (`...` / `!! [rule]` / `| check | save`).
    if (first.type === "omission" && tokens.list.length === 1 && !this.stageLinesFollow(line)) {
      tokens.next();
      return { type: "omission", pos: posOf(first) };
    }
    if (first.type === "ident" && second?.type === "eq") return this.assignment(tokens, line, context);
    if (first.type === "ident" && second?.type === "colon") {
      if (context.owner === "file") return fail("E102", posOf(first), "Fields are written inside a class or data block.");
      return this.field(tokens);
    }
    if (first.type === "ident" && second?.type === "ident") {
      return fail("E102", posOf(first), `Unknown keyword \`${first.value}\`.`);
    }
    const expression = this.expression(tokens);
    return this.statement("flow", null, expression, posOf(first), line, tokens);
  }

  private enumItem(tokens: Tokens, first: Token): Item {
    if (first.type === "omission" && tokens.list.length === 1) return { type: "omission", pos: posOf(tokens.next()) };
    if (first.type === "ident" && tokens.list.length === 1 && NAME.test(first.value)) {
      const member: EnumMember = { type: "member", name: tokens.next().value, pos: posOf(first) };
      return member;
    }
    return fail("E102", posOf(first), "An enum block holds one member name per line.");
  }

  // ---------------------------------------------------------------- declarations

  private declaration(tokens: Tokens, line: PhysicalLine, context: Context): Declaration {
    const start = posOf(tokens.peek()!);
    const last = tokens.list[tokens.list.length - 1]!;
    if (last.type === "colon") {
      this.report(diagnostic("E117", last.line, last.col));
      tokens.list.pop();
    }

    let isAsync = false;
    if (tokens.is("ident", "async")) {
      tokens.next();
      isAsync = true;
    }
    const keyword = tokens.next().value as "routine" | "class" | "data" | "enum" | "protocol";
    const nameToken = tokens.expect("ident", "a name");
    const name = nameToken.value;
    const path = [...context.path, name];
    const qualifiedName = path.join(".");

    if (keyword === "routine") {
      const params = this.params(tokens, context.owner === "class" || context.owner === "protocol");
      let returns: Type | Omission | null = null;
      if (tokens.is("arrow")) {
        tokens.next();
        // A return type may have alternatives too: `-> dict or None`.
        returns = this.type(tokens, "a return type", true);
      }
      this.endOfLine(tokens);
      const body = this.block(line.indent, {
        owner: "routine",
        params: params.flatMap((param) => (param.type === "param" ? [param.name] : [])),
        path,
        indent: context.indent + 2,
      });
      return { type: "routine", async: isAsync, name, qualifiedName, params, returns, body, rung: rungOf(body), pos: start };
    }

    if (isAsync) fail("E102", start, "`async` is written only before `routine`.");
    let bases: Reference[] = [];
    if (keyword === "class" && tokens.is("lparen")) {
      tokens.next();
      bases = [];
      if (!tokens.is("rparen")) {
        for (;;) {
          bases.push(this.reference(tokens, false, false));
          if (tokens.is("comma")) tokens.next();
          else break;
        }
      }
      tokens.expect("rparen", "`)`");
    }
    this.endOfLine(tokens);
    const body = this.block(line.indent, { owner: keyword, params: [], path, indent: context.indent + 2 });
    const rung = rungOf(body);
    if (keyword === "class") return { type: "class", name, qualifiedName, bases, body, rung, pos: start };
    if (keyword === "data") return { type: "data", name, qualifiedName, body, rung, pos: start };
    if (keyword === "enum") return { type: "enum", name, qualifiedName, body, rung, pos: start };
    return { type: "protocol", name, qualifiedName, body, rung, pos: start };
  }

  private endOfLine(tokens: Tokens): void {
    if (!tokens.atEnd()) unexpected(tokens.peek(), tokens.here(), "the end of the line");
  }

  private params(tokens: Tokens, inClass: boolean): (Param | Omission)[] {
    tokens.expect("lparen", "`(`");
    const params: (Param | Omission)[] = [];
    if (tokens.is("rparen")) {
      tokens.next();
      return params;
    }
    for (;;) {
      const token = tokens.peek();
      if (token?.type === "omission") {
        params.push({ type: "omission", pos: posOf(tokens.next()) });
      } else {
        if (token?.type === "amp" || token?.type === "dcolon") fail("E118", posOf(token), "A parameter carries no kind mark.");
        const nameToken = tokens.expect("ident", "a parameter name");
        if (inClass && RECEIVERS.has(nameToken.value)) {
          fail("E111", posOf(nameToken), `Remove \`${nameToken.value}\`: the receiver is implied by the method being inside a class.`);
        }
        let valueType: Param["valueType"] = null;
        let value: Param["default"] = null;
        if (tokens.is("colon")) {
          tokens.next();
          if (tokens.is("question")) {
            const question = tokens.next();
            valueType = { type: "runtime", pos: posOf(question) } satisfies RuntimeType;
            if (tokens.is("ident", "or")) fail("E115", posOf(question), "`?` is not an alternative; it stands alone.");
          } else {
            valueType = this.type(tokens, "a type", true);
          }
        }
        if (tokens.is("eq")) {
          tokens.next();
          value = this.value(tokens, "a default");
        }
        params.push({ type: "param", name: nameToken.value, valueType, default: value, pos: posOf(nameToken) });
      }
      if (tokens.is("comma")) {
        tokens.next();
        continue;
      }
      tokens.expect("rparen", "`,` or `)`");
      return params;
    }
  }

  /**
   * A type: one path, alternatives joined by `or` (on a parameter or a return), or
   * `...`. `?` is reported here: it belongs only on a parameter.
   */
  private type(tokens: Tokens, what: string, parameter = false): Type | Omission {
    const start = tokens.peek();
    if (start?.type === "omission") return { type: "omission", pos: posOf(tokens.next()) };
    if (start?.type === "question") fail("E115", posOf(start), RUNTIME_TYPE);
    const alternatives = [this.reference(tokens, false, false, what)];
    while (parameter && tokens.is("ident", "or")) {
      tokens.next();
      if (tokens.is("question")) fail("E115", tokens.here(), "`?` is not an alternative; it stands alone on a parameter.");
      alternatives.push(this.reference(tokens, false, false, "a type"));
    }
    return { type: "type", alternatives, pos: posOf(start!) };
  }

  /** A default or constant value: a literal, a plain reference, or `...`. */
  private value(tokens: Tokens, what: string): Reference | Literal | Omission {
    const token = tokens.peek();
    if (token?.type === "omission") return { type: "omission", pos: posOf(tokens.next()) };
    if (token?.type === "string" || token?.type === "number") return this.literal(tokens);
    return this.reference(tokens, false, false, what);
  }

  private field(tokens: Tokens): Field {
    const nameToken = tokens.next();
    tokens.next();
    if (tokens.is("question")) fail("E115", tokens.here(), `A field's type cannot be \`?\`; ${RUNTIME_TYPE}`);
    const valueType = this.type(tokens, "a type");
    let value: Field["default"] = null;
    if (tokens.is("eq")) {
      tokens.next();
      value = this.value(tokens, "a default");
    }
    this.endOfLine(tokens);
    return { type: "field", name: nameToken.value, valueType, default: value, pos: posOf(nameToken) };
  }

  // ---------------------------------------------------------------- statements and flows

  private assignment(tokens: Tokens, line: PhysicalLine, context: Context): Item {
    const nameToken = tokens.next();
    tokens.next();
    if (tokens.atEnd()) fail("E102", tokens.here(), "Expected a value after `=`.");
    const expression = this.expression(tokens);
    const statement = this.statement("assign", nameToken.value, expression, posOf(nameToken), line, tokens);
    if (context.owner !== "file" || statement.expression?.type === "flow") return statement;
    const value = statement.expression;
    if (value?.type === "ref" && (value.mark || value.args)) {
      fail(value.mark ? "E118" : "E103", value.pos, "A constant's value is a literal, a plain reference, or `...`.");
    }
    return { type: "constant", name: nameToken.value, value: value as Constant["value"], pos: posOf(nameToken) };
  }

  /**
   * Finishes a statement: checks the rest of its line, then reads the stage
   * lines, intents and comments indented deeper than it.
   */
  private statement(form: Statement["form"], name: string | null, expression: Expression | null, pos: Pos, line: PhysicalLine, tokens: Tokens): Statement {
    this.endOfLine(tokens);
    let result = expression;
    const indent = (this.layout[line.number - 1] as { indent: number }).indent;
    const continued = this.stageLines(line, indent + 2);
    if (continued) {
      if (!result) fail("E114", continued.at, "`return` has no input for this flow.");
      const flow: Flow = result!.type === "flow" ? result! : { type: "flow", input: result as Flow["input"], stages: [], intents: [], pos: result!.pos };
      for (const { stages, intents } of continued.lines) {
        const first = flow.stages.length;
        flow.stages.push(...stages);
        for (const intent of intents) {
          intent.attachment = { kind: "stage_line", first, last: flow.stages.length - 1 };
          flow.intents.push(intent);
        }
      }
      result = flow;
    }
    if (result?.type === "ref" && result.mark) {
      fail("E118", result.pos, "A kind mark is written only on a flow input, a stage, or a directed intent's target.");
    }
    if (form === "flow" && result?.type !== "flow") {
      fail("E102", pos, "A statement is a flow, an assignment, or `return`.");
    }
    return { type: "statement", form, name, expression: result, pos };
  }

  /**
   * Reads the stage lines below a statement on `line`, with the intents and
   * comments standing between them. Returns `null` when none follows.
   */
  private stageLines(line: PhysicalLine, indent: number): { at: Pos; lines: { stages: Stage[]; intents: Intent[] }[] } | null {
    let stageIndent: number | undefined;
    let at: Pos | undefined;
    const lines: { stages: Stage[]; intents: Intent[] }[] = [];
    let pending: Intent[] = [];

    while (this.i < this.lines.length) {
      const next = this.lines[this.i]!;
      if (this.isBlank(next)) {
        const code = this.nextCode(this.i);
        if (code === undefined || this.lines[code]!.indent <= line.indent) break;
        this.i++;
        continue;
      }
      if (next.indent <= line.indent) break;
      if (this.isComment(next)) {
        this.comment(next, indent);
        this.i++;
        continue;
      }
      if (next.tab) {
        this.report(diagnostic("E101", next.number, 1, "Indent with spaces, not tabs."));
        this.i++;
        this.skipDeeper(next.indent);
        continue;
      }
      const content = next.content;
      const isStage = content.startsWith("|");
      const isIntent = content.startsWith("!!");
      if (!isStage && !isIntent) {
        const code: Code = content.startsWith("??") || content.startsWith("^^") ? "E106" : "E101";
        this.report(diagnostic(code, next.number, next.indent + 1, code === "E101" ? "This line is indented deeper than the statement above it, where only that statement's stage lines, intents and comments go." : undefined));
        this.i++;
        this.skipDeeper(next.indent);
        continue;
      }
      stageIndent ??= next.indent;
      if (next.indent !== stageIndent) {
        this.report(diagnostic("E101", next.number, next.indent + 1, "All stage lines of one flow share one indentation."));
        this.i++;
        this.skipDeeper(next.indent);
        continue;
      }
      if (isIntent) {
        const intent = this.intent(indent);
        if (intent?.target) {
          this.report(diagnostic("E116", intent.pos.line, intent.pos.col, "A directed intent stands among the block's items, never between stage lines."));
        } else if (intent) {
          pending.push(intent);
        }
        continue;
      }
      at ??= { line: next.number, col: next.indent + 1 };
      const tokens = this.logical(indent, true);
      if (!tokens) continue;
      try {
        const stages: Stage[] = [];
        let pipe = tokens.expect("pipe", "`|`");
        while (true) {
          if (tokens.atEnd()) fail("E112", posOf(pipe));
          stages.push(this.stage(tokens));
          if (!tokens.is("pipe")) break;
          pipe = tokens.next();
        }
        this.endOfLine(tokens);
        lines.push({ stages, intents: pending });
        pending = [];
      } catch (error) {
        if (!(error instanceof LineError)) throw error;
        this.report(error.diagnostic);
        this.skipDeeper(next.indent);
      }
    }
    for (const intent of pending) {
      this.report(diagnostic("E102", intent.pos.line, intent.pos.col, "An intent between stage lines governs the next stage line, and none follows."));
    }
    return at ? { at, lines } : null;
  }

  /** An expression: an input, then stages separated by `|`. */
  private expression(tokens: Tokens): Expression {
    const start = tokens.peek()!;
    const input = this.operand(tokens, true);
    if (!tokens.is("pipe")) {
      return input;
    }
    const stages: Stage[] = [];
    while (tokens.is("pipe")) {
      const pipe = tokens.next();
      if (tokens.atEnd()) fail("E112", posOf(pipe));
      stages.push(this.stage(tokens));
    }
    return { type: "flow", input, stages, intents: [], pos: posOf(start) };
  }

  private operand(tokens: Tokens, marks: boolean): Reference | Literal | Omission {
    const token = tokens.peek();
    if (token?.type === "omission") return { type: "omission", pos: posOf(tokens.next()) };
    if (token?.type === "string" || token?.type === "number") return this.literal(tokens);
    return this.reference(tokens, marks, true);
  }

  private stage(tokens: Tokens): Stage {
    const token = tokens.peek();
    if (token?.type === "omission") return { type: "omission", pos: posOf(tokens.next()) };
    if (token?.type === "string" || token?.type === "number") fail("E102", posOf(token), "A stage is a name or `...`, not a literal.");
    return this.reference(tokens, true, true);
  }

  private literal(tokens: Tokens): Literal {
    const token = tokens.next();
    const literal: Literal = { type: "literal", kind: token.type === "string" ? "string" : "number", value: token.value, pos: posOf(token) };
    const after = tokens.peek();
    if (after && after.type !== "pipe" && after.type !== "comma" && after.type !== "rparen") unexpected(after, tokens.here(), "`|`, `,` or the end");
    return literal;
  }

  // ---------------------------------------------------------------- references and arguments

  /**
   * A reference: an optional kind mark (only where `marks` allows it), a path,
   * and, where `calls` allows them, arguments.
   */
  /** A plain path with no kind mark and no call (`parseReference`). */
  path(tokens: Tokens): Reference {
    return this.reference(tokens, false, false);
  }

  private reference(tokens: Tokens, marks: boolean, calls: boolean, what = "a name"): Reference {
    const start = tokens.peek();
    if (!start) return fail("E102", tokens.here(), `Expected ${what}; the line ends.`);
    let mark: Reference["mark"] = null;
    if (start.type === "amp" || start.type === "dcolon") {
      if (!marks) fail("E118", posOf(start), "A kind mark is written only on a flow input, a stage, or a directed intent's target.");
      tokens.next();
      const name = tokens.peek();
      if (name?.spaceBefore) fail("E118", posOf(start), "Write the kind mark directly before its name, with no space.");
      mark = start.type === "amp" ? "&" : "::";
    }

    let alias: string | null = null;
    if (tokens.is("alias")) {
      alias = tokens.next().value;
      tokens.expect("dcolon", "`::` after the file path");
    }
    const segments = [this.name(tokens, what)];
    while (tokens.is("dcolon")) {
      tokens.next();
      segments.push(this.name(tokens, "a name after `::`"));
    }
    const members: string[] = [];
    while (tokens.is("dot")) {
      tokens.next();
      members.push(this.name(tokens, "a member name after `.`"));
      if (tokens.is("dcolon")) fail("E207", tokens.here(), "`::` follows a definition, never a value: `::` segments come before `.` segments.");
    }
    if (mark && (alias || segments.length > 1 || members.length > 0)) {
      fail("E118", posOf(start), `\`${mark}\` marks a single name; it is never combined with \`::\` or \`.\` after it.`);
    }

    const name = segments[segments.length - 1]!;
    const kind: StageKind = mark === "&" ? "anchored" : mark === "::" ? "shared" : alias || segments.length > 1 ? "scoped" : members.length ? "member" : "local";
    const text = `${mark ?? ""}${alias ? `${alias}::` : ""}${segments.join("::")}${members.map((member) => `.${member}`).join("")}`;
    let args: Argument[] | null = null;
    if (tokens.is("lparen")) {
      if (!calls) fail("E103", tokens.here(), "A call is not allowed here.");
      args = this.args(tokens);
      const after = tokens.peek();
      if (after?.type === "lparen" || after?.type === "dot" || after?.type === "dcolon") {
        fail("E102", posOf(after), "Nothing follows a stage's arguments except `|`.");
      }
    }
    return { type: "ref", mark, alias, scope: segments.slice(0, -1), name, members, text, kind, args, pos: posOf(start) };
  }

  private name(tokens: Tokens, what: string): string {
    const token = tokens.peek();
    if (token?.type === "ident" && FORBIDDEN_WORDS.has(token.value)) unexpected(token, tokens.here(), what);
    return tokens.expect("ident", what).value;
  }

  /** Arguments: plain references, literals, labels, or `...`; never calls (`E103`) or kind marks (`E118`). */
  private args(tokens: Tokens): Argument[] {
    tokens.next();
    const args: Argument[] = [];
    if (tokens.is("rparen")) {
      tokens.next();
      return args;
    }
    for (;;) {
      const group: Token[] = [];
      while (!tokens.atEnd() && !tokens.is("comma") && !tokens.is("rparen")) {
        const token = tokens.next();
        if (token.type === "lparen") fail("E103", posOf(token), `An argument is never a call. ${STATE_IT}`);
        group.push(token);
      }
      if (tokens.atEnd()) fail("E102", tokens.here(), "Expected `)`.");
      args.push(this.argument(group, tokens.here()));
      if (tokens.next().type === "rparen") return args;
    }
  }

  private argument(group: Token[], end: Pos): Argument {
    const first = group[0];
    if (!first) return fail("E102", end, "An argument is missing.");
    for (const token of group) {
      if (token.type === "op" || token.type === "interp" || token.type === "question" || (token.type === "ident" && FORBIDDEN_WORDS.has(token.value))) {
        unexpected(token, end, "an argument");
      }
    }
    if (first.type === "amp" || first.type === "dcolon") fail("E118", posOf(first), "An argument carries no kind mark.");
    if (group.length === 1 && first.type === "omission") return { type: "omission", pos: posOf(first) };
    if (group.length === 1 && (first.type === "string" || first.type === "number")) {
      return { type: "literal", kind: first.type === "string" ? "string" : "number", value: first.value, pos: posOf(first) };
    }
    if (isPath(group)) return this.reference(new Tokens(group, end), false, false);
    for (const token of group) {
      if (!["ident", "number", "string", "dot", "dcolon"].includes(token.type)) unexpected(token, end, "an argument");
    }
    const text = group.map((token, index) => (index > 0 && token.spaceBefore ? ` ${token.value}` : token.value)).join("");
    const label: Label = { type: "label", text, pos: posOf(first) };
    return label;
  }

  // ---------------------------------------------------------------- intents and proof cases

  /**
   * Parses the `!!` line at the current line and its intent block: every
   * following line indented deeper. `indent` is its normalised indentation.
   */
  private intent(indent: number): Intent | null {
    const line = this.line()!;
    const pos = { line: line.number, col: line.indent + 1 };
    this.i++;
    let head: ReturnType<Parser["head"]>;
    let target: Reference | null = null;
    let bracket: ReturnType<Parser["bracket"]>;
    try {
      head = this.head(line, "!!");
      if (head.target !== null) target = this.target(head.target, line, pos);
      bracket = this.bracket(head.bracket, pos, true);
    } catch (error) {
      if (!(error instanceof LineError)) throw error;
      this.report(error.diagnostic);
      this.skipDeeper(line.indent);
      return null;
    }

    const textIndent = indent + 3 + (target ? target.text.length + 1 : 0);
    const { categories, entities } = head.slots;
    const slots = categories.length || entities.length ? { categories: categories.map(({ name }) => name), entities: entities.map(({ name }) => name) } : null;
    this.layout[line.number - 1] = { role: "head", indent, symbol: "!!", target: target?.text ?? null, bracket: bracket.normalised, slots, text: head.text, comment: this.trailingComment(line, head.comment) };

    let text = head.text;
    const cases: ProofCase[] = [];
    const reasons: Reason[] = [];
    let current: ProofCase | undefined;
    /** Where the current case's further lines go: under its text, or under its `[` when its text starts below. */
    let caseIndent = textIndent;
    while (this.i < this.lines.length) {
      const next = this.lines[this.i]!;
      if (this.isBlank(next)) {
        const code = this.nextNonBlank(this.i);
        if (code === undefined || this.lines[code]!.indent <= line.indent) break;
        this.i++;
        continue;
      }
      if (next.indent <= line.indent) break;
      this.i++;
      if (next.tab) {
        this.report(diagnostic("E101", next.number, 1, "Indent with spaces, not tabs."));
        continue;
      }
      const caseTextIndent = current ? caseIndent : textIndent;
      if (this.isComment(next)) {
        this.comment(next, caseTextIndent, bracket.slug);
        continue;
      }
      if (next.content.startsWith("^^")) {
        try {
          if (cases.length) fail("E119", { line: next.number, col: next.indent + 1 }, "Write the `^^` line after the intent's text and before its `??` cases.");
          const line = this.reasonLine(next);
          for (const [index, reason] of line.reasons.entries()) {
            if ([...reasons, ...line.reasons.slice(0, index)].some((existing) => existing.slug === reason.slug)) fail("E119", reason.pos, `This intent already serves \`${reason.slug}\`.`);
          }
          reasons.push(...line.reasons);
          this.layout[next.number - 1] = { role: "reasons", indent: textIndent, slugs: line.reasons.map(({ slug }) => slug), comment: this.trailingComment(next, line.comment) };
        } catch (error) {
          if (!(error instanceof LineError)) throw error;
          this.report(error.diagnostic);
        }
        current = undefined;
        continue;
      }
      if (next.content.startsWith("??")) {
        try {
          const caseHead = this.head(next, "??");
          if (caseHead.slotAt) fail("E110", caseHead.slotAt, "A slot belongs to an `!!` line only: write it after the intent's `[slug]`, not after a case's `[name]`.");
          const name = this.bracket(caseHead.bracket, { line: next.number, col: next.indent + 1 }, false).slug;
          if (cases.some((existing) => existing.name === name)) fail("E108", { line: next.number, col: next.indent + 1 }, `\`${name}\` is already a case of this intent.`);
          current = { type: "case", name, text: caseHead.text, pos: { line: next.number, col: next.indent + 1 } };
          cases.push(current);
          caseIndent = caseHead.text ? textIndent + name.length + 6 : textIndent + 3;
          this.layout[next.number - 1] = { role: "head", indent: textIndent, symbol: "??", target: null, bracket: name, slots: null, text: caseHead.text, comment: this.trailingComment(next, caseHead.comment) };
        } catch (error) {
          if (!(error instanceof LineError)) throw error;
          this.report(error.diagnostic);
          current = undefined;
        }
        continue;
      }
      if (!current && reasons.length) {
        this.report(diagnostic("E119", next.number, next.indent + 1, "Write the intent's text above its `^^` line."));
        continue;
      }
      const split = splitTextComment(next.content);
      // Text that starts below its head may not open with a slot: `fmt` would join it onto the head, where it is one.
      // The line is still read as the text, so the one problem named is the slot's.
      if ((current ? current.text : text) === "" && opensSlot(split.text)) {
        this.report(diagnostic("E110", next.number, next.indent + 1, current
          ? "A slot belongs to an `!!` line only, not to a case's text."
          : "Write the slot on the `!!` line, directly after the `[slug]`; the text may then start on the next line."));
      }
      if (current) current.text = joinText(current.text, split.text);
      else text = joinText(text, split.text);
      this.layout[next.number - 1] = { role: "text", indent: caseTextIndent, text: split.text, comment: this.trailingComment(next, split.comment) };
    }

    if (text === "") this.report(diagnostic("E104", pos.line, pos.col, "The intent has no text."));
    for (const proofCase of cases) {
      if (proofCase.text === "") this.report(diagnostic("E104", proofCase.pos.line, proofCase.pos.col, "The proof case has no text."));
    }
    if (bracket.count && bracket.count.max !== null && bracket.count.max < cases.length) {
      this.report(diagnostic("E107", pos.line, pos.col, `The upper bound ${bracket.count.max} is below the ${cases.length} written cases.`));
    }
    const attachment: Attachment = { kind: "owner" };
    return { type: "intent", slug: bracket.slug, prove: bracket.prove, count: bracket.count, target, text, cases, ...(reasons.length ? { reasons } : {}), categories, entities, attachment, pos };
  }

  /** A directed intent's target: a flow input, stage or parameter, written without arguments. */
  private target(text: string, line: PhysicalLine, pos: Pos): Reference {
    const { tokens } = tokenize(text, line.number, line.indent + 1 + line.content.indexOf(text));
    const cursor = new Tokens(tokens, pos);
    let target: Reference;
    try {
      target = this.reference(cursor, true, false, "a target");
    } catch (error) {
      if (error instanceof LineError && error.diagnostic.code === "E103") {
        fail("E116", pos, "A target is written as it appears in its flow, without arguments.");
      }
      throw error;
    }
    if (!cursor.atEnd()) fail("E116", pos, "A target is written as it appears in its flow, without arguments.");
    return target;
  }

  private nextNonBlank(from: number): number | undefined {
    for (let index = from; index < this.lines.length; index++) if (!this.isBlank(this.lines[index]!)) return index;
    return undefined;
  }

  /**
   * Splits an `!!` or `??` line into its target, bracket contents, slots, text and comment. A malformed slot is `E110`;
   * `slotAt` is where the first slot starts, `null` when the line writes none.
   */
  private head(line: PhysicalLine, symbol: "!!" | "??"): { target: string | null; bracket: string; slots: { categories: SlotName[]; entities: SlotName[] }; slotAt: Pos | null; text: string; comment: string | null } {
    const at = { line: line.number, col: line.indent + 1 };
    let rest = line.content.slice(2).trimStart();
    let target: string | null = null;
    if (!rest.startsWith("[")) {
      const word = /^\S+/.exec(rest)?.[0] ?? "";
      const missing = symbol === "!!" ? "The intent has no `[slug]`." : "The proof case has no `[name]`.";
      if (symbol === "??" || word === "") fail("E104", at, missing);
      if (word.includes("[")) fail("E102", at, "Write one space between a directed intent's target and its `[slug]`.");
      rest = rest.slice(word.length).trimStart();
      if (!rest.startsWith("[")) fail("E104", at, missing);
      target = word;
    }
    const close = rest.indexOf("]");
    if (close === -1) fail("E102", at, "The `[` has no closing `]`.");
    const after = rest.slice(close + 1);
    const { text, comment } = splitTextComment(after);
    const none = { categories: [] as SlotName[], entities: [] as SlotName[] };
    if (!opensSlot(text)) return { target, bracket: rest.slice(1, close).trim(), slots: none, slotAt: null, text, comment };
    // The text's column on the line: the slots' names keep their own.
    const col = line.indent + 1 + (line.content.length - rest.length) + close + 1 + (after.length - after.trimStart().length);
    const read = readSlots(text);
    const problem = read.problems[0];
    if (problem) fail("E110", { line: line.number, col: col + problem.offset }, `${problem.message} A slot is ${SLOT_FORM}, directly after the \`[slug]\`.`);
    const names = (found: readonly { name: string; offset: number }[] | null): SlotName[] =>
      (found ?? []).map(({ name, offset }) => ({ name, pos: { line: line.number, col: col + offset } }));
    const slots = { categories: names(read.categories), entities: names(read.entities) };
    return { target, bracket: rest.slice(1, close).trim(), slots, slotAt: { line: line.number, col: col + (text.length - text.trimStart().length) }, text: text.slice(read.end), comment };
  }

  /** A `^^ [slug, slug]` line: its reasons, each with its position, and its trailing comment. */
  private reasonLine(line: PhysicalLine): { reasons: Reason[]; comment: string | null } {
    const at = { line: line.number, col: line.indent + 1 };
    const rest = line.content.slice(2);
    const open = rest.indexOf("[");
    const close = rest.indexOf("]");
    if (!/^\s*\[/.test(rest) || close === -1) fail("E119", at, "Write what it serves as `^^ [slug, slug]`.");
    const after = rest.slice(close + 1).trim();
    if (opensSlot(after)) fail("E110", { line: line.number, col: line.indent + 4 + close + (rest.slice(close + 1).length - rest.slice(close + 1).trimStart().length) }, "A slot belongs to the `!!` line, directly after its `[slug]`, not to a `^^` line.");
    if (after !== "" && !after.startsWith("#")) fail("E119", at, "Only a comment may follow the `]` of a `^^` line; an intent it serves keeps its words on its own `!!` line.");
    const inner = rest.slice(open + 1, close);
    if (inner.trim() === "") fail("E119", at, "The `^^` line names no intent.");
    const reasons: Reason[] = [];
    let offset = line.indent + 4 + open;
    for (const part of inner.split(",")) {
      const slug = part.trim();
      const col = offset + part.length - part.trimStart().length;
      offset += part.length + 1;
      if (!SLUG.test(slug)) fail("E105", { line: line.number, col }, `\`${slug}\` is not a valid slug: lower snake_case, starting with a letter.`);
      reasons.push({ type: "reason", slug, pos: { line: line.number, col } });
    }
    return { reasons, comment: after.startsWith("#") ? after.slice(1).trim() : null };
  }

  /** Validates `slug`, `slug:prove` or `slug:prove{m,n}` (or a case name, without `:prove`). */
  private bracket(inner: string, at: Pos, intent: boolean): { slug: string; prove: boolean; count: Intent["count"]; normalised: string } {
    const what = intent ? "slug" : "case name";
    if (inner === "") fail("E104", at, intent ? "The intent has no slug." : "The proof case has no name.");
    const colon = inner.indexOf(":");
    const slug = colon === -1 ? inner : inner.slice(0, colon);
    if (!SLUG.test(slug)) fail("E105", at, `\`${slug}\` is not a valid ${what}: lower snake_case, starting with a letter.`);
    if (colon === -1) return { slug, prove: false, count: null, normalised: slug };
    const modifier = /^prove(\{.*\})?$/.exec(inner.slice(colon + 1));
    if (!intent || !modifier) fail("E105", at, `\`${inner}\` is not a valid ${what}.`);
    const count = modifier![1] ? parseCount(modifier![1], at) : null;
    return { slug, prove: true, count, normalised: `${slug}:prove${modifier![1]?.replace(/\s+/g, "") ?? ""}` };
  }
}

/** Prose over several lines, joined by single spaces: wrapping is layout, not meaning. */
export const joinText = (text: string, line: string): string => (text && line ? `${text} ${line}` : text || line);

/**
 * A code symbol named on its own, outside a PAL file's grammar (a glossary entity's `= @alias/path::Name`): the
 * reference, or `null` when the text is not one path written from its source's alias.
 */
export function parseReference(text: string, line: number, col: number): Reference | null {
  const { tokens, comment } = tokenize(text, line, col);
  if (comment !== null || tokens[0]?.type !== "alias" || !isPath(tokens)) return null;
  try {
    return new Parser("").path(new Tokens(tokens, { line, col: col + text.length }));
  } catch (error) {
    if (error instanceof LineError) return null;
    throw error;
  }
}

/** Whether a token group is exactly one path: `[@alias::]name{::name}{.name}`. */
function isPath(group: Token[]): boolean {
  let index = 0;
  if (group[index]?.type === "alias") {
    if (group[index + 1]?.type !== "dcolon") return false;
    index += 2;
  }
  if (group[index]?.type !== "ident") return false;
  index++;
  while (index < group.length) {
    const separator = group[index];
    const name = group[index + 1];
    if ((separator?.type !== "dcolon" && separator?.type !== "dot") || name?.type !== "ident") return false;
    if (name.spaceBefore || separator.spaceBefore) return false;
    index += 2;
  }
  return true;
}

function parseCount(text: string, at: Pos): NonNullable<Intent["count"]> {
  const match = /^\{\s*(\d*)\s*(,?)\s*(\d*)\s*\}$/.exec(text);
  if (!match || (match[1] === "" && match[3] === "")) return fail("E107", at, `\`${text}\` is not a count: write {m,n}, {n}, {m,} or {,n}.`);
  const [, low = "", comma, high = ""] = match;
  if (!comma) {
    if (low === "" || high !== "") return fail("E107", at, `\`${text}\` is not a count.`);
    const exact = Number(low);
    if (exact < 1) fail("E107", at, "The lower bound is at least 1.");
    return { min: exact, max: exact };
  }
  const min = low === "" ? 1 : Number(low);
  const max = high === "" ? null : Number(high);
  if (min < 1) fail("E107", at, "The lower bound is at least 1.");
  if (max !== null && min > max) fail("E107", at, `The lower bound ${min} is above the upper bound ${max}.`);
  return { min, max };
}
