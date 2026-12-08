import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { CodeSymbol, FileScan, LanguageAdapter, LanguageForm, Marker, Node, Position, Range } from "./contract.js";
import { FIXTURES, type Fixture, LANG_DEFAULTS, LANGUAGE_FORMS, type MarkerExpect, type SymbolExpect, TEST_SEPARATOR } from "@pal-lang/sdk/lang";
import { stringValue } from "./literals.js";
import { bareParameter, moduleParts, namesOf, packageName, rewriteTitle } from "./names.js";
import { defaultedFacts } from "./queries.js";
import { isReceiver } from "./scope.js";
import { refusalsOf } from "../engine/refusals.js";
import type { Source } from "../config/config.js";
import type { CatalogFile } from "../engine/catalog.js";
import type { MappingIndex } from "../engine/mapping.js";
import { mapPath } from "../engine/workspace.js";
import { importBinding, resolveSite } from "../engine/refs.js";

export { FIXTURES, type Fixture };

/** The neutral tokens of a condition's shape (`ShapeToken`). */
const SHAPE_TOKENS = new Set(["and", "or", "not", "lt", "le", "gt", "ge", "eq", "ne", "in", "is"]);

// Ids compare as the plugin reports them: a private name a fixture needs is spelt alike in every language (`_hidden`).
const before = (a: Position, b: Position): boolean => a.line < b.line || (a.line === b.line && a.col <= b.col);
/** A title's words, lower case: split at a change to upper case, `_` and space (`testChargesOnce` is `test charges once`). */
const words = (title: string): string[] =>
  title.replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2").split(/[_\s]+/u).filter(Boolean).map((word) => word.toLowerCase());
/**
 * Whether a title, as the plugin reports it, holds the fixture's words in order: a runner's own words around them
 * (pytest's `test_`, a `Test` class suffix) are the language's, so `test_charges_once` and `charges once` both hold
 * "charges once".
 */
const titled = (title: string, want: string): boolean => {
  const have = words(title);
  const need = words(want);
  return need.length > 0 && have.some((_, at) => need.every((word, index) => have[at + index] === word));
};

/**
 * Registers one `node:test` test per shared fixture. `sources` is
 * the directory holding one source per fixture, `<fixture id><extension>`.
 */
export function conformance(adapter: LanguageAdapter, options: { sources: string | URL; extension: string }): void {
  const dir = typeof options.sources === "string" ? options.sources : fileURLToPath(options.sources);
  describe(`conformance: ${adapter.languageId}`, () => {
    if (adapter.effects) {
      it("effects: each category names import module patterns", () => {
        const categories = Object.entries(adapter.effects!);
        assert.ok(categories.length > 0, "effects names no category");
        for (const [category, patterns] of categories) {
          assert.match(category, /^[a-z][a-z0-9_-]*$/, `effects category \`${category}\`: lower case`);
          assert.ok(patterns.length > 0 && patterns.every((pattern) => typeof pattern === "string" && pattern.trim() === pattern && pattern.length > 0), `effects.${category}: non-empty module patterns`);
        }
      });
    }
    if (adapter.stringLiteral) {
      it("stringLiteral: a pattern with a text group, and an interpolation that compiles", () => {
        const { pattern, interpolation } = adapter.stringLiteral!;
        assert.ok(/\(\?<text>/.test(pattern), "stringLiteral.pattern captures a group named text");
        assert.doesNotThrow(() => new RegExp(pattern, "su"), "stringLiteral.pattern compiles");
        if (interpolation !== undefined) assert.doesNotThrow(() => new RegExp(interpolation, "gu"), "stringLiteral.interpolation compiles");
        const interpolated = adapter.stringLiteral!.interpolated;
        if (interpolated !== undefined) assert.doesNotThrow(() => new RegExp(interpolated, "su"), "stringLiteral.interpolated compiles");
        const inline = adapter.stringLiteral!.inline;
        if (inline !== undefined) assert.ok(/\(\?<text>/.test(inline) && (() => { try { new RegExp(inline, "gu"); return true; } catch { return false; } })(), "stringLiteral.inline compiles and captures a group named text");
      });
    }
    if (adapter.environmentReads) {
      it("environmentReads: the queries compile and capture @env.name", () => {
        const grammar = adapter.grammarFor?.(`environment${options.extension}`);
        assert.ok(grammar, "environmentReads needs the grammar of the file (grammarFor)");
        assert.doesNotThrow(() => grammar!.query(adapter.environmentReads!), "environmentReads compiles");
        assert.match(adapter.environmentReads!, /@env\.name\b/, "environmentReads captures @env.name");
      });
    }
    if (adapter.refusalAssertion) {
      it("refusalAssertion: compiles", () => assert.doesNotThrow(() => new RegExp(adapter.refusalAssertion!, "u")));
    }
    if (adapter.raisesAssertion) {
      it("raisesAssertion: compiles with a class, and names it with {class}", () => {
        assert.match(adapter.raisesAssertion!, /\{class\}/, "raisesAssertion has {class}");
        assert.doesNotThrow(() => new RegExp(adapter.raisesAssertion!.replaceAll("{class}", "Example"), "u"));
      });
    }
    if (adapter.parameterizedCase) {
      it("parameterizedCase: compiles", () => assert.doesNotThrow(() => new RegExp(adapter.parameterizedCase!, "u")));
    }
    if (adapter.argumentPrefix) {
      it("argumentPrefix: compiles", () => assert.doesNotThrow(() => new RegExp(adapter.argumentPrefix!, "u")));
    }
    it("how the language is written: its patterns compile, its brackets and separators are text", () => {
      if (adapter.identifier !== undefined) {
        assert.doesNotThrow(() => new RegExp(`^(?:${adapter.identifier})$`, "u"), "identifier compiles (Unicode)");
        assert.ok(!new RegExp(`^(?:${adapter.identifier})$`, "u").test(""), "identifier matches no empty name");
        assert.ok(!new RegExp(`^(?:${adapter.identifier})$`, "u").test("a.b"), "identifier matches one name, not a dotted one");
      }
      if (adapter.parameterMarks !== undefined) assert.doesNotThrow(() => new RegExp(adapter.parameterMarks!, "u"), "parameterMarks compiles");
      if (adapter.parameterMarks !== undefined) assert.match(adapter.parameterMarks, /^\^/, "parameterMarks is anchored at the start (^)");
      if (adapter.call !== undefined) assert.ok(adapter.call.open.length > 0 && adapter.call.close.length > 0, "call: an open and a close");
      for (const [fact, list] of [["comments", adapter.comments], ["memberAccess", adapter.memberAccess], ["typeArguments", adapter.typeArguments], ["blockOpeners", adapter.blockOpeners], ["moduleSeparators", adapter.moduleSeparators], ["runnerName", adapter.runnerName]] as const) {
        if (list !== undefined) assert.ok(list.every((one) => typeof one === "string" && one.length > 0), `${fact}: non-empty strings`);
      }
      if (adapter.comments !== undefined) assert.ok(adapter.comments.length > 0, "comments: at least one node type");
      if (adapter.testId !== undefined) assert.ok(adapter.testId.separator.length > 0 && adapter.testId.separator !== ".", "testId: a separator other than `.`");
      for (const [spelling, token] of Object.entries(adapter.operators ?? {})) {
        assert.ok(spelling.length > 0, "operators: a spelling is no empty text");
        for (const one of typeof token === "string" ? [token] : token) assert.ok(SHAPE_TOKENS.has(one), `operators: ${spelling} is ${one}, no neutral token (${[...SHAPE_TOKENS].join(" ")})`);
      }
      if (adapter.numberLiteral !== undefined) {
        const { pattern, named } = adapter.numberLiteral;
        assert.doesNotThrow(() => new RegExp(pattern, "gu"), "numberLiteral.pattern compiles");
        assert.ok(!new RegExp(pattern, "u").test("name"), "numberLiteral.pattern finds no number in a name without digits");
        if (named !== undefined) assert.equal(new RegExp(`${named}|`, "u").exec("")!.length - 1, 1, "numberLiteral.named has one group, the digits");
      }
    });
    // The facts the plugin leaves to the contract's defaults, in the case's name: printed on every run, never failing.
    const defaulted = defaultedFacts(adapter);
    it(`defaults: ${defaulted.length ? `${defaulted.length} left to the contract's default: ${defaulted.join(", ")}` : "none left to the contract's default"}`, () => {
      for (const fact of defaulted) assert.ok(LANG_DEFAULTS.some((one) => one.fact === fact) || fact.startsWith("manifests["), `${fact}: a fact of the defaults table`);
    });
    it("lacks, nonCodeExtensions, testId.rewrite: forms of the kit, extensions with their dot, rewrites that compile", () => {
      for (const form of adapter.lacks ?? []) assert.ok(LANGUAGE_FORMS.includes(form), `lacks: ${form} is no form of the kit (${LANGUAGE_FORMS.join(" ")})`);
      for (const extension of adapter.nonCodeExtensions ?? []) {
        assert.match(extension, /^\.[a-z0-9][a-z0-9.+-]*$/, `nonCodeExtensions: ${extension} is a lower-case extension with its dot`);
        assert.ok(!adapter.fileExtensions.includes(extension), `nonCodeExtensions: ${extension} is an extension the plugin reads as code`);
      }
      for (const rewrite of adapter.testId?.rewrite ?? []) {
        assert.doesNotThrow(() => new RegExp(rewrite.pattern, "gu"), `testId.rewrite: ${rewrite.pattern} compiles`);
        assert.ok(!new RegExp(rewrite.pattern, "gu").test(""), `testId.rewrite: ${rewrite.pattern} matches no empty text`);
      }
    });
    if (adapter.manifests) {
      it("manifests: each names a file, a format core reads or its own read, key paths, and a requirementName with one group", () => {
        for (const manifest of adapter.manifests!) {
          assert.match(manifest.file, /^[^/\\]+$/, `manifest file \`${manifest.file}\`: a file name, no directory`);
          // A format core parses (the contract's own closed set), unless the plugin reads the file itself.
          assert.ok(manifest.read !== undefined || manifest.format === "json" || manifest.format === "toml", `${manifest.file}: format json or toml, or its own read`);
          const paths = [manifest.name, manifest.workspaces, ...(manifest.entries ?? []).map((entry) => entry.path), ...(manifest.dependencies ?? [])].filter((path) => path !== undefined);
          for (const path of paths) assert.match(path!, /^[^.\s]+(\.[^.\s]+)*$/, `${manifest.file}: key path \`${path}\``);
          if (manifest.requirementName !== undefined) {
            // One group, the package name: what a requirement string of `dependencies` names.
            assert.doesNotThrow(() => new RegExp(manifest.requirementName!, "u"), `${manifest.file}: requirementName compiles`);
            assert.equal(new RegExp(`${manifest.requirementName}|`, "u").exec("")!.length - 1, 1, `${manifest.file}: requirementName has one group, the package name`);
          }
          for (const entry of manifest.entries ?? []) {
            assert.ok(entry.kind === "command" || entry.kind === "export", `${manifest.file} ${entry.path}: kind command or export`);
            assert.ok(entry.value === "file" || entry.value === "module:function", `${manifest.file} ${entry.path}: value file or module:function`);
          }
        }
      });
    }
    const read = (adapter.manifests ?? []).filter((manifest) => manifest.read !== undefined);
    if (read.length) {
      it("manifests read by the plugin: its conformance sources' manifest gives a name, and names and entries as text", () => {
        let seen = 0;
        for (const manifest of read) {
          const path = `${dir.replace(/\/$/, "")}/${manifest.file}`;
          if (!existsSync(path)) continue;
          seen++;
          const facts = manifest.read!(readFileSync(path, "utf8"));
          assert.ok(facts, `${manifest.file}: read gives nothing for the conformance sources' ${manifest.file}`);
          assert.ok(typeof facts.name === "string" && facts.name.trim().length > 0, `${manifest.file}: read gives no name`);
          for (const name of facts.dependencies ?? []) assert.ok(typeof name === "string" && name.trim() === name && name.length > 0, `${manifest.file}: dependency ${JSON.stringify(name)}: a name`);
          for (const entry of facts.entries ?? []) {
            assert.ok(entry.kind === "command" || entry.kind === "export", `${manifest.file} ${entry.name}: kind command or export`);
            assert.ok(entry.value === "file" || entry.value === "module:function", `${manifest.file} ${entry.name}: value file or module:function`);
          }
        }
        assert.ok(seen > 0, `no manifest the plugin reads itself (${read.map((one) => one.file).join(", ")}) in the conformance sources`);
      });
    }
    const lacked = new Set<LanguageForm>(adapter.lacks ?? []);
    for (const fixture of FIXTURES) {
      // An optional part of the contract is checked only for a plugin that has it.
      const has = fixture.requires === undefined || HAS[fixture.requires](adapter);
      if (!has) {
        it.skip(`${fixture.id}: ${fixture.about} (the plugin has no ${MISSING[fixture.requires!]})`);
        continue;
      }
      // A case about a form the language lacks is skipped; an expectation that needs one is left out, and the case says so.
      const about = (fixture.needs ?? []).filter((form) => lacked.has(form));
      if (about.length) {
        it.skip(`${fixture.id}: ${fixture.about} (the plugin states ${adapter.languageId} lacks ${about.join(", ")})`);
        continue;
      }
      // A case added after the contract's version needs its source only from a plugin that has written it.
      if (fixture.optional && !existsSync(`${dir.replace(/\/$/, "")}/${fixture.id}${options.extension}`)) {
        it.skip(`${fixture.id}: ${fixture.about} (the plugin has no source for this later case: ${fixture.id}${options.extension})`);
        continue;
      }
      const { fixture: kept, left } = withoutLacked(fixture, lacked);
      const note = left.length ? ` (not checked: what needs ${left.join(", ")}, which the plugin states ${adapter.languageId} lacks)` : "";
      it(`${fixture.id}: ${fixture.about}${note}`, () => conformanceCase(adapter, kept, { sources: dir, extension: options.extension }));
    }
  });
}

/** One shared fixture checked against a plugin's source `<sources>/<fixture id><extension>`: throws where it fails. */
export function conformanceCase(adapter: LanguageAdapter, fixture: Fixture, options: { sources: string; extension: string }): void {
  const path = `${options.sources.replace(/\/$/, "")}/${fixture.id}${options.extension}`;
  assert.ok(existsSync(path), `missing conformance source ${path}`);
  const source = readFileSync(path);
  const lines = source.toString("utf8").split("\n");
  const scan = adapter.scan(`${fixture.id}${options.extension}`, new Uint8Array(source), fixture.test === true);
  check(adapter, scan, fixture, lines);
  if (fixture.expect.binds || fixture.expect.resolves) checkAcross(adapter, fixture, scan, options);
  if (fixture.expect.commentNodes) checkCommentNodes(adapter, `${fixture.id}${options.extension}`, source.toString("utf8"));
  if (fixture.expect.dynamic) checkDynamic(adapter, `${fixture.id}${options.extension}`, source.toString("utf8"), fixture.expect.dynamic);
  if (fixture.expect.mains) checkMains(adapter, `${fixture.id}${options.extension}`, source.toString("utf8"), fixture.expect.mains);
}

/**
 * The fixture without the expectations that need a form of code the language lacks (an expectation's `needs`), and
 * those forms, in the kit's order.
 */
export function withoutLacked(fixture: Fixture, lacked: ReadonlySet<LanguageForm>): { fixture: Fixture; left: LanguageForm[] } {
  const left = new Set<LanguageForm>();
  const keep = (item: unknown): boolean => {
    const needs = (item as { needs?: LanguageForm } | null)?.needs;
    if (needs !== undefined && lacked.has(needs)) { left.add(needs); return false; }
    return true;
  };
  const expect = Object.fromEntries(Object.entries(fixture.expect as Record<string, unknown>).flatMap(([key, value]): [string, unknown][] => {
    if (Array.isArray(value)) return [[key, value.filter(keep)]];
    if (value !== null && typeof value === "object" && !keep(value)) return [];
    return [[key, value]];
  })) as Fixture["expect"];
  return { fixture: { ...fixture, expect }, left: LANGUAGE_FORMS.filter((form) => left.has(form)) };
}

/** Whether a plugin has an optional part of the contract a fixture requires, and what it lacks when it does not. */
const HAS: Record<NonNullable<Fixture["requires"]>, (adapter: LanguageAdapter) => boolean> = {
  types: (adapter) => adapter.features.includes("types"),
  dynamic: (adapter) => adapter.dynamicAccess !== undefined,
  mains: (adapter) => adapter.mains !== undefined,
  constructors: (adapter) => !!adapter.constructors?.length,
  typeNames: (adapter) => adapter.typeNames !== undefined && !!adapter.builtinTypes?.length,
  annotations: (adapter) => adapter.features.includes("annotations"),
  awaited: (adapter) => adapter.features.includes("awaited"),
  signatures: (adapter) => !!adapter.signatures?.length,
  routines: (adapter) => adapter.features.includes("routines"),
  branches: (adapter) => adapter.features.includes("branches"),
  texts: (adapter) => adapter.features.includes("texts"),
  conditions: (adapter) => adapter.features.includes("conditions"),
  writes: (adapter) => adapter.features.includes("writes"),
  shapes: (adapter) => adapter.features.includes("conditions") && adapter.operators !== undefined,
  numbers: (adapter) => adapter.numberLiteral !== undefined,
  strings: (adapter) => adapter.stringLiteral !== undefined,
  refusals: (adapter) => adapter.features.includes("refusals"),
  owners: (adapter) => adapter.features.includes("owners"),
  receivers: (adapter) => adapter.features.includes("receivers"),
  directoryScope: (adapter) => adapter.moduleScope === "directory",
};
const MISSING: Record<NonNullable<Fixture["requires"]>, string> = {
  types: "@reference.type captures", dynamic: "dynamicAccess queries", mains: "mains queries", constructors: "constructors",
  typeNames: "typeNames and builtinTypes", annotations: "@local.annotation captures", awaited: "@local.awaited captures", signatures: "signatures",
  routines: "@return.routine captures", branches: "@local.branch captures", texts: "@local.text captures", conditions: "@condition captures", writes: "@write captures",
  shapes: "@condition captures and operators", numbers: "numberLiteral", strings: "stringLiteral", refusals: "@refusal captures",
  owners: "@owner captures", receivers: "@param.receiver captures", directoryScope: "moduleScope directory",
};

/** The source a fixture's files make, at the root of the plugin's conformance sources. */
const KIT_SOURCE = "conformance";

/**
 * The fixture's own file and its `files`, catalogued as one source whose root is the plugin's conformance sources, and
 * what core reads over them: its imports' bindings and its sites, resolved as a project's are.
 */
function checkAcross(adapter: LanguageAdapter, fixture: Fixture, scan: FileScan, options: { sources: string; extension: string }): void {
  const root = options.sources.replace(/\/$/, "");
  const own = `${fixture.id}${options.extension}`;
  const catalog = new Map<string, CatalogFile>([[own, { path: own, source: KIT_SOURCE, test: fixture.test === true, scan }]]);
  for (const id of fixture.files ?? []) {
    const path = `${id}${options.extension}`;
    assert.ok(existsSync(`${root}/${path}`), `missing conformance source ${root}/${path}`);
    catalog.set(path, { path, source: KIT_SOURCE, test: false, scan: adapter.scan(path, new Uint8Array(readFileSync(`${root}/${path}`)), false) });
  }
  const sorted = new Map([...catalog].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const source: Source = { alias: KIT_SOURCE, pal: ".pal", path: ".", language: adapter.languageId, languages: [adapter.languageId], extensions: {}, bootstrap: null, tests: [], exclude: [] };
  const read = (path: string): string | null => (existsSync(`${root}/${path}`) ? readFileSync(`${root}/${path}`, "utf8") : null);
  const aliases = adapter.importAliases?.(read, ".") ?? [];
  const topSymbols = new Map<string, { file: string; symbol: CodeSymbol }[]>();
  const childSymbols = new Map<string, CodeSymbol[]>();
  for (const file of sorted.values()) {
    for (const symbol of file.scan.symbols) {
      if (symbol.parent !== null) childSymbols.set(`${file.path}#${symbol.parent}`, [...childSymbols.get(`${file.path}#${symbol.parent}`) ?? [], symbol]);
      else if (!file.test) topSymbols.set(symbol.name, [...topSymbols.get(symbol.name) ?? [], { file: file.path, symbol }]);
    }
  }
  const index: MappingIndex = {
    catalog: sorted,
    sources: new Map([[KIT_SOURCE, source]]),
    adapters: new Map([[KIT_SOURCE, adapter]]),
    adapterFor: () => adapter,
    adaptersOf: () => [adapter],
    declarations: new Map(),
    childDeclarations: new Map(),
    topDeclarations: new Map(),
    topSymbols: new Map([[KIT_SOURCE, topSymbols]]),
    childSymbols,
    bySymbol: new Map(),
    coveringPal: new Map(),
    palByModule: new Map(),
    importAliases: new Map(aliases.length ? [[KIT_SOURCE, aliases]] : []),
    mapIn: (dir) => mapPath(dir, () => false),
    symbol(ref) {
      const symbol = sorted.get(ref.file)?.scan.symbols.find((candidate) => candidate.id === ref.id);
      return symbol ? { file: ref.file, symbol } : null;
    },
  };
  const file = sorted.get(own)!;
  const place = (id: string): string => `${id}${options.extension}`;
  for (const want of fixture.expect.binds ?? []) {
    const imported = scan.imports.find((item) => item.local === want.local);
    assert.ok(imported, `import ${want.local} not reported; found ${scan.imports.map((item) => item.local).join(", ")}`);
    const bound = importBinding(index, file, imported);
    const expected = want.id === undefined ? { file: place(want.file) } : { file: place(want.file), id: want.id };
    assert.deepEqual(bound, expected, `import ${want.local} (${imported.module}): what it binds, by importCandidates, moduleFiles and importedModule`);
  }
  const symbols = new Map(scan.symbols.map((item) => [item.id, item]));
  for (const want of fixture.expect.resolves ?? []) {
    const site = scan.referenceSites.find((item) => item.in === want.in && (item.text === want.text || (item.text.endsWith(`.${want.text}`) && isReceiver(adapter, symbols, item.in, item.text.split(".")[0]!) && item.text.split(".").length === want.text.split(".").length + 1)));
    assert.ok(site, `reference ${want.text} in ${want.in ?? "top-level code"} not reported; found ${scan.referenceSites.map((item) => `${item.in}:${item.text}`).join(", ")}`);
    const ref = resolveSite(index, file, site);
    const target = { file: place(want.to.file ?? fixture.id), id: want.to.id };
    assert.ok(ref.kind === "certain" && ref.targets.some((one) => one.file === target.file && one.id === target.id), `reference ${site.text} in ${want.in ?? "top-level code"}: resolves to ${JSON.stringify(ref)}, not certainly ${target.file}::${target.id}`);
  }
}

/** Every comment line of the source lies in a node of a type the plugin's `layout.comments` names. */
function checkCommentNodes(adapter: LanguageAdapter, path: string, text: string): void {
  const grammar = adapter.grammarFor?.(path);
  assert.ok(grammar, "comment nodes need the grammar of the file (grammarFor)");
  const types = adapter.comments ?? [];
  const lines = new Set<number>();
  const visit = (node: Node): void => {
    if (types.includes(node.type)) for (let row = node.startPosition.row; row <= node.endPosition.row; row++) lines.add(row + 1);
    for (const child of node.children) if (child) visit(child);
  };
  const tree = grammar.parse(text);
  visit(tree.rootNode);
  tree.delete();
  const commented = text.split("\n").flatMap((line, at) => (line.trim().startsWith(adapter.lineComment) ? [at + 1] : []));
  assert.ok(commented.length > 0, "the source holds comment lines");
  for (const line of commented) assert.ok(lines.has(line), `line ${line}: a comment in no node layout.comments names (${types.join(", ")})`);
}

/** The `mains` query on the fixture: the mains it captures, each with `@main`, and the handlers they call. */
function checkMains(adapter: LanguageAdapter, path: string, text: string, want: NonNullable<Fixture["expect"]["mains"]>): void {
  const grammar = adapter.grammarFor?.(path);
  assert.ok(grammar, "mains needs the grammar of the file (grammarFor)");
  const matches = grammar.query(adapter.mains!).matches(grammar.parse(text).rootNode);
  const mains = new Set(matches.flatMap((match) => match.captures.filter((capture) => capture.name === "main").map((capture) => capture.node.startIndex)));
  assert.equal(mains.size, want.count, `mains: ${mains.size} @main blocks, expected ${want.count}`);
  const handlers = matches.flatMap((match) => match.captures.filter((capture) => capture.name === "main.handler").map((capture) => capture.node.text));
  for (const handler of want.handlers ?? []) assert.ok(handlers.includes(handler), `mains: no @main.handler ${handler}; found ${handlers.join(", ")}`);
  assert.ok(matches.every((match) => match.captures.some((capture) => capture.name === "main")), "every mains match captures @main");
}

/** The `dynamicAccess` query on the fixture: the names and targets it captures include the expected ones. */
function checkDynamic(adapter: LanguageAdapter, path: string, text: string, want: { names?: string[]; targets?: string[] }): void {
  const grammar = adapter.grammarFor?.(path);
  assert.ok(grammar, "dynamicAccess needs the grammar of the file (grammarFor)");
  const matches = grammar.query(adapter.dynamicAccess!).matches(grammar.parse(text).rootNode);
  const captured = (name: string) => matches.flatMap((match) => match.captures.filter((capture) => capture.name === name).map((capture) => capture.node.text));
  for (const name of want.names ?? []) assert.ok(captured("dynamic.name").includes(name), `dynamicAccess: no @dynamic.name ${name}; found ${captured("dynamic.name").join(", ")}`);
  for (const target of want.targets ?? []) assert.ok(captured("dynamic.target").includes(target), `dynamicAccess: no @dynamic.target ${target}; found ${captured("dynamic.target").join(", ")}`);
  assert.ok(matches.every((match) => match.captures.some((capture) => capture.name === "dynamic")), "every dynamicAccess match captures @dynamic");
}

function check(adapter: LanguageAdapter, scan: FileScan, fixture: Fixture, lines: readonly string[]): void {
  const { expect } = fixture;
  // A text through a receiver, without it: a word of `receivers`, or the receiver a routine around names (`@param.receiver`).
  const symbolMap = new Map(scan.symbols.map((item) => [item.id, item]));
  const receiverless = (text: string, within: string | null): string => {
    const [first, ...rest] = text.split(".");
    return rest.length > 0 && isReceiver(adapter, symbolMap, within, first!) ? rest.join(".") : text;
  };
  const spanLines = (span: Range) => lines.slice(span.start.line - 1, span.end.col === 1 ? span.end.line - 1 : span.end.line);

  for (const want of expect.symbols ?? []) {
    const symbol = scan.symbols.find((candidate) => candidate.id === want.id);
    assert.ok(symbol, `symbol ${want.id} not reported; found ${scan.symbols.map((item) => item.id).join(", ")}`);
    checkSymbol(adapter, symbol, want, lines, adapter.features.includes("async"));
    if (want.returnsRoutine !== undefined) assert.equal(symbol.returnsRoutine === undefined ? null : symbol.returnsRoutine, want.returnsRoutine, `symbol ${want.id}: the routine it returns by name (@return.routine)`);
    for (const [name, names] of Object.entries(want.typeNames ?? {})) {
      const written: string | null | undefined = symbol.params.find((param) => bareParameter(adapter, param.name) === name)?.type;
      assert.ok(written, `symbol ${want.id}: parameter ${name} has no written type`);
      const read = adapter.typeNames!(written);
      if (names === "builtin") assert.ok(read?.length && read.every((one) => adapter.builtinTypes!.includes(one)), `symbol ${want.id}: typeNames(${written}) gives ${JSON.stringify(read)}, not names among builtinTypes`);
      else assert.deepEqual(read === null ? null : [...read], names, `symbol ${want.id}: typeNames(${written})`);
    }
  }

  for (const want of expect.locals ?? []) {
    const symbols = new Map(scan.symbols.map((item) => [item.id, item]));
    const found = (scan.localTypes ?? []).find((item) => (want.member ? item.name.includes(".") && receiverless(item.name, item.in) === want.name : item.name === want.name)
      && (want.owner !== undefined ? (symbols.get(item.in ?? "")?.parent ?? null) === want.owner : item.in === (want.in ?? null))
      && (want.kind === undefined || want.kind.includes(item.kind ?? "call"))
      && (want.type === undefined || item.type === want.type) && (want.branch === undefined || (item.branch === true) === want.branch));
    assert.ok(found, `local ${want.name}${want.kind ? ` (${want.kind.join(" or ")})` : ""} in ${want.owner ? `a method of ${want.owner}` : want.in ?? "top-level code"} not reported; found ${(scan.localTypes ?? []).map((item) => `${item.in}:${item.name}=${item.kind ?? "call"} ${item.type}`).join(", ")}`);
    if (want.type !== undefined) assert.equal(found.type, want.type, `local ${want.name}: type as written`);
    if (want.builtin) assert.ok(adapter.builtinTypes?.includes(found.type), `local ${want.name}: ${found.type} is not among builtinTypes`);
  }

  for (const want of expect.texts ?? []) {
    const found = (scan.texts ?? []).find((item) => item.name === want.name && item.in === want.in);
    const listed = (scan.texts ?? []).map((item) => `${item.in}:${item.name}=${item.text}`).join(", ");
    if (want.absent) {
      assert.ok(!found, `text ${want.name} in ${want.in ?? "top-level code"}: reported (${found?.text}), though the name is not bound once to a literal`);
      continue;
    }
    assert.ok(found, `text ${want.name} in ${want.in ?? "top-level code"} not reported; found ${listed}`);
    const read = stringValue(adapter, found.text) ?? found.text;
    if (want.value !== undefined) assert.equal(read, want.value, `text ${want.name}: the literal's text`);
    if (want.starts !== undefined) assert.ok(read.startsWith(want.starts), `text ${want.name}: ${read} does not start with ${want.starts}`);
  }

  for (const want of expect.conditions ?? []) {
    const site = scan.referenceSites.filter((item) => item.in === want.in && receiverless(item.text, item.in) === want.site && item.call)
      .sort((a, b) => a.position.line - b.position.line || a.position.col - b.position.col)[0];
    assert.ok(site, `call ${want.site} in ${want.in} not reported`);
    const around = (scan.conditions ?? []).filter((item) => !item.kind && item.in === want.in && before(item.body.start, site.position) && before(site.position, item.body.end))
      .sort((a, b) => a.line - b.line || (b.body.end.line - b.body.start.line) - (a.body.end.line - a.body.start.line));
    if (want.count !== undefined) assert.equal(around.length, want.count, `call ${want.site}: conditions around it; found ${around.map((item) => item.text).join(" / ")}`);
    const innermost = around.at(-1);
    if (want.other !== undefined) assert.equal(innermost?.other === true, want.other, `call ${want.site}: ${want.other ? "in the branch that runs when the condition does not hold" : "in the branch that runs when it holds"}`);
    for (const word of want.includes ?? []) assert.ok(innermost?.text.includes(word), `call ${want.site}: the condition around it (${innermost?.text}) holds ${word}`);
    if (want.shape !== undefined && HAS.shapes(adapter)) assert.deepEqual([...innermost?.shape ?? []], want.shape, `call ${want.site}: the shape of the condition around it (${innermost?.text}), by operators`);
  }

  if (HAS.shapes(adapter)) for (const want of expect.returns ?? []) {
    const found = (scan.conditions ?? []).filter((item) => item.kind === "return" && item.in === want.in).sort((a, b) => a.line - b.line);
    assert.deepEqual(found.map((item) => [...item.shape ?? []]), want.shapes, `routine ${want.in}: the conditions it returns, by shape; found ${found.map((item) => item.text).join(" / ")}`);
  }

  // A routine's lines, as written: where a fixture's values are read.
  const routineLines = (id: string): string[] => {
    const symbol = scan.symbols.find((item) => item.id === id);
    assert.ok(symbol, `routine ${id} not reported`);
    return lines.slice(symbol.range.start.line - 1, symbol.range.end.line);
  };
  for (const want of expect.numbers ?? []) {
    const literal = adapter.numberLiteral!;
    const read = routineLines(want.in).flatMap((line) => [...line.matchAll(new RegExp(literal.pattern, "gu"))].map((match) => literal.value(match[0])));
    assert.deepEqual(read, want.values, `routine ${want.in}: its numbers through numberLiteral`);
  }
  for (const want of expect.strings ?? []) {
    const inline = adapter.stringLiteral!.inline;
    assert.ok(inline, "stringLiteral.inline finds a literal inside a line");
    const read = routineLines(want.in).flatMap((line) => [...line.matchAll(new RegExp(inline, "gu"))].map((match) => {
      const text = stringValue(adapter, match[0]);
      assert.equal(text, match.groups?.["text"], `literal ${match[0]}: inline's text group and pattern's text agree`);
      return text;
    }));
    assert.deepEqual(read, want.values, `routine ${want.in}: its string literals through stringLiteral`);
  }

  for (const want of expect.writes ?? []) {
    const found = (scan.writes ?? []).filter((item) => item.path === want.path && item.in === want.in);
    const listed = (scan.writes ?? []).map((item) => `${item.in}:${item.path}@${item.line}`).join(", ");
    if (want.absent) {
      assert.equal(found.length, 0, `write ${want.path} in ${want.in ?? "top-level code"}: reported, though it is no write to an attribute path`);
      continue;
    }
    if (want.count !== undefined) assert.equal(found.length, want.count, `write ${want.path} in ${want.in ?? "top-level code"}: how many; found ${listed}`);
    else assert.ok(found.length, `write ${want.path} in ${want.in ?? "top-level code"} not reported; found ${listed}`);
  }

  for (const want of expect.refusals ?? []) {
    // As core reads them: each raise as kind `raise`, then each refusal with its kind.
    const all = refusalsOf(scan);
    const found = all.filter((item) => item.in === want.in);
    const listed = all.map((item) => `${item.in ?? "top-level code"}:${item.kind}@${item.line}`).join(", ") || "none";
    assert.deepEqual(found.map((item) => item.kind), want.kinds, `refusals in ${want.in ?? "top-level code"}: their kinds in the order written; found ${listed}`);
    for (const word of want.includes ?? []) assert.ok(found.some((item) => item.text.includes(word)), `refusals in ${want.in ?? "top-level code"}: none holds "${word}"; found ${found.map((item) => item.text).join(" | ")}`);
  }

  for (const want of expect.imports ?? []) {
    const found = scan.imports.find((item) => item.local === want.local);
    assert.ok(found, `import ${want.local} not reported`);
    assert.equal(found.name, want.name, `import ${want.local}: name`);
    // The module's parts by the plugin's `moduleSeparators` end with the fixture's (written with `.`).
    const parts = moduleParts(adapter, found.module);
    const wanted = want.module.split(".");
    assert.deepEqual(parts.slice(-wanted.length), wanted, `import ${want.local}: module ${found.module} does not end with ${want.module}`);
  }

  for (const want of expect.references ?? []) {
    const site = scan.referenceSites.find((item) => item.in === want.in && receiverless(item.text, item.in) === want.text && item.call === want.call);
    assert.ok(site, `reference ${want.text} (call: ${want.call}) in ${want.in ?? "top-level code"} not reported; found ${scan.referenceSites.map((item) => `${item.in}:${item.text}`).join(", ")}`);
    if (want.args) assert.deepEqual(site.args, want.args, `reference ${want.text}: args`);
    if (want.result !== undefined) assert.equal(site.result === true, want.result, `reference ${want.text}: ${want.result ? "a member call on a call's result (@reference.result)" : "not a member call on a call's result"}`);
    if (want.signature !== undefined) assert.equal(site.signature === true, want.signature, `reference ${want.text}: ${want.signature ? "in its routine's signature (signatures)" : "not in its routine's signature"}`);
    assert.ok(before(site.position, site.end), `reference ${want.text}: ends before it starts`);
  }

  for (const want of expect.constructors ?? []) {
    const owner = scan.symbols.find((item) => item.id === want.class && item.kind === "class");
    assert.ok(owner, `class ${want.class} not reported`);
    const found = scan.symbols.some((item) => item.parent === owner.id && item.kind === "method" && adapter.constructors!.includes(item.name));
    assert.equal(found, want.defines, `class ${want.class}: ${want.defines ? "no method named as constructors names it" : "a method constructors names, though it defines none"}`);
  }

  for (const want of expect.types ?? []) {
    const site = (scan.typeSites ?? []).find((item) => item.in === want.in && item.text === want.text);
    assert.ok(site, `type site ${want.text} in ${want.in ?? "top-level code"} not reported; found ${(scan.typeSites ?? []).map((item) => `${item.in}:${item.text}`).join(", ")}`);
  }

  for (const want of expect.completes ?? []) {
    const order = scan.referenceSites
      .filter((item) => item.in === want.in && want.texts.includes(receiverless(item.text, item.in)))
      .sort((a, b) => a.end.line - b.end.line || a.end.col - b.end.col)
      .map((item) => receiverless(item.text, item.in));
    assert.deepEqual(order, want.texts, `sites in ${want.in ?? "top-level code"}: the order they complete in`);
  }

  for (const want of expect.markers ?? []) {
    const marker = scan.markers.find((item) => item.id === want.id);
    assert.ok(marker, `marker ${want.id} not reported; found ${scan.markers.map((item) => item.id).join(", ")}`);
    checkMarker(marker, want, spanLines, scan);
  }

  for (const want of expect.notes ?? []) {
    const note = (scan.notes ?? []).find((item) => (lines[item.position.line - 1] ?? "").includes(want.near));
    assert.ok(note, `no note read on the line with ${want.near}; found ${(scan.notes ?? []).map((item) => `[${item.tags.join(", ")}]@${item.position.line}`).join(", ")}`);
    const label = `note on the line with ${want.near}`;
    if (want.tags) assert.deepEqual(note.tags, want.tags, `${label}: tags`);
    if (want.text !== undefined) assert.equal(note.text, want.text, `${label}: text`);
    if (want.categories !== undefined) assert.deepEqual(note.categories ?? null, want.categories, `${label}: categories`);
    if (want.entities !== undefined) assert.deepEqual(note.entities ?? null, want.entities, `${label}: entities`);
  }

  for (const want of expect.problems ?? []) {
    const problem = scan.problems.find((item) => item.code === want.code && (lines[item.line - 1] ?? "").includes(want.near));
    assert.ok(problem, `${want.code} not reported on the line with ${want.near}; found ${scan.problems.map((item) => `${item.code}@${item.line}`).join(", ")}`);
  }
  for (const [prefix, count] of Object.entries(expect.markerCount ?? {})) {
    assert.equal(scan.markers.filter((item) => item.id.startsWith(`${prefix}:`)).length, count, `markers ${prefix}`);
  }

  for (const want of expect.tests ?? []) {
    const unit = scan.testUnits.find((item) => titled(item.title, want.title));
    assert.ok(unit, `test unit "${want.title}" not reported; found ${scan.testUnits.map((item) => item.title).join(", ")}`);
    const groups = unit.groups.map((id) => scan.testGroups.find((group) => group.id === id)?.title ?? id);
    assert.ok(groups.length === want.groups.length && groups.every((title, at) => titled(title, want.groups[at]!)), `test unit "${want.title}": groups ${JSON.stringify(groups)}, expected ${JSON.stringify(want.groups)}`);
  }
  for (const want of expect.groups ?? []) {
    assert.ok(scan.testGroups.some((item) => titled(item.title, want.title)), `test group "${want.title}" not reported`);
  }

  const names = namesOf(adapter);
  if (expect.names) {
    for (const site of scan.referenceSites) assert.ok(names.dotted.test(site.text), `reference ${site.text}: no dotted name of identifier ${adapter.identifier}`);
    for (const symbol of scan.symbols) assert.ok(names.name.test(symbol.name), `symbol ${symbol.id}: its name is no name of identifier ${adapter.identifier}`);
  }
  for (const want of expect.parameters ?? []) {
    const symbol = scan.symbols.find((item) => item.id === want.in);
    assert.ok(symbol, `routine ${want.in} not reported`);
    const bare = symbol.params.map((param) => bareParameter(adapter, param.name));
    for (const name of want.reads) {
      assert.ok(bare.includes(name), `routine ${want.in}: no parameter ${name} through parameterMarks; found ${bare.join(", ")} (written ${symbol.params.map((param) => param.name).join(", ")})`);
      assert.ok(scan.referenceSites.some((site) => site.in === want.in && receiverless(site.text, site.in).split(".")[0] === name), `routine ${want.in}: its body reads no ${name}; found ${scan.referenceSites.filter((site) => site.in === want.in).map((site) => site.text).join(", ")}`);
    }
  }
  for (const want of expect.modules ?? []) {
    const found = scan.imports.find((item) => item.local === want.local);
    assert.ok(found, `import ${want.local} not reported`);
    assert.deepEqual(moduleParts(adapter, found.module), want.parts, `import ${want.local}: module ${found.module} by moduleSeparators`);
    assert.equal(packageName(adapter, found.module), want.package, `import ${want.local}: packageOf(${found.module})`);
  }
  if (expect.headers) {
    assert.ok((scan.conditions ?? []).length > 0, "conditions reported");
    for (const condition of scan.conditions ?? []) {
      assert.equal(condition.text, condition.text.trim(), `condition ${condition.text}: no space around it`);
      for (const opener of adapter.blockOpeners ?? []) assert.ok(!condition.text.endsWith(opener), `condition ${condition.text}: ends with ${opener} (blockOpeners)`);
      // The condition itself (from `branches.conditionField`) is written inside its clause.
      if (condition.test !== undefined && !condition.text.endsWith("…") && !condition.test.endsWith("…")) assert.ok(condition.text.includes(condition.test), `condition ${condition.text}: its test ${condition.test} is not written in it (branches.conditionField)`);
    }
  }
  if (expect.access) {
    for (const site of scan.referenceSites) for (const spelling of adapter.memberAccess ?? []) assert.ok(!site.text.includes(spelling), `reference ${site.text}: holds ${spelling} (memberAccess)`);
  }
  for (const want of expect.ids ?? []) {
    const unit = scan.testUnits.find((item) => titled(item.title, want.title));
    assert.ok(unit, `test unit "${want.title}" not reported; found ${scan.testUnits.map((item) => item.title).join(", ")}`);
    const groups = unit.groups.map((id) => scan.testGroups.find((group) => group.id === id));
    assert.ok(groups.length === want.groups.length && groups.every((group, at) => group && titled(group.title, want.groups[at]!)), `test unit "${want.title}": groups`);
    const separator = adapter.testSeparator ?? TEST_SEPARATOR;
    const parent = unit.groups.at(-1);
    // The title as the runner spells it in the id (`testId.rewrite`), as written without one.
    const spelt = rewriteTitle(adapter.testId, unit.title);
    assert.equal(unit.id, parent === undefined ? spelt : `${parent}${separator}${spelt}`, `test unit "${want.title}": its id is its group's, ${JSON.stringify(separator)} and its title as its runner spells it (testId.rewrite)`);
  }

  for (const [a, b] of expect.hashes?.equal ?? []) {
    assert.ok(scan.spanHashes[a] && scan.spanHashes[b], `hashes for ${a} and ${b}`);
    assert.equal(scan.spanHashes[a], scan.spanHashes[b], `${a} and ${b} must hash the same`);
  }
  for (const [a, b] of expect.hashes?.differ ?? []) {
    assert.ok(scan.spanHashes[a] && scan.spanHashes[b], `hashes for ${a} and ${b}`);
    assert.notEqual(scan.spanHashes[a], scan.spanHashes[b], `${a} and ${b} must hash differently`);
  }
}

function checkSymbol(adapter: LanguageAdapter, symbol: CodeSymbol, want: SymbolExpect, lines: readonly string[], supportsAsync: boolean): void {
  const label = `symbol ${want.id}`;
  if (want.kind !== undefined) assert.equal(symbol.kind, want.kind, `${label}: kind`);
  if (want.parent !== undefined) assert.equal(symbol.parent, want.parent, `${label}: parent`);
  if (want.params) assert.deepEqual(symbol.params.map((param) => bareParameter(adapter, param.name)), want.params, `${label}: params`);
  for (const [name, value] of Object.entries(want.defaults ?? {})) assert.equal(symbol.params.find((param) => param.name === name)?.default, value, `${label}: default of ${name}`);
  for (const [name, typed] of Object.entries(want.types ?? {})) assert.equal(symbol.params.find((param) => param.name === name)?.type != null, typed, `${label}: type of ${name}`);
  for (const [name, kind] of Object.entries(want.variadic ?? {})) assert.equal(symbol.params.find((param) => bareParameter(adapter, param.name) === name)?.variadic, kind, `${label}: ${name} is variadic`);
  if (want.bases) assert.deepEqual(symbol.bases, want.bases, `${label}: bases`);
  if (want.async !== undefined && (supportsAsync || !want.async)) assert.equal(symbol.async, want.async, `${label}: async`);
  if (want.public !== undefined) assert.equal(symbol.public, want.public, `${label}: public`);
  if (want.value !== undefined) assert.equal(symbol.value, want.value, `${label}: value`);
  if (want.returns !== undefined) assert.equal(symbol.returnType, want.returns, `${label}: return type`);
  if (want.awaited !== undefined && supportsAsync) assert.equal(symbol.awaitedType, want.awaited, `${label}: awaited type`);
  if (want.returnsValue !== undefined) assert.equal(symbol.returnsValue, want.returnsValue, `${label}: returns a value`);
  if (want.from !== undefined) assert.ok(lines[symbol.range.start.line - 1]?.includes(want.from), `${label}: starts on the line with ${want.from}`);
  if (want.receiver !== undefined) assert.equal(symbol.receiver, want.receiver, `${label}: the name its receiver goes by (@param.receiver)`);
}

function checkMarker(marker: Marker, want: MarkerExpect, spanLines: (span: Range) => readonly string[], scan: FileScan): void {
  const label = `marker ${want.id}`;
  if (want.rule !== undefined) assert.equal(marker.rule, want.rule, `${label}: rule`);
  if (want.in !== undefined) assert.equal(marker.in, want.in, `${label}: enclosing symbol`);
  if (want.cases) assert.deepEqual(marker.cases.map((item) => `${item.slug}/${item.case}`), want.cases, `${label}: cases`);
  if (want.prove !== undefined) assert.equal(marker.prove, want.prove, `${label}: :prove`);
  if (want.count !== undefined) assert.deepEqual(marker.count, want.count, `${label}: count`);
  if (want.owner !== undefined) assert.equal(marker.owner, want.owner, `${label}: owner`);
  if (want.target !== undefined) assert.equal(marker.target, want.target, `${label}: target`);
  if (want.text !== undefined) assert.equal(marker.text, want.text, `${label}: text`);
  if (want.categories !== undefined) assert.deepEqual(marker.categories ?? null, want.categories, `${label}: categories`);
  if (want.entities !== undefined) assert.deepEqual(marker.entities ?? null, want.entities, `${label}: entities`);
  if (want.params) assert.deepEqual(marker.params, want.params, `${label}: parameters its span names`);
  if (want.test !== undefined) {
    const unit = scan.testUnits.find((item) => item.id === marker.test);
    const group = scan.testGroups.find((item) => item.id === marker.test);
    const title = unit?.title ?? group?.title;
    assert.ok(title !== undefined && titled(title, want.test), `${label}: attaches to "${want.test}", not ${JSON.stringify(title)}`);
  }
  if (want.from === undefined && want.includes === undefined && want.excludes === undefined) return;
  assert.ok(marker.span, `${label}: has no span`);
  const governed = spanLines(marker.span);
  if (want.from !== undefined) assert.ok(governed[0]?.includes(want.from), `${label}: span starts with "${governed[0]}", not the line with ${want.from}`);
  for (const text of want.includes ?? []) assert.ok(governed.some((line) => line.includes(text)), `${label}: span lacks ${text}`);
  for (const text of want.excludes ?? []) assert.ok(!governed.some((line) => line.includes(text)), `${label}: span includes ${text}`);
}
