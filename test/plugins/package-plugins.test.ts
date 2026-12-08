/**
 * A package that provides several plugins (`plugins` in its manifest), a plugin that needs another (`needs`), and one
 * kind and id with one implementation, through made-up plugins only: `kite` (a package with `framework/kite` and
 * `tpl-engine/kite`), `webby` (a template engine) and zorblet (the made-up component plugin of the framework tests)
 * made to need `tpl-engine/webby`.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginAdd, pluginList, pluginRemove, pluginShow, pluginTrust } from "../../src/cli/plugins.js";
import { suggestedFrameworks } from "../../src/cli/init.js";
import { loadConfig } from "../../src/config/config.js";
import { RepoFiles } from "../../src/config/files.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { loadFramework } from "../../src/plugins/framework.js";
import type { Kind } from "../../src/plugins/kinds.js";
import { readManifest, type PluginPackage } from "../../src/plugins/manifest.js";
import { listPlugins, loadPlugin, pluginsOfPackages, preinstalledPlugins, resolvePlugin } from "../../src/plugins/registry.js";
import { globalDir, type Installer, kindDir } from "../../src/plugins/store.js";
import { loadTemplateEngine, setupFiles } from "../../src/plugins/tpl-engine.js";
import { offline, repository, toml } from "../repository.js";
import { run, unwrap } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const ZORBLET = fileURLToPath(new URL("../../../test/fixtures/framework-zorblet/", import.meta.url));
const SOURCE = { alias: "web", pal: "pal/web", path: "src", language: "typescript" };
const FILES = {
  "pal/web/_map.pal": "...\n",
  "src/wired.ts": "export function reset(): number {\n  return 0;\n}\n\n// wire: tap -> reset\n",
};

function temp(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A package folder: its `package.json` with the `pal` field given, and its modules. */
function writePackage(dir: string, name: string, version: string, pal: Json, modules: Record<string, string>, main = Object.keys(modules)[0]!): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name, version, type: "module", main, pal })}\n`);
  for (const [file, text] of Object.entries(modules)) writeFileSync(join(dir, file), text);
  return dir;
}

const ENGINE = 'export default { extensions: [".kite"], scan: () => ({ pulls: [], requests: [] }), queries: {} };\n';

/** `made-up-kite`: one package, two plugins (`framework/kite`, `tpl-engine/kite`), each with its own main module. */
function kite(dir: string, version = "1.0.0"): string {
  return writePackage(dir, "made-up-kite", version, {
    plugin: 1,
    plugins: [
      { kind: "framework", id: "kite", contract: 2, for: ["typescript"] },
      { kind: "tpl-engine", id: "kite", contract: 1, for: ["typescript"], main: "engine.js" },
    ],
  }, { "framework.js": "export default { queries: {}, topic: \"# framework/kite\\n\" };\n", "engine.js": ENGINE });
}

/** `made-up-webby`: a template engine in the one-plugin form. */
function webby(dir: string, name = "made-up-webby", version = "1.0.0"): string {
  return writePackage(dir, name, version, { plugin: 1, kind: "tpl-engine", id: "webby", contract: 1, for: ["typescript"] },
    { "index.js": ENGINE.replace('".kite"', '".webby"') });
}

/** The made-up component plugin, made to need `tpl-engine/webby`: its wiring reader reads only when the engine is there. */
function zorblet(root: string): string {
  const dir = join(root, ".pal/plugins/framework/zorblet");
  cpSync(ZORBLET, dir, { recursive: true, filter: (path) => !path.includes("/conformance") });
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Json;
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ ...manifest, pal: { ...manifest.pal, needs: ["tpl-engine/webby"] } })}\n`);
  const index = readFileSync(join(dir, "index.js"), "utf8");
  writeFileSync(join(dir, "index.js"), index.replace("references(path, text, scan, read) {", 'references(path, text, scan, read, needed) {\n    if (!needed?.has("tpl-engine/webby")) return [];'));
  return dir;
}

/** Installs a package from a local folder into the store as npm would, without npm: nothing is downloaded. */
function copyInstaller(kind: Kind, folders: Record<string, string>): Installer {
  return (spec, home) => {
    const name = spec.replace(/@[^@/]*$/, "") || spec;
    const folder = folders[name];
    if (folder === undefined) throw new Error(`404 Not Found - ${name}`);
    const { version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { version: string };
    cpSync(folder, join(kindDir(kind, home), `${name}@${version}`, "node_modules", name), { recursive: true });
    return { package: name, version };
  };
}

function cli(t: TestContext, home: string): void {
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
  });
}

/** The lines under `plugin list`'s table that name a plugin, unwrapped. */
function notes(text: string): string[] {
  return unwrap(text).split("\n").filter((line) => /^(lang|framework|analyzer|tpl-engine)\/[a-z]/.test(line));
}

const rowsOf = (result: { fields: Record<string, unknown> }, ids: readonly string[]) =>
  (result.fields["plugins"] as Json[]).filter((one) => ids.includes(`${one.kind}/${one.id}`))
    .map(({ kind, id, origin, package: name, version, trust, sources, with: others }) => ({ plugin: `${kind}/${id}`, origin, name, version, trust, sources, ...(others ? { with: others } : {}) }));

test("a manifest may list several plugins of one package, each loading its own module; the one-plugin form reads as before", (t) => {
  const dir = kite(temp(t, "pal-kite-"));
  const framework = readManifest(dir, "framework") as PluginPackage;
  const engine = readManifest(dir, "tpl-engine") as PluginPackage;
  assert.deepEqual([framework.kind, framework.ids, framework.main, framework.plugins], ["framework", ["kite"], undefined, ["framework/kite", "tpl-engine/kite"]]);
  assert.deepEqual([engine.kind, engine.ids, engine.main, engine.for], ["tpl-engine", ["kite"], "engine.js", ["typescript"]]);
  const one = readManifest(webby(temp(t, "pal-webby-")), "tpl-engine") as PluginPackage;
  assert.equal(one.plugins, undefined, "the one-plugin form has no list");
  assert.equal(one.needs, undefined, "and needs nothing by default");
  const refused = (pal: Json) => {
    const found = readManifest(writePackage(temp(t, "pal-bad-"), "made-up-bad", "1.0.0", pal, { "index.js": "export default {};\n", "other.js": "export default {};\n" }));
    assert.ok("code" in found, JSON.stringify(pal));
    return `${found.code} ${found.detail}`;
  };
  const entry = { kind: "framework", id: "kite", contract: 2, for: ["typescript"] };
  assert.equal(refused({ plugin: 1, plugins: [entry, { ...entry, kind: "tpl-engine", contract: 1 }] }),
    "E003 `made-up-bad`: `framework/kite` and `tpl-engine/kite` load the same module, `index.js`: give each its own `\"main\"`.");
  assert.equal(refused({ plugin: 1, plugins: [entry, { ...entry, main: "other.js" }] }), "E003 `made-up-bad` lists `framework/kite` twice in `\"plugins\"`: one kind and id is one plugin.");
  assert.equal(refused({ plugin: 1, kind: "framework", plugins: [entry] }), "E003 `made-up-bad`: with `\"plugins\"`, `\"kind\"` goes in each entry of the list, not beside it.");
  assert.equal(refused({ plugin: 1, plugins: [] }), "E003 `made-up-bad`: `\"plugins\"` lists the package's plugins, one object each: `\"plugins\": [{\"kind\": …, \"id\": …, \"contract\": …}, …]`.");
  assert.equal(refused({ ...entry, plugin: 1, main: "other.js" }), "E003 `made-up-bad`: `\"main\"` names a plugin's own module, on an entry of `\"plugins\"` only (the one-plugin form uses the package's main module).");
  assert.equal(refused({ plugin: 1, plugins: [{ ...entry, main: "../outside.js" }] }), "E003 `made-up-bad`: `\"main\"` is a path inside the package (`\"dist/engine.js\"`), on an entry of `\"plugins\"` only.");
  for (const needs of [["tpl-engine"], ["jobs/cron"], ["framework/kite"], "tpl-engine/x"]) {
    assert.equal(refused({ ...entry, plugin: 1, needs }), "E003 `made-up-bad`: `\"needs\"` lists the plugins it needs as `\"<kind>/<id>\"` (`\"tpl-engine/<id>\"`), of the kinds `lang`, `framework`, `analyzer`, `tpl-engine`, `hub`, never itself.");
  }
});

test("a preinstalled package that lists several plugins gives each: each resolves as preinstalled, loads its own module, and is listed; a need between them is there", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  const dir = kite(temp(t, "pal-kite-"));
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Json;
  // The framework needs the package's engine, as a framework and its own template engine in one package do.
  manifest.pal.plugins[0].needs = ["tpl-engine/kite"];
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest)}\n`);
  const preinstalled = pluginsOfPackages([{ name: "made-up-kite", dir }]);
  assert.deepEqual(preinstalled.map(({ kind, ids, main, needs }) => [kind, ids, main ?? null, needs ?? null]),
    [["framework", ["kite"], null, ["tpl-engine/kite"]], ["tpl-engine", ["kite"], "engine.js", null]], "every plugin of the package, not its first only");
  for (const kind of ["framework", "tpl-engine"] as const) {
    const found = resolvePlugin(kind, "kite", { root, home, preinstalled });
    assert.deepEqual([found?.origin, found?.dir], ["preinstalled", dir], kind);
  }
  const engine = await loadPlugin("tpl-engine", "kite", { root, home, preinstalled });
  assert.ok(!("code" in engine), JSON.stringify(engine));
  assert.deepEqual((engine.exported as { extensions?: string[] }).extensions, [".kite"], "its own module");
  const framework = await loadPlugin("framework", "kite", { root, home, preinstalled });
  assert.ok(!("code" in framework), JSON.stringify(framework));
  assert.deepEqual(framework.needed.map(({ kind, id, there }) => [kind, id, there]), [["tpl-engine", "kite", true]]);
  assert.deepEqual(listPlugins({ root, home, preinstalled }).filter(({ id }) => id === "kite").map(({ kind, origin }) => [kind, origin]),
    [["framework", "preinstalled"], ["tpl-engine", "preinstalled"]]);
  assert.throws(() => pluginsOfPackages([{ name: "made-up-bad", dir: writePackage(temp(t, "pal-bad-"), "made-up-bad", "1.0.0", { plugin: 1, plugins: [] }, { "index.js": "" }) }]),
    /^Error: the preinstalled plugin made-up-bad is broken: `made-up-bad`: `"plugins"` lists the package's plugins/);
});

test("two plugins in one local package: listed and shown with each other, trusted once, untrusted together, loaded each from its own module, removed together", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  kite(join(root, ".pal/plugins/framework/kite"));
  const both = ["framework/kite", "tpl-engine/kite"];
  const listed = await pluginList(root, undefined, { home });
  assert.deepEqual(rowsOf(listed, both), [
    { plugin: "framework/kite", origin: "local", name: "made-up-kite", version: "1.0.0", trust: "untrusted", sources: [], with: ["tpl-engine/kite"] },
    { plugin: "tpl-engine/kite", origin: "local", name: "made-up-kite", version: "1.0.0", trust: "untrusted", sources: [], with: ["framework/kite"] },
  ]);
  assert.deepEqual(notes(listed.text), ["framework/kite, tpl-engine/kite: one package, not trusted in this project. Review it, then run pal-cli plugin trust framework kite."]);
  const shown = await pluginShow(root, "tpl-engine", "kite", { home });
  assert.match(shown.text, /^tpl-engine\/kite · local · made-up-kite@1\.0\.0\nFolder: \.pal\/plugins\/framework\/kite\/\nWorks with: typescript\nTrust: untrusted\nIn its package: framework\/kite\n/);

  // Trusting it as either plugin trusts the package: the message names both.
  const trusted = await pluginTrust(root, "tpl-engine", "kite", { home });
  assert.equal(trusted.exitCode, 0, trusted.stderr.join("\n"));
  assert.match(trusted.text, /^Trusted framework\/kite, tpl-engine\/kite \(local, made-up-kite@1\.0\.0, files [0-9a-f]{12}\) for this project on this machine;/);
  assert.deepEqual((trusted.fields["trusted"] as Json).plugins, both);
  assert.deepEqual(rowsOf(await pluginList(root, undefined, { home }), both).map(({ trust }) => trust), ["trusted", "trusted"]);
  const framework = await loadFramework("kite", ["typescript"], { root, home });
  const engine = await loadTemplateEngine("kite", ["typescript"], { root, home });
  assert.ok(!("code" in framework) && !("code" in engine), JSON.stringify([framework, engine]));
  assert.equal(framework.spec.topic, "# framework/kite\n", "the framework from the package's main module");
  assert.deepEqual(engine.spec.extensions, [".kite"], "the engine from its own main module");

  // A change to its files takes the trust of both: one line says so, with the one command.
  writeFileSync(join(root, ".pal/plugins/framework/kite/engine.js"), ENGINE.replace("queries: {}", "queries: {}, topic: \"changed\""));
  const changed = await pluginList(root, undefined, { home });
  assert.deepEqual(rowsOf(changed, both).map(({ trust }) => trust), ["changed", "changed"]);
  assert.deepEqual(notes(changed.text), ["framework/kite, tpl-engine/kite: one package, changed since it was trusted. Review it, then run pal-cli plugin trust framework kite."]);

  const removed = pluginRemove(root, "tpl-engine", "kite", { home });
  assert.deepEqual(removed.stderr, ["tpl-engine/kite is the local folder .pal/plugins/framework/kite/: delete that folder to remove it. It holds framework/kite too (one package): they go with it."]);
});

test("two plugins in one pinned package: added and pinned for both, stored once, trusted once, removed together", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  const install = copyInstaller("framework", { "made-up-kite": kite(temp(t, "pal-packages-")) });
  const added = await pluginAdd("framework", "kite", { root, home, install, package: "made-up-kite", trust: true });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  const lines = added.text.split("\n");
  assert.deepEqual(lines.slice(0, 2), ['Pinned framework/kite = "made-up-kite@1.0.0".', 'Pinned tpl-engine/kite = "made-up-kite@1.0.0".']);
  assert.equal(lines[2]!.replace(/files [0-9a-f]{12}/, "files <hash>"),
    "Trusted framework/kite, tpl-engine/kite (made-up-kite@1.0.0, files <hash>) for this project on this machine; each teammate trusts it once on theirs. A change to its files needs trust again.");
  assert.match(readFileSync(join(root, "pal.toml"), "utf8"), /^\[plugins\.framework\]\nkite = "made-up-kite@1\.0\.0"\n\n\[plugins\.tpl-engine\]\nkite = "made-up-kite@1\.0\.0"\n/);
  assert.ok(existsSync(join(kindDir("framework", home), "made-up-kite@1.0.0")), "installed once, under the kind it was added as");
  assert.ok(!existsSync(join(kindDir("tpl-engine", home), "made-up-kite@1.0.0")), "and not again for its other plugin");
  const listed = await pluginList(root, undefined, { home });
  assert.deepEqual(rowsOf(listed, ["framework/kite", "tpl-engine/kite"]).map(({ plugin, origin, trust }) => [plugin, origin, trust]),
    [["framework/kite", "pinned", "trusted"], ["tpl-engine/kite", "pinned", "trusted"]]);
  const engine = await loadTemplateEngine("kite", ["typescript"], { root, home, pins: loadConfig(root).config!.plugins });
  assert.ok(!("code" in engine), JSON.stringify(engine));
  const removed = pluginRemove(root, "tpl-engine", "kite", { home });
  assert.equal(removed.exitCode, 0, removed.stderr.join("\n"));
  assert.equal(removed.text, "Removed framework/kite, tpl-engine/kite from pal.toml (one package).\n");
  assert.equal(readFileSync(join(root, "pal.toml"), "utf8"), toml(SOURCE));
});

test("a needed plugin that is missing or not trusted is said, with the command that fixes it, and the plugin that needs it still loads without it", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  cli(t, home);
  zorblet(root);
  assert.equal((await pluginTrust(root, "framework", "zorblet", { home })).exitCode, 0);
  const wireSites = () => {
    const result = run(root, "refs", "src/wired.ts::reset", "--up", "--json");
    assert.equal(result.code, 0, result.stderr);
    return (result.json as Json).up.files.flatMap(({ symbols }: Json) => symbols.flatMap(({ sites }: Json) => sites.map((site: Json) => `${site.file}:${site.line}`)));
  };

  // Missing: found nowhere.
  const missing = "framework/zorblet: needs tpl-engine/webby, which is missing; it works without it. Run pal-cli plugin add tpl-engine webby.";
  assert.deepEqual(notes((await pluginList(root, undefined, { home })).text), [missing]);
  const status = unwrap(run(root, "status").stdout);
  assert.ok(status.includes("pal.toml:5:1: W004 A plugin the source uses needs a plugin that is not there. `zorblet-components@0.1.0` (framework/zorblet) needs tpl-engine/webby, which is missing; it works without it. Run pal-cli plugin add tpl-engine webby."), status);
  const missingFramework = await loadFramework("zorblet", ["typescript"], { root, home });
  assert.ok(!("code" in missingFramework), "the dependant loads");
  assert.equal(missingFramework.needed?.has("tpl-engine/webby"), false);
  assert.deepEqual(wireSites(), [], "its reader is told the engine is not there");
  const shown = await pluginShow(root, "framework", "zorblet", { home });
  assert.match(shown.text, /\nNeeds: tpl-engine\/webby \(missing\)\n/);
  assert.ok(shown.text.endsWith(`\nIt needs tpl-engine/webby, which is missing; it works without it. Run pal-cli plugin add tpl-engine webby.\n`), shown.text);

  // Not trusted: a local folder no one trusted yet. Its own trust reminder is not said twice.
  webby(join(root, ".pal/plugins/tpl-engine/webby"));
  assert.deepEqual(notes((await pluginList(root, undefined, { home })).text),
    ["framework/zorblet: needs tpl-engine/webby, which is not trusted in this project; it works without it. Review it, then run pal-cli plugin trust tpl-engine webby."]);
  assert.ok(unwrap(run(root, "status").stdout).includes("pal.toml:5:1: W004 A plugin the source uses needs a plugin that is not there. `zorblet-components@0.1.0` (framework/zorblet) needs tpl-engine/webby, which is not trusted in this project; it works without it. Review it, then run pal-cli plugin trust tpl-engine webby."));
  assert.deepEqual(wireSites(), []);

  // Found and trusted: nothing is said; its reader is told it is there, and it is on for the source.
  assert.equal((await pluginTrust(root, "tpl-engine", "webby", { home })).exitCode, 0);
  const listed = await pluginList(root, undefined, { home });
  assert.deepEqual(notes(listed.text), []);
  assert.deepEqual(rowsOf(listed, ["tpl-engine/webby"]).map(({ sources }) => sources), [["@web"]], "on wherever the plugin that needs it is");
  assert.match((await pluginShow(root, "tpl-engine", "webby", { home })).text, /\nNeeded by: framework\/zorblet\n/);
  assert.match((await pluginShow(root, "framework", "zorblet", { home })).text, /\nNeeds: tpl-engine\/webby \(there\)\n/);
  assert.doesNotMatch(run(root, "status").stdout, /W004/);
  const found = await loadFramework("zorblet", ["typescript"], { root, home });
  assert.ok(!("code" in found) && found.needed?.has("tpl-engine/webby") === true && found.needed.has("tpl-engine/other") === false);
  assert.match(found.identity, /\+needs:tpl-engine\/webby=made-up-webby@1\.0\.0#[0-9a-f]+$/, "facts computed with it are keyed by what it needs, a local one by its files too");
  assert.deepEqual(wireSites(), ["@web/wired.ts:5"]);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.templates?.get("web")?.map(({ id }) => id), ["webby"], "a needed template engine is used for the source");
});

test("the same package reached twice registers once, silently", async (t) => {
  const root = repository(t, { "pal.toml": toml({ ...SOURCE, templates: ["webby"] }), ...FILES });
  const home = temp(t, "pal-home-");
  // One package in two local folders: the folder of one of its plugins, and a copy under the other's.
  kite(join(root, ".pal/plugins/framework/kite"));
  kite(join(root, ".pal/plugins/tpl-engine/kite"));
  const found = resolvePlugin("tpl-engine", "kite", { root, home });
  assert.deepEqual([found?.origin, found?.dir, "code" in (found?.manifest ?? {})], ["local", join(root, ".pal/plugins/tpl-engine/kite"), false]);
  // A template engine the source names and the plugin it uses needs: one engine.
  zorblet(root);
  webby(join(root, ".pal/plugins/tpl-engine/webby"));
  for (const [kind, id] of [["framework", "zorblet"], ["tpl-engine", "webby"]] as const) assert.equal((await pluginTrust(root, kind, id, { home })).exitCode, 0);
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics, []);
  assert.deepEqual(workspace.templates?.get("web")?.map(({ id }) => id), ["webby"]);
  // Each folder is trusted on its own (trust is of a folder's files); nothing else is said.
  assert.deepEqual(notes((await pluginList(root, undefined, { home })).text), [
    "framework/kite: not trusted in this project. Review it, then run pal-cli plugin trust framework kite.",
    "tpl-engine/kite: not trusted in this project. Review it, then run pal-cli plugin trust tpl-engine kite.",
  ]);
});

test("two different packages that claim one kind and id at one level: an error naming both, and PAL uses neither", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  kite(join(root, ".pal/plugins/framework/kite"));
  writePackage(join(root, ".pal/plugins/tpl-engine/kite"), "made-up-other", "2.0.0", { plugin: 1, kind: "tpl-engine", id: "kite", contract: 1, for: ["typescript"] }, { "index.js": ENGINE });
  const local = "`tpl-engine/kite` is provided by two packages, both local: `made-up-other@2.0.0` (.pal/plugins/tpl-engine/kite/) and `made-up-kite@1.0.0` (.pal/plugins/framework/kite/). PAL uses neither: keep one, and delete the other's folder.";
  assert.deepEqual(resolvePlugin("tpl-engine", "kite", { root, home })?.manifest, { code: "E003", detail: local });
  assert.ok(notes((await pluginList(root, undefined, { home })).text).includes(`tpl-engine/kite: ${local}`));
  assert.deepEqual(await loadPlugin("tpl-engine", "kite", { root, home, trustedNow: true }), { code: "E003", detail: local });
  // Its sibling in the package is not in question.
  assert.equal((resolvePlugin("framework", "kite", { root, home })?.manifest as PluginPackage).name, "made-up-kite");

  // Pinned: two packages pinned for one id, one through its own line and one through its sibling's.
  const store = temp(t, "pal-home-");
  copyInstaller("framework", { "made-up-kite": kite(temp(t, "pal-packages-")) })("made-up-kite@1.0.0", store);
  copyInstaller("tpl-engine", { "made-up-other": writePackage(temp(t, "pal-packages-"), "made-up-other", "2.0.0", { plugin: 1, kind: "tpl-engine", id: "kite", contract: 1, for: ["typescript"] }, { "index.js": ENGINE }) })("made-up-other@2.0.0", store);
  const pins = { framework: { kite: { package: "made-up-kite", version: "1.0.0" } }, "tpl-engine": { kite: { package: "made-up-other", version: "2.0.0" } } } as never;
  assert.equal((resolvePlugin("tpl-engine", "kite", { pins, home: store })?.manifest as { detail: string }).detail,
    "`tpl-engine/kite` is provided by two packages, both pinned: `made-up-other@2.0.0` and `made-up-kite@1.0.0`. PAL uses neither: keep one: run pal-cli plugin remove tpl-engine kite or pal-cli plugin remove framework kite.");

  // Preinstalled: two bundled packages of one id.
  const bundled = [webby(temp(t, "pal-pre-")), webby(temp(t, "pal-pre-"), "made-up-webby-two", "3.0.0")].map((dir) => readManifest(dir) as PluginPackage);
  assert.equal((resolvePlugin("tpl-engine", "webby", { home, preinstalled: bundled })?.manifest as { detail: string }).detail,
    "`tpl-engine/webby` is provided by two packages, both preinstalled: `made-up-webby@1.0.0` and `made-up-webby-two@3.0.0`. PAL uses neither: both come with pal-cli; a local folder or a pin of `tpl-engine/webby` is used in their place (pal-cli docs setup/plugins).");
  // At different levels there is no question: the earlier level is used.
  assert.equal(resolvePlugin("tpl-engine", "webby", { root, home, preinstalled: [bundled[0]!] })?.origin, "preinstalled");
  webby(join(root, ".pal/plugins/tpl-engine/webby"), "made-up-webby-local", "4.0.0");
  assert.equal(resolvePlugin("tpl-engine", "webby", { root, home, preinstalled: bundled })?.origin, "local");
});

test("an explicit local plugin replaces the preinstalled one of its id, and plugin list names the one it replaces", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  const bundled = preinstalledPlugins().find((one) => one.kind === "tpl-engine")!;
  const id = bundled.ids[0]!;
  writePackage(join(root, ".pal/plugins/tpl-engine", id), "made-up-local-engine", "1.0.0", { plugin: 1, kind: "tpl-engine", id, contract: 1, for: ["typescript"] }, { "index.js": ENGINE });
  const listed = await pluginList(root, "tpl-engine", { home });
  assert.deepEqual(rowsOf(listed, [`tpl-engine/${id}`]).map(({ origin, name }) => [origin, name]), [["local", "made-up-local-engine"]]);
  assert.ok(notes(listed.text).includes(`tpl-engine/${id}: the local plugin is used in place of the preinstalled one, ${bundled.name}@${bundled.version}.`), listed.text);
});

test("a needed plugin two packages claim at one level: the plugin that needs it says so with the error naming both, and works without it", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  cli(t, home);
  zorblet(root);
  assert.equal((await pluginTrust(root, "framework", "zorblet", { home })).exitCode, 0);
  // Two local packages provide tpl-engine/webby: its own folder, and a package that lists it beside a framework.
  webby(join(root, ".pal/plugins/tpl-engine/webby"));
  writePackage(join(root, ".pal/plugins/framework/twin"), "made-up-twin", "1.0.0", {
    plugin: 1,
    plugins: [
      { kind: "framework", id: "twin", contract: 2, for: ["typescript"] },
      { kind: "tpl-engine", id: "webby", contract: 1, for: ["typescript"], main: "engine.js" },
    ],
  }, { "framework.js": "export default { queries: {} };\n", "engine.js": ENGINE.replace('".kite"', '".webby"') });
  const error = "`tpl-engine/webby` is provided by two packages, both local: `made-up-webby@1.0.0` (.pal/plugins/tpl-engine/webby/) and `made-up-twin@1.0.0` (.pal/plugins/framework/twin/). PAL uses neither: keep one, and delete the other's folder.";
  const need = `needs tpl-engine/webby, which PAL does not use; it works without it. ${error}`;
  // plugin list: the need's line names both packages; the engine's own error is not said again.
  assert.deepEqual(notes((await pluginList(root, undefined, { home })).text), [
    `framework/zorblet: ${need}`,
    "framework/twin: not trusted in this project. Review it, then run pal-cli plugin trust framework twin.",
  ]);
  // status: one warning, W004, at the line that turns the dependant on; no E003 of its own.
  const status = unwrap(run(root, "status").stdout);
  assert.deepEqual(status.split("\n").filter((line) => /\b(W004|E003)\b/.test(line)).map((line) => line.trim()),
    [`pal.toml:5:1: W004 A plugin the source uses needs a plugin that is not there. \`zorblet-components@0.1.0\` (framework/zorblet) ${need}`]);
  // The dependant loads, and is told the engine is not there.
  const framework = await loadFramework("zorblet", ["typescript"], { root, home });
  assert.ok(!("code" in framework), JSON.stringify(framework));
  assert.equal(framework.needed?.has("tpl-engine/webby"), false);
  assert.deepEqual(framework.needs.map(({ problem }) => problem), [{ code: "E003", detail: error }]);
  const shown = await pluginShow(root, "framework", "zorblet", { home });
  assert.match(shown.text, /\nNeeds: tpl-engine\/webby \(conflict\)\n/);
  assert.ok(unwrap(shown.text).endsWith(`\nIt ${need}\n`), shown.text);
  // Keeping one, as the error says, ends it.
  rmSync(join(root, ".pal/plugins/framework/twin"), { recursive: true });
  assert.deepEqual(notes((await pluginList(root, undefined, { home })).text),
    ["framework/zorblet: needs tpl-engine/webby, which is not trusted in this project; it works without it. Review it, then run pal-cli plugin trust tpl-engine webby."]);
});

test("two packages that claim one kind and id at the global level: the error's commands are whole and each keeps one", async (t) => {
  const home = temp(t, "pal-home-");
  const config = `${toml({ ...SOURCE, templates: ["kite"] })}\n[plugins.framework]\nkite = "global"\n\n[plugins.tpl-engine]\nkite = "global"\n`;
  const root = repository(t, { "pal.toml": config, ...FILES });
  kite(globalDir("framework", "kite", home));
  writePackage(globalDir("tpl-engine", "kite", home), "made-up-other", "2.0.0", { plugin: 1, kind: "tpl-engine", id: "kite", contract: 1, for: ["typescript"] }, { "index.js": ENGINE });
  const pins = () => loadConfig(root).config!.plugins;
  const error = "`tpl-engine/kite` is provided by two packages, both global: `made-up-other@2.0.0` and `made-up-kite@1.0.0`. PAL uses neither: keep one: run pal-cli plugin remove tpl-engine kite or pal-cli plugin remove framework kite.";
  assert.deepEqual(resolvePlugin("tpl-engine", "kite", { root, pins: pins(), home })?.manifest, { code: "E003", detail: error });
  assert.ok(notes((await pluginList(root, undefined, { home })).text).includes(`tpl-engine/kite: ${error}`));
  // The first command: its line goes, and the package of framework/kite serves it, though a source uses it.
  const first = pluginRemove(root, "tpl-engine", "kite", { home });
  assert.equal(first.exitCode, 0, first.stderr.join("\n"));
  assert.equal(first.text, "Removed tpl-engine/kite from pal.toml. tpl-engine/kite of `made-up-kite@1.0.0`, the package of framework/kite, is used now.\n");
  assert.equal((resolvePlugin("tpl-engine", "kite", { root, pins: pins(), home })?.manifest as PluginPackage).name, "made-up-kite");
  // The second command, from the start: framework/kite's line goes, and its package no longer claims tpl-engine/kite.
  writeFileSync(join(root, "pal.toml"), config);
  const second = pluginRemove(root, "framework", "kite", { home });
  assert.equal(second.exitCode, 0, second.stderr.join("\n"));
  assert.equal(second.text, "Removed framework/kite from pal.toml.\n");
  assert.equal((resolvePlugin("tpl-engine", "kite", { root, pins: pins(), home })?.manifest as PluginPackage).name, "made-up-other");
});

test("a pinned plugin replaces the preinstalled one of its id, and a local one the global one: plugin list names the one replaced", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  const bundled = preinstalledPlugins().find((one) => one.kind === "tpl-engine")!;
  const id = bundled.ids[0]!;
  const install = copyInstaller("tpl-engine", { "made-up-pinned-engine": writePackage(temp(t, "pal-packages-"), "made-up-pinned-engine", "1.0.0", { plugin: 1, kind: "tpl-engine", id, contract: 1, for: ["typescript"] }, { "index.js": ENGINE }) });
  const added = await pluginAdd("tpl-engine", id, { root, home, install, package: "made-up-pinned-engine", trust: true });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  const pinned = await pluginList(root, "tpl-engine", { home });
  assert.deepEqual(notes(pinned.text), [`tpl-engine/${id}: the pinned plugin is used in place of the preinstalled one, ${bundled.name}@${bundled.version}.`]);

  // A local folder of an id pal.toml names as global.
  writeFileSync(join(root, "pal.toml"), `${toml(SOURCE)}\n[plugins.tpl-engine]\nwebby = "global"\n`);
  webby(globalDir("tpl-engine", "webby", home), "made-up-webby-global", "2.0.0");
  webby(join(root, ".pal/plugins/tpl-engine/webby"));
  const local = await pluginList(root, "tpl-engine", { home });
  assert.deepEqual(rowsOf(local, ["tpl-engine/webby"]).map(({ origin, name }) => [origin, name]), [["local", "made-up-webby"]]);
  assert.ok(notes(local.text).includes("tpl-engine/webby: the local plugin is used in place of the global plugin named in pal.toml, made-up-webby-global@2.0.0."), local.text);
  assert.match((await pluginShow(root, "tpl-engine", "webby", { home })).text, /\nThe local plugin is used in place of the global plugin named in pal\.toml, made-up-webby-global@2\.0\.0\.\n/);
});

test("init suggests a framework another suggested framework needs once, through the one that needs it", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), ...FILES });
  const home = temp(t, "pal-home-");
  const framework = (id: string, needs?: string[]) => writePackage(join(root, ".pal/plugins/framework", id), `made-up-${id}`, "1.0.0",
    { plugin: 1, kind: "framework", id, contract: 2, for: ["typescript"], ...(needs ? { needs } : {}) },
    { "index.js": 'export default { queries: { typescript: "((comment) @_note)" }, detectUse: () => true };\n' });
  framework("alpha", ["framework/beta"]);
  framework("beta");
  framework("gamma");
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = home;
  t.after(() => { if (before === undefined) delete process.env["PAL_HOME"]; else process.env["PAL_HOME"] = before; });
  for (const id of ["alpha", "beta", "gamma"]) assert.equal((await pluginTrust(root, "framework", id, { home })).exitCode, 0);
  const config = loadConfig(root).config!;
  const files = setupFiles(new RepoFiles(root));
  assert.deepEqual(await suggestedFrameworks(root, config, files), [{ source: "web", frameworks: ["alpha", "gamma"] }]);
  // A source that names the one that needs it is suggested neither.
  writeFileSync(join(root, "pal.toml"), toml({ ...SOURCE, frameworks: ["alpha"] }));
  assert.deepEqual(await suggestedFrameworks(root, loadConfig(root).config!, files), [{ source: "web", frameworks: ["gamma"] }]);
});
