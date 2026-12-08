import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { FIXTURES, LANG_CONTRACT, LANG_DEFAULTS, leftToDefault, UNOWNED_NON_CODE_EXTENSIONS } from "@pal-lang/sdk/lang";
import python from "@pal-lang/lang-python";
import typescript from "@pal-lang/lang-typescript";
import { buildMapping, buildWorklist, loadWorkspace } from "../../src/index.js";
import type { AdapterSpec } from "../../src/language/contract.js";
import { withoutLacked } from "../../src/language/conformance.js";
import { host } from "../../src/language/host.js";
import { elideLiterals } from "../../src/language/literals.js";
import { adapterFromSpec, defaultedFacts } from "../../src/language/queries.js";
import { pluginShow, pluginTrust } from "../../src/cli/plugins.js";
import { BACKEND, PYTHON_GRAMMAR, repository, toml, WEB } from "../repository.js";
import { run } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * A made-up language over the Python grammar that states the facts of the lang contract's late additions: a manifest
 * of its own format read by its own function, file formats of its ecosystem that hold no code, a runner that writes a
 * space in a test's title as `_`, a string literal written only in double quotes, and a form of code it lacks.
 * Everything else is left to the contract's defaults.
 */
const PLUGIN = `export default {
  languageId: "loom",
  fileExtensions: [".lm"],
  lineComment: "#",
  grammar: ${JSON.stringify(PYTHON_GRAMMAR)},
  queries: ${JSON.stringify(`
(function_definition name: (identifier) @name) @definition.function
(call function: (identifier) @reference.call arguments: (argument_list))
(call function: (identifier) @_t arguments: (argument_list . (string) @test.title) (#eq? @_t "case")) @test.unit
`)},
  layout: { blocks: ["module", "block"], clauses: [] },
  moduleFiles: ["{path}.lm"],
  manifests: [{ file: "loom.pkg", read: (text) => {
    const name = /^name (\\S+)$/m.exec(text)?.[1];
    return name ? { name, dependencies: [...text.matchAll(/^needs (\\S+)$/gm)].map((one) => one[1]) } : null;
  } }],
  nonCodeExtensions: [".lmx"],
  testId: { separator: "::", rewrite: [{ pattern: "\\\\s", with: "_" }] },
  stringLiteral: { pattern: '^(?<q>")(?<text>.*)"$', inline: '(?<q>")(?<text>(?:\\\\\\\\.|(?!").)*)"' },
  lacks: ["decorators"],
  topic: "# lang/loom: a made-up language for the contract's late additions",
};
`;

function project(t: TestContext, files: Record<string, string>): string {
  const root = repository(t, files);
  const folder = join(root, ".pal/plugins/lang/loom");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), `${JSON.stringify({ name: "loom-local", version: "0.1.0", type: "module", exports: "./index.js", pal: { plugin: 1, kind: "lang", id: "loom", contract: LANG_CONTRACT, languages: ["loom"] } })}\n`);
  writeFileSync(join(folder, "index.js"), PLUGIN);
  return root;
}

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pal-home-"));
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = dir;
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function loom(root: string): Promise<{ spec: AdapterSpec; adapter: Awaited<ReturnType<typeof adapterFromSpec>> }> {
  const spec = (await import(pathToFileURL(join(root, ".pal/plugins/lang/loom/index.js")).href)).default as AdapterSpec;
  return { spec, adapter: await adapterFromSpec(spec, host) };
}

const CONFIG = '[[sources]]\nalias = "app"\npal = "pal"\npath = "app"\nlanguages = ["loom"]\ntests = ["app/tests/**"]\n';

test("the bundled plugins leave no fact to the contract's defaults; a plugin that states few leaves the rest, listed", async (t) => {
  for (const spec of [python, ...typescript] as AdapterSpec[]) assert.deepEqual(leftToDefault(spec), [], spec.languageId);
  const root = project(t, { "pal.toml": CONFIG, "pal/": "", "app/main.lm": "def run():\n    pass\n" });
  const { spec, adapter } = await loom(root);
  const left = leftToDefault(spec);
  assert.deepEqual(adapter.defaulted, left);
  assert.deepEqual(defaultedFacts(adapter), left);
  for (const fact of ["identifier", "memberAccess", "call", "operators", "moduleScope", "stringLiteral.interpolated", "layout.comments"]) assert.ok(left.includes(fact), fact);
  for (const fact of ["testId", "testId.rewrite", "stringLiteral", "stringLiteral.inline", "lacks", "nonCodeExtensions", "branches.conditionField"]) assert.ok(!left.includes(fact), fact);
  // Every fact it may list is a row of the defaults table.
  assert.ok(left.every((fact) => LANG_DEFAULTS.some((one) => one.fact === fact)), left.join(", "));
  // An adapter a factory built: the facts of the table it leaves undefined.
  const { defaulted: _defaulted, identifier: _identifier, ...built } = adapter;
  assert.ok(defaultedFacts(built).includes("identifier"));
  // plugin show prints the same list on rows of at most 100 columns; the bundled ones print no such line.
  const store = home(t);
  assert.equal((await pluginTrust(root, "lang", "loom", { home: store })).exitCode, 0);
  const shown = await pluginShow(root, "lang", "loom", { home: store });
  const rows = shown.text.split("\n");
  const at = rows.findIndex((row) => row.startsWith("Left to the contract's default: "));
  assert.ok(at >= 0, shown.text);
  const listed = rows.slice(at).filter((row, n) => n === 0 || row.startsWith("  ")).join(" ").replace(/^Left to the contract's default: /, "").split(/,\s+/).map((one) => one.trim());
  assert.deepEqual(listed, left);
  assert.ok(rows.every((row) => row.length <= 100), shown.text);
  const bundled = await pluginShow(root, "lang", "python", { home: store });
  assert.doesNotMatch(bundled.text, /Left to the contract's default/);
});

test("a manifest the plugin reads itself makes a container: its name and dependencies, beside a JSON one", async (t) => {
  const root = project(t, {
    "pal.toml": CONFIG, "pal/": "",
    "app/loom.pkg": "name shop\nneeds ledger\nneeds clock\n",
    "app/main.lm": "def run():\n    pass\n",
    "app/ledger/loom.pkg": "name ledger\n",
    "app/ledger/book.lm": "def post():\n    pass\n",
    "app/broken/loom.pkg": "no name here\n",
  });
  const store = home(t);
  assert.equal((await pluginTrust(root, "lang", "loom", { home: store })).exitCode, 0);
  const [source] = (run(root, "survey", "--json").json as Json).sources as Json[];
  assert.deepEqual(source.containers.map((one: Json) => [one.name, one.dir, one.uses.map((use: Json) => [use.container, use.declared])]),
    [["shop", "app", [["ledger", true]]], ["ledger", "app/ledger", []]]);
});

test("a title is joined into a test's id as the runner spells it (testId.rewrite); the title stays as written", async (t) => {
  const root = project(t, { "pal.toml": CONFIG, "pal/": "" });
  const { adapter } = await loom(root);
  const scan = adapter.scan("app/tests/t.lm", new TextEncoder().encode('case("posts one entry")\n'), true);
  assert.deepEqual(scan.testUnits.map(({ id, title }) => [id, title]), [["posts_one_entry", "posts one entry"]]);
});

test("init never names files of a plugin's nonCodeExtensions, nor of the formats no bundled plugin owns, as code", async (t) => {
  const files: Record<string, string> = { "app/main.lm": "def run():\n    pass\n" };
  for (let n = 0; n < 20; n++) {
    files[`data/a${n}.lmx`] = "x\n";
    files[`i18n/b${n}.po`] = "x\n";
    files[`mods/c${n}.mod`] = "x\n";
    files[`tool/d${n}.rb`] = "x\n";
  }
  const root = project(t, files);
  const store = home(t);
  assert.equal((await pluginTrust(root, "lang", "loom", { home: store })).exitCode, 0);
  const result = run(root, "init", "--yes");
  const said = result.stdout + result.stderr;
  assert.match(said, /20 \.rb files \(tool\/d0\.rb, tool\/d1\.rb, …\): no installed language plugin reads them/, said);
  assert.doesNotMatch(said, /\.lmx|\.po |\.mod /);
  assert.deepEqual([...UNOWNED_NON_CODE_EXTENSIONS], [".mo", ".po", ".pot", ".sum", ".mod"]);
});

test("a call's display text elides its literals as the file's plugin finds them (stringLiteral.inline)", async (t) => {
  const root = project(t, { "pal.toml": CONFIG, "pal/": "" });
  const { adapter } = await loom(root);
  // Loom writes strings in double quotes only: `'x'` is no literal of it, and stays.
  assert.equal(elideLiterals(adapter, `send('x', "a long body", "")`), `send('x', "…", "")`);
  // Without the fact: a literal in ', " or a backtick, as core read before.
  assert.equal(elideLiterals(null, "send('x', \"y\", `z`)"), "send('…', \"…\", `…`)");
  const py = await adapterFromSpec(python as AdapterSpec, host);
  assert.equal(elideLiterals(py, `send(f"hi {name}", '''x''')`), `send(f"…", '''…''')`);
});

test("the kit leaves out what needs a form the plugin states its language lacks, and says which", () => {
  const functions = FIXTURES.find((one) => one.id === "symbols/functions")!;
  const { fixture, left } = withoutLacked(functions, new Set(["parameterDefaults", "decorators"]));
  assert.deepEqual(left, ["parameterDefaults"]);
  assert.ok(!(fixture.expect.symbols ?? []).some((one) => one.needs === "parameterDefaults"));
  assert.ok((fixture.expect.symbols ?? []).some((one) => one.needs === "visibilityMarks"));
  assert.deepEqual(withoutLacked(functions, new Set()).left, []);
  // A case about a form is marked whole.
  assert.deepEqual(FIXTURES.filter((one) => one.needs?.length).map((one) => [one.id, one.needs]),
    [["references/mains", ["severalMains"]], ["spans/clause", ["clauseOnOwnLine"]], ["spans/declaration", ["decorators"]], ["refusals/raise", ["raise"]]]);
});

for (const [language, source, code, constructor] of [
  ["Python", BACKEND, { "m.py": "class Cart:\n    def __init__(self):\n        pass\n\n    def total(self):\n        return 1\n" }, "__init__"],
  ["TypeScript", WEB, { "m.ts": "export class Cart {\n  constructor() {}\n  total() { return 1; }\n}\n" }, "constructor"],
] as const) {
  test(`a constructor left out of PAL is named by its language's word in the hint (${language})`, async (t) => {
    const root = repository(t, {
      "pal.toml": toml(source),
      [`${source.pal}/m.pal`]: "class Cart\n  routine total()\n",
      ...Object.fromEntries(Object.entries(code).map(([file, text]) => [`${source.path}/${file}`, text])),
    });
    const workspace = await loadWorkspace(root);
    const result = buildWorklist(buildMapping(workspace));
    const item = result.implement.find((one) => one.kind === "surface_exceeded" && one.action.includes(`Cart.${constructor}`));
    assert.ok(item, result.implement.map((one) => one.action).join("\n"));
    assert.match(item.action, new RegExp(`\\(routine ${constructor}\\(\\.\\.\\.\\) under its class\\)`));
  });
}
