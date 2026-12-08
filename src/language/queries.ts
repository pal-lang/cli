import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Node, Query, QueryCapture } from "web-tree-sitter";
import type {
  AdapterSpec,
  CodeSymbol,
  ComponentFormat,
  ComponentBinding,
  ComponentReference,
  ConditionSite,
  Feature,
  FileScan,
  Grammar,
  GrammarSource,
  ImportedName,
  LanguageAdapter,
  LanguageHost,
  NativeComponent,
  Param,
  Range,
  ReferenceSite,
  RefusalKind,
  ShapeToken,
  SpanLayout,
  SymbolKind,
  TestGroup,
  TestUnit,
} from "./contract.js";
import type { NeededPlugins } from "@pal-lang/sdk";
import { CAPTURES, REFUSAL_KINDS } from "@pal-lang/sdk/lang";
import { BLOCK_OPENERS, CALL, COMMENT_NODES, CONDITION_FIELD, defaultImportedModule as importedModule, defaultImportLocal as importLocal, defaultPackageOf as packageOf, defaultSelfTypes as selfTypes, IDENTIFIER, LANG_DEFAULTS, leftToDefault, MEMBER_ACCESS, MEMBER_KINDS, MODULE_SCOPE, MODULE_SEPARATORS, MODULES_BY_PATH, NUMBER_LITERAL, OPERATORS, PARAMETER_MARKS, RUNNER_NAME, TEST_ID, TEST_SEPARATOR, TYPE_ARGUMENTS } from "@pal-lang/sdk/lang";
import { hashEachLine } from "./hash.js";
import { interpolates, literalText } from "./literals.js";
import { bareParameter, holdsName, namesOf, plainAccess, rewriteTitle } from "./names.js";

/** PAL's capture names. A capture starting with `_` is the author's own, for predicates. */

const KNOWN = new Set<string>(CAPTURES);
/** The property a `@refusal` pattern states its kind by (`(#set! refusal.kind "value")`); without it, `raise`. */
const REFUSAL_KIND = "refusal.kind";
/** When several patterns give one name different kinds, the first of these wins: a name bound to a function is a function. */
const RANK: readonly SymbolKind[] = ["function", "method", "class", "interface", "enum", "type", "enum_member", "field", "variable"];
const CALLABLE = new Set<SymbolKind>(["function", "method"]);
/**
 * What holds a symbol by containment: the kinds that own members in the language (the spec's `memberKinds`, else core's
 * default), whose routines are methods and whose bindings are fields; and those with the routines, around a nested one.
 */
const ownership = new WeakMap<AdapterSpec, { containers: ReadonlySet<string>; parents: ReadonlySet<string> }>();
function ownershipOf(spec: AdapterSpec): { containers: ReadonlySet<string>; parents: ReadonlySet<string> } {
  let found = ownership.get(spec);
  if (!found) {
    const containers = new Set<string>(spec.memberKinds ?? MEMBER_KINDS);
    ownership.set(spec, (found = { containers, parents: new Set([...containers, ...CALLABLE]) }));
  }
  return found;
}
const VALUED = new Set<SymbolKind>(["field", "variable", "enum_member", "type"]);

/**
 * The facts a plugin leaves to the contract's defaults: those its spec left (`defaulted`, set when core builds the
 * adapter from a spec), else, for an adapter a factory built, those of the defaults table the adapter leaves undefined.
 */
export function defaultedFacts(adapter: LanguageAdapter): readonly string[] {
  if (adapter.defaulted) return adapter.defaulted;
  const own = adapter as unknown as Record<string, unknown>;
  return LANG_DEFAULTS.map(({ fact }) => fact).filter((fact) => !fact.includes(".") && !fact.includes("[") && own[fact] === undefined)
    .concat(adapter.comments === undefined ? ["layout.comments"] : []);
}

/** Builds the adapter a spec describes, with the host's runtime. */
export async function adapterFromSpec(spec: AdapterSpec, host: LanguageHost): Promise<LanguageAdapter> {
  const queryText = spec.queries instanceof URL ? readFileSync(fileURLToPath(spec.queries), "utf8") : spec.queries;
  const sources: Record<string, GrammarSource> = isGrammar(spec.grammar) ? Object.fromEntries(spec.fileExtensions.map((ext) => [ext, spec.grammar as GrammarSource])) : spec.grammar;
  // Compiling a query takes over 100 ms for a large grammar, so each grammar's
  // query is compiled on its first scan: a run whose scans are all cached, or
  // a project with no file of that grammar, never pays for it.
  const captured = captureNamesOf(queryText);
  checkCaptures(captured, spec.languageId);
  const loaded = new Map<GrammarSource, { grammar: Grammar; readonly query: Query }>();
  const grammars: Record<string, { grammar: Grammar; readonly query: Query }> = {};
  for (const ext of spec.fileExtensions) {
    const source = sources[ext];
    if (source === undefined) throw new Error(`${spec.languageId}: no grammar for \`${ext}\``);
    if (!loaded.has(source)) {
      const grammar = await host.loadGrammar(source);
      let query: Query | undefined;
      loaded.set(source, { grammar, get query() { return query ??= compile(grammar, queryText, spec.languageId); } });
    }
    grammars[ext] = loaded.get(source)!;
  }
  const layout: SpanLayout = { ...spec.layout, comments: spec.layout.comments ?? COMMENT_NODES, lineComment: spec.lineComment };
  // The language's lexing facts, each the spec's or the contract's default (@pal-lang/sdk/lang); patterns are built once here.
  const lexing = {
    identifier: spec.identifier ?? IDENTIFIER,
    memberAccess: spec.memberAccess ?? MEMBER_ACCESS,
    parameterMarks: spec.parameterMarks ?? PARAMETER_MARKS,
    call: spec.call ?? CALL,
    typeArguments: spec.typeArguments ?? TYPE_ARGUMENTS,
    blockOpeners: spec.blockOpeners ?? BLOCK_OPENERS,
    moduleSeparators: spec.moduleSeparators ?? MODULE_SEPARATORS,
    packageOf: spec.packageOf ?? packageOf,
    testId: spec.testId ?? TEST_ID,
    runnerName: spec.runnerName ?? RUNNER_NAME,
    testSeparator: spec.testSeparator ?? TEST_SEPARATOR,
    operators: spec.operators ?? OPERATORS,
    numberLiteral: spec.numberLiteral ?? NUMBER_LITERAL,
  };
  namesOf(lexing);
  const decoder = new TextDecoder();
  const ownFormats = new Map<string, ComponentFormat>();
  for (const format of spec.components ?? []) {
    for (const ext of format.extensions) {
      if (spec.fileExtensions.includes(ext) || spec.exactModuleExtensions?.includes(ext) || ownFormats.has(ext)) {
        throw new Error(`${spec.languageId}: component format extension ${ext} is already registered`);
      }
      ownFormats.set(ext, format);
    }
  }
  const features: Feature[] = [];
  if (captured.has("async")) features.push("async");
  if (captured.has("public") || captured.has("private")) features.push("visibility");
  if (captured.has("reference.type")) features.push("types");
  if (captured.has("local.annotation")) features.push("annotations");
  if (captured.has("local.awaited")) features.push("awaited");
  if (captured.has("return.routine")) features.push("routines");
  if (captured.has("local.branch")) features.push("branches");
  if (captured.has("local.text")) features.push("texts");
  if (captured.has("condition")) features.push("conditions");
  if (captured.has("write")) features.push("writes");
  if (captured.has("refusal")) features.push("refusals");
  if (captured.has("owner")) features.push("owners");
  if (captured.has("param.receiver")) features.push("receivers");
  const dynamicAccess = spec.dynamicAccess === undefined ? undefined
    : spec.dynamicAccess instanceof URL ? readFileSync(fileURLToPath(spec.dynamicAccess), "utf8") : spec.dynamicAccess;
  const environmentReads = spec.environmentReads === undefined ? undefined
    : spec.environmentReads instanceof URL ? readFileSync(fileURLToPath(spec.environmentReads), "utf8") : spec.environmentReads;
  const mains = spec.mains === undefined ? undefined
    : spec.mains instanceof URL ? readFileSync(fileURLToPath(spec.mains), "utf8") : spec.mains;
  // The adapter with the spec's own component formats and readers, then those framework plugins contribute, in their
  // order: an extension the language has, or one an earlier format took, is not taken again.
  const assemble = (contributed: readonly Contribution[]): LanguageAdapter => {
    const formatsByExtension = new Map(ownFormats);
    const formats: ComponentFormat[] = [...(spec.components ?? [])];
    // A framework plugin's format and readers are told which of the plugins it needs are there (`needed`).
    const told = contributed.map((one) => one.needed === undefined ? one : {
      components: one.components.map((format): ComponentFormat => ({ ...format, blocks: (text, path) => format.blocks(text, path, one.needed) })),
      nativeComponents: one.nativeComponents.map((reader): NativeComponent => ({ ...reader, references: (path, text, scan, read) => reader.references(path, text, scan, read, one.needed) })),
    });
    for (const format of told.flatMap(({ components }) => components)) {
      const free = format.extensions.filter((ext) => !spec.fileExtensions.includes(ext) && !spec.exactModuleExtensions?.includes(ext) && !formatsByExtension.has(ext));
      if (!free.length) continue;
      const used: ComponentFormat = free.length === format.extensions.length ? format
        : { extensions: free, guide: format.guide, blocks: (text, path) => format.blocks(text, path) };
      formats.push(used);
      for (const ext of free) formatsByExtension.set(ext, used);
    }
    const nativeComponents = [...(spec.nativeComponents ?? []), ...told.flatMap((one) => one.nativeComponents)];
    const componentExtensions = [...formatsByExtension.keys()];
    const exactModuleExtensions = [...(spec.exactModuleExtensions ?? []), ...componentExtensions];
    return {
      languageId: spec.languageId,
      fileExtensions: [...spec.fileExtensions, ...componentExtensions],
      lineComment: spec.lineComment,
      features,
      ...(spec.sourceSetup ? { sourceSetup: spec.sourceSetup } : {}),
      receivers: spec.receivers ?? [],
      // Ownership, receivers and scope: the spec's, or the contract's defaults (@pal-lang/sdk/lang).
      selfTypes: spec.selfTypes ?? selfTypes(spec.receivers ?? []),
      memberKinds: spec.memberKinds ?? MEMBER_KINDS,
      moduleScope: spec.moduleScope ?? MODULE_SCOPE,
      importedModule: spec.importedModule ?? importedModule,
      modulesByPath: spec.modulesByPath ?? MODULES_BY_PATH,
      ...(spec.builtinMembers?.length ? { builtinMembers: spec.builtinMembers } : {}),
      ...(spec.builtinTypes?.length ? { builtinTypes: spec.builtinTypes } : {}),
      ...(spec.typeNames ? { typeNames: spec.typeNames } : {}),
      ...(spec.signatures?.length ? { signatures: spec.signatures } : {}),
      ...(spec.constructors?.length ? { constructors: spec.constructors } : {}),
      ...(spec.uncalledMembersAreData ? { uncalledMembersAreData: true } : {}),
      ...(exactModuleExtensions.length ? { exactModuleExtensions } : {}),
      moduleCandidates: (path) => exactModuleExtensions.includes(extname(path))
        ? [path]
        : [...spec.moduleFiles.map((template) => template.replaceAll("{path}", path)), ...componentExtensions.map((ext) => path + ext)],
      importCandidates: spec.importCandidates ?? (() => []),
      ...(spec.importAliases ? { importAliases: spec.importAliases } : {}),
      builtins: spec.builtins ?? [],
      ...(spec.testSupport ? { testSupport: spec.testSupport } : {}),
      ...(spec.incidentalNumbers ? { incidentalNumbers: spec.incidentalNumbers } : {}),
      ...(spec.assertions ? { assertions: spec.assertions } : {}),
      ...(dynamicAccess !== undefined ? { dynamicAccess } : {}),
      ...(mains !== undefined ? { mains } : {}),
      ...(environmentReads !== undefined ? { environmentReads } : {}),
      ...(spec.raisesAssertion ? { raisesAssertion: spec.raisesAssertion } : {}),
      ...(spec.refusalAssertion ? { refusalAssertion: spec.refusalAssertion } : {}),
      ...(spec.manifests ? { manifests: spec.manifests } : {}),
      ...(spec.effects ? { effects: spec.effects } : {}),
      ...(spec.globalEffects ? { globalEffects: spec.globalEffects } : {}),
      ...(spec.stringLiteral ? { stringLiteral: spec.stringLiteral } : {}),
      ...(spec.argumentPrefix ? { argumentPrefix: spec.argumentPrefix } : {}),
      ...(spec.parameterizedCase ? { parameterizedCase: spec.parameterizedCase } : {}),
      comments: layout.comments!,
      ...lexing,
      ...(spec.formatSignature ? { formatSignature: spec.formatSignature } : {}),
      ...(spec.lacks ? { lacks: spec.lacks } : {}),
      ...(spec.nonCodeExtensions ? { nonCodeExtensions: spec.nonCodeExtensions } : {}),
      defaulted: leftToDefault(spec),
      scan(relPath, source, isTest) {
        const text = decoder.decode(source);
        const scan = (script: string, extension: string, hashText?: string) => {
          const { grammar, query } = grammars[extension] ?? grammars[spec.fileExtensions[0]!]!;
          const tree = grammar.parse(script);
          const facts = extract(query.matches(tree.rootNode), { spec, host, layout, isTest, lexing, range: (node) => host.range(node, layout.comments) });
          const exported = hashText === undefined ? spec.defaultExport?.(tree) : undefined;
          const result = host.finishScan({ tree, text: script, layout, ...facts, ...(spec.memberKinds ? { memberKinds: spec.memberKinds } : {}), ...(hashText === undefined ? {} : { hashText }) });
          const matches = exported === undefined ? [] : result.symbols.filter(({ name, parent }) => name === exported && parent === null);
          return matches.length === 1 ? { ...result, defaultExport: matches[0]!.id } : result;
        };
        const extension = extname(relPath);
        const format = formatsByExtension.get(extension);
        const blocks = format ? format.blocks(text, relPath) : spec.sourceBlocks?.(text, relPath);
        if (blocks === undefined) {
          const result = scan(text, extension);
          return nativeComponents.some((component) => component.matches(relPath, text)) ? { ...result, nativeComponent: true } : result;
        }
        const blank = text.replace(/[^\r\n]/g, " ");
        const references: ComponentReference[] = [];
        const unbound: ComponentBinding[] = [];
        const scans = blocks.map(({ start, end, extension, bindings }) => {
          if (format && !spec.fileExtensions.includes(extension)) {
            throw new Error(`${relPath}: no grammar for component block extension ${extension}`);
          }
          const prefix = blank.slice(0, start);
          const script = text.slice(start, end);
          const result = scan(prefix + script, extension, prefix.replace(/ /g, "") + script);
          for (const binding of bindings ?? []) {
            const names = [binding.name, ...(binding.aliases ?? [])];
            const symbols = result.symbols.filter(({ name, parent, range }) => names.includes(name) && (binding.declaration
              ? range.start.line === binding.declaration.line && range.start.col === binding.declaration.col
              : parent === null));
            const imports = binding.declaration ? [] : result.imports.filter(({ local }) => names.includes(local));
            if (symbols.length === 1 && imports.length === 0) references.push({ binding: { ...binding, name: symbols[0]!.name }, target: { symbol: symbols[0]!.id } });
            if (imports.length === 1 && symbols.length === 0) references.push({ binding: { ...binding, name: imports[0]!.local }, target: { imported: imports[0]! } });
            // An event handler that names nothing the script defines or imports, and no builtin.
            // Conservative: only a name its script never writes (a variable, a parameter, a rename's old name gone).
            if (binding.kind === "event" && !binding.declaration && !symbols.length && !imports.length &&
              !names.some((name) => (spec.builtins ?? []).includes(name) || holdsName(lexing, script, name))) unbound.push(binding);
          }
          return result;
        });
        const combined = { ...combineBlocks(scans, text.split("\n").length, spec.lineComment), ...(unbound.length ? { unboundEvents: unbound } : {}) };
        if (references.length === 0) return combined;
        const unique = references.filter(({ target }) => "imported" in target ||
          combined.symbols.filter(({ id }) => id === target.symbol).length === 1);
        return { ...combined, componentReferences: unique };
      },
      ...(nativeComponents.length ? {
        componentReferences(path, scan, read) {
          if (!scan.nativeComponent || !grammars[extname(path)]) return [];
          const text = read(path);
          if (text === null) return [];
          // Two readers that find one site (a language plugin of an older version still holding a reader a framework
          // plugin now contributes) give it once: the first in order keeps it.
          const seen = new Set<string>();
          return nativeComponents.flatMap((component) => component.matches(path, text) ? component.references(path, text, scan, read) : [])
            .filter((one) => {
              const key = JSON.stringify([one.file ?? path, one.binding.position.line, one.binding.position.col, one.target]);
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
        },
      } satisfies Pick<LanguageAdapter, "componentReferences"> : {}),
      grammarFor: (path) => grammars[extname(path)]?.grammar ?? null,
      // A guide two readers share (the same reader, held by the language and contributed by a framework) is listed once.
      languageTopic: () => formats.length || nativeComponents.length
        ? [spec.topic.trimEnd(), ...new Set([...formats, ...nativeComponents].map(({ guide }) => guide))].join("\n\n") + "\n"
        : spec.topic,
    };
  };
  const adapter = assemble([]);
  assemblers.set(adapter, assemble);
  return adapter;
}

/** Component formats and readers a framework plugin contributes to a language (`FrameworkSpec.components`, `nativeComponents`). */
export interface Contribution {
  readonly components: readonly ComponentFormat[];
  readonly nativeComponents: readonly NativeComponent[];
  /** Which of the plugins the contributing plugin `needs` are there: given to its formats and readers. None: it needs none. */
  readonly needed?: NeededPlugins;
}

/** How each adapter built from a spec is built again with contributions. */
const assemblers = new WeakMap<LanguageAdapter, (contributed: readonly Contribution[]) => LanguageAdapter>();

/**
 * The adapter with these contributions after its own formats and readers, in their order; `null` for an adapter a
 * factory made, which takes none. A new adapter: the one given is unchanged.
 */
export function withContributions(adapter: LanguageAdapter, contributed: readonly Contribution[]): LanguageAdapter | null {
  return assemblers.get(adapter)?.(contributed) ?? null;
}

/** Each block has its own syntax tree, but marker IDs belong to the whole file. */
function combineBlocks(scans: readonly FileScan[], lines: number, lineComment: string): FileScan {
  const counts = new Map<string, number>();
  const spanHashes: Record<string, string> = {};
  const lineHashes = Array<string>(lines).fill("");
  const markers = scans.flatMap((scan) => {
    scan.lineHashes.forEach((hash, line) => {
      if (!hash) return;
      const previous = lineHashes[line];
      lineHashes[line] = previous ? hashEachLine([`${previous}:${hash}`], lineComment)[0]! : hash;
    });
    for (const symbol of scan.symbols) spanHashes[symbol.id] = scan.spanHashes[symbol.id]!;
    return scan.markers.map((marker) => {
      const key = marker.id.slice(0, marker.id.lastIndexOf(":"));
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      const id = `${key}:${count}`;
      const hash = scan.spanHashes[marker.id];
      if (hash !== undefined) spanHashes[id] = hash;
      return { ...marker, id };
    });
  });
  const notes = scans.flatMap((scan) => scan.notes ?? []);
  // Each block is scanned at its place in the file, so its conditions' lines and ranges are the file's.
  const conditions = scans.flatMap((scan) => scan.conditions ?? []);
  return {
    ...(notes.length ? { notes } : {}),
    ...(conditions.length ? { conditions } : {}),
    symbols: scans.flatMap((scan) => scan.symbols),
    imports: scans.flatMap((scan) => scan.imports),
    referenceSites: scans.flatMap((scan) => scan.referenceSites),
    markers,
    testUnits: scans.flatMap((scan) => scan.testUnits),
    testGroups: scans.flatMap((scan) => scan.testGroups),
    problems: scans.flatMap((scan) => scan.problems),
    spanHashes,
    lineHashes,
  };
}

function isGrammar(value: AdapterSpec["grammar"]): value is GrammarSource {
  return typeof value === "string" || value instanceof URL || value instanceof Uint8Array;
}

/** Compiled queries by grammar and text: adapters sharing a grammar and queries compile them once. */
const compiled = new WeakMap<Grammar, Map<string, Query>>();

function compile(grammar: Grammar, text: string, languageId: string): Query {
  const queries = compiled.get(grammar) ?? new Map<string, Query>();
  compiled.set(grammar, queries);
  let query = queries.get(text);
  if (query !== undefined) return query;
  try { query = grammar.query(text); }
  catch (error) { throw new Error(`${languageId}: its queries do not compile: ${error instanceof Error ? error.message : String(error)}`); }
  checkCaptures(query.captureNames, languageId);
  checkRefusalKinds(query, languageId);
  queries.set(text, query);
  return query;
}

function checkCaptures(names: Iterable<string>, languageId: string): void {
  const unknown = [...names].filter((name) => !name.startsWith("_") && !KNOWN.has(name));
  if (unknown.length > 0) throw new Error(`${languageId}: unknown capture ${unknown.map((name) => `@${name}`).join(", ")}; PAL's captures are ${CAPTURES.map((name) => `@${name}`).join(" ")}, and your own start with \`_\``);
}

/** A pattern's `refusal.kind` is one of the contract's kinds (`REFUSAL_KINDS`). */
function checkRefusalKinds(query: Query, languageId: string): void {
  const kinds = new Set<string>(REFUSAL_KINDS);
  const wrong = (query.setProperties ?? []).flatMap((properties) => {
    const kind = properties?.[REFUSAL_KIND];
    return kind === undefined || (kind !== null && kinds.has(kind)) ? [] : [String(kind)];
  });
  if (wrong.length > 0) throw new Error(`${languageId}: refusal.kind ${wrong.map((kind) => `"${kind}"`).join(", ")} is no refusal kind; the kinds are ${REFUSAL_KINDS.join(", ")}`);
}

/** The capture names a query's text uses, read without compiling it: every `@name` outside strings and comments. */
export function captureNamesOf(text: string): Set<string> {
  const names = new Set<string>();
  for (const [, string, name] of text.matchAll(/("(?:[^"\\]|\\.)*")|;[^\n]*|@([\p{L}\p{N}_.\-]+)/gu)) {
    if (string === undefined && name !== undefined) names.add(name);
  }
  return names;
}

interface Definition {
  name: Node;
  nodes: Node[];
  kinds: SymbolKind[];
  values: Node[];
  bases: Map<number, Node>;
  async: boolean;
  public: boolean;
  private: boolean;
  params: Map<number, { name: Node; type: Node | undefined; default: Node | undefined; variadic: Param["variadic"] }>;
  returnType: Node | undefined;
  typeParameters?: Node[];
  returnsValue: boolean;
  /** `@owner`: the type a routine declared outside it belongs to, its name as written. */
  owner?: Node;
  /** `@param.receiver`: the name the method's receiver goes by. */
  receiver?: Node;
}

type LocalKind = "call" | "class" | "annotation" | "literal" | "awaited" | "value";

interface Context {
  spec: AdapterSpec;
  host: LanguageHost;
  layout: SpanLayout;
  isTest: boolean;
  /** The spec's lexing facts, defaults filled. */
  lexing: Lexing;
  /** A node's range, ending at its last code (never at one of the layout's comments). */
  range(node: Node): Range;
}

type Lexing = Pick<Required<LanguageAdapter>, "identifier" | "memberAccess" | "parameterMarks" | "call" | "typeArguments" | "blockOpeners" | "moduleSeparators" | "testId" | "runnerName" | "testSeparator" | "operators" | "numberLiteral"> & { packageOf(module: string): string };

interface SiteCapture {
  target: Node;
  receiver?: Node;
  /** The call whose result the receiver is (`@reference.result`): the sites inside it are not held by this one. */
  result?: Node;
  call: boolean;
  args: Map<number, Node>;
}

/** Turns query matches into facts with the language-neutral rules of. */
function extract(matches: readonly { captures: QueryCapture[]; setProperties?: Record<string, string | null> }[], context: Context) {
  const { containers, parents } = ownershipOf(context.spec);
  const definitions = new Map<number, Definition>();
  const sites = new Map<number, SiteCapture>();
  const imports: { at: Node; item: ImportedName }[] = [];
  const tests = new Map<number, { node: Node; title: Node | null; group: boolean }>();
  const returned = new Map<number, Node>();
  const uses = new Map<number, Node>();
  const types = new Map<number, Node>();
  const locals = new Map<string, { name: Node; type: Node; kind: LocalKind; branch?: Node }>();
  const raised = new Map<number, Node>();
  // A refusal with its kind (`@refusal`, property `refusal.kind`); a node captured as a raise too is read as this one.
  const refused = new Map<number, { node: Node; kind: RefusalKind }>();
  const routines = new Map<number, Node>();
  // A name and the literal it is bound to (`@local.text`); every binding of a name (`@local.name`, `@local.bound`).
  const textCandidates = new Map<number, { name: Node; text: Node }>();
  const bindings = new Map<number, Node>();
  // A condition, the code it encloses, and whether that is the branch that runs when it does not hold.
  const conditionsAt = new Map<string, { clause: Node; body: Node; enclosed: Node; other: boolean }>();
  // A value a routine returns, which is a condition when it has a shape (`@condition.return`).
  const returnedValues = new Map<number, Node>();
  // The target of a write to an attribute path (`@write`).
  const writeTargets = new Map<number, Node>();

  for (const { captures, setProperties } of matches) {
    const byName = new Map<string, Node[]>();
    for (const capture of captures) byName.set(capture.name, [...(byName.get(capture.name) ?? []), capture.node]);
    const one = (name: string) => byName.get(name)?.[0];

    const nameNode = one("name");
    if (nameNode) {
      const definition: Definition = definitions.get(nameNode.id) ?? { name: nameNode, nodes: [], kinds: [], values: [], bases: new Map(), async: false, public: false, private: false, params: new Map(), returnType: undefined, returnsValue: false };
      definitions.set(nameNode.id, definition);
      for (const [capture, nodes] of byName) {
        if (capture === "definition") definition.nodes.push(...nodes);
        if (capture.startsWith("definition.")) {
          definition.nodes.push(...nodes);
          definition.kinds.push(capture.slice("definition.".length) as SymbolKind);
        }
      }
      definition.values.push(...(byName.get("value") ?? []));
      for (const base of byName.get("base") ?? []) definition.bases.set(base.id, base);
      definition.async ||= byName.has("async");
      definition.public ||= byName.has("public");
      definition.private ||= byName.has("private");
      definition.returnType ??= one("return.type");
      const owner = definition.owner ?? one("owner");
      if (owner) definition.owner = owner;
      const receiver = definition.receiver ?? one("param.receiver");
      if (receiver) definition.receiver = receiver;
      for (const node of byName.get("type.parameter") ?? []) if (!(definition.typeParameters ??= []).some((known) => known.id === node.id)) definition.typeParameters.push(node);
      const param = one("param.name");
      if (param) {
        const existing = definition.params.get(param.id);
        definition.params.set(param.id, {
          name: param,
          type: one("param.type") ?? existing?.type,
          default: one("param.default") ?? existing?.default,
          variadic: byName.has("param.rest") ? "rest" : byName.has("param.keywords") ? "keywords" : (existing?.variadic ?? null),
        });
      }
    }

    const target = one("reference.call") ?? one("reference.access");
    if (target) {
      const site: SiteCapture = sites.get(target.id) ?? { target, call: false, args: new Map() };
      const receiver = one("reference.receiver");
      if (receiver) site.receiver = receiver;
      const result = one("reference.result");
      if (result) site.result = result;
      site.call ||= byName.has("reference.call");
      for (const arg of byName.get("reference.argument") ?? []) site.args.set(arg.id, arg);
      sites.set(target.id, site);
    }
    for (const node of byName.get("return.value") ?? []) returned.set(node.id, node);
    for (const node of byName.get("reference.name") ?? []) uses.set(node.id, node);
    for (const node of byName.get("reference.type") ?? []) types.set(node.id, node);
    const localName = one("local.name");
    // What the name holds, by the capture that says it: a call's result, a construction, a written type, a literal; a
    // value it cannot type, said as bound. One branch of an either-or value is marked so, a branch with no other
    // capture being a value PAL cannot type.
    const branch = one("local.branch");
    const kind: LocalKind | undefined = byName.has("local.type") ? "call" : byName.has("local.class") ? "class" : byName.has("local.annotation") ? "annotation"
      : byName.has("local.literal") ? "literal" : byName.has("local.awaited") ? "awaited" : byName.has("local.value") || branch ? "value" : undefined;
    const localType = kind && (kind === "value" ? one("local.value") ?? branch : one(`local.${kind === "call" ? "type" : kind}`));
    if (localName && localType && kind) locals.set(`${localName.id}:${kind}:${branch?.id ?? ""}`, { name: localName, type: localType, kind, ...(branch ? { branch } : {}) });
    for (const node of byName.get("raise") ?? []) raised.set(node.id, node);
    for (const node of byName.get("refusal") ?? []) refused.set(node.id, { node, kind: (setProperties?.[REFUSAL_KIND] ?? "raise") as RefusalKind });
    for (const node of byName.get("return.routine") ?? []) routines.set(node.id, node);
    if (localName) bindings.set(localName.id, localName);
    for (const node of byName.get("local.bound") ?? []) bindings.set(node.id, node);
    const text = one("local.text");
    if (localName && text) textCandidates.set(localName.id, { name: localName, text });
    for (const node of byName.get("write") ?? []) writeTargets.set(node.id, node);
    for (const node of byName.get("condition.return") ?? []) returnedValues.set(node.id, node);
    const clause = one("condition");
    const body = one("condition.body");
    if (clause && body) {
      const other = one("condition.else");
      const enclosed = other ?? body;
      conditionsAt.set(`${clause.id}:${enclosed.id}`, { clause, body, enclosed, other: !!other });
    }

    const module = one("import.module");
    if (module) {
      const local = one("import.local") ?? one("import.default") ?? one("import.name");
      const name = byName.has("import.default") ? "default" : byName.has("import.wildcard") ? "*" : (one("import.name")?.text ?? null);
      const at = captures.map((capture) => capture.node).reduce((first, node) => (node.startIndex < first.startIndex ? node : first));
      // A whole module the code names nothing for binds the name the language gives it (`importLocal`, else the module as written).
      imports.push({ at, item: { local: byName.has("import.wildcard") && !one("import.local") ? "*" : (local?.text ?? (context.spec.importLocal ?? importLocal)(module.text)), module: module.text, name, line: at.startPosition.row + 1 } });
    }

    const test = one("test.unit") ?? one("test.group");
    if (test && context.isTest) {
      const existing = tests.get(test.id);
      tests.set(test.id, { node: test, title: one("test.title") ?? existing?.title ?? null, group: byName.has("test.group") });
    }
  }

  const kept = [...definitions.values()].filter((item) => item.kinds.length > 0);
  markReturns(kept, [...returned.values()], context.layout);
  const symbols = buildSymbols(kept, context);
  const scopes = symbols.map(({ symbol, scope }) => ({ symbol, scope }));
  const { units, groups, testNodes } = buildTests([...tests.values()], symbols, context);
  const referenceSites = buildSites([...sites.values()], scopes, testNodes, context);
  const seen = new Set<string>();
  const importedNames = imports
    .sort((a, b) => a.at.startIndex - b.at.startIndex)
    .map(({ item }) => item)
    .filter((item) => {
      const key = JSON.stringify(item);
      return !seen.has(key) && seen.add(key) !== undefined;
    });
  const nameUses = [...uses.values()].sort((a, b) => a.startIndex - b.startIndex).map((node) => ({ text: node.text, position: context.range(node).start }));
  // Names in annotations: sites of their own, scoped like any site, never calls.
  const typeSites = buildSites([...types.values()].map((target) => ({ target, call: false, args: new Map() })), scopes, testNodes, context);
  // Names and what they hold as written, each in the innermost function around it. A literal names the language's own
  // type through the spec's `literalTypes` (a literal it does not name is left out); a receiver's attribute
  // (`$this->client`) is spelt as sites are, through `refine.receiver`.
  // A value the plugin cannot type is kept only where nothing else is said of that binding (or that branch): a binding
  // with branches says them instead of its whole value.
  const typedAt = new Set([...locals.values()].filter((one) => one.kind !== "value" && !(one.kind === "literal" && !context.spec.literalTypes?.[one.type.type])).map((one) => `${one.name.id}:${one.branch?.id ?? ""}`));
  const branched = new Set([...locals.values()].filter((one) => one.branch).map((one) => one.name.id));
  const localTypes = [...locals.values()].sort((a, b) => a.name.startIndex - b.name.startIndex || a.type.startIndex - b.type.startIndex).flatMap(({ name, type, kind, branch }) => {
    if (kind === "value" && (typedAt.has(`${name.id}:${branch?.id ?? ""}`) || (!branch && branched.has(name.id)))) return [];
    const literal = kind === "literal" ? context.spec.literalTypes?.[type.type] : undefined;
    if (kind === "literal" && !literal) return [];
    const around = scopes.filter(({ symbol, scope }) => parents.has(symbol.kind) && contains(scope, name)).sort((a, b) => size(a.scope) - size(b.scope));
    // A binding written directly in a class body is a field of the class (its symbol), not a local.
    if (around[0] && containers.has(around[0].symbol.kind)) return [];
    const innermost = around.find(({ symbol }) => CALLABLE.has(symbol.kind));
    const written = codeText(name);
    const spelt = name.childCount === 0 ? name.text : (context.spec.refine?.receiver?.(written) ?? written);
    const value = kind === "value" ? type.text.replace(/\s+/g, " ") : "";
    const text = kind === "literal" ? literal! : kind === "annotation" ? type.text.replace(/\s+/g, " ") : kind === "value" ? (value.length > 80 ? `${value.slice(0, 79)}…` : value) : codeText(type);
    return spelt ? [{ in: innermost?.symbol.id ?? null, name: spelt, type: text, ...(kind === "call" ? {} : { kind }), ...(branch ? { branch: true as const } : {}), line: name.startPosition.row + 1 }] : [];
  });
  // Raises and throws, as written on their first line, each in the innermost function around it; refusals the same way,
  // with their kind.
  const site = (node: Node) => {
    const innermost = scopes.filter(({ symbol, scope }) => CALLABLE.has(symbol.kind) && contains(scope, node)).sort((a, b) => size(a.scope) - size(b.scope))[0];
    // The whole statement on one line (a raise written over several lines keeps its message), at most 160 characters.
    const text = node.text.replace(/\s*\n\s*/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s*\)/g, ")").trim();
    return { in: innermost?.symbol.id ?? null, line: node.startPosition.row + 1, text: text.length > 160 ? `${text.slice(0, 159)}…` : text };
  };
  const raises = [...raised.values()].filter((node) => !refused.has(node.id)).sort((a, b) => a.startIndex - b.startIndex).map(site);
  const refusals = [...refused.values()].sort((a, b) => a.node.startIndex - b.node.startIndex).map(({ node, kind }) => ({ ...site(node), kind }));
  // A name bound once to a literal: its scope is the innermost routine around it (null at module level); a name bound in
  // a class body is a field, not a local. Every binding the plugin reports of the same name in the same scope counts,
  // and a parameter of the routine is one too: the literal is kept only when it is the one binding.
  const scopeOf = (node: Node): { id: string | null; inClass: boolean } => {
    const around = scopes.filter(({ symbol, scope }) => parents.has(symbol.kind) && contains(scope, node)).sort((a, b) => size(a.scope) - size(b.scope));
    if (around[0] && containers.has(around[0].symbol.kind)) return { id: null, inClass: true };
    return { id: around.find(({ symbol }) => CALLABLE.has(symbol.kind))?.symbol.id ?? null, inClass: false };
  };
  const spell = (node: Node) => (node.childCount === 0 ? node.text : (context.spec.refine?.receiver?.(codeText(node)) ?? codeText(node)));
  const boundCount = new Map<string, number>();
  for (const node of bindings.values()) {
    const scope = scopeOf(node);
    if (scope.inClass) continue;
    const key = `${scope.id ?? ""}\0${spell(node)}`;
    boundCount.set(key, (boundCount.get(key) ?? 0) + 1);
  }
  const texts = [...textCandidates.values()].sort((a, b) => a.name.startIndex - b.name.startIndex).flatMap(({ name, text: literal }) => {
    const scope = scopeOf(name);
    const spelt = spell(name);
    if (scope.inClass || !spelt || boundCount.get(`${scope.id ?? ""}\0${spelt}`) !== 1) return [];
    const routine = scope.id === null ? undefined : symbols.find(({ symbol }) => symbol.id === scope.id)?.symbol;
    if (routine?.params.some((param) => bareParameter(context.lexing, param.name) === spelt)) return [];
    return [{ in: scope.id, name: spelt, text: literal.text, line: name.startPosition.row + 1 }];
  });
  // Conditions: the clause's text up to its body, as written, without what opens the body (the language's
  // `blockOpeners`: a trailing `:` or `{`); outermost first by place.
  const conditions: ConditionSite[] = [...conditionsAt.values()].sort((a, b) => a.clause.startIndex - b.clause.startIndex || a.enclosed.startIndex - b.enclosed.startIndex).flatMap(({ clause, body, enclosed, other }) => {
    const header = withoutOpeners(clause.text.slice(0, Math.max(0, body.startIndex - clause.startIndex)).replace(/\s+/g, " "), context.lexing.blockOpeners).trim();
    if (!header) return [];
    const innermost = scopes.filter(({ symbol, scope }) => CALLABLE.has(symbol.kind) && contains(scope, clause)).sort((a, b) => size(a.scope) - size(b.scope))[0];
    const { shape, operators, names } = logicOf(clause, body.startIndex, context);
    // The condition itself: the clause's condition field, without one pair of brackets written around it (a node of an
    // opening token, one named node and a closing token).
    let test = clause.childForFieldName(context.spec.branches?.conditionField ?? CONDITION_FIELD);
    while (test && test.childCount === 3 && !test.child(0)!.isNamed && test.child(1)!.isNamed && !test.child(2)!.isNamed) test = test.child(1);
    const written = test?.text.replace(/\s+/g, " ").trim();
    return [{ in: innermost?.symbol.id ?? null, text: header.length > 160 ? `${header.slice(0, 159)}…` : header, line: clause.startPosition.row + 1,
      body: context.range(enclosed), ...(other ? { other: true as const } : {}), shape, operators, names,
      ...(written ? { test: written.length > 160 ? `${written.slice(0, 159)}…` : written } : {}) }];
  });
  // A value a routine returns (`return user.admin or is_dev(user)`), in the innermost routine around it: with a shape,
  // the condition a routine that answers the question returns; with none, the plain value it answers with.
  for (const value of [...returnedValues.values()].sort((a, b) => a.startIndex - b.startIndex)) {
    const { shape, operators, names } = logicOf(value, value.endIndex, context);
    const text = value.text.replace(/\s+/g, " ").trim();
    const innermost = scopes.filter(({ symbol, scope }) => CALLABLE.has(symbol.kind) && contains(scope, value)).sort((a, b) => size(a.scope) - size(b.scope))[0];
    conditions.push({ in: innermost?.symbol.id ?? null, text: text.length > 160 ? `${text.slice(0, 159)}…` : text, line: value.startPosition.row + 1,
      body: context.range(value), shape, operators, names, kind: "return" });
  }
  // Writes to an attribute path: the target spelt as a dotted name (the plugin's refine.receiver reads its tokens), in
  // the innermost routine around it; a spelling with no dot, or with white space in it, is no dotted name.
  const writes = [...writeTargets.values()].sort((a, b) => a.startIndex - b.startIndex).flatMap((node) => {
    const path = spell(node);
    if (!path.includes(".") || /\s/.test(path) || path.split(".").some((part) => !part)) return [];
    const innermost = scopes.filter(({ symbol, scope }) => CALLABLE.has(symbol.kind) && contains(scope, node)).sort((a, b) => size(a.scope) - size(b.scope))[0];
    return [{ in: innermost?.symbol.id ?? null, path, line: node.startPosition.row + 1 }];
  });
  // A routine that returns, by name, a routine it defines (`return dependency`): that inner routine, by id. Language
  // neutral: the name returned is the name of a callable symbol directly inside the innermost callable around it.
  const returning = new Map<string, string>();
  for (const node of [...routines.values()].sort((a, b) => a.startIndex - b.startIndex)) {
    const owner = scopes.filter(({ symbol, scope }) => CALLABLE.has(symbol.kind) && contains(scope, node)).sort((a, b) => size(a.scope) - size(b.scope))[0];
    const inner = owner ? symbols.find(({ symbol }) => symbol.parent === owner.symbol.id && CALLABLE.has(symbol.kind) && symbol.name === node.text) : undefined;
    if (owner && inner && !returning.has(owner.symbol.id)) returning.set(owner.symbol.id, inner.symbol.id);
  }
  const symbolList = symbols.map(({ symbol }) => (returning.has(symbol.id) ? { ...symbol, returnsRoutine: returning.get(symbol.id)! } : symbol));
  return { symbols: symbolList, imports: importedNames, referenceSites, ...(typeSites.length ? { typeSites } : {}), ...(localTypes.length ? { localTypes } : {}), ...(raises.length ? { raises } : {}), ...(refusals.length ? { refusals } : {}), ...(texts.length ? { texts } : {}), ...(conditions.length ? { conditions } : {}), ...(writes.length ? { writes } : {}), uses: nameUses, testUnits: units, testGroups: groups };
}

/**
 * Marks the definitions that return a value: each `@return.value` belongs to
 * the innermost function around it, named or not. Without the
 * layout's `functions`, it belongs to the innermost callable symbol.
 */
function markReturns(definitions: Definition[], values: Node[], layout: SpanLayout): void {
  const functions = layout.functions ? new Set(layout.functions) : null;
  const owners = new Map<number, Definition>();
  for (const definition of definitions) {
    if (!definition.kinds.some((kind) => CALLABLE.has(kind))) continue;
    if (functions === null) for (const node of definition.nodes) owners.set(node.id, definition);
    else {
      const own = functionNode(definition.nodes, functions);
      if (own) owners.set(own.id, definition);
    }
  }
  for (const value of values) {
    for (let node: Node | null = value.parent; node !== null; node = node.parent) {
      const owner = owners.get(node.id);
      if (owner) owner.returnsValue = true;
      if (owner || functions?.has(node.type)) break;
    }
  }
}

/** A definition's own function node: a captured node of a function type, else one directly inside it (`f = () => …`). */
function functionNode(nodes: readonly Node[], functions: ReadonlySet<string>): Node | undefined {
  const smallestFirst = [...nodes].sort((a, b) => size(a) - size(b));
  return smallestFirst.find((node) => functions.has(node.type)) ?? smallestFirst.flatMap((node) => node.namedChildren).find((child) => child !== null && functions.has(child.type)) ?? undefined;
}

/** The bracket that closes each bracket a language may open type arguments with. */
const CLOSING: Readonly<Record<string, string>> = { "<": ">", "[": "]", "(": ")", "{": "}" };

/**
 * The type inside one of the language's async wrappers (`Promise<User>` gives `User`), else the type as written: the
 * wrapper's name, then one of the language's `typeArguments` brackets around the rest.
 */
function awaited(type: string, wrappers: readonly string[], typeArguments: readonly string[]): string {
  for (const wrapper of wrappers) {
    if (!type.startsWith(wrapper)) continue;
    const rest = type.slice(wrapper.length).trimStart();
    for (const open of typeArguments) {
      const close = CLOSING[open];
      if (close && rest.startsWith(open) && rest.endsWith(close) && rest.length >= open.length + close.length) return rest.slice(open.length, rest.length - close.length).trim();
    }
  }
  return type;
}

/**
 * A condition's logic, read from its tree up to `end` (where its body starts): its shape, the grammar's operator tokens
 * the language's `operators` names, each as its neutral token(s), in the order written; and the names it reads, each
 * the widest node whose text is a dotted name of the language's `identifier`, in the order written. A string literal
 * (a node the plugin's `stringLiteral` reads whole, else core's default) is passed over: its text is a value, not logic.
 */
function logicOf(root: Node, end: number, context: Context): { shape: ShapeToken[]; operators: string[]; names: string[] } {
  const shape: ShapeToken[] = [];
  const operators: string[] = [];
  const names: string[] = [];
  const { dotted } = namesOf(context.lexing);
  const table = context.lexing.operators;
  const visit = (node: Node): void => {
    if (node.startIndex >= end) return;
    if (node.childCount === 0 && !node.isNamed) {
      const token = Object.hasOwn(table, node.type) ? table[node.type] : undefined;
      if (token !== undefined) {
        shape.push(...(typeof token === "string" ? [token] : token));
        operators.push(node.text.replace(/\s+/g, " "));
      }
      return;
    }
    if (node.isNamed && node.endIndex <= end) {
      if (literalText(context.spec, node.text) !== null) return;
      if (dotted.test(node.text)) {
        if (!names.includes(node.text)) names.push(node.text);
        return;
      }
    }
    for (const child of node.children) if (child) visit(child);
  };
  visit(root);
  return { shape, operators, names };
}

/** A condition's header without what opens its body: each of the language's `blockOpeners` at its end, and space. */
function withoutOpeners(header: string, openers: readonly string[]): string {
  let text = header.trimEnd();
  for (let opener = openers.find((one) => one && text.endsWith(one)); opener; opener = openers.find((one) => one && text.endsWith(one))) text = text.slice(0, -opener.length).trimEnd();
  return text;
}

function buildSymbols(definitions: Definition[], { spec, range, layout, lexing }: Context): { symbol: CodeSymbol; scope: Node; name: Node }[] {
  const { containers, parents } = ownershipOf(spec);
  const shaped = definitions.map((definition) => {
    const nodes = [...definition.nodes].sort((a, b) => size(b) - size(a));
    const outer = nodes[0]!;
    const kind = RANK.find((item) => definition.kinds.includes(item))!;
    return { definition, outer, scope: nodes.at(-1)!, kind, start: prefixed(outer, layout) };
  });
  shaped.sort((a, b) => a.start.startIndex - b.start.startIndex || size(b.outer) - size(a.outer));

  const ids = new Map<string, number>();
  const built: { symbol: CodeSymbol; scope: Node; outer: Node; name: Node }[] = [];
  for (const item of shaped) {
    // A routine declared outside its type names it (`@owner`): it is a method of that type, wherever the type is
    // declared, and sits in no other symbol. Otherwise the symbol is a member of the smallest symbol around it.
    const declaredOwner = item.definition.owner?.text;
    let parent = declaredOwner !== undefined ? undefined : built.filter((candidate) => parents.has(candidate.symbol.kind) && candidate.outer.id !== item.outer.id && contains(candidate.scope, item.outer)).sort((a, b) => size(a.scope) - size(b.scope))[0];
    const name = item.definition.name.text;
    let kind = item.kind;
    // A field a constructor declares (PHP's promoted `protected PageRepo $pageRepo`, TypeScript's `constructor(private repo: Repo)`)
    // is a member of the constructor's class; other definitions inside a function are its locals.
    const owner = parent && kind === "field" && CALLABLE.has(parent.symbol.kind) ? built.find((candidate) => candidate.symbol.id === parent!.symbol.parent) : undefined;
    if (owner && containers.has(owner.symbol.kind)) parent = owner;
    if (!CALLABLE.has(kind) && !parents.has(kind) && parent && CALLABLE.has(parent.symbol.kind)) continue;
    if (parent && containers.has(parent.symbol.kind)) kind = kind === "function" ? "method" : kind === "variable" ? "field" : kind;
    if (declaredOwner !== undefined && kind === "function") kind = "method";
    const qualified = declaredOwner !== undefined ? `${declaredOwner}.${name}` : parent ? `${parent.symbol.id}.${name}` : name;
    const n = (ids.get(qualified) ?? 0) + 1;
    ids.set(qualified, n);
    const end = range(item.outer).end;
    const callable = CALLABLE.has(kind);
    // A field's written type is kept too (`@return.type` on a field): `this.repo.save()` reaches that class's method.
    const returnType = callable || kind === "field" ? (item.definition.returnType?.text ?? null) : null;
    // The receiver a method names (`@param.receiver`) is no parameter of it.
    const receiver = callable ? item.definition.receiver : undefined;
    const symbol: CodeSymbol = {
      id: n === 1 ? qualified : `${qualified}#${n}`,
      name,
      kind,
      parent: declaredOwner ?? parent?.symbol.id ?? null,
      range: { start: range(item.start).start, end },
      params: callable ? [...item.definition.params.values()].filter((param) => param.name.id !== receiver?.id).sort((a, b) => a.name.startIndex - b.name.startIndex).map((param) => ({ name: param.name.text, type: param.type?.text ?? null, default: param.default?.text ?? null, variadic: param.variadic })) : [],
      returnType,
      ...(callable && item.definition.typeParameters?.length ? { typeParameters: item.definition.typeParameters.map((node) => node.text) } : {}),
      awaitedType: callable && returnType !== null && item.definition.async ? awaited(returnType, spec.asyncWrappers ?? [], lexing.typeArguments) : null,
      returnsValue: callable && item.definition.returnsValue,
      bases: [...item.definition.bases.values()].sort((a, b) => a.startIndex - b.startIndex).map((base) => base.text),
      async: item.definition.async,
      public: item.definition.public && !item.definition.private,
      value: VALUED.has(kind) ? (item.definition.values[0]?.text ?? null) : null,
      ...(receiver ? { receiver: receiver.text } : {}),
    };
    const refined = spec.refine?.symbol ? spec.refine.symbol(symbol, item.outer) : symbol;
    if (refined) built.push({ symbol: refined, scope: item.scope, outer: item.outer, name: item.definition.name });
  }
  return built;
}

function buildTests(found: { node: Node; title: Node | null; group: boolean }[], symbols: { scope: Node; name: Node }[], { spec, range, lexing }: Context) {
  const separator = lexing.testSeparator;
  const kept = new Set<number>();
  const inGroups = (item: { node: Node; title: Node | null }) =>
    symbols.every(({ scope, name }) => name.id === item.title?.id || !contains(scope, item.node) || kept.has(name.id));
  const byTitle = new Map<string, { node: Node; title: Node | null; group: boolean }>();
  for (const item of found) {
    const key = item.title ? String(item.title.id) : `node:${item.node.id}`;
    const existing = byTitle.get(key);
    if (!existing || size(item.node) > size(existing.node)) byTitle.set(key, item);
  }
  const items = [...byTitle.values()]
    .sort((a, b) => a.node.startIndex - b.node.startIndex || size(b.node) - size(a.node))
    .filter((item, index, all) => index === 0 || all[index - 1]!.node.startIndex !== item.node.startIndex);
  const groups: (TestGroup & { node: Node })[] = [];
  const units: TestUnit[] = [];
  for (const item of items) {
    if (spec.testNesting === "groups" && !inGroups(item)) continue;
    if (item.group && item.title) kept.add(item.title.id);
    const enclosing = groups.filter((group) => group.node.id !== item.node.id && contains(group.node, item.node));
    // A title written as a string literal is its text (the language's `stringLiteral`, else core's default); a name is itself.
    const title = literalText(spec, item.title?.text ?? "") ?? item.title?.text ?? "";
    const parent = enclosing.at(-1);
    // A title that puts a value inside it (`should allow ${role}` in a template literal, by the language's
    // `stringLiteral`): the runner's name is only known at run time.
    const dynamic = interpolates(spec, item.title?.text ?? "");
    // The id holds the title as the language's runner spells it (`testId.rewrite`); `title` stays as written.
    const spelt = rewriteTitle(lexing.testId, title);
    const entry = { id: parent ? `${parent.id}${separator}${spelt}` : spelt, title, groups: enclosing.map((group) => group.id), range: range(item.node), ...(dynamic ? { dynamicTitle: true } : {}) };
    if (item.group) groups.push({ ...entry, node: item.node });
    else units.push(entry);
  }
  return { units, groups: groups.map(({ node: _node, ...group }) => group), testNodes: items.map((item) => item.node) };
}

function buildSites(found: SiteCapture[], scopes: { symbol: CodeSymbol; scope: Node }[], testNodes: Node[], { range, spec, lexing }: Context): ReferenceSite[] {
  const { containers } = ownershipOf(spec);
  const { dotted: DOTTED } = namesOf(lexing);
  // Node offsets are read once: each read crosses into the parser's memory, and the checks below compare every site
  // with the others and with every scope.
  const tests = new Set(testNodes.map((test) => test.startIndex));
  const dotted = found
    .filter(({ target, call }) => call || spec.refine?.access?.(target) !== false)
    .map((site) => {
      const name = plainAccess(lexing, codeText(site.target));
      const receiver = site.receiver && codeText(site.receiver);
      const text = receiver ? `${spec.refine?.receiver?.(receiver) ?? receiver}.${name}` : name;
      const start = site.receiver ?? site.target;
      // A member call on a call's result (`make(x).run()`) holds no site inside that call: the inner call and its
      // arguments are sites of their own. By ranges only: where the capture says the result ends.
      const hold = site.result ? site.result.endIndex : start.startIndex;
      return { ...site, text, start, from: start.startIndex, hold, to: site.target.endIndex, id: site.target.id };
    })
    .filter((site) => DOTTED.test(site.text) && !tests.has(site.from));
  const within = scopes.filter(({ symbol }) => CALLABLE.has(symbol.kind) || containers.has(symbol.kind))
    .map(({ symbol, scope }) => ({ symbol, scope, from: scope.startIndex, to: scope.endIndex }));
  const kept = new Set(outermost(dotted.map(({ hold, to, id }, at) => ({ from: hold, to, id, at }))).map(({ at }) => at));
  return dotted.filter((_, at) => kept.has(at))
    .sort((a, b) => a.from - b.from)
    .map((site) => {
      // The smallest scope that holds the site, the first of equal size.
      let innermost: (typeof within)[number] | undefined;
      const targetFrom = site.target.startIndex;
      for (const scope of within) {
        if (scope.from <= targetFrom && site.to <= scope.to && (!innermost || scope.to - scope.from < innermost.to - innermost.from)) innermost = scope;
      }
      const args = [...site.args.values()].filter((arg) => !arg.isExtra).sort((a, b) => a.startIndex - b.startIndex);
      const last = [site.target, ...args].reduce((end, node) => (node.endIndex > end.endIndex ? node : end));
      return {
        in: innermost?.symbol.id ?? null,
        text: site.text,
        position: range(site.start).start,
        end: range(last).end,
        call: site.call,
        args: args.map((arg) => arg.text),
        ...(conditional(site.target, innermost?.scope ?? null, spec.branches) ? { branch: true } : {}),
        ...(site.result ? { result: true } : {}),
        ...(innermost && CALLABLE.has(innermost.symbol.kind) && inSignature(site.target, innermost.scope, spec.signatures) ? { signature: true } : {}),
      };
    });
}

/**
 * The sites no other site holds: a site is dropped when another of a different target starts at or before it and
 * ends at or after its target (`a.b.c()` holds `a.b`). In their own order.
 */
function outermost<T extends { from: number; to: number; id: number }>(sites: readonly T[]): T[] {
  // Sites by start; for each start, the two largest ends of different targets among the sites starting there or before.
  const order = sites.map((_, index) => index).sort((a, b) => sites[a]!.from - sites[b]!.from);
  const ends = new Map<number, number>();
  type Top = { id: number; to: number };
  const top: { best: Top | null; second: Top | null } = { best: null, second: null };
  const held = new Set<number>();
  for (let at = 0; at < order.length;) {
    let next = at;
    const from = sites[order[at]!]!.from;
    for (; next < order.length && sites[order[next]!]!.from === from; next++) {
      const { id, to } = sites[order[next]!]!;
      const end = Math.max(ends.get(id) ?? -1, to);
      ends.set(id, end);
      if (top.best?.id === id) top.best = { id, to: end };
      else if (!top.best || end > top.best.to) {
        top.second = top.best;
        top.best = { id, to: end };
      } else if (top.second?.id === id || !top.second || end > top.second.to) top.second = { id, to: end };
    }
    for (let one = at; one < next; one++) {
      const site = sites[order[one]!]!;
      const other = top.best?.id !== site.id ? top.best : top.second;
      if (other && site.to <= other.to) held.add(order[one]!);
    }
    at = next;
  }
  return sites.filter((_, index) => !held.has(index));
}

/** The node itself, or the first of the layout's prefix nodes directly before it. */
function prefixed(node: Node, layout: SpanLayout): Node {
  let first = node;
  while (first.previousNamedSibling && layout.prefixes?.includes(first.previousNamedSibling.type)) first = first.previousNamedSibling;
  return first;
}

/** A node's tokens without comments or whitespace: `args // note⏎ .join` → `args.join`. */
function codeText(node: Node): string {
  if (node.childCount === 0) return node.text;
  return node.children.filter((child) => child !== null && !child.isExtra).map((child) => codeText(child!)).join("");
}

function contains(outer: Node, inner: Node): boolean {
  return outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex;
}

function size(node: Node): number {
  return node.endIndex - node.startIndex;
}

/** Whether a node sits under one of the signature node types the adapter names, inside its routine's scope node. */
function inSignature(node: Node, scope: Node, signatures: readonly string[] | undefined): boolean {
  if (!signatures?.length) return false;
  for (let parent = node.parent; parent !== null && parent.id !== scope.id; parent = parent.parent) if (signatures.includes(parent.type)) return true;
  return false;
}

/**
 * Whether a call site runs on some paths only: under a node the adapter names in `branches` (an else, a loop, a
 * catch), or in the body of a guarded node (an if) rather than its condition. Node types are the grammar's: the
 * adapter knows them, the kit does not.
 */
function conditional(node: Node, scope: Node | null, branches: AdapterSpec["branches"]): boolean {
  if (!branches) return false;
  const some = new Set(branches.someNodes);
  const guarded = new Set(branches.guardedNodes ?? []);
  const field = branches.conditionField ?? CONDITION_FIELD;
  for (let child = node, parent = node.parent; parent !== null && (scope === null || parent.id !== scope.id); child = parent, parent = parent.parent) {
    if (some.has(parent.type)) return true;
    // A guard's condition always runs; its consequence and alternative do not.
    if (guarded.has(parent.type) && parent.childForFieldName(field)?.id !== child.id) return true;
  }
  return false;
}
