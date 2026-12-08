import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginAdd, pluginList, pluginRemove, pluginTrust } from "../../src/cli/plugins.js";
import { answersYes } from "../../src/cli/output.js";
import { filesHash, type Installer, npmInstaller } from "../../src/plugins/store.js";
import type { Kind } from "../../src/plugins/kinds.js";
import { adapterPackage, repository, toml } from "../repository.js";
import { run } from "./run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function temp(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A capability package folder, as an author publishes it. */
function capFolder(dir: string, name: string, kind: Kind, id: string, contract = kind === "framework" ? 2 : 1): string {
  mkdirSync(dir, { recursive: true });
  const pal = { plugin: 1, kind, id, contract, ...(kind === "lang" ? {} : { for: ["python"] }) };
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name, version: "1.0.0", type: "module", main: "index.js", pal })}\n`);
  writeFileSync(join(dir, "index.js"), "export default { queries: [] };\n");
  return dir;
}

/** A local npm stand-in: packages by name, installed from their folders with npm itself; anything else is not found. */
function registry(packages: Record<string, string>, tried: string[] = []): (kind: Kind) => Installer {
  return (kind) => (spec, home) => {
    tried.push(spec);
    const name = spec.replace(/@[^@/]*$/, "") || spec;
    const folder = packages[name];
    if (folder === undefined) throw new Error(`404 Not Found - ${name}`);
    return npmInstaller(kind)(folder, home);
  };
}

const SOURCE = { alias: "app", pal: "pal", path: "src", language: "python" };

test("plugin add, list, trust and remove a framework from npm by its id", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const packages = temp(t, "pal-packages-");
  const tried: string[] = [];
  const install = registry({ "pal-plugin-framework-demo": capFolder(join(packages, "demo"), "pal-plugin-framework-demo", "framework", "demo") }, tried)("framework");

  const added = await pluginAdd("framework", "demo", { root, home, install });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  // The name PAL's maintainers would publish it under is asked for first; the registry has only the other.
  assert.deepEqual(tried, ["@pal-lang/framework-demo", "pal-plugin-framework-demo"]);
  assert.match(readFileSync(join(root, "pal.toml"), "utf8"), /^\[plugins\.framework\]\ndemo = "pal-plugin-framework-demo@1\.0\.0"\n\n\[\[sources\]\]/);
  assert.match(added.text, /Not trusted yet: .*pal-cli plugin trust framework demo/);

  const listed = (await pluginList(root, "framework", { home }));
  assert.deepEqual((listed.fields["plugins"] as Json[]).filter(({ id }) => id === "demo").map(({ kind, id, origin, package: name, version, trust, installation }) => ({ kind, id, origin, name, version, trust, installation })),
    [{ kind: "framework", id: "demo", origin: "pinned", name: "pal-plugin-framework-demo", version: "1.0.0", trust: "untrusted", installation: "installed" }]);

  assert.equal((await pluginTrust(root, "framework", "demo", { home })).exitCode, 0);
  const demo = async () => ((await pluginList(root, "framework", { home })).fields["plugins"] as Json[]).find(({ id }) => id === "demo");
  assert.equal((await demo()).trust, "trusted");

  // A source that names it keeps the pin.
  writeFileSync(join(root, "pal.toml"), readFileSync(join(root, "pal.toml"), "utf8").replace('languages = ["python"]', 'languages = ["python"]\nframeworks = ["demo"]'));
  assert.deepEqual((await demo()).sources, ["@app"]);
  const refused = pluginRemove(root, "framework", "demo");
  assert.equal(refused.exitCode, 2);
  assert.deepEqual(refused.stderr, ["framework/demo is used by @app: take it out of frameworks first."]);

  writeFileSync(join(root, "pal.toml"), readFileSync(join(root, "pal.toml"), "utf8").replace('\nframeworks = ["demo"]', ""));
  assert.equal(pluginRemove(root, "framework", "demo").exitCode, 0);
  assert.equal(readFileSync(join(root, "pal.toml"), "utf8"), toml(SOURCE));
});

test("plugin add lang pins every language the package reads under [plugins.lang], and --trust trusts it", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const folder = temp(t, "pal-plugin-");
  adapterPackage(folder, { name: "pal-plugin-lang-kotlin", version: "2.0.1", languages: ["kotlin", "kotlin-script"], extension: ".kt" });
  const tried: string[] = [];
  const added = await pluginAdd("lang", "kotlin", { root, home, trust: true, install: registry({ "pal-plugin-lang-kotlin": folder }, tried)("lang") });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  assert.deepEqual(tried, ["@pal-lang/lang-kotlin", "pal-plugin-lang-kotlin"]);
  assert.match(readFileSync(join(root, "pal.toml"), "utf8"), /^\[plugins\.lang\]\nkotlin = "pal-plugin-lang-kotlin@2\.0\.1"\nkotlin-script = "pal-plugin-lang-kotlin@2\.0\.1"\n/);
  const kotlin = ((await pluginList(root, "lang", { home })).fields["plugins"] as Json[]).find(({ id }) => id === "kotlin");
  assert.deepEqual([kotlin.origin, kotlin.trust], ["pinned", "trusted"]);
  assert.equal(pluginRemove(root, "lang", "kotlin").exitCode, 0);
  assert.equal(pluginRemove(root, "lang", "kotlin-script").exitCode, 0);
  assert.equal(readFileSync(join(root, "pal.toml"), "utf8"), toml(SOURCE));
});

test("plugin add refuses an unknown kind, a package of another kind and one made for another contract, writing nothing", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), "src/": "", "pal/": "" });
  const before = readFileSync(join(root, "pal.toml"), "utf8");
  const home = temp(t, "pal-home-");
  const packages = temp(t, "pal-packages-");
  const install = registry({
    "pal-plugin-framework-odd": capFolder(join(packages, "odd"), "pal-plugin-framework-odd", "lang", "odd", 2),
    "pal-plugin-tpl-engine-twig": capFolder(join(packages, "twig"), "pal-plugin-tpl-engine-twig", "tpl-engine", "twig", 2),
  });
  assert.deepEqual((await pluginAdd("jobs", "cron", { root, home })).stderr, ["Unknown plugin kind jobs: use lang, framework, analyzer, tpl-engine, hub."]);
  assert.match((await pluginAdd("framework", "odd", { root, home, install: install("framework") })).stderr[0]!, /is a lang plugin, not framework/);
  assert.match((await pluginAdd("tpl-engine", "twig", { root, home, install: install("tpl-engine") })).stderr[0]!, /^E003 .*implements tpl-engine contract 2; this `pal-cli` implements contract 1/);
  assert.match((await pluginAdd("framework", "absent", { root, home, install: install("framework") })).stderr[0]!, /^E003 No framework plugin `absent` on npm: neither @pal-lang\/framework-absent nor pal-plugin-framework-absent is there\. A package named otherwise: pal-cli plugin add framework absent --package <name>\.$/);
  assert.equal(readFileSync(join(root, "pal.toml"), "utf8"), before);
});

test("plugin add <kind> <id> takes @pal-lang/<kind>-<id> when the registry has it, and falls back only when it has not", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), "src/": "", "pal/": "" });
  const before = readFileSync(join(root, "pal.toml"), "utf8");
  const home = temp(t, "pal-home-");
  const packages = temp(t, "pal-packages-");
  const tried: string[] = [];
  const both = registry({
    "@pal-lang/framework-demo": capFolder(join(packages, "official"), "@pal-lang/framework-demo", "framework", "demo"),
    "pal-plugin-framework-demo": capFolder(join(packages, "other"), "pal-plugin-framework-demo", "framework", "demo"),
  }, tried)("framework");
  const added = await pluginAdd("framework", "demo@1.0.0", { root, home, install: both });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  assert.deepEqual(tried, ["@pal-lang/framework-demo@1.0.0"]);
  assert.match(readFileSync(join(root, "pal.toml"), "utf8"), /^\[plugins\.framework\]\ndemo = "@pal-lang\/framework-demo@1\.0\.0"\n/);
  assert.equal(pluginRemove(root, "framework", "demo").exitCode, 0);

  // A failure that is not "no such package" is reported as it is: the other name is never tried in its place.
  const asked: string[] = [];
  const offline: Installer = (spec) => { asked.push(spec); throw new Error("ENOTFOUND registry.npmjs.org"); };
  assert.deepEqual((await pluginAdd("framework", "demo", { root, home, install: offline })).stderr, ["E003 @pal-lang/framework-demo cannot be installed: ENOTFOUND registry.npmjs.org"]);
  assert.deepEqual(asked, ["@pal-lang/framework-demo"]);

  // A full package name, scoped or not, is asked for as written.
  const named: string[] = [];
  await pluginAdd("framework", "demo", { root, home, package: "@acme/pal-plugin-framework-demo", install: registry({}, named)("framework") });
  assert.deepEqual(named, ["@acme/pal-plugin-framework-demo"]);
  assert.equal(readFileSync(join(root, "pal.toml"), "utf8"), before);
});

test("a local plugin lists as local, needs trust, and needs it again after a change", async (t) => {
  const root = repository(t, { "pal.toml": toml({ ...SOURCE, frameworks: ["mine"] }), "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  capFolder(join(root, ".pal/plugins/framework/mine"), "mine", "framework", "mine");
  const state = async () => ((await pluginList(root, "framework", { home })).fields["plugins"] as Json[]).filter(({ id }) => id === "mine").map(({ id, origin, trust, sources }) => [id, origin, trust, sources]);
  assert.deepEqual((await state()), [["mine", "local", "untrusted", ["@app"]]]);
  assert.match((await pluginList(root, "framework", { home })).text, /framework\/mine: not trusted in this project\. Review it, then run pal-cli plugin trust framework mine\./);
  assert.match((await pluginTrust(root, "framework", "mine", { home })).text, /Trusted framework\/mine \(local, mine@1\.0\.0, files [0-9a-f]{12}\) for this project on this machine/);
  assert.deepEqual((await state()), [["mine", "local", "trusted", ["@app"]]]);
  writeFileSync(join(root, ".pal/plugins/framework/mine/index.js"), "export default { queries: ['(x)'] };\n");
  assert.deepEqual((await state()), [["mine", "local", "changed", ["@app"]]]);
  assert.match(pluginRemove(root, "framework", "mine").stderr[0]!, /used by @app/);
});

test("a source naming an unknown framework lists it as missing; plugin show names its guide and trust", async (t) => {
  const root = repository(t, { "pal.toml": toml({ ...SOURCE, frameworks: ["ghost"] }), "src/": "", "pal/": "" });
  const before = process.env["PAL_HOME"];
  process.env["PAL_HOME"] = temp(t, "pal-home-");
  t.after(() => {
    if (before === undefined) delete process.env["PAL_HOME"];
    else process.env["PAL_HOME"] = before;
  });
  const listed = run(root, "plugin", "list", "--json");
  assert.equal(listed.code, 0, listed.stderr);
  const ghost = (listed.json as Json).plugins.find(({ id }: Json) => id === "ghost");
  assert.deepEqual([ghost.kind, ghost.origin, ghost.sources], ["framework", "missing", ["@app"]]);
  const text = run(root, "plugin", "list").stdout;
  assert.match(text, /^KIND\s+ID\s+ORIGIN\s+PACKAGE\s+SOURCES\s+TRUST\n/);
  assert.match(text, /lang\s+python\s+preinstalled\s+@pal-lang\/lang-python@0\.1\.0\s+src\/\s+preinstalled/);
  assert.match(text, /framework\/ghost: No framework plugin `ghost`: .*pal-cli plugin add framework ghost/);
  assert.match(run(root, "plugin", "show", "framework", "fastapi").stdout, /^framework\/fastapi · preinstalled[\s\S]*Works with: python\n[\s\S]*More \(topic\): pal-cli docs framework\/fastapi/);
  capFolder(join(root, ".pal/plugins/framework/mine"), "mine", "framework", "mine");
  assert.match(run(root, "plugin", "show", "framework", "mine").stdout, /framework\/mine · local[\s\S]*Trust: untrusted\nNot trusted in this project\. Review it, then run pal-cli plugin trust framework mine\./);
  assert.equal(run(root, "plugin", "list", "--kind", "jobs").code, 2);
});

test("plugin add from a folder or tarball copies it into .pal/plugins and replaces the pin; a change needs trust again", async (t) => {
  const root = repository(t, { "pal.toml": `${toml(SOURCE)}\n[plugins.framework]\ndemo = "pal-plugin-framework-demo@0.9.0"\n`, "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const folder = capFolder(join(temp(t, "pal-packages-"), "demo"), "pal-plugin-framework-demo", "framework", "demo");
  mkdirSync(join(folder, "node_modules", "helper"), { recursive: true });
  writeFileSync(join(folder, "node_modules", "helper", "index.js"), "export default 1;\n");
  const first = await pluginAdd("framework", folder, { root, home, trust: true });
  assert.equal(first.exitCode, 0, first.stderr.join("\n"));
  assert.match(first.text, /^Copied pal-plugin-framework-demo@1\.0\.0 into \.pal\/plugins\/framework\/demo\/\. Commit it/);
  assert.match(first.text, /Removed the pin of framework\/demo from pal\.toml: the local folder is used in its place\./);
  assert.match(first.text, /Trusted framework\/demo \(local, pal-plugin-framework-demo@1\.0\.0, files [0-9a-f]{12}\) for this project on this machine/);
  assert.doesNotMatch(readFileSync(join(root, "pal.toml"), "utf8"), /demo =/);
  const row = async () => ((await pluginList(root, "framework", { home })).fields["plugins"] as Json[]).find(({ id }) => id === "demo");
  assert.deepEqual([(await row()).origin, (await row()).trust], ["local", "trusted"]);
  writeFileSync(join(folder, "index.js"), "export default { queries: {} };\n// edited\n");
  const again = await pluginAdd("framework", folder, { root, home });
  assert.match(again.text, /^Replaced pal-plugin-framework-demo@1\.0\.0 into/);
  assert.match(again.text, /Its files changed since it was trusted: review \.pal\/plugins\/framework\/demo\/, then run pal-cli plugin trust framework demo\./);
  assert.match(readFileSync(join(root, ".pal/plugins/framework/demo/index.js"), "utf8"), /edited/);
  assert.equal((await row()).trust, "changed");
  assert.match((await pluginAdd("framework", join(folder, "nowhere.tgz"), { root, home })).stderr[0]!, /^E003 There is no folder or tarball at /);
});

test("trust covers hidden files and a plugin's own node_modules; each origin keeps its own record", async (t) => {
  const root = repository(t, { "pal.toml": toml({ ...SOURCE, frameworks: ["mine"] }), "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const dir = capFolder(join(root, ".pal/plugins/framework/mine"), "mine", "framework", "mine");
  mkdirSync(join(dir, ".lib"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(dir, ".lib", "code.js"), "export const a = 1;\n");
  writeFileSync(join(dir, "node_modules", "dep", "index.js"), "export const b = 1;\n");
  assert.equal((await pluginTrust(root, "framework", "mine", { home })).exitCode, 0);
  const trust = async () => ((await pluginList(root, "framework", { home })).fields["plugins"] as Json[]).find(({ id }) => id === "mine").trust;
  writeFileSync(join(dir, ".lib", "code.js"), "export const a = 2;\n");
  assert.equal((await trust()), "changed");
  assert.equal((await pluginTrust(root, "framework", "mine", { home })).exitCode, 0);
  writeFileSync(join(dir, "node_modules", "dep", "index.js"), "export const b = 2;\n");
  assert.equal((await trust()), "changed");
});

test("plugin trust installs a pin that is not installed for review, and trusts it only on the next run", async (t) => {
  const root = repository(t, { "pal.toml": `${toml({ ...SOURCE, frameworks: ["demo"] })}\n[plugins.framework]\ndemo = "pal-plugin-framework-demo@1.0.0"\n`, "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const packages = temp(t, "pal-packages-");
  const install = registry({ "pal-plugin-framework-demo": capFolder(join(packages, "demo"), "pal-plugin-framework-demo", "framework", "demo") })("framework");
  const listed = (await pluginList(root, "framework", { home }));
  assert.match(listed.text, /framework\/demo: not installed or trusted here\. Run pal-cli plugin trust framework demo: it installs it for review\./);
  const first = await pluginTrust(root, "framework", "demo", { home, install });
  assert.deepEqual([first.exitCode, first.fields["trusted"], first.fields["reason"]], [0, null, "installed for review"]);
  assert.match(first.text, /^Installed pal-plugin-framework-demo@1\.0\.0 into .* for review\. Review it, then run pal-cli plugin trust framework demo again\./);
  const second = await pluginTrust(root, "framework", "demo", { home, install });
  assert.match(second.text, /^Trusted framework\/demo \(pal-plugin-framework-demo@1\.0\.0, files [0-9a-f]{12}\)/);
  // A local copy of the same id is used in place of the pin, and has a trust record of its own.
  capFolder(join(root, ".pal/plugins/framework/demo"), "pal-plugin-framework-demo", "framework", "demo");
  const shadowed = ((await pluginList(root, "framework", { home })).fields["plugins"] as Json[]).find(({ id }) => id === "demo");
  assert.deepEqual([shadowed.origin, shadowed.trust, shadowed.shadows], ["local", "untrusted", "pinned"]);
  assert.match((await pluginList(root, "framework", { home })).text, /framework\/demo: the local plugin is used in place of the pin pal-plugin-framework-demo@1\.0\.0 in pal\.toml\./);
  await pluginTrust(root, "framework", "demo", { home });
  rmSync(join(root, ".pal/plugins/framework/demo"), { recursive: true });
  const back = ((await pluginList(root, "framework", { home })).fields["plugins"] as Json[]).find(({ id }) => id === "demo");
  assert.deepEqual([back.origin, back.trust], ["pinned", "trusted"]);
});

test("plugin trust refuses a plugin that does not load, and records nothing", async (t) => {
  const root = repository(t, { "pal.toml": toml({ ...SOURCE, frameworks: ["broken", "wrong"] }), "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const broken = capFolder(join(root, ".pal/plugins/framework/broken"), "broken", "framework", "broken");
  writeFileSync(join(broken, "index.js"), "throw new Error('boom');\n");
  capFolder(join(root, ".pal/plugins/framework/wrong"), "wrong", "framework", "other");
  mkdirSync(join(root, ".pal/plugins/framework/empty"), { recursive: true });
  const refused = await pluginTrust(root, "framework", "broken", { home });
  assert.equal(refused.exitCode, 2);
  assert.match(refused.stderr[0]!, /^Not trusted: E003 `broken@1\.0\.0` cannot be loaded: boom/);
  assert.match((await pluginTrust(root, "framework", "wrong", { home })).stderr[0]!, /^Not trusted: E003 .*declares only `other`/);
  assert.match((await pluginTrust(root, "framework", "empty", { home })).stderr[0]!, /^Not trusted: E003 `\.pal\/plugins\/framework\/empty\/` has no `package\.json`/);
  const rows = (await pluginList(root, "framework", { home })).fields["plugins"] as Json[];
  assert.deepEqual(rows.filter(({ origin }) => origin === "local").map(({ id, trust }) => [id, trust]), [["broken", "untrusted"], ["empty", "untrusted"], ["wrong", "untrusted"]]);
});

test("a plugin named under the wrong kind is said to be of its kind; preinstalled and built-in plugins have nothing to remove or trust", async (t) => {
  const root = repository(t, { "pal.toml": `${toml({ ...SOURCE, frameworks: ["fastapi"] })}\n[plugins.framework]\nglob = "global"\n`, "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const listed = (await pluginList(root, undefined, { home }));
  assert.equal(listed.exitCode, 0);
  assert.match((await pluginTrust(root, "framework", "pyright", { home })).stderr[0]!, /`pyright` is an analyzer plugin, not a framework one: run pal-cli plugin trust analyzer pyright\./);
  assert.match(pluginRemove(root, "framework", "fastapi", { home }).stderr[0]!, /^framework\/fastapi is preinstalled with pal-cli: there is nothing to remove\. To stop using it, take it out of frameworks in the \[\[sources\]\] of @app\./);
  assert.equal(pluginRemove(root, "lang", "pal", { home }).stderr[0], "lang/pal is built into pal-cli: there is nothing to remove.");
  const pal = await pluginTrust(root, "lang", "pal", { home });
  assert.deepEqual([pal.exitCode, pal.fields["trusted"], pal.fields["reason"]], [0, null, "builtin"]);
  const python = await pluginTrust(root, "lang", "python", { home });
  assert.deepEqual([python.fields["trusted"], python.fields["reason"]], [null, "preinstalled"]);
  // Removing the last table keeps the file's final newline.
  assert.equal(pluginRemove(root, "framework", "glob", { home }).text, "Removed framework/glob from pal.toml.\n");
  assert.ok(readFileSync(join(root, "pal.toml"), "utf8").endsWith("\n"));
  // Jinja is preinstalled; this source names no templates and its project depends on no engine, so no source uses it.
  assert.match((await pluginList(root, "tpl-engine", { home })).text, /^KIND +ID +ORIGIN +PACKAGE +SOURCES +TRUST\n(?:.*\n)*?tpl-engine +jinja +preinstalled +@pal-lang\/tpl-engine-jinja@0\.1\.0 +- +preinstalled\n/);
});

test("removing a pin that overrides a preinstalled plugin is allowed while a source uses it: the preinstalled one serves again", (t) => {
  const root = repository(t, { "pal.toml": `${toml({ ...SOURCE, frameworks: ["fastapi"] })}\n[plugins.framework]\nfastapi = "@pal-lang/framework-fastapi@9.0.0"\n`, "src/": "", "pal/": "" });
  const removed = pluginRemove(root, "framework", "fastapi", { home: temp(t, "pal-home-") });
  assert.equal(removed.text, "Removed framework/fastapi from pal.toml. The preinstalled framework/fastapi is used again.\n");
});

test("a plugin's code may import only files of its own folder: a file outside it, or behind a symlink, fails to load", async (t) => {
  const root = repository(t, { "pal.toml": toml({ ...SOURCE, frameworks: ["reach", "link"] }), "src/": "", "pal/": "", "outside.js": "export default { queries: {} };\n" });
  const home = temp(t, "pal-home-");
  const reach = capFolder(join(root, ".pal/plugins/framework/reach"), "reach", "framework", "reach");
  writeFileSync(join(reach, "index.js"), "export { default } from '../../../../outside.js';\n");
  const refused = await pluginTrust(root, "framework", "reach", { home });
  assert.match(refused.stderr[0]!, /^Not trusted: E003 `reach@1\.0\.0` cannot be loaded: a plugin may run only files of its own folder/);
  const link = capFolder(join(root, ".pal/plugins/framework/link"), "link", "framework", "link");
  rmSync(join(link, "index.js"));
  symlinkSync(join(root, "outside.js"), join(link, "index.js"));
  assert.match((await pluginTrust(root, "framework", "link", { home })).stderr[0]!, /^Not trusted: E003 .*(outside its folder|only files of its own folder)/);
});

test("a package reading several languages is trusted for each of them; a reinstalled pin hashes the same", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const folder = join(temp(t, "pal-packages-"), "duo");
  adapterPackage(folder, { name: "pal-plugin-lang-duo", version: "1.0.0", languages: ["duo", "trio"], extension: ".duo" });
  const added = await pluginAdd("lang", folder, { root, home, trust: true });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  const trust = async (id: string) => ((await pluginList(root, "lang", { home })).fields["plugins"] as Json[]).find((row) => row.id === id);
  assert.deepEqual([(await trust("duo")).trust, (await trust("trio")).trust, (await trust("trio")).dir], ["trusted", "trusted", join(root, ".pal/plugins/lang/duo")]);
  assert.match(pluginRemove(root, "lang", "trio", { home }).stderr[0]!, /is the local folder \.pal\/plugins\/lang\/duo\//);
  // npm's own metadata names a temporary folder: it is not part of the hash, so the same package reinstalled is still trusted.
  const nested = join(home, "check");
  mkdirSync(join(nested, "node_modules"), { recursive: true });
  writeFileSync(join(nested, "node_modules", ".package-lock.json"), "{\"name\":\".install-abc\"}");
  const first = filesHash(join(nested, "node_modules"));
  writeFileSync(join(nested, "node_modules", ".package-lock.json"), "{\"name\":\".install-xyz\"}");
  assert.equal(filesHash(join(nested, "node_modules")), first);
});

test("--package with a folder or tarball path copies it into .pal/plugins, never pins it as if from npm", async (t) => {
  const root = repository(t, { "pal.toml": toml(SOURCE), "src/": "", "pal/": "" });
  const home = temp(t, "pal-home-");
  const folder = capFolder(join(temp(t, "pal-packages-"), "named"), "pal-plugin-framework-named", "framework", "named");
  const added = await pluginAdd("framework", "named", { root, home, package: folder });
  assert.equal(added.exitCode, 0, added.stderr.join("\n"));
  assert.match(added.text, /^Copied pal-plugin-framework-named@1\.0\.0 into \.pal\/plugins\/framework\/named\//);
  assert.doesNotMatch(readFileSync(join(root, "pal.toml"), "utf8"), /named =/);
});

test("a trust prompt is [y/N]: Enter does not trust", () => {
  assert.equal(answersYes("Trust it to run in this project? [y/N] ", ""), false);
  assert.equal(answersYes("Trust it to run in this project? [y/N] ", "y"), true);
  assert.equal(answersYes("Write PAL setup files? [Y/n] ", ""), true);
  assert.equal(answersYes("Write PAL setup files? [Y/n] ", "no"), false);
});
