/**
 * What `pal-cli lsp serve` answers, as functions of a mapping: the
 * diagnostics of each file, stage colours by kind and state,
 * hovers and definitions in PAL and in real code, the Outline of a PAL file and
 * the code lenses above markers and rules. Paths
 * are repository-relative; lines and characters are LSP's, from 0.
 */
import type { CodeSymbol, Marker } from "../language/contract.js";
import { join } from "node:path";
import { flowText, omissionsOf } from "../engine/context.js";
import { endOf } from "../engine/draft.js";
import type { MappedDeclaration } from "../engine/declarations.js";
import { codeFile, printedSignature } from "../engine/ids.js";
import { governingIntents, lastLine, type MappedIntent, stageSite } from "../engine/intents.js";
import { type Mapping, palFileId } from "../engine/mapping.js";
import type { ResolvedReference, Target } from "../engine/resolve.js";
import { type Diagnostic, inMode } from "../model/codes.js";
import type { Intent, Item, Pos, Reason } from "../parser/ast.js";
import { slotsText } from "../parser/slots.js";
import { CONFIG_FILE } from "../config/config.js";
import { testsOf } from "../workflows/decisions-glance.js";

export interface Position {
  line: number;
  character: number;
}

export interface Span {
  path: string;
  start: Position;
  end: Position;
}

export interface FileDiagnostic {
  range: { start: Position; end: Position };
  severity: "error" | "warning";
  code: string;
  message: string;
}

/** The semantic token types and modifiers, in legend order: a stage's kind, and exactly one state. */
export const TOKEN_TYPES = ["function", "method", "class", "enum", "property", "variable", "enumMember", "namespace", "parameter", "type", "anchor"] as const;
export const TOKEN_MODIFIERS = ["implemented", "pending", "declared", "unresolved", "mapped"] as const;
type TokenType = (typeof TOKEN_TYPES)[number];
type TokenModifier = (typeof TOKEN_MODIFIERS)[number];

/** The most code lines a hover shows. */
const HOVER_LINES = 12;

/**
 * Every diagnostic of the mapping by file, as `verify --design` reports them plus
 * `E404`, which the editor shows at the marker: a diagnostic without
 * a file goes to `pal.toml`. A diagnostic at a PAL reference spans the
 * reference; any other runs to the end of its line.
 */
export function diagnosticsByFile(diagnostics: readonly Diagnostic[], mapping: Mapping | null, lines: (path: string) => readonly string[]): Map<string, FileDiagnostic[]> {
  const byFile = new Map<string, FileDiagnostic[]>();
  const references = new Map((mapping?.references ?? []).map((reference) => [`${reference.file}:${reference.pos.line}:${reference.pos.col}`, reference]));
  for (const found of diagnostics) {
    const item = found.code === "E404" ? found : inMode(found, false);
    if (item === null) continue;
    const path = item.file ?? CONFIG_FILE;
    const line = Math.max(0, item.line - 1);
    const character = Math.max(0, item.col - 1);
    const reference = references.get(`${path}:${item.line}:${item.col}`);
    const end = reference ? character + reference.text.length : Math.max(character + 1, (lines(path)[line] ?? "").length);
    const list = byFile.get(path) ?? [];
    list.push({ range: { start: { line, character }, end: { line, character: end } }, severity: item.code.startsWith("E") ? "error" : "warning", code: item.code, message: item.message });
    byFile.set(path, list);
  }
  return byFile;
}

/** The semantic tokens of a PAL file: each reference coloured by the kind of what it names and by its state, encoded as LSP's relative integers. */
export function semanticTokens(mapping: Mapping, path: string): number[] {
  const tokens = mapping.references
    .filter((reference) => reference.file === path)
    .map((reference) => ({ line: reference.pos.line - 1, character: reference.pos.col - 1, length: reference.text.length, type: tokenType(mapping, reference), modifier: tokenModifier(reference) }))
    .sort((a, b) => a.line - b.line || a.character - b.character);
  const data: number[] = [];
  let line = 0;
  let character = 0;
  let end = -1;
  for (const token of tokens) {
    if (token.line === line && token.character < end) continue;
    data.push(token.line - line, token.line === line ? token.character - character : token.character, token.length, TOKEN_TYPES.indexOf(token.type), 1 << TOKEN_MODIFIERS.indexOf(token.modifier));
    if (token.line !== line) end = -1;
    line = token.line;
    character = token.character;
    end = token.character + token.length;
  }
  return data;
}

function tokenModifier(reference: ResolvedReference): TokenModifier {
  if (reference.implementation) return reference.implementation.state;
  return reference.state;
}

function tokenType(mapping: Mapping, reference: ResolvedReference): TokenType {
  const target = reference.targets[0];
  if (!target) return reference.kind === "anchored" ? "anchor" : reference.kind === "member" ? "method" : reference.role === "type" || reference.role === "base" ? "type" : "function";
  switch (target.kind) {
    case "anchor":
      return "anchor";
    case "declaration": {
      const declaration = mapping.index.declarations.get(target.id);
      switch (declaration?.node.type) {
        case "routine":
          return declaration.parent && mapping.index.declarations.get(declaration.parent)?.node.type === "class" ? "method" : "function";
        case "enum":
          return "enum";
        case "constant":
          return "variable";
        case "field":
          return "property";
        case "member":
          return "enumMember";
        default:
          return "class";
      }
    }
    case "symbol":
      return ({ function: "function", method: "method", class: "class", interface: "class", type: "type", enum: "enum", field: "property", variable: "variable", enum_member: "enumMember" } as const)[target.symbolKind];
    case "module":
      return "namespace";
    case "import":
    case "assigned":
      return "variable";
    case "parameter":
      return "parameter";
    case "builtin":
      return "type";
  }
}

/** A hover in Markdown, with the range it is about when that is a token; `null` where nothing PAL knows is under the cursor. */
export function hover(mapping: Mapping, path: string, at: Position): { markdown: string; range?: { start: Position; end: Position } } | null {
  const line = at.line + 1;
  const col = at.character + 1;
  if (mapping.workspace.files.some((file) => file.path === path)) {
    const reference = referenceAt(mapping, path, line, col);
    if (reference) return { markdown: referenceHover(mapping, reference), range: rangeOf(reference.pos, reference.text.length) };
    const omission = omissionAt(mapping, path, line, col);
    if (omission) return { markdown: omissionHover(mapping, omission), range: rangeOf(omission.pos, 3) };
    const reason = reasonAt(mapping, path, line, col);
    if (reason) {
      const named = intentsNamed(mapping, reason.slug)[0];
      return { markdown: named ? `**\`[${named.slug}]\`** · served by this intent · \`${named.file}:${named.intent.pos.line}\`\n\n${named.intent.text}` : `PAL has no intent \`[${reason.slug}]\``, range: rangeOf(reason.pos, reason.slug.length) };
    }
    const intent = mapping.intents.intents.find((item) => item.file === path && item.intent.pos.line === line);
    if (intent) return { markdown: intentHover(mapping, intent) };
    const declaration = mapping.declarations.find((item) => item.file === path && item.node.pos.line === line);
    if (declaration) return { markdown: declarationHover(mapping, declaration) };
    return null;
  }
  const file = mapping.catalog.get(path);
  const marker = file?.scan.markers.find((item) => item.line === line);
  if (!file || !marker) return null;
  return { markdown: markerHover(mapping, path, marker) };
}

/** Where what is under the cursor is defined: in PAL, the code a reference, declaration or intent maps to; in code, the PAL a marker, mapped symbol or implemented stage comes from. */
export function definition(mapping: Mapping, path: string, at: Position): Span[] {
  const line = at.line + 1;
  const col = at.character + 1;
  if (mapping.workspace.files.some((file) => file.path === path)) {
    const reference = referenceAt(mapping, path, line, col);
    if (reference) return reference.targets.flatMap((target) => targetSpans(mapping, target));
    const reason = reasonAt(mapping, path, line, col);
    if (reason) return intentsNamed(mapping, reason.slug).map((intent) => palSpan(intent.file, intent.intent.pos, 2));
    const declaration = mapping.declarations.find((item) => item.file === path && item.node.pos.line === line);
    if (declaration?.symbol) return symbolSpans(mapping, declaration.symbol.file, declaration.symbol.id);
    const intent = mapping.intents.intents.find((item) => item.file === path && item.intent.pos.line === line);
    if (intent) return intent.points.map((point) => lineSpan(point.file, point.marker.line));
    for (const item of mapping.intents.intents) {
      const written = item.file === path ? item.intent.cases.find((candidate) => candidate.pos.line === line) : undefined;
      if (written) return item.cases.find((candidate) => candidate.name === written.name)?.tests.map((test) => lineSpan(test.file, test.line)) ?? [];
    }
    return [];
  }
  // A glossary entity's head: the code symbols it is.
  if (path === mapping.glossary.files.entities) {
    const entity = [...mapping.glossary.entities.values()].find((one) => one.declaredAt.line === line);
    return entity ? entity.symbols.flatMap((one) => symbolSpans(mapping, one.file, one.symbol)) : [];
  }

  const file = mapping.catalog.get(path);
  if (!file) return [];
  const marker = file.scan.markers.find((item) => item.line === line);
  if (marker?.kind === "intent") return intentsNamed(mapping, marker.name).map((intent) => palSpan(intent.file, intent.intent.pos, 2));
  if (marker?.kind === "anchor") return stagesOfAnchor(mapping, path, marker).map((reference) => palSpan(reference.file, reference.pos, reference.text.length));
  if (marker?.kind === "proof") {
    return marker.cases.flatMap((item) => intentsNamed(mapping, item.slug).flatMap((intent) => intent.intent.cases.filter((written) => written.name === item.case).map((written) => palSpan(intent.file, written.pos, 2))));
  }
  const symbol = innermost(file.scan.symbols.filter((item) => item.range.start.line === line));
  const declaration = symbol ? mapping.index.bySymbol.get(`${path}#${symbol.id}`) : undefined;
  if (declaration) return [palSpan(declaration.file, declaration.node.pos, declaration.node.type === "routine" ? "routine".length : 1)];
  return mapping.references
    .filter((reference) => reference.implementation?.state === "implemented" && reference.implementation.at.file === path && stageLines(mapping, reference).includes(line))
    .map((reference) => palSpan(reference.file, reference.pos, reference.text.length));
}

/** The reason slug under the cursor on a `^^` line. */
function reasonAt(mapping: Mapping, path: string, line: number, col: number): Reason | null {
  for (const intent of mapping.intents.intents) {
    if (intent.file !== path) continue;
    const found = intent.intent.reasons?.find((reason) => reason.pos.line === line && col >= reason.pos.col && col < reason.pos.col + reason.slug.length);
    if (found) return found;
  }
  return null;
}

function referenceAt(mapping: Mapping, path: string, line: number, col: number): ResolvedReference | null {
  return mapping.references.find((reference) => reference.file === path && reference.pos.line === line && col >= reference.pos.col && col < reference.pos.col + reference.text.length) ?? null;
}

function omissionAt(mapping: Mapping, path: string, line: number, col: number): { pos: Pos; file: string | null; fill: [number, number] | null } | null {
  const file = mapping.workspace.files.find((item) => item.path === path)!;
  const source = mapping.workspace.config?.sources.find((item) => item.alias === file.source) ?? null;
  const blocks = [palFileId(file, source), ...mapping.declarations.filter((item) => item.file === path && item.node.type === "routine").map((item) => item.id)];
  for (const block of blocks) {
    const found = omissionsOf(mapping, block).find((item) => item.pos.line === line && col >= item.pos.col && col < item.pos.col + 3);
    if (found) return found;
  }
  return null;
}

/** A stage's hover: what it names and in what state, its code, and the intents that govern that code. */
function referenceHover(mapping: Mapping, reference: ResolvedReference): string {
  const what = reference.role === "stage" && reference.kind ? `${reference.kind} stage` : reference.role;
  const state = reference.implementation ? (reference.implementation.state === "pending" ? `pending (${reference.implementation.reason})` : "implemented") : reference.state;
  const out = [`**\`${reference.text}\`** · ${what} · ${state}`];
  const site = stageSite(mapping.index, reference);
  const first = site?.ranges[0];
  if (site && first) {
    const start = Math.min(...site.ranges.map((range) => range.start.line));
    const end = Math.max(...site.ranges.map(lastLine));
    const fn = innermost(mapping.catalog.get(site.file)?.scan.symbols.filter((symbol) => (symbol.kind === "function" || symbol.kind === "method") && symbol.range.start.line <= start && end <= lastLine(symbol.range)) ?? []);
    out.push("", `\`${codeFile(mapping, site.file)}:${lines(start, end)}\`${fn ? ` in \`${fn.name}()\`` : ""}`, "", fenced(mapping, site.file, [start, end]));
    out.push("", governedBy(mapping, site.file, start));
  } else {
    for (const target of reference.targets) out.push("", targetText(mapping, target));
  }
  if (reference.state === "declared") out.push("", "PAL declares it; no code yet.");
  if (reference.hint) out.push("", `Did you mean \`${reference.hint}\`?`);
  if (reference.fix) out.push("", reference.fix);
  return out.join("\n");
}

function omissionHover(mapping: Mapping, omission: { file: string | null; fill: [number, number] | null }): string {
  if (omission.file === null) return "**omission fill** · no code yet";
  if (omission.fill === null) return `**omission fill** · \`${codeFile(mapping, omission.file)}\`\n\nnot known while a neighbouring stage is pending, or nothing is left out`;
  const [start, end] = omission.fill;
  return [`**omission fill** · \`${codeFile(mapping, omission.file)}:${lines(start, end)}\``, "", fenced(mapping, omission.file, omission.fill)].join("\n");
}

/** An intent's state, its enforcement points, the lines it governs and its proof cases. */
function intentHover(mapping: Mapping, intent: MappedIntent): string {
  const out = [`**\`[${intent.slug}]\`** · ${intent.state}`, "", intent.intent.text];
  out.push("", intent.points.length ? `enforcement points: ${intent.points.map((point) => `\`${codeFile(mapping, point.file)}:${point.marker.line}\``).join(", ")}` : `no marker yet: \`pal-intent: ${intent.marker}\``);
  if (intent.spans.length) out.push("", `governs: ${intent.spans.map((span) => `\`${codeFile(mapping, span.file)}:${lines(span.start, span.end)}\`${span.from === "derived" ? " (derived)" : ""}`).join(", ")}`);
  if (intent.cases.length) out.push("", ...intent.cases.map((item) => `- \`${item.name}\`${item.written ? "" : " (agent case)"}: ${item.tests.length ? `${item.tests.length} test${item.tests.length === 1 ? "" : "s"}` : "missing test"}`));
  return out.join("\n");
}

/** Hover in code: an intent marker's intent and its PAL line; an anchor's stages; a proof tag's cases. */
function markerHover(mapping: Mapping, path: string, marker: Marker): string {
  if (marker.kind === "intent") {
    const intents = intentsNamed(mapping, marker.name);
    if (!intents.length) return `**\`pal-intent: ${marker.name}\`** · PAL has no intent \`[${marker.name}]\``;
    // Its slots as PAL writes them, when it writes any: `{categories: tax} {entities: Invoice}`.
    const slots = (intent: (typeof intents)[number]) => slotsText(intent.intent.categories.map(({ name }) => name), intent.intent.entities.map(({ name }) => name));
    return intents.map((intent) => `**\`[${intent.slug}]\`** · ${intent.state} · \`${intent.file}:${intent.intent.pos.line}\`\n\n${slots(intent) ? `\`${slots(intent)}\`\n\n` : ""}${intent.intent.text}`).join("\n\n---\n\n");
  }
  if (marker.kind === "anchor") {
    const stages = stagesOfAnchor(mapping, path, marker);
    if (!stages.length) return `**\`pal-anchor: ${marker.name}\`** · named by no anchored stage (anchor_orphaned)`;
    return [`**\`pal-anchor: ${marker.name}\`**`, "", ...stages.map((reference) => `- stage of \`${mapping.index.declarations.get(reference.owner)?.qualifiedName ?? reference.owner}\` (\`${reference.file}:${reference.pos.line}\`) · ${reference.implementation?.state ?? reference.state}`)].join("\n");
  }
  return marker.cases
    .map((item) => {
      const intent = intentsNamed(mapping, item.slug)[0];
      const written = intent?.intent.cases.find((candidate) => candidate.name === item.case);
      return `**\`${item.slug}/${item.case}\`** · ${written ? `\`${intent!.file}:${written.pos.line}\`\n\n${written.text}` : intent ? "agent case" : `PAL has no intent \`[${item.slug}]\``}`;
    })
    .join("\n\n");
}

/** A declaration's hover: its rung, the symbol it covers with its signature, its implemented stages and governing intents. */
function declarationHover(mapping: Mapping, declaration: MappedDeclaration): string {
  const { node } = declaration;
  const rung = "rung" in node ? ` · ${node.rung}` : "";
  const out = [`**${node.type} \`${declaration.qualifiedName}\`**${rung}`, ""];
  const symbol = declaration.symbol ? mapping.index.symbol(declaration.symbol) : null;
  out.push(symbol
    ? `\`${codeFile(mapping, symbol.file)}:${lines(symbol.symbol.range.start.line, lastLine(symbol.symbol.range))}\` \`${signature(mapping, symbol.file, symbol.symbol)}\``
    : "declared: no code symbol yet");
  const stages = mapping.references.filter((reference) => reference.owner === declaration.id && (reference.role === "stage" || reference.role === "input"));
  if (stages.length) out.push("", `stages: ${stages.filter((reference) => reference.implementation?.state === "implemented").length}/${stages.length} implemented`);
  if (symbol) out.push("", governedBy(mapping, symbol.file, symbol.symbol.range.start.line));
  return out.join("\n");
}

function governedBy(mapping: Mapping, file: string, line: number): string {
  const governing = governingIntents(mapping, file, line);
  const local = governing.filter((item) => item.level === "declaration" || item.level === "span");
  const inherited = governing.length - local.length;
  const named = local.map((item) => `${item.slug} (${item.level === "span" ? "span" : "local"})`);
  if (!named.length && !inherited) return "governed by: no intent";
  return `governed by: ${[...named, ...(inherited ? [`${inherited} inherited`] : [])].join(" + ")}`;
}

function targetText(mapping: Mapping, target: Target): string {
  switch (target.kind) {
    case "declaration": {
      const symbol = target.symbol ? mapping.index.symbol(target.symbol) : null;
      return symbol ? `\`${codeFile(mapping, symbol.file)}:${symbol.symbol.range.start.line}\` \`${signature(mapping, symbol.file, symbol.symbol)}\`` : `\`${target.id}\``;
    }
    case "symbol": {
      const symbol = mapping.index.symbol({ file: target.file, id: target.id });
      return `\`${codeFile(mapping, target.file)}:${symbol?.symbol.range.start.line ?? 1}\`${symbol ? ` \`${signature(mapping, target.file, symbol.symbol)}\`` : ""}`;
    }
    case "anchor":
      return `\`pal-anchor: ${target.name}\` in \`${codeFile(mapping, target.file)}\``;
    case "module":
      return target.file ? `module \`${codeFile(mapping, target.file)}\`` : `module \`${target.pal}\``;
    case "import":
      return `imported in \`${codeFile(mapping, target.file)}\` from \`${target.module}\``;
    case "parameter":
      return `parameter \`${target.name}\``;
    case "assigned":
      return `assigned \`${target.name}\``;
    case "builtin":
      return `built-in \`${target.name}\``;
  }
}

/** A symbol's signature in a hover: the language plugin's `formatSignature`, else PAL's notation without defaults or `async`, a type after its kind. */
function signature(mapping: Mapping, file: string, symbol: CodeSymbol): string {
  const printed = printedSignature(mapping.index.adapterFor(file), symbol, { defaults: false, async: false });
  return symbol.kind === "function" || symbol.kind === "method" ? printed : `${symbol.kind} ${printed}`;
}

function targetSpans(mapping: Mapping, target: Target): Span[] {
  switch (target.kind) {
    case "declaration": {
      if (target.symbol) return symbolSpans(mapping, target.symbol.file, target.symbol.id);
      const declaration = mapping.index.declarations.get(target.id);
      return declaration ? [declarationSpan(declaration)] : [];
    }
    case "symbol":
      return symbolSpans(mapping, target.file, target.id);
    case "anchor":
      return (mapping.catalog.get(target.file)?.scan.markers ?? []).filter((marker) => marker.kind === "anchor" && marker.name === target.name).map((marker) => lineSpan(target.file, marker.line));
    case "module":
      return target.file ? [lineSpan(target.file, 1)] : target.pal ? [lineSpan(target.pal, 1)] : [];
    case "import": {
      const imported = mapping.catalog.get(target.file)?.scan.imports.find((item) => item.local === target.local);
      return [lineSpan(target.file, imported?.line ?? 1)];
    }
    default:
      return [];
  }
}

function symbolSpans(mapping: Mapping, file: string, id: string): Span[] {
  const symbol = mapping.index.symbol({ file, id });
  if (!symbol) return [];
  const start = { line: symbol.symbol.range.start.line - 1, character: symbol.symbol.range.start.col - 1 };
  return [{ path: file, start, end: start }];
}

function declarationSpan(declaration: MappedDeclaration): Span {
  return palSpan(declaration.file, declaration.node.pos, 1);
}

function intentsNamed(mapping: Mapping, slug: string): MappedIntent[] {
  return mapping.intents.intents.filter((intent) => intent.slug === slug);
}

/** The anchored stages that name this anchor of a file. */
function stagesOfAnchor(mapping: Mapping, path: string, marker: Marker): ResolvedReference[] {
  return mapping.references.filter((reference) => reference.targets.some((target) => target.kind === "anchor" && target.file === path && target.name === marker.name));
}

/** The lines of an implemented stage's code: its anchor's spans, or its call's lines. */
function stageLines(mapping: Mapping, reference: ResolvedReference): number[] {
  const site = stageSite(mapping.index, reference);
  if (!site || reference.kind === "anchored") return [];
  return site.ranges.flatMap((range) => Array.from({ length: lastLine(range) - range.start.line + 1 }, (_, index) => range.start.line + index));
}

function innermost(symbols: readonly CodeSymbol[]): CodeSymbol | null {
  return [...symbols].sort((a, b) => b.range.start.line - a.range.start.line || lastLine(a.range) - lastLine(b.range))[0] ?? null;
}

function fenced(mapping: Mapping, path: string, [start, end]: [number, number]): string {
  const lines = (mapping.workspace.tree.read(path)?.toString("utf8") ?? "").split(/\r?\n/);
  const last = Math.min(end, start + HOVER_LINES - 1);
  const shown = lines.slice(start - 1, last);
  if (last < end) shown.push(`… ${end - last} more lines`);
  const language = mapping.index.adapterFor(path)?.languageId ?? "";
  return ["```" + language, ...shown, "```"].join("\n");
}

/** `16-20`, or `11` for one line. */
function lines(start: number, end: number): string {
  return start === end ? `${start}` : `${start}-${end}`;
}

function rangeOf(pos: Pos, length: number): { start: Position; end: Position } {
  return { start: { line: pos.line - 1, character: pos.col - 1 }, end: { line: pos.line - 1, character: pos.col - 1 + length } };
}

function lineRange(line: number): { start: Position; end: Position } {
  return { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } };
}

function palSpan(path: string, pos: Pos, length: number): Span {
  return { path, ...rangeOf(pos, length) };
}

function lineSpan(path: string, line: number): Span {
  return { path, ...lineRange(line) };
}

/** An Outline entry of a PAL file, as LSP's `DocumentSymbol`: kinds are LSP's `SymbolKind` numbers. */
export interface PalSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: { start: Position; end: Position };
  selectionRange: { start: Position; end: Position };
  children: PalSymbol[];
}

/** LSP `SymbolKind`: Method 6, Field 8, Enum 10, Interface 11, Function 12, Constant 14, Boolean 17, Array 18, Key 20, EnumMember 22, Struct 23. */
const DECLARATION_KINDS = { class: 5, routine: 12, data: 23, protocol: 11, enum: 10 } as const;
const SYMBOL = { method: 6, field: 8, constant: 14, case: 17, flow: 18, rule: 20, member: 22, stage: 12 } as const;

/**
 * The Outline of a PAL file: its classes, routines and other declarations as their kinds; each rule named by its
 * wording with `[slug]` as detail, its cases under it; each flow under its routine, with its stages and the rules
 * between its stage lines. Selection ranges are on the names. `null` for a file that is no PAL file.
 */
export function documentSymbols(mapping: Mapping, path: string): PalSymbol[] | null {
  const file = mapping.workspace.files.find((item) => item.path === path);
  if (!file) return null;
  const parse = file.parse;
  const text = (mapping.workspace.tree.read(path)?.toString("utf8") ?? "").split(/\r?\n/);
  const end = (node: object, line: number) => {
    const last = Math.max(line, endOf(parse, node));
    return { line: last - 1, character: (text[last - 1] ?? "").length };
  };
  // The written name on a node's line, from its position on: its selection range; the node's start when not found.
  const named = (pos: Pos, name: string) => {
    const row = text[pos.line - 1] ?? "";
    const at = row.indexOf(name, pos.col - 1);
    const start = { line: pos.line - 1, character: at < 0 ? pos.col - 1 : at };
    return { start, end: { line: start.line, character: start.character + (at < 0 ? 0 : name.length) } };
  };
  const symbol = (node: { pos: Pos }, name: string, written: string, kind: number, children: PalSymbol[], detail?: string): PalSymbol => {
    const selectionRange = named(node.pos, written);
    return { name, ...(detail ? { detail } : {}), kind, range: { start: { line: node.pos.line - 1, character: node.pos.col - 1 }, end: end(node, node.pos.line) }, selectionRange, children };
  };
  const rule = (intent: Intent): PalSymbol => symbol(intent, intent.text || `[${intent.slug}]`, `[${intent.slug}`, SYMBOL.rule,
    intent.cases.map((item) => symbol(item, item.text || `[${item.name}]`, `[${item.name}]`, SYMBOL.case, [], `[${item.name}]`)), `[${intent.slug}]`);
  const items = (list: readonly Item[], inClass: boolean): PalSymbol[] => list.flatMap((item): PalSymbol[] => {
    switch (item.type) {
      case "intent":
        return [rule(item)];
      case "routine": case "class": case "data": case "protocol": case "enum":
        return [symbol(item, item.name, item.name, item.type === "routine" && inClass ? SYMBOL.method : DECLARATION_KINDS[item.type],
          items(item.body ?? [], item.type === "class"), item.type === "routine" ? `routine` : item.type)];
      case "field":
        return [symbol(item, item.name, item.name, SYMBOL.field, [])];
      case "constant":
        return [symbol(item, item.name, item.name, SYMBOL.constant, [])];
      case "member":
        return [symbol(item, item.name, item.name, SYMBOL.member, [])];
      case "statement": {
        if (item.expression?.type !== "flow") return [];
        const flow = item.expression;
        // The input is a stage only when it is called (`load(id)|...`), as `context` lists them.
        const stages = [...(flow.input.type === "ref" && flow.input.args !== null ? [flow.input] : []), ...flow.stages]
          .flatMap((stage) => stage.type === "ref" ? [symbol(stage, stage.text, stage.text, SYMBOL.stage, [])] : []);
        const children = [...stages, ...flow.intents.map(rule)].sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
        const name = flowText(file, item.pos.line, flow);
        // Selected on its input, the flow's first written name.
        return [symbol(item, name, flow.input.type === "ref" ? flow.input.text : "", SYMBOL.flow, children)];
      }
      default:
        return [];
    }
  });
  return items(parse.file.items, false);
}

/** A code lens: where it sits, its words, and the command a click runs with its arguments. */
export interface Lens {
  range: { start: Position; end: Position };
  title: string;
  command: string;
  arguments: unknown[];
}

/** What a rule's lens says from the record: the saved standing and changes, by slug, as `decisions --json` gives them. */
export interface SavedRule {
  standing: "agreed" | "proposed";
  changed?: boolean;
  doubt: boolean;
}

/** The most characters of a rule's wording a lens shows. */
const LENS_WORDS = 60;
/** The same words, ignoring spacing, case and a closing full stop: a marker's comment that repeats its rule. */
const sameWords = (a: string, b: string) => {
  const plain = (text: string) => text.replace(/\s+/g, " ").trim().replace(/\.$/, "").toLowerCase();
  return plain(a) === plain(b);
};

/**
 * The code lenses of a file, from the mapping of its buffer and the saved states of its rules: above a `pal-intent:`
 * marker its rule's words, tests and state (Show in Decisions); above a `pal-proof:` tag the rule and case it proves
 * (opens the case); in PAL, above a rule where it is marked, its tests and state (opens its first marker), and on line 1
 * the code file it covers and its number of rules (opens that file). Places in the arguments are absolute under `root`.
 */
export function codeLenses(mapping: Mapping, path: string, root: string, saved: ReadonlyMap<string, SavedRule> | null): Lens[] {
  const at = (line: number) => ({ start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } });
  const absolute = (file: string, line: number, endLine = line) => ({ path: join(root, file), line, endLine });
  const cut = (text: string) => text.length > LENS_WORDS ? `${text.slice(0, LENS_WORDS - 3).trimEnd()}...` : text;
  const parseOf = (file: string) => mapping.workspace.files.find((item) => item.path === file)?.parse;
  const block = (intent: MappedIntent) => {
    const parse = parseOf(intent.file);
    return absolute(intent.file, intent.intent.pos.line, parse ? Math.max(intent.intent.pos.line, endOf(parse, intent.intent)) : intent.intent.pos.line);
  };
  const markers = (intent: MappedIntent) => [...new Map(intent.points.map(({ file, marker }) => {
    const last = marker.span ? marker.span.end.line - (marker.span.end.col === 1 ? 1 : 0) : marker.line;
    return [`${file}:${marker.line}`, { file, line: marker.line, endLine: Math.max(marker.line, last) }] as const;
  })).values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  // The words of a rule's state, as every view says them; tests as "n/m tests".
  const facts = (intent: MappedIntent) => {
    const tests = testsOf(intent);
    const state = saved?.get(intent.slug);
    return [...(tests ? [`${tests} tests`] : []), ...(state?.standing === "proposed" ? ["proposed"] : []), ...(state?.changed ? ["code changed"] : []),
      ...(state?.doubt ? ["doubt"] : []), ...(!tests && !intent.under.length ? ["no test"] : [])];
  };
  const lenses: Lens[] = [];
  const palFile = mapping.workspace.files.find((item) => item.path === path);
  if (palFile) {
    const own = mapping.intents.intents.filter((intent) => intent.file === path);
    const covered = palFile.covers;
    lenses.push({ range: at(1), title: [covered ? `covers ${covered}` : null, `${own.length} ${own.length === 1 ? "intent" : "intents"}`].filter(Boolean).join(" · "),
      command: covered ? "pal.open" : "", arguments: covered ? [{ label: covered, pal: absolute(path, 1), code: absolute(covered, 1) }] : [] });
    for (const intent of own) {
      const places = markers(intent);
      const where = places.length ? `marked at ${places.length} ${places.length === 1 ? "place" : "places"}`
        : intent.under.length ? `served by ${intent.under.length} ${intent.under.length === 1 ? "intent" : "intents"}` : "not marked in code";
      const first = places[0];
      lenses.push({ range: at(intent.intent.pos.line), title: [where, ...facts(intent)].join(" · "),
        ...(first ? { command: "pal.open", arguments: [{ label: `[${intent.slug}]`, pal: block(intent), code: absolute(first.file, first.line, first.endLine), expect: { marker: intent.slug } }] }
          : { command: "pal.showInDecisions", arguments: [{ slug: intent.slug, root }] }) });
    }
    return lenses;
  }
  const file = mapping.catalog.get(path);
  for (const marker of file?.scan.markers ?? []) {
    if (marker.kind === "intent") {
      const intent = intentsNamed(mapping, marker.name)[0];
      if (!intent) continue;
      // The marker's own comment already shows the rule's words on the next line: the lens adds only what it does not.
      const added = facts(intent);
      const shown = added.length > 0 && Boolean(intent.intent.text) && sameWords(marker.text ?? "", intent.intent.text);
      lenses.push({ range: at(marker.line), title: [...(shown ? [] : [cut(intent.intent.text || `[${intent.slug}]`)]), ...added].join(" · "),
        command: "pal.showInDecisions", arguments: [{ slug: intent.slug, root }] });
    } else if (marker.kind === "proof") {
      for (const item of marker.cases) {
        const intent = intentsNamed(mapping, item.slug)[0];
        const written = intent?.intent.cases.find((one) => one.name === item.case);
        if (!intent) continue;
        const parse = parseOf(intent.file);
        const pal = written ? absolute(intent.file, written.pos.line, parse ? Math.max(written.pos.line, endOf(parse, written)) : written.pos.line) : block(intent);
        lenses.push({ range: at(marker.line), title: `proves ${cut(intent.intent.text || `[${intent.slug}]`)} / ${written?.text ? cut(written.text) : item.case}`,
          command: "pal.open", arguments: [{ label: `${item.slug}/${item.case}`, pal, code: absolute(path, marker.line), expect: { proof: `${item.slug}/${item.case}` } }] });
      }
    }
  }
  return lenses;
}
