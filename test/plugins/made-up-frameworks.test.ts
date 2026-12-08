import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { EntryCandidate, FrameworkProject, FrameworkSpec } from "@pal-lang/sdk/framework";
import { frameworkConformance } from "../../src/language/framework-conformance.js";
import { frameworkFromSpec } from "../../src/plugins/framework.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { buildMapping, type Mapping } from "../../src/engine/mapping.js";
import { entryPoints } from "../../src/engine/entry-points.js";
import { matchPath } from "../../src/engine/templates.js";
import { testsReaching } from "../../src/engine/test-reach.js";
import { survey } from "../../src/cli/survey.js";

// Two frameworks made up for these tests, written against the framework contract (@pal-lang/sdk/framework) alone, not copied
// from the bundled ones: "chores", a job runner that serves no HTTP, and "relay", an HTTP framework whose routes write
// their parameters as `:name` and whose test client requests a path with `fetch`.

/** chores: `@chores.job("nightly", after=[check])` on a function is a job named "nightly", run after `check`. */
const CHORES: FrameworkSpec = {
  queries: {
    python: String.raw`
((decorated_definition
   (decorator (call
     function: (attribute object: (identifier) @_object attribute: (identifier) @_method)
     arguments: (argument_list . (string) @entry.name)))) @entry
 (#eq? @_object "chores")
 (#eq? @_method "job")
 (#set! entry.kind "job"))

((decorated_definition
   (decorator (call
     function: (attribute object: (identifier) @_object attribute: (identifier) @_method)
     arguments: (argument_list (keyword_argument name: (identifier) @_key value: (list (identifier) @entry.guard)))))) @entry
 (#eq? @_object "chores")
 (#eq? @_key "after"))
`,
  },
  // The job's name is the literal as the Python plugin reads it; the label says it is a job.
  refine: (entries: readonly EntryCandidate[], project: FrameworkProject) => entries.map((entry) => {
    const name = entry.name === undefined ? null : project.stringValue(entry.file, entry.name);
    const { name: _written, ...rest } = entry;
    return { ...rest, label: `job ${name ?? "<dynamic>"}`, ...(name ? { name } : {}) };
  }),
};

/** relay: `@app.route("GET", "/items/:id")` on a function is a route; the test client's `fetch` requests a path. */
const RELAY: FrameworkSpec = {
  queries: {
    python: String.raw`
((decorated_definition
   (decorator (call
     function: (attribute attribute: (identifier) @_method)
     arguments: (argument_list . (string) @entry.http.method . (string) @entry.http.path)))) @entry
 (#eq? @_method "route")
 (#set! entry.kind "route"))
`,
  },
  refine: (entries: readonly EntryCandidate[], project: FrameworkProject) => entries.map((entry) => {
    const method = project.stringValue(entry.file, entry.http?.method ?? "")?.toUpperCase();
    const path = project.stringValue(entry.file, entry.http?.path ?? "") ?? "<dynamic>";
    return { ...entry, label: `${method ?? "ANY"} ${path}`, http: { ...(method ? { method } : {}), path } };
  }),
  http: { pathParameter: "^:", requestMembers: ["fetch"], matchOrder: "declared" },
};

/** A project mapped with one made-up framework as its source's only framework, as the kit maps a case. */
async function mapped(t: TestContext, spec: FrameworkSpec, files: Record<string, string>): Promise<{ root: string; mapping: Mapping }> {
  const root = mkdtempSync(join(tmpdir(), "pal-made-up-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries({ "pal.toml": '[[sources]]\nalias = "app"\npal = "pal"\npath = "app"\nlanguages = ["python"]\ntests = ["tests/**/*"]\ntemplates = []\n', "pal/.keep": "", ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const framework = frameworkFromSpec("made-up", { name: "made-up", version: "0.0.0", dir: root, kind: "framework", ids: ["made-up"], contract: 2, for: ["python"] }, spec, "made-up");
  assert.ok(!("code" in framework));
  const workspace = await loadWorkspace(root);
  workspace.frameworks = new Map([["app", [framework]]]);
  return { root, mapping: buildMapping(workspace) };
}

const text = async (root: string, mapping: Mapping, target: string | undefined, extra: Record<string, unknown>) =>
  (await survey(target, { root, cwd: root, loaded: mapping, ...extra } as unknown as Parameters<typeof survey>[1])).text;

const JOBS = [
  "chores = object()", "", "",
  "def check():", "    return True", "", "",
  "def rebuild(count):", "    if count < 0:", "        raise ValueError(\"no\")", "    return count", "", "",
  "@chores.job(\"nightly\", after=[check])", "def nightly():", "    return rebuild(1)", "", "",
  "@chores.job(\"weekly\")", "def weekly():", "    return 2", "",
].join("\n");

test("a made-up framework that serves no HTTP: jobs by name with their guards, and no route, path or request in its text", async (t) => {
  const { root, mapping } = await mapped(t, CHORES, { "app/__init__.py": "", "app/jobs.py": JOBS });
  const { entries, warnings } = entryPoints(mapping);
  assert.deepEqual(warnings, []);
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.label, entry.name, entry.handler?.id, entry.guards.map((one) => one.id), entry.http]),
    [["job", "job nightly", "nightly", "nightly", ["check"], undefined], ["job", "job weekly", "weekly", "weekly", [], undefined]]);
  const web = /\b(urls?|routes?|paths?|requests?|requested|pages?|routers?)\b/i;
  for (const out of [await text(root, mapping, undefined, { section: "entry-points" }), await text(root, mapping, undefined, { view: "access" }), await text(root, mapping, "app/jobs.py:14", { view: "flow" })]) {
    assert.deepEqual(out.split("\n").filter((line) => web.test(line.replace(/\S*\/\S*/g, ""))), []);
  }
});

const ROUTES = [
  "app = object()", "", "",
  "def load(item_id):", "    if not item_id:", "        raise ValueError(\"no\")", "    return item_id", "", "",
  "@app.route(\"GET\", \"/items/new\")", "def new_item():", "    return {}", "", "",
  "@app.route(\"GET\", \"/items/:id\")", "def get_item(id):", "    return load(id)", "", "",
  "@app.route(\"POST\", \"/items\")", "def add_item():", "    return {}", "",
].join("\n");

const CLIENT_TEST = [
  "from app.main import app", "", "",
  "def test_gets_an_item(client):", "    assert client.fetch(\"/items/7\")", "", "",
  "def test_strips(client):", "    assert client.strip(\"/items/7\")", "",
].join("\n");

test("a made-up HTTP framework: routes with `:name` parameters, requests by its member, route order, and the words of routes", async (t) => {
  const { root, mapping } = await mapped(t, RELAY, { "app/__init__.py": "", "app/main.py": ROUTES, "tests/test_items.py": CLIENT_TEST });
  const { entries, warnings } = entryPoints(mapping);
  assert.deepEqual(warnings, []);
  assert.deepEqual(entries.map((entry) => [entry.label, entry.http?.method, entry.http?.path, entry.handler?.id]),
    [["GET /items/new", "GET", "/items/new", "new_item"], ["GET /items/:id", "GET", "/items/:id", "get_item"], ["POST /items", "POST", "/items", "add_item"]]);
  const handlers = (keys: readonly string[]) => keys.map((key) => entries.find((entry) => key.endsWith(` ${entry.label}`))!.handler!.id);
  // `:id` is a parameter (the facet's pathParameter): it matches any value; the route declared first serves /items/new.
  assert.deepEqual(handlers(matchPath(mapping, "app", "GET", "/items/7").entries), ["get_item"]);
  const order = matchPath(mapping, "app", "GET", "/items/new");
  assert.deepEqual([handlers(order.entries), handlers(order.over ?? [])], [["new_item"], ["get_item"]]);
  // The test's `fetch` (a request member) reaches the route and what it calls; `strip` with a path requests nothing.
  const get = entries.find((entry) => entry.handler?.id === "get_item")!;
  assert.deepEqual(testsReaching(mapping, [get.handler!]).units.map((unit) => [unit.unit, unit.request ?? false]), [["test_gets_an_item", true]]);
  const lens = await text(root, mapping, undefined, { section: "entry-points" });
  assert.match(lens, /app\/main\.py:15 {2}GET \/items\/:id\n {8}tests: tests\/test_items\.py\n/);
  assert.match(await text(root, mapping, undefined, { view: "access" }), /\(a file's routes under their first path segment, or its other entries by kind\)/);
});

// The kit itself, on the made-up framework with no HTTP: its two generic cases and the check that its text names no
// route; every other case is skipped, each with why.
const cases = mkdtempSync(join(tmpdir(), "pal-made-up-kit-"));
after(() => rmSync(cases, { recursive: true, force: true }));
for (const id of ["entries/found", "entries/names"]) {
  const file = join(cases, id, "app", "jobs.py");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(join(cases, id, "app", "__init__.py"), "");
  writeFileSync(file, ["chores = object()", "", "", "@chores.job(\"alpha\")", "def run_alpha():", "    return 1", "", "", "@chores.job(\"beta\")", "def run_beta():", "    return 2", ""].join("\n"));
}
frameworkConformance(CHORES, { sources: cases, languages: ["python"] });
