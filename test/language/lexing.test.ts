import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { AdapterSpec } from "../../src/language/contract.js";
import * as defaults from "@pal-lang/sdk/lang";
import { host } from "../../src/language/host.js";
import { interpolates, literalText } from "../../src/language/literals.js";
import { bareParameter, calleeOf, holdsName, moduleParts, namesIn, namesOf, packageName, plainAccess, withinModule, withoutTypeArguments } from "../../src/language/names.js";
import { adapterFromSpec } from "../../src/language/queries.js";
import { PYTHON_GRAMMAR } from "../repository.js";

test("names: one name, a dotted name and a dotted start, by the language's identifier or core's default", () => {
  const plain = namesOf(null);
  assert.ok(plain.name.test("$scope") && plain.name.test("_x1") && !plain.name.test("1x") && !plain.name.test("a.b"));
  assert.ok(plain.dotted.test("self.repo.save") && !plain.dotted.test("a..b") && !plain.dotted.test("a."));
  assert.equal(plain.dottedStart.exec("mod.Base[T]")?.[0], "mod.Base");
  const kebab = namesOf({ identifier: String.raw`[\p{L}_][\p{L}\p{N}_-]*` });
  assert.ok(kebab.name.test("kebab-name") && kebab.dotted.test("ns.kebab-name") && !kebab.name.test("$x"));
  // A pattern that does not compile reads as core's default.
  assert.ok(namesOf({ identifier: "[" }).name.test("$x"));
});

test("names whole in a text: maximal names, none a character before continues", () => {
  assert.deepEqual(namesIn(null, "a.b(c) + 1abc d$e").map(({ text, index }) => `${text}@${index}`), ["a@0", "b@2", "c@4", "d$e@14"]);
  assert.deepEqual(namesIn(null, "if a.b.c and x.y", true).map(({ text }) => text), ["if", "a.b.c", "and", "x.y"]);
  assert.ok(holdsName(null, "save(); other()", "save") && !holdsName(null, "saveAll()", "save") && !holdsName(null, "$save()", "save"));
  // Without `$` in its names, a language reads `$save` as `$` and `save`.
  assert.ok(holdsName({ identifier: String.raw`[\p{L}_][\p{L}\p{N}_]*` }, "$save()", "save"));
});

test("parameters, callees, type arguments, member access and modules, by the language's facts", () => {
  assert.equal(bareParameter(null, "...rest"), "rest");
  assert.equal(bareParameter(null, "&$ref"), "ref");
  assert.equal(bareParameter({ parameterMarks: String.raw`^\*{1,2}` }, "$scope"), "$scope");
  assert.equal(calleeOf(null, "make(config).run"), "make");
  assert.equal(calleeOf({ call: { open: "[", close: "]" } }, "make[config]"), "make");
  assert.equal(withoutTypeArguments(null, "Base[T]"), "Base");
  assert.equal(withoutTypeArguments({ typeArguments: ["<"] }, "Base[T]"), "Base[T]");
  assert.equal(plainAccess(null, "a?.b!.c"), "a.b.c");
  assert.equal(plainAccess({ memberAccess: [] }, "a?.b"), "a?.b");
  assert.ok(withinModule(null, "motor.motor_asyncio", "motor") && withinModule(null, "@sendgrid/mail/x", "@sendgrid/mail") && !withinModule(null, "motorway", "motor"));
  assert.ok(withinModule({ moduleSeparators: ["::"] }, "tokio::net", "tokio") && !withinModule({ moduleSeparators: ["::"] }, "tokio.net", "tokio"));
  assert.equal(packageName(null, "@scope/name/sub"), "@scope/name");
  assert.equal(packageName(null, "httpx._client"), "httpx");
  assert.equal(packageName({ packageOf: (module) => module.split("::")[0]! }, "tokio::net"), "tokio");
  assert.deepEqual(moduleParts({ moduleSeparators: ["\\"] }, "\\App\\Mail"), ["App", "Mail"]);
});

const QUERIES = `
(function_definition name: (identifier) @name) @definition.function
(call function: (identifier) @reference.call arguments: (argument_list (_) @reference.argument))
(if_statement consequence: (_) @condition.body) @condition
`;
const toy = (extra: Partial<AdapterSpec> = {}): AdapterSpec => ({
  languageId: "toy",
  fileExtensions: [".py"],
  lineComment: "#",
  grammar: PYTHON_GRAMMAR,
  queries: QUERIES,
  layout: { blocks: ["module", "block"], clauses: [] },
  moduleFiles: ["{path}.py"],
  topic: "# lang/toy: a test language",
  ...extra,
});

test("defaults equal today: an adapter whose spec sets none of the lexing facts reads as one that sets core's defaults", async () => {
  const bare = await adapterFromSpec(toy(), host);
  const declared = await adapterFromSpec(toy({
    layout: { blocks: ["module", "block"], clauses: [], comments: defaults.COMMENT_NODES },
    identifier: defaults.IDENTIFIER, memberAccess: defaults.MEMBER_ACCESS, parameterMarks: defaults.PARAMETER_MARKS, call: defaults.CALL,
    typeArguments: defaults.TYPE_ARGUMENTS, blockOpeners: defaults.BLOCK_OPENERS, moduleSeparators: defaults.MODULE_SEPARATORS,
    packageOf: defaults.defaultPackageOf, testSeparator: defaults.TEST_SEPARATOR, testId: defaults.TEST_ID, runnerName: defaults.RUNNER_NAME,
  }), host);
  for (const fact of ["comments", "identifier", "memberAccess", "parameterMarks", "call", "typeArguments", "blockOpeners", "moduleSeparators", "packageOf", "testSeparator", "testId", "runnerName"] as const) {
    assert.deepEqual(bare[fact], declared[fact], fact);
  }
  assert.equal(bare.formatSignature, undefined);
  const text = new TextEncoder().encode("# pal-intent: head the head\n\ndef run(ready):\n    # pal-intent: go_once go once\n    if ready:\n        go(ready)\n");
  assert.equal(JSON.stringify(bare.scan("x.py", text, false)), JSON.stringify(declared.scan("x.py", text, false)));
});

// The bundled typescript plugin's grammar (a dependency of pal-cli) names a line comment `<!--` (to the line's end) `html_comment`.
const TYPESCRIPT = fileURLToPath(new URL("../../grammar/typescript.wasm", import.meta.resolve("@pal-lang/lang-typescript")));
const MADE_UP = `
(function_declaration name: (identifier) @name) @definition.function
(call_expression function: (identifier) @reference.call arguments: (arguments (_)? @reference.argument))
(assignment_expression right: (binary_expression) @reference.access)
`;
/** A made-up language over a grammar that names its line comment `html_comment` (`<!--` to the line's end), with names that hold `-`. */
const madeUp = (extra: Partial<AdapterSpec> = {}, kebab = true): AdapterSpec => ({
  languageId: "made-up",
  fileExtensions: [".mu"],
  lineComment: "<!--",
  grammar: TYPESCRIPT,
  queries: MADE_UP,
  layout: { blocks: ["program", "statement_block"], clauses: [], comments: ["html_comment"] },
  moduleFiles: ["{path}.mu"],
  topic: "# lang/made-up: a test language",
  ...(kebab ? { identifier: String.raw`[\p{L}_][\p{L}\p{N}_-]*` } : {}),
  ...extra,
});
const SOURCE = "<!-- pal-intent: kept_rule a rule for the whole file\nfunction run() {\n  <!-- pal-intent: first_call the first call\n  first();\n  x = kebab-name;\n}\n";

test("a made-up language whose grammar names its comments otherwise has its markers found, and its names kept", async () => {
  const scan = (await adapterFromSpec(madeUp(), host)).scan("x.mu", new TextEncoder().encode(SOURCE), false);
  assert.deepEqual(scan.markers.map(({ id, rule }) => `${id} ${rule}`), ["intent:kept_rule:1 module", "intent:first_call:1 next"]);
  assert.equal(scan.markers[1]!.span?.start.line, 4);
  assert.deepEqual(scan.referenceSites.map(({ text }) => text), ["first", "kebab-name"]);
  // With core's defaults the same grammar has no marker PAL reads, and a name with `-` is no dotted name.
  const plain = (await adapterFromSpec(madeUp({ layout: { blocks: ["program", "statement_block"], clauses: [] } }, false), host)).scan("x.mu", new TextEncoder().encode(SOURCE), false);
  assert.deepEqual(plain.markers, []);
  assert.deepEqual(plain.referenceSites.map(({ text }) => text), ["first"]);
});

test("a condition's header is cut before what opens its body, as the language writes it", async () => {
  const source = new TextEncoder().encode("def run(ready):\n    if ready:\n        go(ready)\n");
  const colon = (await adapterFromSpec(toy(), host)).scan("x.py", source, false);
  assert.deepEqual(colon.conditions?.map(({ text }) => text), ["if ready"]);
  const none = (await adapterFromSpec(toy({ blockOpeners: ["{"] }), host)).scan("x.py", source, false);
  assert.deepEqual(none.conditions?.map(({ text }) => text), ["if ready:"]);
});

const TITLES = `((call_expression function: (identifier) @_f arguments: (arguments . (_) @test.title)) @test.unit (#eq? @_f "it"))`;
const TITLED = "it('costs ${n}', () => {});\nit(\"plain\", () => {});\nit(`costs ${n}`, () => {});\n";
/** A language over the TypeScript grammar with test titles and no `stringLiteral`. */
const titled = (extra: Partial<AdapterSpec> = {}): AdapterSpec => ({
  languageId: "titled",
  fileExtensions: [".ts"],
  lineComment: "//",
  grammar: TYPESCRIPT,
  queries: TITLES,
  layout: { blocks: ["program", "statement_block"], clauses: [] },
  moduleFiles: ["{path}.ts"],
  topic: "# lang/titled: a test language",
  ...extra,
});
const titles = (scan: { testUnits: readonly { title: string; dynamicTitle?: boolean }[] }) => scan.testUnits.map(({ title, dynamicTitle }) => `${title}${dynamicTitle ? " (built at run time)" : ""}`);

test("a plugin without stringLiteral reads literals as before: quotes of ', \" or a backtick, and only a backtick literal holding ${ interpolates", async () => {
  assert.equal(literalText({}, `"x"`), "x");
  assert.equal(literalText({}, "`a ${b}`"), "a ${b}");
  assert.equal(literalText({}, "name"), null);
  assert.ok(interpolates({}, "`a ${b}`") && !interpolates({}, "'a ${b}'") && !interpolates({}, "`a b`"));
  const bare = (await adapterFromSpec(titled(), host)).scan("x.test.ts", new TextEncoder().encode(TITLED), true);
  assert.deepEqual(titles(bare), ["costs ${n}", "plain", "costs ${n} (built at run time)"]);
  // Core's default stated as the spec's own reads the same.
  const declared = (await adapterFromSpec(titled({ stringLiteral: defaults.STRING_LITERAL }), host)).scan("x.test.ts", new TextEncoder().encode(TITLED), true);
  assert.equal(JSON.stringify(declared), JSON.stringify(bare));
});

test("typescript: a title in quotes holding ${ is its text; a template literal's is built at run time", async () => {
  const [spec] = (await import("@pal-lang/lang-typescript")).default as AdapterSpec[];
  const scan = (await adapterFromSpec(titled({ stringLiteral: spec!.stringLiteral! }), host)).scan("x.test.ts", new TextEncoder().encode(TITLED), true);
  assert.deepEqual(titles(scan), ["costs ${n}", "plain", "costs ${n} (built at run time)"]);
  const typescript = await adapterFromSpec(spec!, host);
  const units = typescript.scan("cart.test.ts", new TextEncoder().encode(`describe("cart", () => {\n${TITLED}});\n`), true).testUnits;
  assert.deepEqual(units.map(({ title, dynamicTitle }) => `${title}${dynamicTitle ? " (built at run time)" : ""}`), ["costs ${n}", "plain", "costs ${n} (built at run time)"]);
});
