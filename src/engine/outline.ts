import type { CodeSymbol, SymbolKind } from "../language/contract.js";
import type { Declaration, Item, Param, Omission, Rung } from "../parser/ast.js";
import { rungOf } from "../parser/rungs.js";
import { coverage } from "./check.js";
import type { MappedDeclaration } from "./declarations.js";
import { codeFile, printedSignature } from "./ids.js";
import type { IntentState, MappedIntent } from "./intents.js";
import type { Mapping } from "./mapping.js";
import { declaredOutside } from "../language/scope.js";
import { ownerElsewhere } from "./scope.js";
import type { WorkspaceFile } from "./workspace.js";

/** An intent as the outline shows it: its state, and `covered/total` for a proven intent. */
export interface OutlineIntent {
  slug: string;
  state: IntentState;
  coverage: string | null;
}

/** A block declaration; `name` is qualified, `Class.method`, so nesting is kept in a flat list. */
export interface OutlineDecl {
  kind: Declaration["type"];
  name: string;
  /** The name and parameters as PAL writes them, without the return type. */
  signature: string;
  rung: Rung;
  /** Calls of its flows that the code performs, of all the calls its flows check. */
  implemented: number;
  total: number;
  intents: OutlineIntent[];
}

export interface OutlineFile {
  pal: string;
  /** The covered real file, `@<alias>/…`; `null` when it covers nothing. */
  covers: string | null;
  /** Its module-level intents. */
  intents: OutlineIntent[];
  decls: OutlineDecl[];
}

/** One source and its PAL files; the workspace map has `alias` `null`. */
export interface OutlineSource {
  alias: string | null;
  language: string | null;
  /** Set when the source has several languages. */
  languages?: string[];
  path: string | null;
  files: OutlineFile[];
}

const BLOCKS = new Set<Item["type"]>(["routine", "class", "data", "enum", "protocol"]);

/** `pal-cli outline`: per source, its PAL files with what they cover, their declarations and intents. `keep` selects the PAL files. */
export function outline(mapping: Mapping, keep: (file: WorkspaceFile) => boolean = () => true): OutlineSource[] {
  const attached = attachedIntents(mapping);
  const groups: OutlineSource[] = [];
  const workspace = mapping.workspace.files.filter((file) => file.source === null && keep(file));
  if (workspace.length) groups.push({ alias: null, language: null, path: null, files: workspace.map((file) => outlineFile(mapping, file, attached)) });
  for (const source of mapping.workspace.config?.sources ?? []) {
    const files = mapping.workspace.files.filter((file) => file.source === source.alias && keep(file));
    if (files.length) groups.push({ alias: source.alias, language: source.language, ...(source.languages.length > 1 ? { languages: source.languages } : {}), path: source.path, files: files.map((file) => outlineFile(mapping, file, attached)) });
  }
  return groups;
}

function outlineFile(mapping: Mapping, file: WorkspaceFile, attached: ReadonlyMap<Item, MappedIntent[]>): OutlineFile {
  const declarations = mapping.declarations.filter((declaration) => declaration.file === file.path && BLOCKS.has(declaration.node.type));
  const own = mapping.intents.intents.filter((intent) => intent.file === file.path && intent.intent.attachment.kind === "owner" && !mapping.index.declarations.has(intent.block));
  return {
    pal: file.path,
    covers: file.covers ? codeFile(mapping, file.covers) : null,
    intents: own.map(intentOf),
    decls: declarations.map((declaration) => outlineDecl(mapping, declaration, attached)),
  };
}

function outlineDecl(mapping: Mapping, declaration: MappedDeclaration, attached: ReadonlyMap<Item, MappedIntent[]>): OutlineDecl {
  const node = declaration.node as Declaration;
  const calls = mapping.references.filter((reference) => reference.owner === declaration.id && reference.call && (reference.role === "input" || reference.role === "stage"));
  const inBlock = mapping.intents.intents.filter((intent) => intent.block === declaration.id);
  return {
    kind: node.type,
    name: declaration.qualifiedName,
    signature: palSignature(node),
    rung: rungOf(node.body),
    implemented: calls.filter((reference) => reference.implementation?.state === "implemented").length,
    total: calls.length,
    intents: [...(attached.get(node) ?? []), ...inBlock].map(intentOf),
  };
}

function intentOf(intent: MappedIntent): OutlineIntent {
  return { slug: intent.slug, state: intent.state, coverage: coverage(intent) };
}

/** The intents written above a declaration, by the declaration they attach to. */
function attachedIntents(mapping: Mapping): Map<Item, MappedIntent[]> {
  const found = new Map<Item, MappedIntent[]>();
  for (const intent of mapping.intents.intents) {
    const attachment = intent.intent.attachment;
    if (attachment.kind !== "item") continue;
    const owner = mapping.index.declarations.get(intent.block)?.node;
    const items = owner && "body" in owner ? (owner.body ?? []) : (mapping.workspace.files.find((file) => file.path === intent.file)?.parse.file.items ?? []);
    const item = items[attachment.index];
    if (item) found.set(item, [...(found.get(item) ?? []), intent]);
  }
  return found;
}

/** `register(email, password)`; a declaration without parameters is its name. */
export function palSignature(node: Declaration): string {
  if (node.type !== "routine") return node.name;
  const returns = node.returns === null ? "" : node.returns.type === "omission" ? " -> ..." :
    node.returns.type === "type" ? ` -> ${node.returns.alternatives.map((item) => item.text).join(" or ")}` : " -> ?";
  return `${node.name}(${node.params.map(paramText).join(", ")})${returns}`;
}

function paramText(param: Param | Omission): string {
  if (param.type === "omission") return "...";
  const type = param.valueType === null ? "" : param.valueType.type === "type" ? `: ${param.valueType.alternatives.map((item) => item.text).join(" or ")}` : param.valueType.type === "runtime" ? ": ?" : ": ...";
  const fallback = param.default === null ? "" : param.default.type === "ref" ? ` = ${param.default.text}` : param.default.type === "literal" ? ` = ${param.default.value}` : " = ...";
  return `${param.name}${type}${fallback}`;
}

/**
 * The real-code symbol tree of one catalogued file (`outline --code`); `name` is the symbol id, qualified within the file.
 * `owner`: for a routine declared in this file whose type (`@owner`) is declared in another file of its scope, that
 * type's id and place (`path:line`).
 */
export interface CodeOutlineFile {
  file: string;
  symbols: { kind: SymbolKind; name: string; range: [number, number]; signature: string; public: boolean; owner?: { name: string; at: string } }[];
}

/** `pal-cli outline --code`: the symbols of the catalogued non-test files `keep` selects. */
export function outlineCode(mapping: Mapping, keep: (path: string) => boolean = () => true): CodeOutlineFile[] {
  return [...mapping.catalog.values()]
    .filter((file) => !file.test && keep(file.path))
    .map((file) => ({
      file: codeFile(mapping, file.path),
      symbols: underOwners(file.scan.symbols).map((symbol, _at, all) => {
        const owner = symbol.parent !== null && !idsOf(all).has(symbol.parent) ? ownerElsewhere(mapping.index, file, symbol.parent) : null;
        return { kind: symbol.kind, name: symbol.id, range: [symbol.range.start.line, symbol.range.end.line] as [number, number], signature: printedSignature(mapping.index.adapterFor(file.path), symbol), public: symbol.public,
          ...(owner ? { owner: { name: owner.symbol.id, at: `${codeFile(mapping, owner.file)}:${owner.symbol.range.start.line}` } } : {}) };
      }),
    }));
}

const symbolIds = new WeakMap<readonly CodeSymbol[], ReadonlySet<string>>();
function idsOf(symbols: readonly CodeSymbol[]): ReadonlySet<string> {
  let ids = symbolIds.get(symbols);
  if (!ids) symbolIds.set(symbols, (ids = new Set(symbols.map((symbol) => symbol.id))));
  return ids;
}

/**
 * A file's symbols in the order outline prints them: as scanned, but a routine declared outside its type (`@owner`)
 * under that type when the type is in the file, after what the type holds. Unchanged for a file with none.
 */
function underOwners(symbols: readonly CodeSymbol[]): readonly CodeSymbol[] {
  const byId = new Map(symbols.map((symbol) => [symbol.id, symbol]));
  if (!symbols.some((symbol) => declaredOutside(byId, symbol))) return symbols;
  const children = new Map<string, CodeSymbol[]>();
  for (const symbol of symbols) if (symbol.parent !== null && byId.has(symbol.parent)) children.set(symbol.parent, [...children.get(symbol.parent) ?? [], symbol]);
  const out: CodeSymbol[] = [];
  const visit = (symbol: CodeSymbol): void => {
    out.push(symbol);
    for (const child of children.get(symbol.id) ?? []) visit(child);
  };
  for (const symbol of symbols) if (symbol.parent === null || !byId.has(symbol.parent)) visit(symbol);
  return out;
}


