import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { LANG_CONTRACT } from "@pal-lang/sdk/lang";
import type { AdapterSpec } from "../../src/language/contract.js";
import { conformanceCase, FIXTURES } from "../../src/language/conformance.js";
import { host } from "../../src/language/host.js";
import { adapterFromSpec } from "../../src/language/queries.js";
import { codeText } from "../../src/cli/outline.js";
import { readCondition } from "../../src/workflows/code-facts.js";
import { pluginTrust } from "../../src/cli/plugins.js";
import { PYTHON_GRAMMAR, repository } from "../repository.js";
import { run } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * A made-up language whose routines are declared beside their type and name it (`@of(Box)` above `def grow(me, by)`:
 * `@owner` Box, `@param.receiver` me), whose module is a folder (`moduleScope: "directory"`), and whose import of a
 * dotted path binds its last part (`import lib.shapes` binds `shapes`). Written over the Python grammar, as a local
 * lang plugin.
 */
const PLUGIN = `export default {
  languageId: "tarn",
  fileExtensions: [".tn"],
  lineComment: "#",
  grammar: ${JSON.stringify(PYTHON_GRAMMAR)},
  queries: ${JSON.stringify(`
(class_definition name: (identifier) @name) @definition.class
(function_definition name: (identifier) @name) @definition.function
(decorated_definition (decorator (call function: (identifier) @_of arguments: (argument_list (identifier) @owner))) definition: (function_definition name: (identifier) @name parameters: (parameters . (identifier) @param.receiver)) (#eq? @_of "of")) @definition.function
(function_definition name: (identifier) @name parameters: (parameters (identifier) @param.name))
(call function: [(identifier) (attribute object: (identifier))] @reference.call arguments: (argument_list))
((assignment left: (attribute object: (identifier) attribute: (identifier)) @local.name right: (call function: (identifier) @local.type)))
(import_statement name: (dotted_name) @import.module) @import
(import_statement name: (aliased_import name: (dotted_name) @import.module alias: (identifier) @import.local)) @import
`)},
  layout: { blocks: ["module", "block"], clauses: [] },
  moduleFiles: ["{path}.tn"],
  importCandidates: (module) => [module.split(".").join("/")],
  moduleScope: "directory",
  memberKinds: ["class"],
  importLocal: (module) => module.split(".").at(-1),
  modulesByPath: false,
  topic: "# lang/tarn: a made-up language whose routines name their type and whose module is a folder",
};
`;

const BOX = `class Box:
    def size(me):
        return 1


def make():
    return helper()
`;

const GROW = `def helper():
    return 2


# pal-intent: grows A box grows by the amount asked.
@of(Box)
def grow(me, by):
    return me.size()
`;

const MAIN = `import lib.shapes


def run():
    return shapes.helper()
`;

function project(t: TestContext, more: Record<string, string> = {}): string {
  const root = repository(t, {
    ...more,
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal"\npath = "app"\nlanguages = ["tarn"]\n',
    "app/lib/shapes/box.tn": BOX,
    "app/lib/shapes/grow.tn": GROW,
    "app/main.tn": MAIN,
    "pal/main.pal": "routine run()\n",
  });
  const folder = join(root, ".pal/plugins/lang/tarn");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), `${JSON.stringify({ name: "tarn-local", version: "0.1.0", type: "module", exports: "./index.js", pal: { plugin: 1, kind: "lang", id: "tarn", contract: LANG_CONTRACT, languages: ["tarn"] } })}\n`);
  writeFileSync(join(folder, "index.js"), PLUGIN);
  return root;
}

/** The project's plugin store home for this test, set for the commands it runs. */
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

async function tarn(root: string): Promise<{ spec: AdapterSpec; adapter: Awaited<ReturnType<typeof adapterFromSpec>> }> {
  const spec = (await import(pathToFileURL(join(root, ".pal/plugins/lang/tarn/index.js")).href)).default as AdapterSpec;
  return { spec, adapter: await adapterFromSpec(spec, host) };
}

const SOURCES: Record<string, string> = {
  "symbols/owners.tn": "class Cart:\n    pass\n\n\n# pal-intent: money\n@of(Cart)\ndef total(me, items):\n    return charge(items)\n\n\n@of(Cart)\ndef reset(me):\n    pass\n",
  "references/receivers-by-capture.tn": "class Service:\n    pass\n\n\n@of(Service)\ndef connect(s, url):\n    s.client = open_client(url)\n    s.close()\n\n\n@of(Service)\ndef close(s):\n    pass\n",
  "modules/directory-scope.tn": "@of(Box)\ndef grow(me, by):\n    return me.size()\n\n\ndef run():\n    return helper()\n",
  "modules/directory-scope-helpers.tn": BOX.replace("def make():\n    return helper()\n", "def helper():\n    return 2\n"),
  "imports/candidates.tn": "import imports.lib as candidates\n\n\ndef run():\n    return candidates.helper()\n",
  "imports/lib/candidates.tn": "def helper():\n    return 1\n",
};

test("a made-up language whose routines name their type and whose module is a folder passes the ownership and scope cases", async (t) => {
  const root = project(t);
  const { spec, adapter } = await tarn(root);
  assert.deepEqual(adapter.features.filter((one) => one === "owners" || one === "receivers"), ["owners", "receivers"]);
  const sources = join(root, "conformance");
  for (const [path, text] of Object.entries(SOURCES)) {
    mkdirSync(dirname(join(sources, path)), { recursive: true });
    writeFileSync(join(sources, path), text);
  }
  for (const id of ["symbols/owners", "references/receivers-by-capture", "modules/directory-scope", "imports/candidates"]) {
    conformanceCase(adapter, FIXTURES.find((one) => one.id === id)!, { sources, extension: ".tn" });
  }
  // Without its scope fact the language's module is its file, core's default: the sibling's names are not seen.
  const { moduleScope: _scope, ...fileScopedSpec } = spec;
  const fileScoped = await adapterFromSpec(fileScopedSpec, host);
  assert.throws(() => conformanceCase(fileScoped, FIXTURES.find((one) => one.id === "modules/directory-scope")!, { sources, extension: ".tn" }), /reference helper in run: resolves to \{"kind":"none"\}/);
  // Without `importLocal` a whole-module import binds the module as written.
  const { importLocal: _local, ...writtenSpec } = spec;
  const written = await adapterFromSpec(writtenSpec, host);
  assert.deepEqual(written.scan("main.tn", new TextEncoder().encode(MAIN), false).imports.map((one) => one.local), ["lib.shapes"]);
  assert.deepEqual(adapter.scan("main.tn", new TextEncoder().encode(MAIN), false).imports.map((one) => one.local), ["shapes"]);
});

test("its members declared beside their type resolve, its folder's names are seen, and the outline names each one's type", async (t) => {
  const root = project(t);
  const store = home(t);
  assert.equal((await pluginTrust(root, "lang", "tarn", { home: store })).exitCode, 0);

  const grow = run(root, "calls", "app/lib/shapes/grow.tn::Box.grow", "--json");
  assert.equal(grow.code, 0, grow.stderr);
  const targets = (json: Json) => json.sites.map((site: Json) => [site.text, site.target?.id ?? null, site.match]);
  assert.deepEqual(targets(grow.json), [["me.size()", "@app/lib/shapes/box::Box.size", "certain"]], "me.size() is Box's own size, in the type's file");

  const make = run(root, "calls", "app/lib/shapes/box.tn::make", "--json");
  assert.equal(make.code, 0, make.stderr);
  assert.deepEqual(targets(make.json), [["helper()", "@app/lib/shapes/grow::helper", "certain"]], "helper() is the folder's, from another of its files");

  const main = run(root, "calls", "app/main.tn::run", "--json");
  assert.equal(main.code, 0, main.stderr);
  assert.deepEqual(targets(main.json), [["shapes.helper()", "@app/lib/shapes/grow::helper", "certain"]], "shapes.helper() through the folder import, bound by its last part");

  const outline = run(root, "outline", "--code", "app/lib/shapes/grow.tn");
  assert.equal(outline.code, 0, outline.stderr);
  // grow sits at the file's top level, under no routine before it, and names its type's place.
  assert.equal(outline.stdout, "app/lib/shapes/grow.tn\n  function helper()   1-2   private\n  method grow(by)     6-8   private   of Box at app/lib/shapes/box.tn:1\n");

  const scan = (await tarn(root)).adapter.scan("grow.tn", new TextEncoder().encode(GROW), false);
  assert.deepEqual(scan.markers.map((one) => [one.id, one.in]), [["intent:grows:1", "Box"]], "a marker above a member declared beside its type is in the type");
  assert.deepEqual(scan.symbols.map((one) => [one.id, one.kind, one.parent, one.params.map((param) => param.name), one.receiver ?? null]), [
    ["helper", "function", null, [], null],
    ["Box.grow", "method", "Box", ["by"], "me"],
  ]);
});

test("a member's type place stays within 100 columns: after its row, or on the line below", () => {
  const symbol = (signature: string) => ({ kind: "method" as const, name: "Box.grow", range: [6, 8] as [number, number], signature, public: true, owner: { name: "Box", at: "app/lib/shapes/box.tn:1" } });
  assert.equal(codeText([{ file: "grow.tn", symbols: [symbol("grow(by)")] }]), "grow.tn\n  method grow(by)   6-8   of Box at app/lib/shapes/box.tn:1\n");
  const long = codeText([{ file: "grow.tn", symbols: [symbol(`grow(${"by, ".repeat(16)}last)`)] }]);
  assert.equal(long, `grow.tn\n  method grow(${"by, ".repeat(16)}last)   6-8\n      of Box at app/lib/shapes/box.tn:1\n`);
  assert.ok(long.split("\n").every((line) => line.length <= 100));
});

test("a type taken whole holds the routines that name it as their owner, in another file of its folder too", async (t) => {
  // fill is Box's member from a third file of the folder; grows is marked over grow, in the second.
  const root = project(t, {
    "app/lib/shapes/fill.tn": "@of(Box)\ndef fill(me):\n    return helper()\n",
    "pal/lib/shapes/grow.pal": "routine grow(by)\n  !! [grows] A box grows by the amount asked.\n",
  });
  const store = home(t);
  assert.equal((await pluginTrust(root, "lang", "tarn", { home: store })).exitCode, 0);

  const refs = run(root, "refs", "app/lib/shapes/box.tn::Box", "--json");
  assert.equal(refs.code, 0, refs.stderr);
  assert.deepEqual((refs.json as Json).class_down.files.flatMap((file: Json) => file.symbols.flatMap((symbol: Json) => symbol.sites.map((site: Json) => [symbol.id, site.file, site.match]))),
    [["@app/lib/shapes/grow::helper", "@app/lib/shapes/fill.tn", "certain"]], "what fill uses is what Box uses, through its methods");

  const context = run(root, "context", "app/lib/shapes/box.tn::Box");
  assert.equal(context.code, 0, context.stderr);
  assert.match(context.stdout, /\nCALLS {3}through its methods: 1 dependency \(what its 3 methods call or name\)\n/, "size, grow and fill are Box's methods");
  assert.match(context.stdout, /\nINTENTS at this line {2}\[grows\][^\n]*\n[^\n]*\n {24}marked at app\/lib\/shapes\/grow\.tn:6-8\n/, "the intent marked over grow is Box's");

  const impact = run(root, "survey", "--view", "impact", "app/lib/shapes/box.tn::Box");
  assert.equal(impact.code, 0, impact.stderr);
  assert.match(impact.stdout, /0 callers in code within 4 calls up/, "grow calling me.size() is Box's own code, no caller of it");
  assert.match(impact.stdout, /0 intents reached, 1 intent marked in it\./);
});

test("the receiver a routine declares is no name its conditions read, as the plugin's receivers words are not", async (t) => {
  const root = project(t);
  const { spec } = await tarn(root);
  const adapter = await adapterFromSpec({ ...spec, queries: `${spec.queries}\n(if_statement consequence: (block) @condition.body) @condition\n` }, host);
  const scan = adapter.scan("grow.tn", new TextEncoder().encode("@of(Box)\ndef grow(me, by):\n    if me and by > 0:\n        return me.size()\n"), false);
  const site = scan.conditions!.find((one) => one.in === "Box.grow")!;
  assert.deepEqual(site.names, ["me", "by"]);
  const symbols = new Map(scan.symbols.map((one) => [one.id, one]));
  assert.deepEqual(readCondition(site, adapter, symbols).names, ["by"], "me is Box.grow's receiver");
  assert.deepEqual(readCondition(site, adapter).names, ["me", "by"], "without the routine's symbols, the name is read as written");
});

test("PAL holds a member declared beside its type under the type, and reads a folder import as the folder", async (t) => {
  const root = project(t, { "app/lib/shapes/fill.tn": "@of(Box)\ndef fill(me):\n    return helper()\n" });
  const store = home(t);
  assert.equal((await pluginTrust(root, "lang", "tarn", { home: store })).exitCode, 0);

  // Captured, grow sits under Box in the PAL file of grow.tn, though Box is declared in box.tn; the map agrees.
  const preview = run(root, "capture", ".", "--json");
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(run(root, "capture", ".", "--apply", "--snapshot", (preview.json as Json).snapshot).code, 0);
  assert.equal(readFileSync(join(root, "pal/lib/shapes/grow.pal"), "utf8"), "class Box\n  routine grow(by)\n    !! [grows] A box grows by the amount asked.\n");
  const agreed = run(root, "verify", ".");
  assert.match(agreed.stdout, /\n {2}Map: agrees with the code\n/, agreed.stdout);

  // `shapes` binds the folder's first file (box.tn); helper is in grow.tn and fill, Box's, in fill.tn: both resolve.
  writeFileSync(join(root, "pal/main.pal"), "routine run()\n  return shapes::helper|...\n");
  writeFileSync(join(root, "pal/lib/shapes/box.pal"), "routine make()\n  return Box::fill|...\n");
  const verify = run(root, "verify", ".");
  assert.doesNotMatch(verify.stdout, /E202/, verify.stdout);
  assert.match(verify.stdout, /`Box::fill` is not performed in `make` \(missing\)/, "Box::fill resolves to fill; make does not call it");
});
