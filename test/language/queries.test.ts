import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FIXTURES } from "../../src/language/conformance.js";
import { fileURLToPath } from "node:url";
import type { AdapterSpec, LanguageHost } from "../../src/language/contract.js";
import { host } from "../../src/language/host.js";
import { CAPTURES } from "@pal-lang/sdk/lang";
import { adapterFromSpec, captureNamesOf } from "../../src/language/queries.js";
import { PYTHON_GRAMMAR } from "../repository.js";

/** A spec over the Python grammar with the given queries: the rules under test are the engine's, not Python's. */
const spec = (queries: string, extra: Partial<AdapterSpec> = {}): AdapterSpec => ({
  languageId: "toy",
  fileExtensions: [".py"],
  lineComment: "#",
  grammar: PYTHON_GRAMMAR,
  queries,
  layout: { blocks: ["module", "block"], clauses: [] },
  moduleFiles: ["{path}.py", "{path}/__init__.py"],
  topic: "# lang/toy: a test language",
  ...extra,
});

const scan = async (queries: string, text: string, extra: Partial<AdapterSpec> = {}, isTest = false) =>
  (await adapterFromSpec(spec(queries, extra), host)).scan("x.py", new TextEncoder().encode(text), isTest);

const DEFINITIONS = `
(function_definition name: (identifier) @name) @definition.function
(decorated_definition definition: (function_definition name: (identifier) @name)) @definition
(class_definition name: (identifier) @name) @definition.class
(expression_statement (assignment left: (identifier) @name right: (_) @value)) @definition.variable
(function_definition name: (identifier) @name parameters: (parameters (identifier) @param.name))
`;

test("an unknown capture is an error that lists PAL's captures; the author's own start with _", async () => {
  await assert.rejects(adapterFromSpec(spec("(identifier) @doc"), host), /unknown capture @doc; PAL's captures are @definition /);
  await adapterFromSpec(spec("((identifier) @_mine (#eq? @_mine \"x\"))"), host);
});

test("queries compile on a grammar's first scan, once, and never for a grammar no file uses", async () => {
  const compiled: string[] = [];
  const counting: LanguageHost = {
    ...host,
    async loadGrammar(wasm) {
      const grammar = await host.loadGrammar(wasm);
      return { language: grammar.language, parse: (text) => grammar.parse(text), query: (source) => (compiled.push(String(wasm)), grammar.query(source)) };
    },
  };
  const second = new URL(`file://${PYTHON_GRAMMAR}?second`);
  const adapter = await adapterFromSpec(spec(DEFINITIONS, { fileExtensions: [".py", ".pyi"], grammar: { ".py": PYTHON_GRAMMAR, ".pyi": second } }), counting);
  assert.deepEqual(compiled, [], "loading the adapter compiles nothing");
  const text = new TextEncoder().encode("def f(a):\n    return a\n");
  assert.deepEqual(adapter.scan("x.py", text, false).symbols.map(({ id }) => id), ["f"]);
  adapter.scan("y.py", text, false);
  assert.deepEqual(compiled, [PYTHON_GRAMMAR], "one compile, for the grammar scanned");
  await assert.rejects(async () => (await adapterFromSpec(spec("(identifier"), host)).scan("x.py", text, false), /toy: its queries do not compile/);
});

test("the capture names read from a query's text are the compiled query's, for every preinstalled adapter", async () => {
  assert.deepEqual([...captureNamesOf('; @comment\n((identifier) @name (#match? @name "@not"))\n(call) @reference.call')], ["name", "reference.call"]);
  for (const name of ["@pal-lang/lang-python", "@pal-lang/lang-typescript"]) {
    const text = readFileSync(fileURLToPath(new URL("../../queries/pal.scm", import.meta.resolve(name))), "utf8");
    const grammar = await host.loadGrammar(name === "@pal-lang/lang-python" ? PYTHON_GRAMMAR : fileURLToPath(new URL("../../grammar/tsx.wasm", import.meta.resolve(name))));
    assert.deepEqual([...captureNamesOf(text)].sort(), [...new Set(grammar.query(text).captureNames)].sort(), name);
  }
});

test("the spec gives module candidates by template, and empty imports and builtins by default", async () => {
  const adapter = await adapterFromSpec(spec(DEFINITIONS), host);
  assert.deepEqual(adapter.moduleCandidates("auth/register"), ["auth/register.py", "auth/register/__init__.py"]);
  assert.deepEqual(adapter.importCandidates("./x", "a.py", "src"), []);
  assert.deepEqual(adapter.builtins, []);
  assert.deepEqual(adapter.receivers, []);
  assert.equal(adapter.languageTopic(), "# lang/toy: a test language");
});

test("a spec's features follow its queries: @async gives async, @public or @private gives visibility", async () => {
  assert.deepEqual((await adapterFromSpec(spec(DEFINITIONS), host)).features, []);
  const async = `${DEFINITIONS}\n(function_definition "async" @async name: (identifier) @name)`;
  assert.deepEqual((await adapterFromSpec(spec(async), host)).features, ["async"]);
  const visible = `${async}\n((function_definition name: (identifier) @name) @private (#match? @name "^_"))`;
  assert.deepEqual((await adapterFromSpec(spec(visible), host)).features, ["async", "visibility"]);
});

test("a component format declared by a spec reuses its native grammar", async () => {
  const base = spec(DEFINITIONS);
  const format = {
    extensions: [".container"],
    guide: "Inline Python in container files.",
    blocks(text: string) {
      return [{ start: text.indexOf("\n") + 1, end: text.lastIndexOf("\n"), extension: ".py" }];
    },
  };
  const adapter = await adapterFromSpec({ ...base, components: [format] }, host);
  assert.deepEqual(base.fileExtensions, [".py"]);
  assert.deepEqual(adapter.fileExtensions, [".py", ".container"]);
  assert.deepEqual(adapter.moduleCandidates("demo"), ["demo.py", "demo/__init__.py", "demo.container"]);
  assert.deepEqual(adapter.moduleCandidates("demo.container"), ["demo.container"]);
  assert.match(adapter.languageTopic(), /Inline Python in container files/);
  const file = new TextEncoder().encode("header = 'outside'\nx = 1\nfooter = 'outside'");
  const result = adapter.scan("demo.container", file, false);
  assert.deepEqual(result.symbols.map(({ id, range }) => [id, range.start.line]), [["x", 2]]);
  const collision = { ...base, components: [{ ...format, extensions: [".py"] }] };
  await assert.rejects(adapterFromSpec(collision, host), /already registered/);
});

test("a call site completes after its arguments, so a nested call completes first; an access completes after its text", async () => {
  const queries = `
(call function: (identifier) @reference.call arguments: (argument_list (_) @reference.argument))
(call function: (identifier) @reference.call arguments: (argument_list))
(attribute) @reference.access`;
  const { referenceSites } = await scan(queries, "charge(validate(order), a.b)\n");
  assert.deepEqual(referenceSites.map((site) => `${site.text} ${site.position.col}-${site.end.col}`), ["charge 1-28", "validate 8-22", "a.b 25-28"]);
});

test("ids by parent with #n for repeats; a function in a class is a method, a variable there a field; locals of a function are no symbols", async () => {
  const { symbols } = await scan(DEFINITIONS, "x = 1\nclass A:\n    y = 2\n    def run(self, z):\n        local = 3\n        def inner(): ...\ndef f(): ...\ndef f(): ...\n");
  assert.deepEqual(symbols.map((item) => `${item.id} ${item.kind} ${item.parent}`), [
    "x variable null", "A class null", "A.y field A", "A.run method A", "A.run.inner function A.run", "f function null", "f#2 function null",
  ]);
  assert.deepEqual(symbols.find((item) => item.id === "A.run")?.params.map((param) => param.name), ["self", "z"]);
  assert.equal(symbols.find((item) => item.id === "x")?.value, "1");
});

test("the outermost node naming a symbol is its range; a callable kind wins over a value kind for one name", async () => {
  const queries = `${DEFINITIONS}\n(expression_statement (assignment left: (identifier) @name right: (lambda))) @definition.function`;
  const { symbols } = await scan(queries, "@cache\ndef g(): ...\nh = lambda: 1\n");
  assert.deepEqual(symbols.find((item) => item.id === "g")?.range, { start: { line: 1, col: 1 }, end: { line: 2, col: 13 } });
  assert.deepEqual(symbols.find((item) => item.id === "h")?.kind, "function");
  assert.equal(symbols.find((item) => item.id === "h")?.value, null);
});

test("layout prefixes before a declaration are in its range", async () => {
  const { symbols } = await scan(DEFINITIONS, "def a(): ...\n# lead\ndef b(): ...\n", { layout: { blocks: ["module", "block"], clauses: [], prefixes: ["comment"] } });
  assert.equal(symbols.find((item) => item.id === "b")?.range.start.line, 2);
});

test("visibility: @private wins over @public, and nothing is public by default", async () => {
  const queries = `${DEFINITIONS}\n((function_definition name: (identifier) @name @public))\n((function_definition name: (identifier) @name @private) (#match? @name "^_"))`;
  const { symbols } = await scan(queries, "def a(): ...\ndef _b(): ...\nclass C: ...\n");
  assert.deepEqual(symbols.map((item) => [item.id, item.public]), [["a", true], ["_b", false], ["C", false]]);
});

test("reference sites: the longest dotted chain, calls over accesses, text without comments, the innermost function or class", async () => {
  const queries = `${DEFINITIONS}
(call function: (_) @reference.call arguments: (argument_list (_) @reference.argument))
(attribute) @reference.access`;
  const { referenceSites } = await scan(queries, "class A:\n    def run(self):\n        self.repo.save(item, # why\n            2)\n        x = (self.a  # note\n            .b)\nf(1)[0].g\n");
  assert.deepEqual(referenceSites.map((site) => [site.in, site.text, site.call, site.args]), [
    ["A.run", "self.repo.save", true, ["item", "2"]],
    ["A.run", "self.a.b", false, []],
    [null, "f", true, ["1"]],
  ]);
});

test("imports: one per match, the local name defaulting to the imported name, the line of the earliest capture", async () => {
  const queries = `(import_from_statement module_name: (_) @import.module name: (dotted_name) @import.name) @import
(import_from_statement module_name: (_) @import.module name: (aliased_import name: (dotted_name) @import.name alias: (identifier) @import.local)) @import
(import_from_statement module_name: (_) @import.module (wildcard_import) @import.wildcard) @import`;
  const { imports } = await scan(queries, "from a import (\n    b,\n    c as d,\n)\nfrom e import *\n");
  assert.deepEqual(imports, [
    { local: "b", module: "a", name: "b", line: 1 },
    { local: "d", module: "a", name: "c", line: 1 },
    { local: "*", module: "e", name: "*", line: 5 },
  ]);
});

const TESTS = `${DEFINITIONS}
(function_definition name: (identifier) @test.title (#match? @test.title "^test")) @test.unit
(class_definition name: (identifier) @test.title (#match? @test.title "^Test")) @test.group`;
const TEST_FILE = "def test_a(): ...\nclass TestB:\n    def test_c(self): ...\nclass Helper:\n    def test_no(self): ...\ndef helper():\n    def test_inner(): ...\n";

test("test units and groups: ids joined by the separator, groups by containment, only in test files", async () => {
  const anywhere = await scan(TESTS, TEST_FILE, { testSeparator: " > " }, true);
  assert.deepEqual(anywhere.testUnits.map((unit) => unit.id), ["test_a", "TestB > test_c", "test_no", "test_inner"]);
  assert.deepEqual(anywhere.testUnits[1]?.groups, ["TestB"]);
  assert.deepEqual((await scan(TESTS, TEST_FILE)).testUnits, []);
});

test("testNesting groups: units and groups count only where every symbol around them is a group", async () => {
  const { testUnits, testGroups } = await scan(TESTS, TEST_FILE, { testNesting: "groups" }, true);
  assert.deepEqual(testUnits.map((unit) => unit.id), ["test_a", "TestB::test_c"]);
  assert.deepEqual(testGroups.map((group) => group.id), ["TestB"]);
});

test("refine changes or drops a symbol, given its declaration node", async () => {
  const { symbols } = await scan(DEFINITIONS, "def keep(a, b): ...\ndef drop(): ...\n", {
    refine: { symbol: (symbol, node) => (symbol.name === "drop" ? null : { ...symbol, params: symbol.params.slice(1), value: node.type }) },
  });
  assert.deepEqual(symbols.map((item) => [item.id, item.params.map((param) => param.name), item.value]), [["keep", ["b"], "function_definition"]]);
});

test("the lang plugin guide names every capture and every conformance fixture", () => {
  const skill = readFileSync(new URL("./guides/lang.md", import.meta.resolve("@pal-lang/sdk/package.json")), "utf8");
  for (const capture of CAPTURES.filter((name) => !name.startsWith("definition."))) assert.ok(skill.includes(`\`@${capture}\``), `@${capture}`);
  for (const fixture of FIXTURES) assert.ok(skill.includes(`| \`${fixture.id}\` |`), fixture.id);
});

test("one grammar per file extension", async () => {
  const adapter = await adapterFromSpec(spec(DEFINITIONS, { fileExtensions: [".py", ".pyi"], grammar: { ".py": PYTHON_GRAMMAR, ".pyi": PYTHON_GRAMMAR } }), host);
  assert.deepEqual(adapter.scan("x.pyi", new TextEncoder().encode("def f(): ...\n"), false).symbols.map((item) => item.id), ["f"]);
  await assert.rejects(adapterFromSpec(spec(DEFINITIONS, { fileExtensions: [".py", ".pyi"], grammar: { ".py": PYTHON_GRAMMAR } }), host), /no grammar for `\.pyi`/);
});

test("@refusal gives a refusal with the kind its pattern sets, raise by default; a node also captured by @raise is read once, as the refusal", async () => {
  const queries = `${DEFINITIONS}
(raise_statement) @raise
((return_statement (call function: (identifier) @_error)) @refusal (#eq? @_error "Err") (#set! refusal.kind "value"))
((raise_statement (call function: (identifier) @_stop)) @refusal (#eq? @_stop "Abort") (#set! refusal.kind "abort"))
((expression_statement (call function: (identifier) @_stop)) @refusal (#eq? @_stop "deny"))
`;
  const found = await scan(queries, "def f(x):\n    if x:\n        return Err(\"no\")\n    if not x:\n        raise Abort(\"stop\")\n    deny(x)\n    raise ValueError(\"bad\")\n");
  assert.deepEqual(found.raises, [{ in: "f", line: 7, text: "raise ValueError(\"bad\")" }]);
  assert.deepEqual(found.refusals, [
    { in: "f", line: 3, text: "return Err(\"no\")", kind: "value" },
    { in: "f", line: 5, text: "raise Abort(\"stop\")", kind: "abort" },
    { in: "f", line: 6, text: "deny(x)", kind: "raise" },
  ]);
  assert.deepEqual((await adapterFromSpec(spec(queries), host)).features, ["refusals"]);
});
