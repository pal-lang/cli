import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";
import { pluginTrust } from "../../src/cli/plugins.js";
import { parseConfig } from "../../src/config/config.js";
import { RepoFiles } from "../../src/config/files.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { readManifest, type PluginPackage } from "../../src/plugins/manifest.js";
import { preinstalledPlugins } from "../../src/plugins/registry.js";
import { exactVersion, grammarMismatch, inRange, parseRange, splitGrammar } from "../../src/plugins/versions.js";
import { offline, repository, toml } from "../repository.js";
import { run } from "../cli/run.js";

function temp(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A plugin folder holding only its manifest, with these `pal` fields beside the required ones. */
function manifest(t: TestContext, kind: string, fields: Record<string, unknown>): PluginPackage | { code: string; detail: string } {
  const dir = temp(t, "pal-plugin-");
  const pal = { plugin: 1, kind, id: "demo", contract: kind === "lang" || kind === "framework" ? 2 : 1, ...(kind === "lang" ? {} : { for: ["python"] }), ...fields };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `demo-${kind}`, version: "1.0.0", pal }));
  return readManifest(dir) as PluginPackage | { code: string; detail: string };
}

test("generatedFiles, grammar and grammars are read from the manifest; a wrong shape is E003", (t) => {
  const lang = manifest(t, "lang", { outputDirectories: ["dist"], generatedFiles: [String.raw`\.min\.js$`], grammar: "tree-sitter-demo@1.2.3" }) as PluginPackage;
  assert.deepEqual(lang.outputDirectories, ["dist"]);
  assert.deepEqual(lang.generatedFiles, [String.raw`\.min\.js$`]);
  assert.equal(lang.grammar, "tree-sitter-demo@1.2.3");
  const framework = manifest(t, "framework", { grammars: { python: "tree-sitter-python@^0.25.0" } }) as PluginPackage;
  assert.deepEqual(framework.grammars, { python: "tree-sitter-python@^0.25.0" });
  // A plugin that declares none has none.
  const plain = manifest(t, "lang", {}) as PluginPackage;
  assert.equal(plain.generatedFiles, undefined);
  assert.equal(plain.grammar, undefined);
  const refused: [string, Record<string, unknown>, RegExp][] = [
    ["lang", { outputDirectories: ["web/dist"] }, /`"outputDirectories"` lists folder names \(no path\), on a `lang` plugin only/],
    ["framework", { outputDirectories: ["dist"] }, /`"outputDirectories"` lists folder names/],
    ["framework", { generatedFiles: [String.raw`\.snap$`] }, /`"generatedFiles"` lists file-name patterns \(regular expressions\), on a `lang` plugin only/],
    ["lang", { generatedFiles: ["(unclosed"] }, /`"generatedFiles"` lists file-name patterns/],
    ["lang", { generatedFiles: String.raw`\.snap$` }, /`"generatedFiles"` lists file-name patterns/],
    ["lang", { grammar: "tree-sitter-demo@^1.2.3" }, /`"grammar"` is `"<package>@<version>"` \(an exact version\), on a `lang` plugin only/],
    ["lang", { grammar: "tree-sitter-demo" }, /`"grammar"` is `"<package>@<version>"`/],
    ["framework", { grammar: "tree-sitter-python@0.25.0" }, /`"grammar"` is `"<package>@<version>"`/],
    ["lang", { grammars: { python: "tree-sitter-python@^0.25.0" } }, /`"grammars"` maps a language id to `"<package>@<range>"`, on a `framework`, `tpl-engine` or `analyzer` plugin only/],
    ["tpl-engine", { grammars: { python: "tree-sitter-python@soon" } }, /`"grammars"` maps a language id/],
    ["analyzer", { grammars: ["tree-sitter-python@^0.25.0"] }, /`"grammars"` maps a language id/],
  ];
  for (const [kind, fields, detail] of refused) {
    const found = manifest(t, kind, fields) as { code: string; detail: string };
    assert.equal(found.code, "E003", JSON.stringify(fields));
    assert.match(found.detail, detail);
  }
});

test("a grammar range reads npm's forms: exact, partial, ^, ~, comparators and ||", () => {
  const within = (version: string, range: string) => inRange(exactVersion(version)!, parseRange(range)!);
  assert.deepEqual(splitGrammar("@scope/tree-sitter-x@^1.0.0"), { package: "@scope/tree-sitter-x", spec: "^1.0.0" });
  assert.equal(splitGrammar("tree-sitter-x"), null);
  assert.equal(exactVersion("0.25"), null);
  const cases: [string, string, boolean][] = [
    ["0.25.0", "^0.25.0", true], ["0.25.9", "^0.25.0", true], ["0.26.0", "^0.25.0", false], ["0.24.9", "^0.25.0", false],
    ["1.9.0", "^1.2.3", true], ["2.0.0", "^1.2.3", false], ["0.0.3", "^0.0.3", true], ["0.0.4", "^0.0.3", false],
    ["1.2.9", "~1.2.3", true], ["1.3.0", "~1.2.3", false], ["1.2.3", "1.2.3", true], ["1.2.4", "=1.2.3", false],
    ["1.2.7", "1.2", true], ["1.3.0", "1.2.x", false], ["5.0.0", "*", true], ["0.25.0", ">=0.24.0 <0.26.0", true],
    ["0.26.0", ">= 0.24.0 < 0.26.0", false], ["0.23.0", "^0.22.0 || ^0.23.0", true], ["1.3.0", ">1.2", true], ["1.2.9", ">1.2", false],
    ["1.2.9", "<=1.2", true], ["1.3.0", "<=1.2", false],
  ];
  for (const [version, range, expected] of cases) assert.equal(within(version, range), expected, `${version} in ${range}`);
  assert.equal(parseRange("soon"), null);
  assert.equal(parseRange("1.2.3 - 2.0.0"), null);
  assert.equal(grammarMismatch("tree-sitter-python@^0.25.0", "tree-sitter-python@0.25.0"), false);
  assert.equal(grammarMismatch("tree-sitter-python@^0.24.0", "tree-sitter-python@0.25.0"), true);
  assert.equal(grammarMismatch("tree-sitter-python@^0.25.0", "tree-sitter-other@0.25.0"), true);
});

test("a framework whose queries were written for another grammar is warned once (W002), not refused; plugin show names both", async (t) => {
  const home = temp(t, "pal-home-");
  const root = repository(t, {
    "pal.toml": toml(
      { alias: "app", pal: "pal/app", path: "app", language: "python", frameworks: ["webby"] },
      { alias: "jobs", pal: "pal/jobs", path: "jobs", language: "python", frameworks: ["webby"] },
    ),
    "pal/app/": "", "pal/jobs/": "", "app/__init__.py": "", "app/main.py": "x = 1\n", "jobs/__init__.py": "", "jobs/run.py": "y = 1\n",
  });
  // A framework with no queries of its own: what it names in its manifest is all that is read here.
  const dir = join(root, ".pal/plugins/framework/webby");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.js"), "export default { queries: {} };\n");
  const declare = (range: string) => {
    const pal = { plugin: 1, kind: "framework", id: "webby", contract: 2, for: ["python"], grammars: { python: `tree-sitter-python@${range}` } };
    writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "webby-cap", version: "0.1.0", type: "module", main: "index.js", pal })}\n`);
  };
  declare("^0.24.0");
  await pluginTrust(root, "framework", "webby", { home });
  const workspace = await loadWorkspace(root, { home, install: offline });
  const python = preinstalledPlugins().find((one) => one.kind === "lang" && one.ids.includes("python"))!;
  assert.deepEqual(workspace.diagnostics.map(({ code, line, message }) => [code, line, message]), [[
    "W002", 6,
    "A plugin's queries were written for a range of a language's grammar, and the language plugin parses with a grammar outside it. "
    + `\`webby-cap@0.1.0\` (framework/webby) wrote its python queries for \`tree-sitter-python@^0.24.0\`; \`${python.name}@${python.version}\` (lang/python) parses with \`${python.grammar}\`. `
    + "The queries may still work; both are named by pal-cli plugin show framework webby.",
  ]]);
  // The entries are still read: a warning, not an error.
  assert.equal(workspace.frameworks?.get("app")?.length, 1);
  const show = run(root, "plugin", "show", "framework", "webby");
  assert.match(show.stdout, /\nGrammars: python tree-sitter-python@\^0\.24\.0\n/);
  assert.match(run(root, "plugin", "show", "lang", "python").stdout, new RegExp(`\\nGrammar: ${python.grammar!.replaceAll(".", "\\.")}\\n`));
  // Within the range, or without a declaration, nothing is said.
  declare("^0.25.0");
  await pluginTrust(root, "framework", "webby", { home });
  assert.deepEqual((await loadWorkspace(root, { home, install: offline })).diagnostics, []);
});

const BUNDLED = new URL("../../../../plugins/", import.meta.url);
test("every bundled lang plugin names its grammar as its build installs it; every bundled query plugin's range holds it", { skip: !existsSync(fileURLToPath(BUNDLED)) && "needs the plugins' folders beside this package" }, () => {
  const bundled = BUNDLED;
  const read = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, bundled)), "utf8"));
  const grammars = new Map<string, string>();
  for (const id of ["python", "typescript", "php"]) {
    const data = read(`lang/${id}/package.json`);
    const split = splitGrammar(data.pal.grammar)!;
    assert.equal(data.devDependencies[split.package], split.spec, `lang/${id}: the grammar package it builds from`);
    for (const language of data.pal.languages) grammars.set(language, data.pal.grammar);
  }
  for (const path of ["framework/fastapi", "framework/argparse", "tpl-engine/jinja"]) {
    const data = read(`${path}/package.json`);
    const declared = Object.entries(data.pal.grammars as Record<string, string>);
    assert.ok(declared.length, `${path} names the grammar its queries were written for`);
    for (const [language, range] of declared) assert.equal(grammarMismatch(range, grammars.get(language)!), false, `${path} ${language}`);
  }
});

test("init names the same files as code no plugin reads: build output, minified, declaration and snapshot files are left out", (t) => {
  const files: Record<string, string> = { "package.json": "{}\n", "src/index.ts": "export const a = 1;\n" };
  for (let n = 0; n < 20; n++) {
    files[`dist/bundle${n}.rb`] = "x\n";
    files[`vendor/x${n}.min.js`] = "x\n";
    files[`types/a${n}.d.ts`] = "x\n";
    files[`snaps/b${n}.snap`] = "x\n";
    files[`upper/D${n}.SNAP`] = "x\n";
    files[`tool/c${n}.rb`] = "x\n";
  }
  const root = repository(t, files);
  const result = run(root, "init", "--yes");
  assert.equal(result.code, 0, result.stderr);
  const said = result.stdout + result.stderr;
  // Ruby in tool/ is code no plugin reads; the same files under dist/ are build output, and the rest are generated.
  assert.match(said, /20 \.rb files \(tool\/c0\.rb, tool\/c1\.rb, …\): no installed language plugin reads them/);
  // Matched on the lower-cased name, as the extensions of formats that are no code are: X.SNAP too.
  assert.doesNotMatch(said, /dist\/|\.min\.js|\.d\.ts|\.snap/i);
});

test("a bundled lang plugin declares the folders and files of its ecosystem; core keeps only formats that are no code", () => {
  const typescript = preinstalledPlugins().find((one) => one.kind === "lang" && one.ids.includes("typescript"))!;
  assert.ok(typescript.ignoredDirectories?.includes("node_modules"));
  // Build output is skipped only when init looks for sources: a source that holds a `build` folder still reads it.
  for (const folder of ["dist", "build", "out", "coverage"]) {
    assert.ok(typescript.outputDirectories?.includes(folder), folder);
    assert.ok(!typescript.ignoredDirectories?.includes(folder), folder);
  }
  const generated = (typescript.generatedFiles ?? []).map((pattern) => new RegExp(pattern, "u"));
  for (const name of ["app.min.js", "style.min.css", "index.d.ts", "card.test.tsx.snap"]) assert.ok(generated.some((pattern) => pattern.test(name)), name);
  for (const name of ["index.ts", "dist.ts", "minimal.js"]) assert.ok(!generated.some((pattern) => pattern.test(name)), name);
  const init = readFileSync(fileURLToPath(new URL("../../../src/cli/init.ts", import.meta.url)), "utf8");
  assert.doesNotMatch(init, /"dist", "build"|\\\.\(\?:min\|d\)|"\.snap"/);
});

test("a TypeScript source reads a folder of its own named build or out; init still skips a top-level dist", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "typescript" }), "pal/": "",
    "src/index.ts": "import { make } from \"./build/make\";\n\nexport function start() {\n  return make();\n}\n",
    "src/build/make.ts": "export function make() {\n  return 1;\n}\n",
    "src/out/print.ts": "export function print() {\n  return 2;\n}\n",
  });
  const output = run(root, "survey", "--json");
  assert.equal(output.code, 0, output.stderr);
  const [source] = JSON.parse(output.stdout).sources;
  assert.equal(source.totals.files, 3);
  assert.doesNotMatch(JSON.stringify(source.not_scanned ?? {}), /build|out\//);
  assert.match(run(root, "context", "src/build/make.ts").stdout, /make/);
  const fresh = repository(t, { "package.json": "{}\n", "dist/index.ts": "export const a = 1;\n" });
  const init = run(fresh, "init", "--yes");
  assert.equal(init.code, 0, init.stderr);
  assert.doesNotMatch(readFileSync(join(fresh, "pal.toml"), "utf8"), /dist/);
});

test("the file a template loads is found past the tooling folders of every installed language: node_modules under a Python source", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", templates: ["jinja"] }), "pal/": "",
    "app/__init__.py": "",
    "app/views.py": "from fastapi.templating import Jinja2Templates\n\ntemplates = Jinja2Templates(directory=\"app/templates\")\n",
    "app/templates/page.html": "<html><head><script src=\"/static/site.js\"></script></head></html>\n",
    "app/static/site.js": "window.site = true;\n",
    // The same path inside another ecosystem's tooling: not a second candidate.
    "app/node_modules/kit/static/site.js": "window.kit = true;\n",
  });
  const said = run(root, "context", "app/templates/page.html").stdout;
  assert.match(said, /loads script \/static\/site\.js: app\/static\/site\.js/, said);
});

test("the extensions example in the config error parses as it is written", () => {
  const dir = mkdtempSync(join(tmpdir(), "pal-config-"));
  mkdirSync(join(dir, "web"));
  mkdirSync(join(dir, "pal"));
  const files = new RepoFiles(dir);
  const wrong = parseConfig(`[project]\nname = "x"\n\n[[sources]]\nalias = "web"\npal = "pal"\npath = "web"\nlanguages = ["javascript"]\nextensions = "mjs"\n`, files);
  const message = wrong.diagnostics.map(({ message }) => message).join("\n");
  assert.match(message, /`extensions` in \[\[sources\]\] 1 must be a table, such as `extensions = \{ "\.mjs" = "javascript" \}`\./);
  const example = /such as `(extensions = [^`]+)`/.exec(message)![1]!;
  assert.deepEqual(JSON.parse(JSON.stringify(parseToml(example))), { extensions: { ".mjs": "javascript" } });
  const fixed = parseConfig(`[project]\nname = "x"\n\n[[sources]]\nalias = "web"\npal = "pal"\npath = "web"\nlanguages = ["javascript"]\n${example}\n`, files);
  assert.deepEqual(fixed.diagnostics, []);
  assert.deepEqual(fixed.config?.sources[0]?.extensions, { ".mjs": "javascript" });
});

test("the plugin folder holds only what a manifest says", () => {
  // Keeps the helpers above honest: a manifest without the new fields reads as before.
  const dir = mkdtempSync(join(tmpdir(), "pal-plain-"));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "plain", version: "1.0.0", pal: { plugin: 1, kind: "lang", id: "plain", contract: 2 } }));
    assert.deepEqual(readManifest(dir), { name: "plain", version: "1.0.0", dir, kind: "lang", ids: ["plain"], contract: 2, for: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
