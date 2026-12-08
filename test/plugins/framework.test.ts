import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mainModule } from "../../src/plugins/manifest.js";
import { preinstalledPlugins } from "../../src/plugins/registry.js";
import { pluginTrust } from "../../src/cli/plugins.js";
import { filesHash, writeTrust } from "../../src/plugins/store.js";
import { entryPoints } from "../../src/engine/entry-points.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { offline, repository, toml } from "../repository.js";
import { run } from "../cli/run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A test-only framework, "webby": routes, guards, middleware and a start hook, written as queries over Python. */
export const WEBBY_QUERIES = String.raw`
((decorated_definition
   (decorator (call
     function: (attribute attribute: (identifier) @entry.http.method)
     arguments: (argument_list . (string (string_content) @entry.http.path))))) @entry
 (#match? @entry.http.method "^(get|post)$")
 (#set! entry.kind "route"))

((decorated_definition
   (decorator (call
     function: (attribute attribute: (identifier) @entry.http.method)
     arguments: (argument_list . (identifier))))) @entry
 (#match? @entry.http.method "^(get|post)$")
 (#set! entry.kind "route")
 (#set! entry.http.path "<dynamic>"))

((decorated_definition
   definition: (function_definition
     parameters: (parameters (default_parameter
       value: (call function: (identifier) @_guard arguments: (argument_list (identifier) @entry.guard)))))) @entry
 (#eq? @_guard "guard"))

((decorated_definition
   (decorator (call arguments: (argument_list (keyword_argument
     name: (identifier) @_key
     value: (list (call function: (identifier) @_guard arguments: (argument_list (identifier) @entry.guard)))))))) @entry
 (#eq? @_key "guards")
 (#eq? @_guard "guard"))

((call function: (attribute attribute: (identifier) @_method) arguments: (argument_list (identifier) @entry.handler)) @entry
 (#eq? @_method "add_middleware")
 (#set! entry.kind "middleware"))

((call function: (attribute attribute: (identifier) @_method) arguments: (argument_list (identifier) @entry.handler)) @entry
 (#eq? @_method "on_start")
 (#set! entry.kind "hook")
 (#set! entry.label "start"))
`;

/** Writes the framework as a package folder: it serves HTTP (`http: {}`); `refine` upper-cases route methods. */
export function webby(dir: string, queries = WEBBY_QUERIES): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "webby-cap", version: "0.1.0", type: "module", main: "index.js", pal: { plugin: 1, kind: "framework", id: "webby", contract: 2, for: ["python"] } })}\n`);
  writeFileSync(join(dir, "queries.scm"), queries);
  writeFileSync(join(dir, "index.js"), [
    "export default {",
    '  queries: { python: new URL("./queries.scm", import.meta.url) },',
    "  http: {},",
    "  refine: (entries) => entries.map((entry) => entry.http?.method ? { ...entry, http: { ...entry.http, method: entry.http.method.toUpperCase() }, label: `${entry.http.method.toUpperCase()} ${entry.http.path}` } : entry),",
    "};",
    "",
  ].join("\n"));
}

const APP = [
  "from webby import App, guard",
  "from .auth import require_owner",
  "",
  "app = App()",
  "",
  "",
  "class TimingMiddleware:",
  "    pass",
  "",
  "",
  '@app.get("/users")',
  "def list_users(user=guard(require_owner)):",
  "    return []",
  "",
  "",
  '@app.post("/items", guards=[guard(require_owner)])',
  "def create_item():",
  "    return None",
  "",
  "",
  "@app.get(PATH)",
  "def dynamic():",
  "    return None",
  "",
  "",
  "def unused_helper():",
  "    return 1",
  "",
  "",
  "app.add_middleware(TimingMiddleware)",
  "app.on_start(missing_hook)",
  "",
].join("\n");

function project(t: TestContext, extra: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["webby"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/main.py": APP,
    "app/auth.py": "def require_owner():\n    return True\n",
    ...extra,
  });
  webby(join(root, ".pal/plugins/framework/webby"));
  return { root, home };
}

test("a framework capability's queries find entry points; core resolves handlers and guards", async (t) => {
  const { root, home } = project(t);
  const untrusted = await loadWorkspace(root, { home, install: offline });
  assert.match(untrusted.diagnostics[0]!.message, /local plugin `framework\/webby` is not trusted.*pal-cli plugin trust framework webby/);
  assert.equal((await pluginTrust(root, "framework", "webby", { home })).exitCode, 0);

  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics, []);
  const mapping = buildMapping(workspace);
  const { entries, warnings } = entryPoints(mapping);
  assert.deepEqual(entries.map(({ kind, label, http, handler, guards, file, range }) => ({ kind, label, method: http?.method, path: http?.path, handler: handler?.id ?? null, guards: guards.map((guard) => `${guard.file}#${guard.id}`), file, line: range.start.line })), [
    { kind: "route", label: "GET /users", method: "GET", path: "/users", handler: "list_users", guards: ["app/auth.py#require_owner"], file: "app/main.py", line: 11 },
    { kind: "route", label: "POST /items", method: "POST", path: "/items", handler: "create_item", guards: ["app/auth.py#require_owner"], file: "app/main.py", line: 16 },
    { kind: "route", label: "GET <dynamic>", method: "GET", path: "<dynamic>", handler: "dynamic", guards: [], file: "app/main.py", line: 21 },
    { kind: "middleware", label: "TimingMiddleware", method: undefined, path: undefined, handler: "TimingMiddleware", guards: [], file: "app/main.py", line: 30 },
    { kind: "hook", label: "start", method: undefined, path: undefined, handler: null, guards: [], file: "app/main.py", line: 31 },
  ]);
  // A capture that names nothing is a warning, not a crash.
  assert.deepEqual(warnings.map(({ file, line, message }) => [file, line, message]), [["app/main.py", 31, "hook start: the handler `missing_hook` names no symbol of this source."]]);
});

test("handlers and guards count as called: survey lists entry points and never lists them as unreferenced; refs name the framework", async (t) => {
  const { root, home } = project(t);
  await pluginTrust(root, "framework", "webby", { home });
  process.env["PAL_HOME"] = home;
  t.after(() => delete process.env["PAL_HOME"]);
  const surveyed = run(root, "survey", "--json");
  assert.equal(surveyed.code, 0, surveyed.stderr);
  const [source] = (surveyed.json as Json).sources;
  assert.deepEqual(source.unreferenced.map(({ symbol }: Json) => symbol), ["@app/main::unused_helper"]);
  assert.deepEqual(source.entry_points.map(({ kind, label, handler, guards }: Json) => [kind, label, handler, guards]), [
    ["route", "GET /users", "@app/main::list_users", ["@app/auth::require_owner"]],
    ["route", "POST /items", "@app/main::create_item", ["@app/auth::require_owner"]],
    ["route", "GET <dynamic>", "@app/main::dynamic", []],
    ["middleware", "TimingMiddleware", "@app/main::TimingMiddleware", []],
    ["hook", "start", null, []],
  ]);
  assert.equal(source.entry_warnings.length, 1);
  const text = run(root, "survey").stdout;
  assert.match(text, /ENTRY POINTS {2}5 {2}\(route 3 · hook 1 · middleware 1\)\n/);
  assert.match(text, /\n {2}app\/main\.py\n(?:.*\n)*? +11 +(?:route +)?GET \/users +list_users +require_owner\n/);
  assert.match(text, /warning framework\/webby app\/main\.py:31: hook start: the handler `missing_hook` names no symbol/);
  const refs = run(root, "refs", "app/auth.py::require_owner", "--up");
  assert.equal(refs.code, 0, refs.stderr);
  assert.match(refs.stdout, /framework webby route GET \/users/);
});

test("a framework for another language, and one the source names but nothing provides, are E003 at the source", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "pal-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "typescript", frameworks: ["webby", "ghost"] }),
    "pal/": "", "src/main.ts": "",
  });
  webby(join(root, ".pal/plugins/framework/webby"));
  await pluginTrust(root, "framework", "webby", { home });
  const workspace = await loadWorkspace(root, { home, install: offline });
  assert.deepEqual(workspace.diagnostics.map(({ code, line, message }) => [code, line, message.replace(/^.*?\. (?=The framework|No plugin)/, "")]), [
    ["E003", 6, "The framework `webby` works with `python`; this source is in `typescript`."],
    ["E003", 6, "No usable plugin: none is local, pinned under `[plugins.<kind>]`, global or preinstalled, or it cannot be installed or loaded, or it implements another contract version than this `pal-cli`, or it does not work with the source's languages. No framework plugin `ghost`: none is local, pinned under `[plugins.framework]`, global or preinstalled. Add one with `pal-cli plugin add framework ghost`, or write one: pal-cli docs plugins/framework."],
  ]);
});

test("queries that do not compile are a warning", async (t) => {
  const { root, home } = project(t);
  webby(join(root, ".pal/plugins/framework/webby"), "((nonsense_node) @entry");
  await pluginTrust(root, "framework", "webby", { home });
  const mapping = buildMapping(await loadWorkspace(root, { home, install: offline }));
  const { entries, warnings } = entryPoints(mapping);
  assert.deepEqual(entries, []);
  assert.match(warnings[0]!.message, /queries do not compile/);
  assert.equal(warnings[0]!.line, 0);
});

test("a refine hook that throws leaves the plugin's entries out of the source, with a warning about the plugin", async (t) => {
  const { root, home } = project(t);
  const dir = join(root, ".pal/plugins/framework/webby");
  webby(dir);
  writeFileSync(join(dir, "index.js"), readFileSync(join(dir, "index.js"), "utf8").replace(/refine: .*\n/, "refine: () => { throw new Error('no prefix file'); },\n"));
  await pluginTrust(root, "framework", "webby", { home });
  const { entries, warnings } = entryPoints(buildMapping(await loadWorkspace(root, { home, install: offline })));
  assert.deepEqual(entries, []);
  assert.deepEqual(warnings.map(({ line, framework, message }) => [line, framework, message]), [[0, "webby", "The refine hook failed: no prefix file; its entries in this source are left out."]]);
});

/** Code-looking identifiers a capability's queries match on: CamelCase or snake_case literals of its predicates. */
function identifiers(queries: string): string[] {
  const out = new Set<string>();
  for (const match of queries.matchAll(/#(?:eq|match|any-of)\?\s+@[\w.]+((?:\s+"[^"]*")+)/g)) {
    for (const word of match[1]!.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) if (/[A-Z]/.test(word) || word.includes("_")) out.add(word);
  }
  return [...out];
}

test("core names no bundled framework, template engine or analyzer: no plugin id and no identifier its queries match", async () => {
  const src = fileURLToPath(new URL("../../../src/", import.meta.url));
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".ts")) files.push(path);
    }
  };
  walk(src);
  const words = new Set<string>(identifiers(WEBBY_QUERIES).concat("webby"));
  // Every kind but a language's: a framework's, a template engine's and an analyzer's ids, and what their queries match
  // (a template engine's renders and loaders included), are words core never names.
  // A hub plugin is not checked here: its id names a transport (`http`), a word core also uses for a framework's HTTP
  // facet. Core's separation from the hub is checked by the hub tests' source scan (no network code in core).
  const plugins = preinstalledPlugins().filter(({ kind }) => kind === "framework" || kind === "tpl-engine" || kind === "analyzer");
  for (const kind of ["framework", "tpl-engine", "analyzer"]) assert.ok(plugins.some((one) => one.kind === kind), `a preinstalled ${kind} plugin is checked`);
  for (const manifest of plugins) {
    for (const id of manifest.ids) words.add(id);
    const spec = (await import(join(manifest.dir, manifest.main ?? mainModule(JSON.parse(readFileSync(join(manifest.dir, "package.json"), "utf8")))))).default as { queries?: Record<string, string | URL> };
    // A plugin that only reads components, or an analyzer, has no queries: its id is still a word core never names.
    for (const query of Object.values(spec.queries ?? {})) for (const word of identifiers(query instanceof URL ? readFileSync(query, "utf8") : query)) words.add(word);
  }
  assert.ok(files.length > 50);
  // A word core uses for its own reasons, not the framework's: `Config` is pal.toml's parsed configuration.
  for (const own of ["Config"]) words.delete(own);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const word of words) assert.ok(!new RegExp(`\\b${word}\\b`).test(text), `${file} names \`${word}\``);
  }
});

test("the preinstalled FastAPI, argparse, React, Angular and Vue capabilities list as frameworks and serve their topics", async (t) => {
  const root = repository(t, {});
  const listed = run(root, "plugin", "list", "--kind", "framework", "--json");
  assert.deepEqual((listed.json as Json).plugins.map(({ id, origin, package: name, for: languages }: Json) => [id, origin, name, languages]), [
    ["angular", "preinstalled", "@pal-lang/framework-angular", ["typescript", "javascript"]],
    ["argparse", "preinstalled", "@pal-lang/framework-argparse", ["python"]],
    ["fastapi", "preinstalled", "@pal-lang/framework-fastapi", ["python"]],
    ["react", "preinstalled", "@pal-lang/framework-react", ["typescript", "javascript"]],
    ["vue", "preinstalled", "@pal-lang/framework-vue", ["typescript", "javascript"]],
  ]);
  const topic = run(root, "docs", "framework/fastapi");
  assert.equal(topic.code, 0, topic.stderr);
  assert.match(topic.stdout, /^# framework\/fastapi: /);
  assert.match(run(root, "docs", "framework/argparse").stdout, /^# framework\/argparse: /);
  assert.match(run(root, "docs", "framework/react").stdout, /^# framework\/react: /);
  assert.match(run(root, "docs", "framework/angular").stdout, /^# framework\/angular: /);
  assert.match(run(root, "docs", "framework/vue").stdout, /^# framework\/vue: /);
  assert.doesNotMatch(run(root, "docs").stdout, /framework\/(fastapi|react|angular|vue)/);
});

test("two frameworks of a source that find the same entry give it once, with the guards of both", async (t) => {
  const { root, home } = project(t);
  writeFileSync(join(root, "pal.toml"), toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["webby", "extra"] }));
  // "extra" finds the same routes, and adds the module's own TimingMiddleware as a guard of every route.
  const extra = join(root, ".pal/plugins/framework/extra");
  webby(extra, `${WEBBY_QUERIES}\n((decorated_definition (decorator (call function: (attribute attribute: (identifier) @entry.http.method)))) @entry (#match? @entry.http.method "^(get|post)$") (#set! entry.kind "route"))\n`);
  const manifest = JSON.parse(readFileSync(join(extra, "package.json"), "utf8"));
  writeFileSync(join(extra, "package.json"), JSON.stringify({ ...manifest, name: "extra-cap", pal: { ...manifest.pal, id: "extra" } }));
  writeFileSync(join(extra, "index.js"), readFileSync(join(extra, "index.js"), "utf8").replace("entries.map(", "entries.filter((entry) => entry.kind === \"route\").map((entry) => ({ ...entry, guards: [...entry.guards, \"TimingMiddleware\"] })).map("));
  await pluginTrust(root, "framework", "webby", { home });
  await pluginTrust(root, "framework", "extra", { home });
  const { entries, warnings } = entryPoints(buildMapping(await loadWorkspace(root, { home, install: offline })));
  assert.equal(entries.length, 5);
  assert.deepEqual(entries.filter(({ kind }) => kind === "route").map(({ framework, guards }) => [framework, guards.map(({ id }) => id)]), [
    ["webby", ["require_owner", "TimingMiddleware"]],
    ["webby", ["require_owner", "TimingMiddleware"]],
    ["webby", ["TimingMiddleware"]],
  ]);
  assert.equal(warnings.length, 1);
});

test("002 survey groups entry points by kind with counts, indexes guards and folds a long route list by path prefix", async (t) => {
  const admin = Array.from({ length: 30 }, (_, index) => `r${index}`).map((name) => `@app.get("/admin/${name}")\ndef admin_${name}(user=guard(require_owner)):\n    return None\n`).join("\n\n");
  const { root, home } = project(t, { "app/admin.py": `from webby import guard\nfrom .auth import require_owner\nfrom .main import app\n\n\n${admin}` });
  await pluginTrust(root, "framework", "webby", { home });
  process.env["PAL_HOME"] = home;
  t.after(() => delete process.env["PAL_HOME"]);
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  assert.deepEqual(source.frameworks, ["webby"]);
  assert.deepEqual(source.entry_kinds, [{ kind: "route", count: 33 }, { kind: "hook", count: 1 }, { kind: "middleware", count: 1 }]);
  assert.deepEqual(source.guards, [{ guard: "@app/auth::require_owner", entries: 32 }]);
  assert.equal(source.entry_points.length, 35, "the JSON keeps every entry");
  const text = run(root, "survey").stdout;
  assert.match(text, /ENTRY POINTS {2}35 {2}\(route 33 · hook 1 · middleware 1\) in 2 files\n {2}FILE +ENTRIES +PATHS +ALL RUN FIRST\n {2}app\/admin\.py +route 30 +\/admin\/… +require_owner\n/, "more entries than a screen: one row per file");
  const table = run(root, "survey", "--section", "entry-points").stdout;
  assert.match(table, /ENTRY POINTS {2}35 {2}\(route 33 · hook 1 · middleware 1\)\n {4}LINE +(?:KIND +)?ENTRY +HANDLER\n {2}app\/admin\.py {3}every entry runs first: require_owner\n/);
  assert.match(table, /\n {2}app\/admin\.py {3}every entry runs first: require_owner\n +6 +GET \/admin\/r0 +admin_r0\n(?: .*\n)*? {2}… 19 more in 2 files, most in app\/admin\.py \(14\)\.\n {4}List: pal-cli survey --section entry-points --limit 35\n/, "rows past the limit are counted by file");
  assert.match(run(root, "survey", "--section", "entry-points", "--limit", "35").stdout, /\n +\d+ +route +GET \/users +list_users +require_owner\n/, "every entry is a row of its own");
});

test("002 a source that names no framework: entry points unknown, with the framework a trusted plugin's detectUse sees", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "api", pal: "pal", path: "app", language: "python" }),
    "pal/": "", "app/main.py": "def health():\n    return 1\n", "requirements.txt": "fastapi==0.115\n",
  });
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  assert.equal(source.entry_points, undefined);
  assert.deepEqual(source.entry_points_unknown, { reason: "no framework named for @api: entry points unknown", suggest: ["fastapi"] });
  assert.match(run(root, "survey").stdout, /\n {2}entries +unknown: no framework is named; it looks like fastapi: add frameworks = \["fastapi"\] to its \[\[sources\]\] table\n/);
  writeFileSync(join(root, "requirements.txt"), "flask\n");
  assert.match(run(root, "survey").stdout, /\n {2}entries +unknown: no framework is named and no installed framework plugin recognises this source\.\s+Read its route or handler files[^\n]*\n(?:[^\n]*\n)*? {4}List \(the installed framework plugins\): pal-cli plugin list --kind framework\n {4}How \(to write a framework plugin\): pal-cli docs plugins\/framework\n/);
});

test("framework contract 2: a plugin made for contract 1 is refused with how to move it; a contract 1 field on the spec is refused by name", async (t) => {
  const { root, home } = project(t);
  const dir = join(root, ".pal/plugins/framework/webby");
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, pal: { ...manifest.pal, contract: 1 } }));
  writeTrust(root, "framework", "webby", "local", { hash: filesHash(dir) }, home);
  const old = await loadWorkspace(root, { home, install: offline });
  assert.match(old.diagnostics[0]!.message, /implements framework contract 1; this `pal-cli` implements contract 2\. .*to move it to contract 2: move `method`, `path`, `pathPrefix` and `wraps` under `http` on an entry .*`pathParameter`, `requestMembers`, `matchOrder`, `refusals` and `redirects` under `http` on the spec/);
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "index.js"), readFileSync(join(dir, "index.js"), "utf8").replace("  http: {},\n", "  pathParameter: \"^:\",\n"));
  writeTrust(root, "framework", "webby", "local", { hash: filesHash(dir) }, home);
  const field = await loadWorkspace(root, { home, install: offline });
  assert.match(field.diagnostics[0]!.message, /`pathParameter` belongs under `http` \(framework contract 2\)/);
});

test("a framework without http: its HTTP captures and an http part from refine are a warning on the entry, and the entry has no HTTP part", async (t) => {
  const { root, home } = project(t);
  const dir = join(root, ".pal/plugins/framework/webby");
  writeFileSync(join(dir, "index.js"), readFileSync(join(dir, "index.js"), "utf8").replace("  http: {},\n", "")
    .replace(/refine: .*\n/, "refine: (entries) => entries.map((entry) => entry.kind === \"middleware\" ? { ...entry, http: { wraps: \"every\" } } : entry.kind === \"hook\" ? { ...entry, method: \"GET\" } : entry),\n"));
  await pluginTrust(root, "framework", "webby", { home });
  const { entries, warnings } = entryPoints(buildMapping(await loadWorkspace(root, { home, install: offline })));
  assert.ok(entries.every((entry) => entry.http === undefined));
  // With no HTTP part, a route's label is what the pattern gives: its kind, as for any entry with no label written.
  assert.deepEqual(entries.map((entry) => entry.label), ["route", "route", "route", "TimingMiddleware", "start"]);
  const said = warnings.map(({ line, message }) => [line, message]);
  assert.deepEqual(said.filter(([, message]) => /http/.test(String(message))), [
    [11, "route route: `entry.http.method`, `entry.http.path` is read only from a framework that declares `http`; this one does not, so the entry has no HTTP part."],
    [16, "route route: `entry.http.method`, `entry.http.path` is read only from a framework that declares `http`; this one does not, so the entry has no HTTP part."],
    [21, "route route: `entry.http.method`, `entry.http.path` is read only from a framework that declares `http`; this one does not, so the entry has no HTTP part."],
    [30, "middleware TimingMiddleware: an `http` part is read only from a framework that declares `http`; this one does not, so it is not read."],
    [31, "hook start: `method` belongs under `http` on an entry (framework contract 2); it is not read."],
  ]);
});
