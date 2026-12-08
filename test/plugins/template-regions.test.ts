/**
 * A template engine reads a region a framework hands it (tpl-engine contract 1's `readRegion`, `NeededPlugins.regionReader`),
 * through made-up plugins only: `murmel`, a template engine that states no extension, and `kettle`, a component plugin
 * that needs it and hands it a region inside a `.ktl` file, a whole TypeScript file, and a separate template file of a
 * component. The engine's uses reach `refs` at the file's lines and columns, an unbound handler is said by `status`,
 * the engine missing, not trusted or failing leaves the framework working without it, and the engine is not walked.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FrameworkSpec } from "@pal-lang/sdk/framework";
import type { TemplateEngineSpec } from "@pal-lang/sdk/tpl-engine";
import { frameworkConformance } from "../../src/language/framework-conformance.js";
import { templateConformance } from "../../src/language/template-conformance.js";
import { pluginShow, pluginTrust } from "../../src/cli/plugins.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { loadFramework } from "../../src/plugins/framework.js";
import { neededPlugins } from "../../src/plugins/registry.js";
import { givenNeeds, readRegion, regionReaderOf } from "../../src/plugins/regions.js";
import { loadTemplateEngine } from "../../src/plugins/tpl-engine.js";
import { offline, repository, toml } from "../repository.js";
import { run, unwrap } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const ENGINE = fileURLToPath(new URL("../../../test/fixtures/tpl-engine-murmel/", import.meta.url));
const FRAMEWORK = fileURLToPath(new URL("../../../test/fixtures/framework-kettle/", import.meta.url));
const murmel = (await import(pathToFileURL(join(ENGINE, "index.js")).href)).default as TemplateEngineSpec;
const kettle = (await import(pathToFileURL(join(FRAMEWORK, "index.js")).href)).default as FrameworkSpec;

// The kits: the engine passes the region cases (and states no extension, so the template cases do not apply); the
// framework passes its components cases with the engine it needs given.
templateConformance(murmel, { sources: join(ENGINE, "conformance"), extension: ".mrm", hosts: {} });
frameworkConformance(kettle, { sources: join(FRAMEWORK, "conformance"), languages: ["typescript"], needs: { "tpl-engine/murmel": murmel } });

const SOURCE = { alias: "web", pal: "pal/web", path: "src", language: "typescript" };

const FILES = {
  "pal/web/_map.pal": "...\n",
  // A region inside the file: from just after `<view>` on line 10, to `</view>`.
  "src/panel.ktl": [
    "<code>",
    "export function bump(): number {",
    "  return 1;",
    "}",
    "",
    "export function clear(): string {",
    '  return "";',
    "}",
    "</code>",
    "<view><<on tap -> bump>>",
    "<<each row of rows>><<on hold -> clear>><<end>>",
    "<<on press -> vanished>>",
    "</view>",
    "",
  ].join("\n"),
  // A whole file as the region.
  "src/wired.ts": "export function reset(): number {\n  return 0;\n}\n\n// a tap resets: <<on tap -> reset>>\n",
  // A separate template file of a component, read as a region of it.
  "src/card.ts": 'export function open(): string {\n  return "card";\n}\n\n// kettle-view: ./card.mrm\n',
  "src/card.mrm": "<article>\n  <button <<on tap -> open>>>Open</button>\n</article>\n",
};

function temp(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cli(t: TestContext, home: string): void {
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
  });
}

/** Copies a made-up plugin into the project's local plugins, its `index.js` edited when asked. */
function copy(root: string, from: string, kind: string, id: string, edit?: (index: string) => string): void {
  const dir = join(root, ".pal/plugins", kind, id);
  mkdirSync(dir, { recursive: true });
  cpSync(from, dir, { recursive: true, filter: (path) => !path.includes("/conformance") });
  if (edit) writeFileSync(join(dir, "index.js"), edit(readFileSync(join(dir, "index.js"), "utf8")));
}

/** A project whose source names no framework, with kettle and, unless `engine` is false, murmel; `trusted` trusts them. */
async function project(t: TestContext, options: { engine?: boolean; trustEngine?: boolean; edit?: (index: string) => string } = {}) {
  const home = temp(t, "pal-home-");
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  copy(root, FRAMEWORK, "framework", "kettle");
  assert.equal((await pluginTrust(root, "framework", "kettle", { home })).exitCode, 0);
  if (options.engine !== false) {
    copy(root, ENGINE, "tpl-engine", "murmel", options.edit);
    if (options.trustEngine !== false) assert.equal((await pluginTrust(root, "tpl-engine", "murmel", { home })).exitCode, 0);
  }
  cli(t, home);
  return { root, home };
}

/** The sites `refs --up` gives a target: the label of its use, file, line, column and kind. */
function sites(root: string, target: string): unknown[] {
  const result = run(root, "refs", target, "--up", "--json");
  assert.equal(result.code, 0, result.stderr);
  return (result.json as Json).up.files.flatMap(({ symbols }: Json) => symbols.flatMap(({ origin, sites: found }: Json) =>
    found.map((site: Json) => [origin?.label ?? null, site.file, site.line, site.col, site.kind])));
}

const UNBOUND = "Template handler src/panel.ktl:12 on press calls vanished, which nothing in this component's script names";

test("a framework hands an engine it needs a region inside a file, a whole file and a separate template file: each use reaches refs at the file's line and column", async (t) => {
  const { root, home } = await project(t);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics, []);
  assert.equal(workspace.templates, undefined, "an engine that states no extension is not walked as template files");
  // Inside the file: line 10 starts the region at column 7; line 11 is the region's second line.
  assert.deepEqual(sites(root, "src/panel.ktl::bump"), [["on tap", "@web/panel.ktl", 10, 19, "event"]]);
  assert.deepEqual(sites(root, "src/panel.ktl::clear"), [["on hold", "@web/panel.ktl", 11, 34, "event"]]);
  // The whole file.
  assert.deepEqual(sites(root, "src/wired.ts::reset"), [["on tap", "@web/wired.ts", 5, 30, "event"]]);
  // A separate template file of the component: said in that file.
  assert.deepEqual(sites(root, "src/card.ts::open"), [["on tap", "@web/card.mrm", 2, 23, "event"]]);
  assert.match(run(root, "refs", "src/panel.ktl::bump", "--up").stdout, /\n {4}template event on tap · certain · src\/panel\.ktl:10:19\n/);
  // The handler that names nothing the script holds is said by status, at its line; nothing is said of the engine.
  const status = unwrap(run(root, "status").stdout);
  assert.ok(status.includes(UNBOUND), status);
  assert.doesNotMatch(status, /W004/);
  // The engine's template file is no template of the source: survey has no templates for it.
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  assert.equal(source.templates, undefined);
  // What it is keyed by: the engine's package and, a local one, its files.
  const framework = await loadFramework("kettle", ["typescript"], { root, home });
  assert.ok(!("code" in framework));
  assert.match(framework.identity, /\+needs:tpl-engine\/murmel=made-up-murmel@1\.0\.0#[0-9a-f]+$/);
  const shown = await pluginShow(root, "tpl-engine", "murmel", { home });
  assert.match(shown.text, /\nReads regions: those a framework that needs it hands it; it walks no file as a template\n/);
  assert.doesNotMatch(shown.text, /\nExtensions:/);
  assert.match(shown.text, /\nNeeded by: framework\/kettle\n/);
  // The topics: the framework's, on for the source's language, and the engine's, which it needs and which is there.
  const topics = (run(root, "docs", "--json").json as Json).topics.map(({ id }: Json) => id);
  assert.deepEqual(["framework/kettle", "tpl-engine/murmel"].filter((id) => topics.includes(id)), ["framework/kettle", "tpl-engine/murmel"]);
  assert.match(run(root, "docs", "topics").stdout, /\n {2}pal-cli docs tpl-engine\/murmel {2,}a made-up template engine for core's tests\n/);
});

test("the engine missing, not trusted or failing: the framework says what it lacks (W004) and works without it; nothing crashes", async (t) => {
  for (const [what, options, said] of [
    ["missing", { engine: false }, "needs tpl-engine/murmel, which is missing; it works without it. Run pal-cli plugin add tpl-engine murmel."],
    ["not trusted", { trustEngine: false }, "needs tpl-engine/murmel, which is not trusted in this project; it works without it. Review it, then run pal-cli plugin trust tpl-engine murmel."],
    ["failing", { edit: (index: string) => index.replace("function readRegion(text) {", "function readRegion(text) {\n  throw new Error(\"broken\");") }, null],
  ] as const) {
    await t.test(what, async (t) => {
      const { root, home } = await project(t, options);
      const status = unwrap(run(root, "status").stdout);
      if (said) assert.ok(status.includes(`pal.toml:5:1: W004 A plugin the source uses needs a plugin that is not there. \`made-up-kettle@1.0.0\` (framework/kettle) ${said}`), status);
      else assert.doesNotMatch(status, /W004/);
      assert.ok(!status.includes(UNBOUND), "no handler is read, so none is said unbound");
      for (const target of ["src/panel.ktl::bump", "src/wired.ts::reset", "src/card.ts::open"]) assert.deepEqual(sites(root, target), [], `${what}: ${target}`);
      // The component's code is still code.
      const mapping = buildMapping(await loadWorkspace(root, { home, install: offline }));
      assert.deepEqual(mapping.catalog.get("src/panel.ktl")?.scan.symbols.map((symbol) => symbol.id), ["bump", "clear"]);
      const framework = await loadFramework("kettle", ["typescript"], { root, home });
      assert.ok(!("code" in framework));
      assert.equal(framework.needed?.has("tpl-engine/murmel"), what === "failing");
      assert.equal(framework.needed?.regionReader("tpl-engine/murmel") === null, what !== "failing");
      // An engine that is not there has no topic listed; one that is there (failing or not) has.
      const topics = (run(root, "docs", "--json").json as Json).topics.map(({ id }: Json) => id);
      assert.equal(topics.includes("tpl-engine/murmel"), what === "failing");
    });
  }
});

test("an engine states extensions, a region reader or both; one with neither, or a region reader that is no function, is refused", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  const engine = (index: string) => {
    rmSync(join(root, ".pal/plugins/tpl-engine/murmel"), { recursive: true, force: true });
    copy(root, ENGINE, "tpl-engine", "murmel", () => index);
    // Loaded as `plugin trust` loads it, before it is trusted: a spec the loader refuses is never trusted.
    return loadTemplateEngine("murmel", ["typescript"], { root, home, trustedNow: true });
  };
  const regionOnly = await engine(readFileSync(join(ENGINE, "index.js"), "utf8"));
  assert.ok(!("code" in regionOnly), JSON.stringify(regionOnly));
  assert.deepEqual([regionOnly.extensions, regionOnly.queries], [[], {}], "no extension, no queries");
  const neither = await engine("export default { topic: \"# x\\n\" };\n");
  assert.ok("code" in neither);
  assert.equal(neither.detail, "`made-up-murmel@1.0.0`: `extensions` must list file extensions with the dot (`.html`), or the engine reads only regions (`readRegion`).");
  const empty = await engine("export default { extensions: [], scan: () => ({ pulls: [], requests: [] }), queries: {} };\n");
  assert.ok("code" in empty && empty.detail === neither.detail, "an empty list and no region reader is neither");
  const notFunction = await engine("export default { readRegion: true };\n");
  assert.ok("code" in notFunction);
  assert.equal(notFunction.detail, "`made-up-murmel@1.0.0`: `readRegion(text, path)` must be a function.");
  const both = await engine("export default { extensions: [\".mrm\"], scan: () => ({ pulls: [], requests: [] }), readRegion: () => ({ bindings: [] }) };\n");
  assert.ok(!("code" in both), JSON.stringify(both));
  assert.deepEqual(both.extensions, [".mrm"]);
  const noScan = await engine("export default { extensions: [\".mrm\"], readRegion: () => ({ bindings: [] }) };\n");
  assert.ok("code" in noScan && noScan.detail.endsWith("`scan(path, text)` must be a function."), "extensions need scan");
});

test("pal-cli's mapping: offsets of the region's text to the file's lines and columns, whole, placed, through written offsets", () => {
  const engine = { readRegion: (text: string) => ({ bindings: [...text.matchAll(/[a-z]+/g)].map((match) => ({ name: match[0], label: "use", kind: "binding" as const, offset: match.index })) }) };
  // A whole file.
  assert.deepEqual(readRegion(engine, { text: "one\ntwo", path: "a.x" }).map(({ name, position }) => [name, position.line, position.col]), [["one", 1, 1], ["two", 2, 1]]);
  // Inside a file at a later line and column; `\r\n` and `\r` end lines as `\n` does.
  const file = "head\r\nxx[one\rtwo]";
  assert.deepEqual(readRegion(engine, { text: "one\rtwo", path: "a.x", file, start: file.indexOf("one") }).map(({ name, position }) => [name, position.line, position.col]),
    [["one", 2, 4], ["two", 3, 1]]);
  // A string literal's value: `a\tb` is written with an escape, so `b` is written two characters after the tab is read.
  const literal = 'x = "a\\tb";';
  const read = readRegion(engine, { text: "a\tb", path: "a.x", file: literal, start: literal.indexOf("a\\t"), written: [0, 1, 3] });
  assert.deepEqual(read.map(({ name, position }) => [name, position.col]), [["a", 6], ["b", 9]]);
  // A region that cannot be placed, an engine that fails, and uses with no name, no label or a place outside the text.
  assert.deepEqual(readRegion(engine, { text: "abc", path: "a.x", file: "ab", start: 0 }), []);
  assert.deepEqual(readRegion(engine, { text: "abc", path: "a.x", written: [0, 1] }), []);
  assert.deepEqual(readRegion({ readRegion: () => { throw new Error("broken"); } }, { text: "abc", path: "a.x" }), []);
  const odd = { readRegion: () => ({ bindings: [{ name: "", label: "x", offset: 0 }, { name: "a", offset: 0 }, { name: "a", label: "x", offset: 9 }, { name: "a", label: "x", offset: 0, kind: "other" },
    { name: "a", label: "x", offset: 1, declaration: 0, member: "b", aliases: ["A", 3] }] }) } as never;
  assert.deepEqual(readRegion(odd, { text: "a a", path: "a.x" }), [{ name: "a", aliases: ["A"], label: "x", position: { line: 1, col: 2 }, declaration: { line: 1, col: 1 }, member: "b" }]);
  // The reader a framework is given: one for an engine that reads regions, none for one that does not.
  assert.equal(regionReaderOf({ extensions: [".x"] }), null);
  assert.deepEqual(regionReaderOf(engine)!.read({ text: "z", path: "a.x" }).map(({ name }) => name), ["z"]);
  const told = neededPlugins([
    { kind: "tpl-engine", id: "reads", there: true, problem: null, loaded: { exported: engine } as never },
    { kind: "tpl-engine", id: "files", there: true, problem: null, loaded: { exported: { extensions: [".x"] } } as never },
    { kind: "tpl-engine", id: "gone", there: false, problem: null, loaded: null },
  ]);
  assert.deepEqual([told.has("tpl-engine/reads"), told.has("tpl-engine/files"), told.has("tpl-engine/gone")], [true, true, false]);
  assert.deepEqual(["reads", "files", "gone", "other"].map((id) => told.regionReader(`tpl-engine/${id}`) !== null), [true, false, false, false]);
  const given = givenNeeds({ "tpl-engine/reads": engine, "framework/other": {} });
  assert.deepEqual([given.has("framework/other"), given.regionReader("tpl-engine/reads") !== null, given.regionReader("framework/other")], [true, true, null]);
});
