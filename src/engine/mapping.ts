import { posix } from "node:path";
import type { Source } from "../config/config.js";
import type { CodeSymbol, ImportAlias, LanguageAdapter } from "../language/contract.js";
import { type Diagnostic, fileDiagnostic } from "../model/codes.js";
import { buildCatalog, type Catalog, type CatalogFile } from "./catalog.js";
import { checkConformance, type Finding, type OrphanedAnchor } from "./conformance.js";
import { mapDeclarations, type MappedDeclaration, type SymbolRef } from "./declarations.js";
import { refusalsOf } from "./refusals.js";
import { buildGlossary, type Glossary, type SlotUse, unknownSlotNames } from "./glossary.js";
import { type IntentMapping, mapIntents } from "./intents.js";
import { palNoteProblems, palNotes } from "./pal-notes.js";
import { type ResolvedReference, resolveFile } from "./resolve.js";
import type { ScanCache } from "./scans.js";
import { mapPath, type Workspace, type WorkspaceFile } from "./workspace.js";

/** A PAL file with what resolution needs around it. */
export interface PalFileContext {
  file: WorkspaceFile;
  /** `@backend/auth/register.pal`; the repository path for a file of no single source. */
  id: string;
  source: Source | null;
  adapter: LanguageAdapter | null;
  /** The catalogued file it covers. */
  covered: CatalogFile | null;
}

/** Lookup tables over the catalog and every PAL file, built once per mapping. */
export interface MappingIndex {
  catalog: Catalog;
  sources: ReadonlyMap<string, Source>;
  /** Each source's primary adapter, by alias. A file's own adapter is `adapterFor(path)`. */
  adapters: ReadonlyMap<string, LanguageAdapter | null>;
  /** The adapter that reads a real file: its source's language for its extension; `null` outside every source. */
  adapterFor(path: string): LanguageAdapter | null;
  /** Every adapter of a source, primary first. */
  adaptersOf(alias: string): readonly LanguageAdapter[];
  declarations: ReadonlyMap<string, MappedDeclaration>;
  /** By parent declaration id, or by PAL file id for top-level declarations. */
  childDeclarations: ReadonlyMap<string, readonly MappedDeclaration[]>;
  /** Top-level declarations of every PAL file of a source, by source alias, then name. */
  topDeclarations: ReadonlyMap<string, ReadonlyMap<string, readonly MappedDeclaration[]>>;
  /** Top-level symbols of every non-test file of a source, by source alias, then name. */
  topSymbols: ReadonlyMap<string, ReadonlyMap<string, readonly { file: string; symbol: CodeSymbol }[]>>;
  /** By `<file>#<symbol id>`. */
  childSymbols: ReadonlyMap<string, readonly CodeSymbol[]>;
  /** The declaration a symbol is mapped from, by `<file>#<symbol id>`. */
  bySymbol: ReadonlyMap<string, MappedDeclaration>;
  /** The PAL file covering a real file, by its repository path. */
  coveringPal: ReadonlyMap<string, PalFileContext>;
  /** Module PAL files and package maps by `<alias>:<module path>`, for modules with no code yet. */
  palByModule: ReadonlyMap<string, PalFileContext>;
  /** The import aliases each source's adapters read from the project's configuration, by source alias. */
  importAliases: ReadonlyMap<string, readonly ImportAlias[]>;
  /** The map of a PAL folder (`pal/backend/auth`): its `_map.pal`, or the older `__init__.pal` when only that exists. */
  mapIn(dir: string): string;
  symbol(ref: SymbolRef): { file: string; symbol: CodeSymbol } | null;
}

export interface Mapping {
  workspace: Workspace;
  catalog: Catalog;
  /** The lookup tables resolution used, for views and drafting over the same mapping. */
  index: MappingIndex;
  /** Every declaration, constant, field and enum member of every PAL file, in file then written order. */
  declarations: MappedDeclaration[];
  /** Every reference of every PAL file, in file then written order, with its implementation state when conformance checks it. */
  references: ResolvedReference[];
  /**
   * The workspace's diagnostics, then marker and note problems of the catalog, then those of the notes in PAL files, then `E202` and `E204`–`E207`, then
   * `E213`, then `E301`–`E307`, then `W601`, then `E201`, `E4xx` and `E5xx`, then `E406` and `E407`.
   */
  diagnostics: Diagnostic[];
  /** The declaration and module problems behind `E304`–`E307`, in diagnostic order. */
  findings: Finding[];
  /** The anchors behind `W601`. */
  orphanedAnchors: OrphanedAnchor[];
  /** Every intent with its state, enforcement points, governed spans and proof tests; the markers and cases behind `E404` and `E501`. */
  intents: IntentMapping;
  /** The project's categories, domains and entities (`pal/_categories.pal`, `_domains.pal`, `_entities.pal`). */
  glossary: Glossary;
}

/**
 * The mapping: the catalog, each declaration's symbol, every
 * reference resolved by its kind with its state,
 * conformance, and intents against their markers and proof tags
 *. Codes of every mode are reported; commands filter.
 * Files `scans` holds a scan of are not scanned again.
 */
export function buildMapping(workspace: Workspace, scans?: ScanCache): Mapping {
  const catalog = declaredRefusals(workspace, buildCatalog(workspace, scans));
  const diagnostics: Diagnostic[] = [...workspace.diagnostics];
  for (const file of catalog.values()) {
    for (const found of file.scan.problems) diagnostics.push(fileDiagnostic(found.code, file.path, found.line, found.col, found.message));
  }
  // The problems of the notes written in PAL files, after those of the notes in code.
  diagnostics.push(...palNoteProblems(workspace));

  const sources = new Map((workspace.config?.sources ?? []).map((source) => [source.alias, source]));
  const contexts = workspace.files.map((file): PalFileContext => {
    const source = file.source ? (sources.get(file.source) ?? null) : null;
    return {
      file,
      id: palFileId(file, source),
      source,
      adapter: source ? ((file.covers ? workspace.sourceAdapters.get(source.alias)?.forPath(file.covers) : null) ?? workspace.adapters.get(source.alias) ?? null) : null,
      covered: file.covers ? (catalog.get(file.covers) ?? null) : null,
    };
  });

  const resolutionDiagnostics: Diagnostic[] = [];
  const declarations = contexts.flatMap((context) => mapDeclarations(context, resolutionDiagnostics));
  const index = buildIndex(workspace, catalog, sources, contexts, declarations);
  const resolved = contexts.flatMap((context) => resolveFile(context, index, resolutionDiagnostics));
  const glossary = buildGlossary(workspace.glossary ?? {}, index);
  resolutionDiagnostics.push(...glossary.diagnostics);
  const conformanceDiagnostics: Diagnostic[] = [];
  const findings: Finding[] = [];
  const orphanedAnchors: OrphanedAnchor[] = [];
  const references = checkConformance(index, contexts, declarations, resolved, conformanceDiagnostics, findings, orphanedAnchors);
  const intentDiagnostics: Diagnostic[] = [];
  const intents = mapIntents(index, contexts, declarations, references, intentDiagnostics);
  const slotDiagnostics = unknownSlotNames(slotUses(intents, catalog, workspace), glossary.glossary);
  return {
    workspace,
    catalog,
    index,
    declarations,
    references,
    diagnostics: [...diagnostics, ...resolutionDiagnostics, ...conformanceDiagnostics, ...intentDiagnostics, ...slotDiagnostics],
    findings,
    orphanedAnchors,
    intents,
    glossary: glossary.glossary,
  };
}

/**
 * Every name written in a slot that the glossary must hold: each intent's in PAL, each note's, and each intent marker's
 * of a key its intent does not write in PAL (one PAL writes is checked there, once).
 */
function slotUses(intents: IntentMapping, catalog: Catalog, workspace: Workspace): SlotUse[] {
  const uses: SlotUse[] = [];
  const keys = ["categories", "entities"] as const;
  const inPal = new Map<string, Set<string>>();
  for (const { intent, file } of intents.intents) {
    for (const key of keys) {
      if (intent[key].length) inPal.set(intent.slug, new Set([...(inPal.get(intent.slug) ?? []), key]));
      for (const { name, pos } of intent[key]) uses.push({ key, name, file, line: pos.line, col: pos.col, what: `\`[${intent.slug}]\`` });
    }
  }
  for (const file of catalog.values()) {
    const inCode: SlotUse[] = [];
    for (const marker of file.scan.markers) {
      if (marker.kind !== "intent") continue;
      for (const key of keys) {
        if (inPal.get(marker.name)?.has(key)) continue;
        for (const name of marker[key] ?? []) inCode.push({ key, name, file: file.path, line: marker.line, col: 1, what: `\`pal-intent: ${marker.name}\`` });
      }
    }
    for (const note of file.scan.notes ?? []) {
      for (const key of keys) {
        for (const name of note[key] ?? []) inCode.push({ key, name, file: file.path, line: note.position.line, col: note.position.col, what: `The note \`[${note.tags.join(", ")}]\`` });
      }
    }
    uses.push(...inCode.sort((a, b) => a.line - b.line || a.col - b.col));
  }
  // The notes written in PAL files, by file and line, as a note in code is checked.
  for (const note of palNotes(workspace)) {
    for (const key of keys) {
      for (const name of note[key] ?? []) uses.push({ key, name, file: note.file, line: note.line, col: note.col, what: `The note \`[${note.tags.join(", ")}]\`` });
    }
  }
  return uses;
}

/** `@backend/auth/register.pal`; the repository path for a file of no single source. */
export function palFileId(file: Pick<WorkspaceFile, "path">, source: Pick<Source, "alias" | "pal"> | null): string {
  return source ? `@${source.alias}/${file.path.slice(source.pal.length + 1)}` : file.path;
}

function buildIndex(
  workspace: Workspace,
  catalog: Catalog,
  sources: ReadonlyMap<string, Source>,
  contexts: readonly PalFileContext[],
  declarations: readonly MappedDeclaration[],
): MappingIndex {
  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
  const contextOf = new Map(contexts.map((context) => [context.file.path, context]));
  const childDeclarations = new Map<string, MappedDeclaration[]>();
  const topDeclarations = new Map<string, Map<string, MappedDeclaration[]>>();
  const bySymbol = new Map<string, MappedDeclaration>();
  for (const declaration of declarations) {
    const context = contextOf.get(declaration.file)!;
    push(childDeclarations, declaration.parent ?? context.id, declaration);
    if (declaration.parent === null && context.source) push(nested(topDeclarations, context.source.alias), declaration.node.name, declaration);
    if (declaration.symbol) bySymbol.set(`${declaration.symbol.file}#${declaration.symbol.id}`, declaration);
  }

  const topSymbols = new Map<string, Map<string, { file: string; symbol: CodeSymbol }[]>>();
  const childSymbols = new Map<string, CodeSymbol[]>();
  for (const file of catalog.values()) {
    for (const symbol of file.scan.symbols) {
      if (symbol.parent !== null) push(childSymbols, `${file.path}#${symbol.parent}`, symbol);
      else if (!file.test) push(nested(topSymbols, file.source), symbol.name, { file: file.path, symbol });
    }
  }

  const coveringPal = new Map<string, PalFileContext>();
  const palByModule = new Map<string, PalFileContext>();
  for (const context of contexts) {
    if (context.file.covers && !coveringPal.has(context.file.covers)) coveringPal.set(context.file.covers, context);
    if (!context.source || (context.file.role !== "module" && context.file.role !== "package")) continue;
    const within = context.file.path.slice(context.source.pal.length + 1);
    const module = context.file.role === "package" ? posix.dirname(within) : within.slice(0, -".pal".length);
    palByModule.set(`${context.source.alias}:${module}`, context);
  }

  // Path aliases (tsconfig paths): read once per source, by the adapters that declare the hook.
  const importAliases = new Map<string, readonly ImportAlias[]>();
  const read = (path: string) => { try { return workspace.tree.read(path)?.toString("utf8") ?? null; } catch { return null; } };
  for (const source of sources.values()) {
    const found = (workspace.sourceAdapters.get(source.alias)?.all ?? []).flatMap((adapter) => { try { return adapter.importAliases?.(read, source.path) ?? []; } catch { return []; } });
    if (found.length) importAliases.set(source.alias, found);
  }

  return {
    catalog,
    sources,
    importAliases,
    adapters: workspace.adapters,
    adapterFor(path) {
      const alias = catalog.get(path)?.source ?? workspace.config?.sources.find((one) => one.path === "." || path.startsWith(`${one.path}/`))?.alias;
      return alias === undefined ? null : (workspace.sourceAdapters.get(alias)?.forPath(path) ?? null);
    },
    adaptersOf: (alias) => workspace.sourceAdapters.get(alias)?.all ?? [],
    declarations: byId,
    childDeclarations,
    topDeclarations,
    topSymbols,
    childSymbols,
    bySymbol,
    coveringPal,
    palByModule,
    mapIn: (dir) => mapPath(dir, (path) => contextOf.has(path)),
    symbol(ref) {
      const symbol = catalog.get(ref.file)?.scan.symbols.find((candidate) => candidate.id === ref.id);
      return symbol ? { file: ref.file, symbol } : null;
    },
  };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function nested<K, V>(map: Map<K, Map<string, V[]>>, key: K): Map<string, V[]> {
  let inner = map.get(key);
  if (!inner) map.set(key, (inner = new Map()));
  return inner;
}

/**
 * The calls to functions the project declares as refusals (`[survey] refusals = ["error"]`): a refusal returned as a
 * value is no raise, so these call sites join the file's refusals with kind `value`, in memory only (the scan cache
 * keeps the plugin's).
 */
function declaredRefusals(workspace: Workspace, catalog: Catalog): Catalog {
  const names = new Set(workspace.config?.survey?.refusals ?? []);
  if (!names.size) return catalog;
  const out = new Map(catalog);
  for (const [path, file] of catalog) {
    if (file.test) continue;
    const sites = file.scan.referenceSites.filter((site) => site.call && names.has(site.text.split(".").at(-1)!.replace(/\W.*$/, "")));
    if (!sites.length) continue;
    const text = workspace.tree.read(path)?.toString("utf8").split(/\r?\n/) ?? [];
    const lines = new Set(refusalsOf(file.scan).map(({ line }) => line));
    const added = sites.filter((site) => !lines.has(site.position.line)).map((site) => ({ in: site.in, line: site.position.line, text: (text[site.position.line - 1] ?? site.text).trim(), kind: "value" as const }));
    if (added.length) out.set(path, { ...file, scan: { ...file.scan, refusals: [...(file.scan.refusals ?? []), ...added] } });
  }
  return out;
}
