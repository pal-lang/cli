import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginPins, loadConfig } from "../../src/config/config.js";
import type { Kind } from "../../src/plugins/kinds.js";
import { readManifest, type PluginPackage } from "../../src/plugins/manifest.js";
import { listPlugins, loadPlugin, resolvePlugin, trustState } from "../../src/plugins/registry.js";
import { filesHash, kindDir, writeTrust } from "../../src/plugins/store.js";
import { repository } from "../repository.js";

function temp(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Fixture {
  name: string;
  version?: string;
  kind?: Kind;
  id: string;
  contract?: number;
  for?: string[];
  /** The value the main module exports. */
  exports?: unknown;
}

/** A capability package folder: `package.json` with its `pal` manifest, and `index.js`. */
function capPackage(dir: string, fixture: Fixture): void {
  mkdirSync(dir, { recursive: true });
  const kind = fixture.kind ?? "framework";
  const pal = { plugin: 1, kind, id: fixture.id, contract: fixture.contract ?? (kind === "lang" || kind === "framework" ? 2 : 1), ...(kind === "lang" ? {} : { for: fixture.for ?? ["python"] }) };
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: fixture.name, version: fixture.version ?? "1.0.0", type: "module", main: "index.js", pal })}\n`);
  writeFileSync(join(dir, "index.js"), `export default ${JSON.stringify(fixture.exports ?? { from: fixture.name })};\n`);
}

const KINDS: Kind[] = ["lang", "framework", "tpl-engine"];

/** One capability `<kind>/demo` in every place, each package named by where it is. */
function everywhere(t: TestContext) {
  const root = repository(t, { "pal.toml": "" });
  const home = temp(t, "pal-home-");
  const preinstalled: PluginPackage[] = [];
  for (const kind of KINDS) {
    capPackage(join(root, ".pal/plugins", kind, "demo"), { name: `local-${kind}`, kind, id: "demo" });
    capPackage(join(kindDir(kind, home), `pal-plugin-${kind}-demo@1.2.3`, "node_modules", `pal-plugin-${kind}-demo`), { name: `pal-plugin-${kind}-demo`, version: "1.2.3", kind, id: "demo" });
    capPackage(join(kindDir(kind, home), "demo"), { name: `global-${kind}`, kind, id: "demo" });
    const bundled = join(temp(t, "pal-pre-"), kind);
    capPackage(bundled, { name: `pre-${kind}`, kind, id: "demo" });
    preinstalled.push(readManifest(bundled) as PluginPackage);
  }
  return { root, home, preinstalled };
}

const pinned = (kind: Kind) => ({ package: `pal-plugin-${kind}-demo`, version: "1.2.3" });

test("capabilities of every kind resolve local, then pinned, then global, then preinstalled", (t) => {
  const { root, home, preinstalled } = everywhere(t);
  for (const kind of KINDS) {
    const pins = (value: unknown) => ({ [kind]: { demo: value } }) as never;
    const origin = (context: object) => resolvePlugin(kind, "demo", { home, preinstalled, ...context })?.origin;
    assert.equal(origin({ root, pins: pins(pinned(kind)) }), "local");
    assert.equal(origin({ pins: pins(pinned(kind)) }), "pinned");
    assert.equal(origin({ pins: pins("global") }), "global");
    assert.equal(origin({}), "preinstalled");
    const names = (context: object) => { const found = resolvePlugin(kind, "demo", { home, preinstalled, ...context })!.manifest as PluginPackage; return found.name; };
    assert.deepEqual([names({ root }), names({ pins: pins(pinned(kind)) }), names({ pins: pins("global") }), names({})],
      [`local-${kind}`, `pal-plugin-${kind}-demo`, `global-${kind}`, `pre-${kind}`]);
  }
  assert.deepEqual(listPlugins({ root, home, preinstalled }).map(({ kind, id, origin }) => `${kind}/${id}:${origin}`),
    ["lang/demo:local", "framework/demo:local", "tpl-engine/demo:local"]);
});

test("loading checks presence, kind, contract and trust, and names the fix", async (t) => {
  const { root, home, preinstalled } = everywhere(t);
  const context = { root, home, preinstalled };

  const missing = await loadPlugin("framework", "absent", context);
  assert.equal("code" in missing && missing.code, "E003");
  assert.match((missing as { detail: string }).detail, /pal-cli plugin add framework absent/);

  // A fresh clone: the local folder is code from the repository and needs trust before it runs.
  const untrusted = await loadPlugin("framework", "demo", context);
  assert.deepEqual(untrusted, { code: "E006", detail: "The local plugin `framework/demo` is not trusted for this project on this machine. Review its files in .pal/plugins/framework/demo/ (what it imports, whether it runs programs or reaches the network: a language plugin needs neither), then run `pal-cli plugin trust framework demo`; each person trusts it once on their machine. Until then no command reads this project: pal-cli docs workflow/without-cli says how to follow PAL from its files by hand." });
  writeTrust(root, "framework", "demo", "local", { hash: filesHash(join(root, ".pal/plugins/framework/demo")) }, home);
  const loaded = await loadPlugin("framework", "demo", context);
  assert.ok(!("code" in loaded));
  assert.deepEqual(loaded.exported, { from: "local-framework" });

  // A changed file needs trust again.
  writeFileSync(join(root, ".pal/plugins/framework/demo/index.js"), "export default { changed: true };\n");
  assert.equal(trustState(resolvePlugin("framework", "demo", context)!, root, home), "changed");
  const changed = await loadPlugin("framework", "demo", context);
  assert.equal("code" in changed && changed.code, "E006");
  assert.match((changed as { detail: string }).detail, /changed since it was trusted/);

  // A pin needs per-project trust of its exact version and files.
  const pins = { framework: { demo: pinned("framework") } };
  const pin = await loadPlugin("framework", "demo", { home, preinstalled, root: temp(t, "pal-other-"), pins });
  assert.equal("code" in pin && pin.code, "E006");
  assert.match((pin as { detail: string }).detail, /is not trusted for this project on this machine.*pal-cli plugin trust framework demo/);

  // A package of another kind in the kind's folder.
  capPackage(join(root, ".pal/plugins/framework/odd"), { name: "odd", kind: "lang", id: "odd" });
  writeTrust(root, "framework", "odd", "local", { hash: filesHash(join(root, ".pal/plugins/framework/odd")) }, home);
  const wrongKind = await loadPlugin("framework", "odd", context);
  assert.deepEqual(wrongKind, { code: "E003", detail: "`odd@1.0.0` is a plugin of kind `lang`, used as `framework`." });

  // Another contract version.
  capPackage(join(root, ".pal/plugins/framework/future"), { name: "future", id: "future", contract: 9 });
  writeTrust(root, "framework", "future", "local", { hash: filesHash(join(root, ".pal/plugins/framework/future")) }, home);
  const contract = await loadPlugin("framework", "future", context);
  assert.equal("code" in contract && contract.code, "E003");
  assert.match((contract as { detail: string }).detail, /framework contract 9; this `pal-cli` implements contract 2/);

  // A template engine loads as every kind does; its own loader then checks its spec.
  const template = await loadPlugin("tpl-engine", "demo", { home, preinstalled });
  assert.ok(!("code" in template), JSON.stringify(template));
  const { loadTemplateEngine } = await import("../../src/plugins/tpl-engine.js");
  const engine = await loadTemplateEngine("demo", ["python"], { home, preinstalled });
  assert.equal("code" in engine && engine.code, "E003");
  assert.match((engine as { detail: string }).detail, /`extensions` must list file extensions with the dot/);
});

test("a missing global plugin, and a framework without for, are refused", (t) => {
  const home = temp(t, "pal-home-");
  const found = resolvePlugin("framework", "nowhere", { home, preinstalled: [], pins: { framework: { nowhere: "global" } } });
  assert.equal(found?.origin, "global");
  assert.match((found?.manifest as { detail: string }).detail, /no global plugin `framework\/nowhere`/);
  const dir = temp(t, "pal-plugin-");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", pal: { plugin: 1, kind: "framework", id: "x", contract: 1 } }));
  assert.match((readManifest(dir) as { detail: string }).detail, /needs `"for": \[\.\.\.\]`/);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", pal: { plugin: 1, kind: "jobs", id: "x", contract: 1 } }));
  assert.equal((readManifest(dir) as { code: string }).code, "E003");
  // The adapter shape before plugins is not read: one manifest shape.
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pal-plugin-lang-x", version: "1.0.0", pal: { contract: 2, languages: ["x", "x-script"] } }));
  assert.match((readManifest(dir) as { detail: string }).detail, /is not a PAL plugin: .*"plugin": 1/);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", pal: { capability: 1, kind: "lang", id: "x", contract: 2 } }));
  assert.equal((readManifest(dir) as { code: string }).code, "E003");
});

test("a lang plugin names the folders its tools write by name, never by path, and every bundled one does", (t) => {
  const dir = temp(t, "pal-plugin-");
  const lang = (ignoredDirectories: unknown) => ({ name: "x", version: "1.0.0", pal: { plugin: 1, kind: "lang", id: "x", contract: 2, ignoredDirectories } });
  writeFileSync(join(dir, "package.json"), JSON.stringify(lang(["__pycache__", ".venv"])));
  assert.deepEqual((readManifest(dir) as PluginPackage).ignoredDirectories, ["__pycache__", ".venv"]);
  for (const wrong of [["build/cache"], [".."], "vendor", [1]]) {
    writeFileSync(join(dir, "package.json"), JSON.stringify(lang(wrong)));
    assert.match((readManifest(dir) as { detail: string }).detail, /`"ignoredDirectories"` lists folder names \(no path\), on a `lang` plugin only/, JSON.stringify(wrong));
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", pal: { plugin: 1, kind: "framework", id: "x", contract: 1, for: ["python"], ignoredDirectories: ["dist"] } }));
  assert.equal((readManifest(dir) as { code: string }).code, "E003", "on a lang plugin only");
  // The bundled lang plugins pass, and name what survey leaves out of NOT SCANNED.
  for (const [plugin, folder] of [["python", "__pycache__"], ["typescript", "node_modules"], ["php", "vendor"]] as const) {
    const folder_ = fileURLToPath(new URL(`../../../../plugins/lang/${plugin}`, import.meta.url));
    if (!existsSync(folder_)) continue; // this package alone, without the plugins' folders beside it
    const found = readManifest(folder_) as PluginPackage;
    assert.ok(found.ignoredDirectories?.includes(folder), `${plugin}: ${JSON.stringify(found)}`);
  }
});

test("pal.toml: [plugins.<kind>] takes pins and global; older keys name their replacement", (t) => {
  const base = ['[[sources]]', 'alias = "app"', 'pal = "pal"', 'path = "src"', 'languages = ["python"]', ""];
  const files = { "src/": "", "pal/": "" };
  const good = repository(t, { ...files, "pal.toml": ['[plugins.lang]', 'kotlin = "pal-plugin-lang-kotlin@2.0.1"', "", "[plugins.framework]", 'fastapi = "@pal-lang/framework-fastapi@0.1.1"', 'mine = "global"', "", ...base].join("\n") });
  const { config, diagnostics } = loadConfig(good);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(config?.plugins.framework, { fastapi: { package: "@pal-lang/framework-fastapi", version: "0.1.1" }, mine: "global" });
  assert.deepEqual(config?.plugins.lang, { kotlin: { package: "pal-plugin-lang-kotlin", version: "2.0.1" } });
  assert.deepEqual(pluginPins(config)["tpl-engine"], {});
  assert.deepEqual(config?.positions.plugins["framework/fastapi"], { line: 5, col: 1 });

  const message = (text: string) => loadConfig(repository(t, { ...files, "pal.toml": text })).diagnostics.map(({ code, line, message }) => ({ code, line, message: message.replace(/^`pal.toml` is missing or invalid. /, "") }));
  assert.deepEqual(message(['[languages]', 'rust = "pal-plugin-lang-rust@1.0.0"', "", ...base].join("\n")),
    [{ code: "E001", line: 1, message: "`[languages]` is now `[plugins.lang]`. Run `pal-cli init` to rewrite pal.toml, or change the key by hand." }]);
  assert.deepEqual(message(['[caps.framework]', 'x = "global"', "", ...base].join("\n")),
    [{ code: "E001", line: 1, message: "`[caps.<kind>]` is now `[plugins.<kind>]`. Run `pal-cli init` to rewrite pal.toml, or change the key by hand." }]);
  assert.deepEqual(message(base.join("\n").replace('languages = ["python"]', `lang${'uage'} = "python"`)),
    [{ code: "E001", line: 5, message: "`language` in [[sources]] 1 is now `languages = [\"python\"]`. Run `pal-cli init` to rewrite pal.toml, or change the key by hand." }]);
  assert.deepEqual(message(base.filter((line) => !line.startsWith("languages")).join("\n")),
    [{ code: "E001", line: 1, message: "`languages` is required in [[sources]] 1: `languages = [\"<id>\"]`, with an installed lang plugin's id (pal-cli plugin list --kind lang)." }]);
  assert.deepEqual(message(["[plugins.jobs]", 'cron = "global"', "", ...base].join("\n")),
    [{ code: "E001", line: 1, message: "Unknown plugin kind `jobs` in [plugins]; the kinds are `lang`, `framework`, `analyzer`, `tpl-engine`, `hub`." }]);
  assert.match(message(["[plugins.framework]", 'fastapi = "latest"', "", ...base].join("\n"))[0]!.message, /must pin an exact version/);
});

test("init rewrites a pal.toml an older pal-cli wrote, keeping every other line, and is idempotent", async () => {
  const { migrateConfig } = await import("../../src/config/edit.js");
  const old = ["[project]", 'name = "x"', "", "[languages]  # pins", 'rust = "pal-plugin-lang-rust@1.0.0"', "", "[caps.framework]", 'mine = "global"', "", "[[sources]]", 'alias = "app"', '  languages = ["rust"]   # the code', "", "[test_runners.app]", 'languages = ["kept"]', ""].join("\n");
  const now = migrateConfig(old);
  assert.equal(now, ["[project]", 'name = "x"', "", "[plugins.lang]  # pins", 'rust = "pal-plugin-lang-rust@1.0.0"', "", "[plugins.framework]", 'mine = "global"', "", "[[sources]]", 'alias = "app"', '  languages = ["rust"]   # the code', "", "[test_runners.app]", 'languages = ["kept"]', ""].join("\n"));
  assert.equal(migrateConfig(now), now);
});

test("incoming_references is now an analyzer, named and rewritten", async (t) => {
  const { migrateConfig } = await import("../../src/config/edit.js");
  const old = ["[[sources]]", 'alias = "app"', 'pal = "pal"', 'path = "src"', 'languages = ["python"]', `incoming_${"references"} = "pyright"`, ""].join("\n");
  const root = repository(t, { "src/": "", "pal/": "", "pal.toml": old });
  assert.deepEqual(loadConfig(root).diagnostics.map(({ code, line, message }) => [code, line, message.replace(/^`pal.toml` is missing or invalid. /, "")]),
    [["E001", 6, "`incoming_references` in [[sources]] 1 is now `analyzers = [\"pyright\"]`. Run `pal-cli init` to rewrite pal.toml, or change the key by hand."]]);
  assert.match(migrateConfig(old), /\nanalyzers = \["pyright"\]\n/);
  writeFileSync(join(root, "pal.toml"), migrateConfig(old));
  assert.deepEqual(loadConfig(root).config?.sources[0]?.analyzers, ["pyright"]);
});
