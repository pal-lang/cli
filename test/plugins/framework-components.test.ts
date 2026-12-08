/**
 * A framework plugin that contributes component readers (framework contract 2's `components` and `nativeComponents`),
 * through a made-up plugin, zorblet: it is on for every source in a language of its `for` once the project has it and
 * trusts it, its `.zorb` files are code files with their PAL mirror, its sites reach refs, and the source names no
 * framework. The same plugin passes the framework kit's component cases.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FrameworkSpec } from "@pal-lang/sdk/framework";
import { frameworkConformance } from "../../src/language/framework-conformance.js";
import { componentContributors, frameworkFromSpec } from "../../src/plugins/framework.js";
import { adapterIdentity } from "../../src/plugins/lang.js";
import { pluginTrust } from "../../src/cli/plugins.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { offline, repository, toml } from "../repository.js";
import { run } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const PLUGIN = fileURLToPath(new URL("../../../test/fixtures/framework-zorblet/", import.meta.url));
const zorblet = (await import(pathToFileURL(join(PLUGIN, "index.js")).href)).default as FrameworkSpec;

frameworkConformance(zorblet, { sources: join(PLUGIN, "conformance"), languages: ["typescript"] });

const SOURCE = { alias: "web", pal: "pal/web", path: "src", language: "typescript" };

/** The identities of the preinstalled framework plugins that read TypeScript's components, in their order, as a pattern. */
// Each identity as written: a plugin that needs another is keyed by it too (`+needs:...`), so every sign is escaped.
const PREINSTALLED = (await componentContributors("typescript", {})).map((one) => `\\+${one.identity.replace(/[.*+?^${}()|[\]\\@]/g, "\\$&")}`).join("");

const FILES = {
  "pal/web/_map.pal": "...\n",
  "src/actions.ts": "export function save(text: string): string {\n  return text.trim();\n}\n",
  "src/panel.zorb": [
    "<code>",
    'import { save } from "./actions";',
    "",
    "export function bump(): number {",
    "  // pal-intent: bump_once @bump a tap adds one",
    "  return 1;",
    "}",
    "",
    "export function clear(): string {",
    '  return save("");',
    "}",
    "</code>",
    "<view>",
    "tap -> bump",
    "hold -> clear",
    "press -> vanished",
    "</view>",
    "",
  ].join("\n"),
  "src/wired.ts": [
    'import { save } from "./actions";',
    "",
    "export function reset(): number {",
    "  return 0;",
    "}",
    "",
    "// wire: tap -> reset",
    "// wire: submit -> save",
    "",
  ].join("\n"),
};

/** A project whose source names no framework, with the plugin in its own folder; `trusted` runs `plugin trust`. */
async function project(t: TestContext, trusted = true, files: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES, ...files });
  copyPlugin(root, "zorblet");
  if (trusted) assert.equal((await pluginTrust(root, "framework", "zorblet", { home })).exitCode, 0);
  return { root, home };
}

function copyPlugin(root: string, id: string, edit?: (index: string, manifest: Json) => [string, Json]): string {
  const dir = join(root, ".pal/plugins/framework", id);
  mkdirSync(dir, { recursive: true });
  cpSync(PLUGIN, dir, { recursive: true, filter: (path) => !path.includes("/conformance") });
  if (edit) {
    const [index, manifest] = edit(readFileSync(join(dir, "index.js"), "utf8"), JSON.parse(readFileSync(join(dir, "package.json"), "utf8")));
    writeFileSync(join(dir, "index.js"), index);
    writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest)}\n`);
  }
  return dir;
}

function cli(t: TestContext, home: string) {
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
  });
}

test("a component plugin the project has is on for its languages without frameworks: its format is code with its PAL mirror, and the source names no framework", async (t) => {
  const { root, home } = await project(t, true, { "pal/web/panel.zorb.pal": "routine bump()\n  !! [bump_once] a tap adds one\n\n...\n" });
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics, []);
  assert.equal(workspace.frameworks, undefined, "nothing in workspace.frameworks: the source is not framed");
  const adapter = workspace.adapters.get("web")!;
  assert.ok(adapter.fileExtensions.includes(".zorb"));
  assert.match(adapterIdentity(adapter)!, new RegExp(`^@pal-lang/lang-typescript@[^#]+#typescript\\+zorblet-components@0\\.1\\.0#[0-9a-f]+${PREINSTALLED}$`), "the scans are keyed by the contributing plugin too");
  assert.equal(workspace.files.find((file) => file.path === "pal/web/panel.zorb.pal")?.covers, "src/panel.zorb");
  const mapping = buildMapping(workspace);
  assert.deepEqual(mapping.catalog.get("src/panel.zorb")?.scan.symbols.map((symbol) => symbol.id), ["bump", "clear"]);
  assert.deepEqual(mapping.diagnostics.filter((one) => one.code.startsWith("E")), []);
});

test("its sites reach refs, its unbound handler is said by status, and survey names no framework and suggests none", async (t) => {
  const { root, home } = await project(t);
  cli(t, home);
  const sites = (target: string) => {
    const result = run(root, "refs", target, "--up", "--json");
    assert.equal(result.code, 0, result.stderr);
    return (result.json as Json).up.files.flatMap(({ symbols }: Json) => symbols.flatMap(({ origin, sites }: Json) => sites.map((site: Json) => [origin?.label ?? null, site.file, site.line, site.col, site.kind])));
  };
  assert.deepEqual(sites("src/panel.zorb::bump"), [["tap ->", "@web/panel.zorb", 14, 8, "event"]]);
  assert.deepEqual(sites("src/panel.zorb::clear"), [["hold ->", "@web/panel.zorb", 15, 9, "event"]]);
  assert.deepEqual(sites("src/wired.ts::reset"), [["wire tap", "@web/wired.ts", 7, 17, "event"]]);
  // A use through an import, from the format's script and from a reader's file.
  assert.deepEqual(sites("src/actions.ts::save"), [
    [null, "@web/panel.zorb", 10, 10, "call"],
    ["wire submit", "@web/wired.ts", 8, 20, "event"],
  ]);
  const text = run(root, "refs", "src/panel.zorb::bump", "--up");
  assert.match(text.stdout, /\n {4}template event tap -> · certain · src\/panel\.zorb:14:8\n/);
  assert.match(run(root, "status").stdout, /Template handler src\/panel\.zorb:16 press -> calls vanished, which nothing in this component's script names/);
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  assert.equal(source.frameworks, undefined, "no framework named");
  assert.equal(source.entry_points, undefined);
  assert.deepEqual(source.entry_points_unknown, { reason: "no framework named for @web: entry points unknown", suggest: [] }, "detectUse of a plugin with no entries suggests nothing");
  assert.ok(!source.unreferenced.some(({ symbol }: Json) => /::(bump|clear|reset)$/.test(symbol)), "a routine a component names is referenced");
  const capture = run(root, "capture", "src/panel.zorb", "--json");
  assert.equal(capture.code, 0, capture.stderr);
  assert.deepEqual((capture.json as Json).files.map(({ pal }: Json) => pal), ["pal/web/panel.zorb.pal"]);
  // plugin show says where its readers are on, with no frameworks line.
  const shown = run(root, "plugin", "show", "framework", "zorblet");
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /\nExtensions: \.zorb\n/);
  assert.match(shown.stdout, /\nOn in: src\/, without a frameworks line: it reads their components \(it states no entries\)\n/);
  // The same detectUse on a plugin that states entries is a suggestion.
  copyPlugin(root, "stating", (index, manifest) => [index.replace("export default {", 'export default {\n  queries: { typescript: "((comment) @_note)" },'),
    { ...manifest, name: "stating-components", pal: { ...manifest.pal, id: "stating" } }]);
  assert.equal((await pluginTrust(root, "framework", "stating", { home })).exitCode, 0);
  assert.deepEqual((run(root, "survey", "--json").json as Json).sources[0].entry_points_unknown.suggest, ["stating"]);
});

test("a reader's template in its own file is seen by survey as by refs, and a change to that file alone is seen on the next run", async (t) => {
  const { root, home } = await project(t, true, {
    "src/viewed.ts": "export function open(): number {\n  return 1;\n}\n\nexport function shut(): number {\n  return 0;\n}\n\n// wire-view: ./viewed.view\n",
    "src/viewed.view": "tap -> open\n",
  });
  cli(t, home);
  const unreferenced = () => (run(root, "survey", "--json").json as Json).sources[0].unreferenced
    .map(({ symbol }: Json) => symbol).filter((symbol: string) => symbol.startsWith("@web/viewed::"));
  const sites = (target: string) => (run(root, "refs", target, "--up", "--json").json as Json).up.files
    .flatMap(({ symbols }: Json) => symbols.flatMap(({ sites }: Json) => sites.map((site: Json) => [site.file, site.line, site.col])));
  assert.deepEqual(unreferenced(), ["@web/viewed::shut"], "the view file's handler reaches open");
  assert.deepEqual(sites("src/viewed.ts::open"), [["@web/viewed.view", 1, 8]]);
  assert.ok(readdirSync(join(root, ".pal/cache/derived")).some((name) => name.startsWith("native-references%3aweb.")), "the facts are kept");
  // Only the view file changes: the cached facts of both commands are made again.
  writeFileSync(join(root, "src/viewed.view"), "tap -> shut\n");
  assert.deepEqual(unreferenced(), ["@web/viewed::open"]);
  assert.deepEqual(sites("src/viewed.ts::shut"), [["@web/viewed.view", 1, 8]]);
  assert.deepEqual(sites("src/viewed.ts::open"), []);
});

test("an untrusted or pinned-but-missing component plugin contributes nothing, quietly, and installs nothing; the adapter and its scan key stay the language's and the preinstalled readers'", async (t) => {
  const { root, home } = await project(t, false);
  const untrusted = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(untrusted.diagnostics, []);
  const adapter = untrusted.adapters.get("web")!;
  assert.ok(!adapter.fileExtensions.includes(".zorb"));
  assert.match(adapterIdentity(adapter)!, new RegExp(`^@pal-lang/lang-typescript@[^#+]+#typescript${PREINSTALLED}$`));
  assert.equal(buildMapping(untrusted).catalog.has("src/panel.zorb"), false);
  rmSync(join(root, ".pal/plugins/framework/zorblet"), { recursive: true });
  writeFileSync(join(root, "pal.toml"), `[plugins.framework]\nzorblet = "zorblet-components@0.1.0"\n\n${toml(SOURCE)}`);
  const pinned = await loadWorkspace(root, { home, install: () => assert.fail("a contributor is never installed by a command that only reads") });
  assert.deepEqual(pinned.diagnostics, []);
  assert.match(adapterIdentity(pinned.adapters.get("web")!)!, new RegExp(`#typescript${PREINSTALLED}$`));
});

test("the language's own extension wins over a framework's format; formats and readers follow the language's own in componentOrder, then id", async (t) => {
  const { root, home } = await project(t, false);
  // zorblet also claims .mjs (the language's own) and .wiz; "early" orders first and adds a reader and a .wiz format.
  copyPlugin(root, "zorblet", (index, manifest) => [index.replace('extensions: [".zorb"]', 'extensions: [".zorb", ".mjs", ".wiz"]'), manifest]);
  copyPlugin(root, "early", (index, manifest) => [
    index.replace('extensions: [".zorb"]', 'extensions: [".wiz"]').replace("Zorblet `.zorb` files", "Early `.wiz` files").replace("Zorblet wiring", "Early wiring")
      .replace("export default {", "export default {\n  componentOrder: -1,"),
    { ...manifest, name: "early-components", pal: { ...manifest.pal, id: "early" } },
  ]);
  for (const id of ["zorblet", "early"]) assert.equal((await pluginTrust(root, "framework", id, { home })).exitCode, 0);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics, []);
  const adapter = workspace.adapters.get("web")!;
  assert.ok(adapter.fileExtensions.includes(".zorb") && adapter.fileExtensions.includes(".wiz"));
  assert.equal(adapter.fileExtensions.filter((ext) => ext === ".mjs").length, 1, ".mjs stays the language's");
  assert.match(adapterIdentity(adapter)!, new RegExp(`#typescript\\+early-components@0\\.1\\.0#[0-9a-f]+\\+zorblet-components@0\\.1\\.0#[0-9a-f]+${PREINSTALLED}$`));
  const topic = adapter.languageTopic();
  const at = (text: string) => topic.indexOf(text);
  // The language's own guides first, then the contributed formats' (early's .wiz: zorblet's .wiz is not taken), then readers.
  assert.ok(at("Early `.wiz` files") > 0 && at("Zorblet `.zorb` files") > at("Early `.wiz` files"), "formats in order");
  assert.ok(at("Early wiring") > at("Zorblet `.zorb` files") && at("Zorblet wiring") > at("Early wiring"), "readers after the formats, in order");
  assert.equal(topic.split("Zorblet `.zorb` files").length, 2, "zorblet's format once, for the extensions left to it");
  cli(t, home);
  const docs = run(root, "docs", "lang/typescript");
  assert.equal(docs.code, 0, docs.stderr);
  assert.ok(docs.stdout.includes("Early wiring"), "docs lang/typescript gives the contributed guides");
});

test("framework contract 2 additions: a spec may give readers without queries; their shapes are checked", () => {
  const manifest = { name: "made-up", version: "1.0.0", dir: "/x", kind: "framework" as const, ids: ["made-up"], contract: 2, for: ["typescript"] };
  const ok = frameworkFromSpec("made-up", manifest, { nativeComponents: [{ guide: "g", matches: () => false, references: () => [] }] }, "made-up@1.0.0");
  assert.ok(!("code" in ok));
  assert.deepEqual([ok.queries, ok.components.length, ok.nativeComponents.length], [{}, 0, 1]);
  const neither = frameworkFromSpec("made-up", manifest, {}, "made-up@1.0.0");
  assert.match("code" in neither ? neither.detail : "", /needs `queries`, query text by language id, or component readers \(`components`, `nativeComponents`\)/);
  const format = frameworkFromSpec("made-up", manifest, { components: [{ extensions: ["vue"], guide: "g", blocks: () => [] }] }, "made-up@1.0.0");
  assert.match("code" in format ? format.detail : "", /`components` must be a list of formats/);
  const reader = frameworkFromSpec("made-up", manifest, { nativeComponents: [{ guide: "g" }] }, "made-up@1.0.0");
  assert.match("code" in reader ? reader.detail : "", /`nativeComponents` must be a list of readers/);
  const order = frameworkFromSpec("made-up", manifest, { nativeComponents: [{ guide: "g", matches: () => false, references: () => [] }], componentOrder: "first" }, "made-up@1.0.0");
  assert.match("code" in order ? order.detail : "", /`componentOrder` must be a number/);
});

test("a site two readers find, or a guide two readers share, is given once: the first in order keeps it", async (t) => {
  const { root, home } = await project(t);
  // "again" holds the same reader under another id: as a language plugin of an older version still holding a reader
  // that a framework plugin now contributes.
  copyPlugin(root, "again", (index, manifest) => [index, { ...manifest, name: "again-components", pal: { ...manifest.pal, id: "again" } }]);
  assert.equal((await pluginTrust(root, "framework", "again", { home })).exitCode, 0);
  cli(t, home);
  const result = run(root, "refs", "src/wired.ts::reset", "--up", "--json");
  assert.equal(result.code, 0, result.stderr);
  const sites = (result.json as Json).up.files.flatMap(({ symbols }: Json) => symbols.flatMap(({ origin, sites }: Json) => sites.map((site: Json) => [origin?.label ?? null, site.file, site.line, site.col, site.kind])));
  assert.deepEqual(sites, [["wire tap", "@web/wired.ts", 7, 17, "event"]]);
  const docs = run(root, "docs", "lang/typescript");
  assert.equal(docs.code, 0, docs.stderr);
  assert.equal(docs.stdout.split("Zorblet wiring").length, 2, "the shared reader's guide once");
  assert.equal(docs.stdout.split("Zorblet `.zorb` files").length, 2, "the format once: the earlier plugin keeps .zorb");
});

test("plugin list names the sources a component plugin reads, and says a framework plugin for a source's language is not trusted", async (t) => {
  const { root, home } = await project(t);
  cli(t, home);
  const text = run(root, "plugin", "list", "--kind", "framework");
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /\nframework +zorblet +local +zorblet-components@0\.1\.0 +src\/ +trusted\n/);
  const json = (run(root, "plugin", "list", "--kind", "framework", "--json").json as Json).plugins;
  assert.deepEqual(json.find(({ id }: Json) => id === "zorblet").sources, ["@web"]);
  const shown = run(root, "plugin", "show", "framework", "zorblet");
  assert.match(shown.stdout, /\nSources: src\/\n/);
  // Once its files change it is skipped, and the list says why, as it does for any plugin it reminds to trust.
  writeFileSync(join(root, ".pal/plugins/framework/zorblet/index.js"), `${readFileSync(join(root, ".pal/plugins/framework/zorblet/index.js"), "utf8")}\n`);
  const changed = run(root, "plugin", "list", "--kind", "framework").stdout;
  assert.match(changed, /\nframework +zorblet +local +zorblet-components@0\.1\.0 +- +changed\n/);
  assert.match(changed, /\nframework\/zorblet: changed since it was trusted\. Review it, then run\s+pal-cli plugin trust framework zorblet\.\n/);
  // A global one named in pal.toml and not trusted: no source reads it, and the list says it is not trusted.
  rmSync(join(root, ".pal/plugins/framework/zorblet"), { recursive: true });
  const global = join(home, "plugins/framework/zorblet");
  mkdirSync(global, { recursive: true });
  cpSync(PLUGIN, global, { recursive: true, filter: (path) => !path.includes("/conformance") });
  writeFileSync(join(root, "pal.toml"), `[plugins.framework]\nzorblet = "global"\n\n${toml(SOURCE)}`);
  const untrusted = run(root, "plugin", "list", "--kind", "framework").stdout;
  assert.match(untrusted, /\nframework +zorblet +global +zorblet-components@0\.1\.0 +- +untrusted\n/);
  assert.match(untrusted, /\nframework\/zorblet: not trusted in this project\. Review it, then run\s+pal-cli plugin trust framework zorblet\.\n/);
  // One whose languages no source has is not named.
  writeFileSync(join(root, "pal.toml"), `[plugins.framework]\nzorblet = "global"\n\n${toml({ ...SOURCE, language: "python" })}`);
  assert.doesNotMatch(run(root, "plugin", "list", "--kind", "framework").stdout, /framework\/zorblet: /);
});

test("a format two plugins state for one extension, or one the language reads itself: plugin list and show say whose is used; no clash, no line", async (t) => {
  const { root, home } = await project(t);
  cli(t, home);
  // No clash: zorblet alone keeps .zorb, and nothing is said.
  const quiet = run(root, "plugin", "list", "--kind", "framework");
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.doesNotMatch(quiet.stdout, /format is not used/);
  assert.equal((run(root, "plugin", "list", "--json").json as Json).plugins.find(({ id }: Json) => id === "zorblet").unusedFormats, undefined);
  // zorblet also states .mjs (the language's own) and .wiz; "early" orders first and states .wiz too.
  copyPlugin(root, "zorblet", (index, manifest) => [index.replace('extensions: [".zorb"]', 'extensions: [".zorb", ".mjs", ".wiz"]'), manifest]);
  copyPlugin(root, "early", (index, manifest) => [
    index.replace('extensions: [".zorb"]', 'extensions: [".wiz"]').replace("export default {", "export default {\n  componentOrder: -1,"),
    { ...manifest, name: "early-components", pal: { ...manifest.pal, id: "early" } },
  ]);
  for (const id of ["zorblet", "early"]) assert.equal((await pluginTrust(root, "framework", id, { home })).exitCode, 0);
  const listed = run(root, "plugin", "list");
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /\nframework\/zorblet: its \.mjs format is not used: lang\/typescript reads \.mjs itself \(a\s+language's own comes first\)\.\n/);
  assert.match(listed.stdout, /\nframework\/zorblet: its \.wiz format is not used: framework\/early's is \(it comes first by\s+componentOrder, then id\)\.\n/);
  assert.doesNotMatch(listed.stdout, /framework\/early: its/, "the plugin whose format is used is not named as unused");
  const json = (run(root, "plugin", "list", "--json").json as Json).plugins;
  assert.deepEqual(json.find(({ id }: Json) => id === "zorblet").unusedFormats, [{ extension: ".mjs", usedBy: "lang/typescript" }, { extension: ".wiz", usedBy: "framework/early" }]);
  assert.equal(json.find(({ id }: Json) => id === "early").unusedFormats, undefined);
  const shown = run(root, "plugin", "show", "framework", "zorblet");
  assert.match(shown.stdout, /\nExtensions: \.zorb, \.mjs, \.wiz\nIts \.mjs format is not used: lang\/typescript reads \.mjs itself \(a language's own comes\s+first\)\.\nIts \.wiz format is not used: framework\/early's is \(it comes first by componentOrder, then id\)\.\n/);
});

test("a source that names a plugin stating no entries under frameworks is warned (W003) where pal.toml is reported, not refused; one that states entries is not", async (t) => {
  const { root, home } = await project(t);
  cli(t, home);
  writeFileSync(join(root, "pal.toml"), toml({ ...SOURCE, frameworks: ["zorblet"] }));
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics.map(({ code, file, line, message }) => [code, file, line, message]), [[
    "W003", "pal.toml", 6,
    "A source names a framework plugin that states no entries: the line gives the source none. "
    + "`zorblet-components@0.1.0` (framework/zorblet) reads the source's components without being named in `frameworks`.",
  ]]);
  // A warning: its readers stay on, and the source keeps working.
  assert.ok(workspace.adapters.get("web")!.fileExtensions.includes(".zorb"));
  const status = run(root, "status");
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /\nWarnings\n {2}pal\.toml:6:1: W003 A source names a framework plugin that states no entries: the line gives the\s+source none\. `zorblet-components@0\.1\.0` \(framework\/zorblet\) reads the source's components without\s+being named in `frameworks`\.\n/);
  assert.match(run(root, "verify", ".").stdout, /\n {2}W003 {2}A source names a framework plugin that states no entries: the line gives the source none\.\n/);
  // plugin show names the source apart from those it is on in without the line.
  const shown = run(root, "plugin", "show", "framework", "zorblet").stdout;
  assert.doesNotMatch(shown, /\nOn in: /);
  assert.match(shown, /\nNamed in: src\/ \(frameworks\): it states no entries, so the line gives none \(W003\); it reads their\s+components without it\n/);
  // A copy that states entries, named the same way: no warning.
  copyPlugin(root, "stating", (index, manifest) => [index.replace("export default {", 'export default {\n  queries: { typescript: "((comment) @_note)" },'),
    { ...manifest, name: "stating-components", pal: { ...manifest.pal, id: "stating" } }]);
  assert.equal((await pluginTrust(root, "framework", "stating", { home })).exitCode, 0);
  writeFileSync(join(root, "pal.toml"), toml({ ...SOURCE, frameworks: ["stating"] }));
  assert.deepEqual((await loadWorkspace(root, { home, install: offline })).diagnostics.map(({ code }) => code), []);
});

test("docs topics lists the topic of a component plugin that is on for a source's language, unnamed; not for a project with no source in its languages", async (t) => {
  const { root, home } = await project(t);
  cli(t, home);
  const listed = run(root, "docs", "topics");
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /\n {2}pal-cli docs framework\/zorblet +a made-up component plugin for core's tests\n/);
  assert.match(run(root, "docs", "framework/zorblet").stdout, /^# framework\/zorblet: /);
  writeFileSync(join(root, "pal.toml"), toml({ ...SOURCE, language: "python" }));
  assert.doesNotMatch(run(root, "docs", "topics").stdout, /framework\/zorblet/);
});
