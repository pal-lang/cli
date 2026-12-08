import type { Node } from "web-tree-sitter";
import type { CodeNote, CodeSymbol, FileScan, Marker, MarkerProblem, MarkerText, NameUse, Position, Range, ScanParts, SpanLayout } from "./contract.js";
import { COMMENT_NODES } from "@pal-lang/sdk/lang";
import { range } from "./grammar.js";
import { hashEachLine, hashLines } from "./hash.js";
import { joined, readMarker } from "./markers.js";
import { type ReadNote, readNote, startsNote } from "./notes.js";
import { declaredOutside, definitionKinds } from "./scope.js";

interface Found {
  node: Node;
  line: number;
  col: number;
  text: MarkerText;
  /** The marker's last line: its own, or its last continuation line. */
  last: number;
}

const FUNCTION_KINDS = new Set(["function", "method"]);

/**
 * Completes a scan: reads every marker with its
 * continuation lines, gives it its governed span by Rule A, B or C, attaches
 * proof tags to the next test unit or group, lists the parameters each anchor
 * names, and hashes every symbol and span. The tree is released afterwards.
 */
export function finishScan(parts: ScanParts): FileScan {
  const { tree, layout, symbols } = parts;
  // What a marker or a note is in: the innermost routine, or type that owns members, around it.
  const blockKinds = definitionKinds(parts.memberKinds ? { memberKinds: parts.memberKinds } : null);
  const lines = parts.text.split("\n");
  const problems: MarkerProblem[] = [];
  const problem = (code: MarkerProblem["code"], at: { line: number; col: number }, message: string): void => {
    problems.push({ code, line: at.line, col: at.col, message });
  };

  const found: Found[] = [];
  const noteHeaders: ({ line: number; col: number } & ReadNote)[] = [];
  /** Line → column of the comment that is the only content of that line. */
  const commentLines = new Map<number, number>();
  for (const node of comments(tree.rootNode, layout)) {
    const line = node.startPosition.row + 1;
    const text = lines[line - 1] ?? "";
    const col = text.length - text.trimStart().length + 1;
    if (node.startPosition.column + 1 !== col) {
      // `MAX_TITLE = 200  # pal-intent: ...`: a marker in a trailing comment governs nothing; say so, not silently.
      const trailing = readMarker(text.slice(node.startPosition.column).trim(), layout.lineComment);
      if (trailing !== null) problem("E603", { line, col: node.startPosition.column + 1 },
        "A trailing comment is no marker: put it on its own line, directly above the code it governs (pal-cli docs writing/markers).");
      continue;
    }
    commentLines.set(line, col);
    const note = readNote(text, layout.lineComment);
    if (note) {
      noteHeaders.push({ line, col, ...note });
      if (note.problem) problem("E605", { line, col }, `${note.problem} The form is \`pal-note: [tags] {categories: a, b} {entities: X, Y} <text>\`; the note is read with its valid names.`);
      if (note.oldForm) problem("W602", { line, col }, note.categories?.length
        ? `\`${note.oldForm}\` reads as \`{categories: ${note.categories.join(", ")}}\`: write that.`
        : `\`${note.oldForm}\` reads as no category: leave it out.`);
    }
    const read = readMarker(text, layout.lineComment);
    if (read === null) continue;
    if ("problem" in read) problem("E603", { line, col }, read.problem);
    else found.push({ node, line, col, text: read, last: line });
  }
  const continuedText = (text: string, at: number, col: number) => {
    const words = [text];
    let last = at;
    for (let line = at + 1; commentLines.get(line) === col; line += 1) {
      const continued = continuation(lines[line - 1]!, layout.lineComment);
      if (continued === null) break;
      words.push(continued);
      last = line;
    }
    return { text: joined(words.join(" "))!, last };
  };
  for (const marker of found) {
    if (marker.text.text === null) continue;
    const { text, last } = continuedText(marker.text.text, marker.line, marker.col);
    marker.text = { ...marker.text, text };
    marker.last = last;
  }
  const notes: CodeNote[] = noteHeaders.map(({ line, col, text, problem: _problem, oldForm: _oldForm, ...metadata }) => ({
    ...metadata, text: continuedText(text, line, col).text, position: { line, col }, in: enclosing(symbols, line, blockKinds),
  }));

  const spans = new Map<Found, { rule: Marker["rule"]; span: Range | null }>();
  const open: Found[] = [];
  for (const marker of found) {
    if (!marker.text.close) {
      if (marker.text.kind !== "proof") open.push(marker);
      continue;
    }
    const label = `/pal-${marker.text.kind}: ${marker.text.name}`;
    const same = (candidate: Found) => candidate.text.kind === marker.text.kind && candidate.text.name === marker.text.name && !spans.has(candidate);
    const opener = open.findLast((candidate) => same(candidate) && blockOf(candidate.node, layout)?.id === blockOf(marker.node, layout)?.id);
    if (opener) {
      spans.set(opener, { rule: "explicit", span: { start: { line: opener.last + 1, col: 1 }, end: { line: marker.line, col: 1 } } });
      continue;
    }
    const elsewhere = open.findLast(same);
    if (elsewhere) {
      spans.set(elsewhere, { rule: "explicit", span: null });
      problem("E601", marker, `\`${label}\` closes the marker on line ${elsewhere.line}, which is in another block; open and close an explicit span in the same block.`);
    } else {
      problem("E601", marker, `\`${label}\` closes nothing: there is no \`pal-${marker.text.kind}: ${marker.text.name}\` before it in this block.`);
    }
  }

  // A marker directly above a routine declared outside its type (`@owner`) is in that type, as one above a method
  // written inside its class is.
  const byId = new Map(symbols.map((symbol) => [symbol.id, symbol]));
  const outside = symbols.filter((symbol) => declaredOutside(byId, symbol));
  const ownerAt = (span: Range | null): string | null =>
    span === null ? null : (outside.find((symbol) => symbol.range.start.line === span.start.line)?.parent ?? null);

  const head = moduleHead(tree.rootNode, layout);
  const whole: Range = { start: { line: 1, col: 1 }, end: endOf(lines) };
  const markers: Marker[] = [];
  const counts = new Map<string, number>();
  for (const marker of found) {
    if (marker.text.close) continue;
    const { kind, name } = marker.text;
    const key = kind === "proof" ? "proof" : `${kind}:${name}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const label = kind === "proof" ? "`pal-proof:`" : `\`pal-${kind}: ${name}\``;

    let rule: Marker["rule"] = null;
    let span: Range | null = null;
    let test: string | null = null;
    const explicit = spans.get(marker);
    if (explicit) ({ rule, span } = explicit);
    else if (kind !== "proof" && head.has(marker.node.id)) [rule, span] = ["module", whole];
    else {
      const unit = nextUnit(marker.node, layout);
      if (typeof unit === "string") problem("E604", marker, `${label} ${unit}`);
      else if (kind === "proof") test = attached(unit.start.line, parts) ?? null;
      else [rule, span] = ["next", unit];
    }
    const { prove, count, owner, target, text, cases, categories, entities } = marker.text;
    markers.push({
      id: kind === "proof" ? `proof:${n}` : `${kind}:${name}:${n}`,
      kind,
      name,
      prove,
      count,
      owner,
      target,
      ...(categories ? { categories } : {}),
      ...(entities ? { entities } : {}),
      text,
      cases,
      params: kind === "anchor" && span ? named(span, enclosingSymbol(symbols, marker.line, FUNCTION_KINDS), parts) : [],
      line: marker.line,
      in: (rule === "next" && outside.length ? ownerAt(span) : null) ?? enclosing(symbols, marker.line, blockKinds),
      rule,
      span,
      test,
    });
  }

  const anchorHomes = new Map<string, Set<string | null>>();
  for (const marker of markers.filter((item) => item.kind === "anchor")) {
    const home = enclosing(symbols, marker.line, FUNCTION_KINDS);
    const homes = anchorHomes.get(marker.name) ?? new Set();
    if (homes.size > 0 && !homes.has(home)) {
      const where = home === null ? "the top-level code" : `\`${home}\``;
      problem("E602", { line: marker.line, col: 1 }, `The anchor \`${marker.name}\` is also used outside ${where}; all parts of an anchor live in one function, or all in the top-level code.`);
    }
    homes.add(home);
    anchorHomes.set(marker.name, homes);
  }

  const spanHashes: Record<string, string> = {};
  const hashLinesOfSource = parts.hashText?.split("\n") ?? lines;
  const hash = (span: Range) => hashLines(hashLinesOfSource.slice(span.start.line - 1, lastLine(span)), layout.lineComment);
  for (const symbol of symbols) spanHashes[symbol.id] = hash(symbol.range);
  for (const marker of markers) if (marker.span) spanHashes[marker.id] = hash(marker.span);

  tree.delete();
  problems.sort((a, b) => a.line - b.line || a.col - b.col);
  return {
    symbols,
    imports: parts.imports,
    referenceSites: parts.referenceSites,
    ...(parts.typeSites?.length ? { typeSites: parts.typeSites } : {}),
    ...(parts.localTypes?.length ? { localTypes: parts.localTypes } : {}),
    ...(parts.raises?.length ? { raises: parts.raises } : {}),
    ...(parts.refusals?.length ? { refusals: parts.refusals } : {}),
    ...(parts.texts?.length ? { texts: parts.texts } : {}),
    ...(parts.conditions?.length ? { conditions: parts.conditions } : {}),
    ...(parts.writes?.length ? { writes: parts.writes } : {}),
    ...ownNamesOf(parts.uses, symbols),
    ...importedNamesOf(parts.uses, parts.imports),
    markers,
    ...(notes.length ? { notes } : {}),
    testUnits: parts.testUnits,
    testGroups: parts.testGroups,
    spanHashes,
    lineHashes: hashEachLine(hashLinesOfSource, layout.lineComment),
    problems,
  };
}

/** The plain names that read one of the file's own top-level definitions outside that definition. */
function ownNamesOf(uses: readonly NameUse[] | undefined, symbols: readonly CodeSymbol[]): { ownNames?: readonly NameUse[] } {
  const topLevel = new Map(symbols.filter((symbol) => symbol.parent === null).map((symbol) => [symbol.name, symbol]));
  const own = (uses ?? []).filter((use) => {
    const symbol = topLevel.get(use.text);
    return symbol !== undefined && (use.position.line < symbol.range.start.line || use.position.line > symbol.range.end.line);
  });
  return own.length ? { ownNames: own } : {};
}

/** The plain names that read a name the file imports by name (not a module or a wildcard), outside its import line. */
function importedNamesOf(uses: readonly NameUse[] | undefined, imports: ScanParts["imports"]): { importedNames?: readonly NameUse[] } {
  const named = new Map(imports.filter(({ name }) => name !== null && name !== "*").map((item) => [item.local, item.line]));
  const read = (uses ?? []).filter((use) => named.has(use.text) && named.get(use.text) !== use.position.line);
  return read.length ? { importedNames: read } : {};
}

/** The grammar's comment node types: the layout's, else core's default. */
const commentTypes = (layout: SpanLayout): readonly string[] => layout.comments ?? COMMENT_NODES;

function* comments(root: Node, layout: SpanLayout): Generator<Node> {
  const ignored = new Set(layout.ignoreIn ?? []);
  const types = commentTypes(layout);
  const cursor = root.walk();
  let descend = true;
  for (;;) {
    if (descend && !ignored.has(cursor.nodeType)) {
      if (types.includes(cursor.nodeType)) yield cursor.currentNode;
      if (cursor.gotoFirstChild()) continue;
    }
    if (cursor.gotoNextSibling()) {
      descend = true;
      continue;
    }
    if (!cursor.gotoParent()) break;
    descend = false;
  }
  cursor.delete();
}

/** Comments that come before the file's first import or statement (Rule B). */
function moduleHead(root: Node, layout: SpanLayout): Set<number> {
  const head = new Set<number>();
  const types = commentTypes(layout);
  for (const child of root.namedChildren) {
    if (types.includes(child.type)) head.add(child.id);
    else if (!layout.isPreamble?.(child)) break;
  }
  return head;
}

function nextSibling(node: Node, layout: SpanLayout): Node | null {
  const types = commentTypes(layout);
  let next = node.nextNamedSibling;
  while (next !== null && types.includes(next.type)) next = next.nextNamedSibling;
  return next;
}

/**
 * The block a comment is in. A grammar may place a comment on a block's first
 * line before the block, in the declaration or statement that owns it
 * (tree-sitter-python does); it belongs to that block.
 */
function blockOf(comment: Node, layout: SpanLayout): Node | null {
  const parent = comment.parent;
  const next = nextSibling(comment, layout);
  if (parent !== null && !layout.blocks.includes(parent.type) && next !== null && layout.blocks.includes(next.type)) return next;
  return parent;
}

/** Rule C: the next statement, clause or declaration in the marker's block, or why there is none. */
function nextUnit(comment: Node, layout: SpanLayout): Range | string {
  const types = commentTypes(layout);
  let next = nextSibling(comment, layout);
  let parent = comment.parent;
  if (next !== null && parent !== null && !layout.blocks.includes(parent.type) && layout.blocks.includes(next.type)) {
    parent = next;
    next = next.namedChildren.find((child) => child !== null && !types.includes(child.type)) ?? null;
  }
  if (next === null) return "has nothing after it in its block; put it directly above a statement, clause, block or declaration.";
  const inBlock = parent !== null && layout.blocks.includes(parent.type);
  // Between a declaration's own prefixes and the rest of it (PHP's `#[Group('slow')]` above a test method, which the
  // grammar puts inside the method): the marker belongs to that declaration, as if written above its prefixes.
  if (!inBlock && parent !== null && parent.parent !== null && layout.blocks.includes(parent.parent.type) && (layout.prefixes ?? []).length) {
    const earlier = parent.namedChildren.filter((child): child is Node => child !== null && !types.includes(child.type) && child.startIndex < comment.startIndex);
    if (earlier.length && earlier.every((child) => layout.prefixes!.includes(child.type))) return range(parent, types);
  }
  if (!inBlock && !layout.clauses.includes(next.type)) return "sits inside an expression; put it on its own line directly above a statement, clause, block or declaration.";
  let last = next;
  const prefixes = layout.prefixes ?? [];
  while (prefixes.includes(last.type) && last.nextNamedSibling !== null) last = last.nextNamedSibling;
  return { start: range(next, types).start, end: range(last, types).end };
}

function attached(line: number, parts: ScanParts): string | undefined {
  return (parts.testUnits.find((unit) => unit.range.start.line === line) ?? parts.testGroups.find((group) => group.range.start.line === line))?.id;
}

function enclosing(symbols: readonly CodeSymbol[], line: number, kinds: ReadonlySet<string>): string | null {
  return enclosingSymbol(symbols, line, kinds)?.id ?? null;
}

function enclosingSymbol(symbols: readonly CodeSymbol[], line: number, kinds: ReadonlySet<string>): CodeSymbol | null {
  let best: CodeSymbol | null = null;
  for (const symbol of symbols) {
    if (!kinds.has(symbol.kind) || symbol.range.start.line > line || lastLine(symbol.range) < line) continue;
    if (best === null || symbol.range.start.line >= best.range.start.line) best = symbol;
  }
  return best;
}

/**
 * A continuation line's text: a comment whose content after the
 * comment token starts with two or more spaces. A line that reads as a marker
 * is that marker, never a continuation.
 */
function continuation(line: string, lineComment: string): string | null {
  const body = line.trimStart().slice(lineComment.length);
  if (!/^ {2,}\S/.test(body) || readMarker(line, lineComment) !== null || startsNote(line, lineComment)) return null;
  return body.trim();
}

/** The parameters of `owner` that a name use inside `span` reads, in parameter order. */
function named(span: Range, owner: CodeSymbol | null, parts: ScanParts): string[] {
  if (owner === null) return [];
  const read = new Set(parts.uses.filter((use) => !before(use.position, span.start) && before(use.position, span.end)).map((use) => use.text));
  return owner.params.map((param) => param.name).filter((name) => read.has(name));
}

/** `a` strictly before `b`. */
function before(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.col < b.col);
}

function lastLine(span: Range): number {
  return span.end.col === 1 ? span.end.line - 1 : span.end.line;
}

function endOf(lines: readonly string[]): { line: number; col: number } {
  let line = lines.length;
  while (line > 1 && lines[line - 1]!.trim() === "") line -= 1;
  return { line, col: (lines[line - 1]?.length ?? 0) + 1 };
}
