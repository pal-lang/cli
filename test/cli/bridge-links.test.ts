import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { EntryCandidate, FrameworkProject, FrameworkSpec } from "@pal-lang/sdk/framework";
import type { TemplateEngineSpec } from "@pal-lang/sdk/tpl-engine";
import { repository, toml } from "../repository.js";
import { BRIDGE_PROJECT, BRIDGES_TOML, DESK_MAIN, RUNNER_CLI, RUNNER_SOURCE } from "../bridge-fixture.js";
import { runPublic } from "./run.js";
import { spawnSync } from "node:child_process";
import { WIDTH } from "../../src/cli/render.js";
import { survey } from "../../src/cli/survey.js";
import { frameworkFromSpec } from "../../src/plugins/framework.js";
import type { LoadedTemplateEngine } from "../../src/plugins/tpl-engine.js";
import { loadAdapter } from "../../src/plugins/lang.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { hostPath } from "../../src/language/template-captures.js";
import type { LanguageAdapter } from "../../src/language/contract.js";

// A declared bridge's links matched to the sites the calling side writes and resolved on the far side: the bridges
// lens's sites, entries and PROBLEMS, UNDECLARED, and that nothing else changes.

const LENS = ["survey", "--section", "bridges"];

/** The words of the web a row about a source that serves no HTTP never says (the framework kit's list), as whole words. */
const WEB = /\b(urls?|routes?|routed|paths?|requests?|pages?|routers?|forms?|redirects?|journeys?|https?)\b/i;

/** Text matched as itself in a regular expression. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The CLI as the tests run it. */
const MAIN = fileURLToPath(new URL("../../src/cli/main.js", import.meta.url));

/** The desk's code with one more route whose request's address is one call of several lines. */
const DESK_MAIN_WITH_CALL = (call: string) => `${DESK_MAIN}\n\n@app.post("/desk/out", name="out")\ndef out():\n    return httpx.post(${call})\n`;

const withinWidth = (raw: string) => assert.deepEqual(raw.split("\n").filter((line) => line.length > WIDTH), [], "G27: rows of at most 100 columns");

/** The fixture's bridges file with one problem of each kind planted. */
const PLANTED = BRIDGES_TOML
  // A far address no entry has.
  .replace("to = \"/v1/entries/{entry_id}\"", "to = \"/v2/entries/{entry_id}\"")
  // A far name no entry has.
  .replace("to_name = \"create_entry\"", "to_name = \"create_entries\"")
  // An address for a far source with no addressed entries (the runner serves no HTTP).
  .replace("to_name = \"sync\"", "to = \"/commands/sync\"")
  // A link nothing written matches; a site two links match (the payments one, also declared for the mailer).
  .replace("[[bridges]]\nname = \"desk_to_runner\"", "[[bridges.links]]\nfrom = \"{settings.ledger_url}/archive\"\nto = \"/v1/archive\"\n\n[[bridges]]\nname = \"desk_to_runner\"")
  .concat("\n[[bridges.links]]\nfrom = \"{settings.payments_url}\"\n");

/** A page whose fetch writes its method as a value: two entries of the ledger match its address, none chosen. */
const ADMIN_PAGE = "<script>\n  fetch(\"{{ ledger_url }}/entries\", { method: verb });\n</script>\n";

test("one planted problem of each kind: PROBLEMS first, each said again under its link; the totals and the overview count them", (t) => {
  const root = repository(t, { ...BRIDGE_PROJECT, "desk/pages/admin.html": ADMIN_PAGE, "pal-bridges.toml": PLANTED });
  const lens = runPublic(root, ...LENS);
  assert.equal(lens.code, 0, lens.stderr);
  withinWidth(lens.raw);
  const problems = lens.stdout.slice(lens.stdout.indexOf("PROBLEMS"), lens.stdout.indexOf("\n\nBRIDGES"));
  assert.equal(problems, [
    "PROBLEMS  6: each is said again under its link below",
    "  desk/main.py:18  by desk_to_ledger (pal-bridges.toml:20): no entry of ledger matches /v2/entries/{entry_id}",
    "  desk/main.py:24  by desk_to_ledger (pal-bridges.toml:24): names no entry: no entry of ledger has the name create_entries",
    "  desk/pages/admin.html:2  by desk_to_ledger (pal-bridges.toml:28): 2 entries of ledger match /v1/entries, none chosen: GET /v1/entries at ledger/main.py:6; POST /v1/entries at ledger/main.py:16",
    "  pal-bridges.toml:33  desk_to_ledger: declared, nothing written matches; 2 sites of desk start with settings.ledger_url, none written as declared",
    "  pal-bridges.toml:44  desk_to_runner: runner has no addressed entries: a link reaches it by an entry's name (to_name)",
    "  desk/main.py:36  matched by the links at pal-bridges.toml:65 and pal-bridges.toml:77: resolved by neither",
  ].join("\n"));
  // Under each link, the same.
  assert.match(lens.stdout, /\n {27}desk\/main\.py:18 {2}http GET f"\{settings\.ledger_url\}\/entries\/\{entry_id\}"\n {29}no entry of ledger matches \/v2\/entries\/\{entry_id\}\n/);
  assert.match(lens.stdout, /\n {27}desk\/pages\/admin\.html:2 {2}fetch \{\{ ledger_url \}\}\/entries\n {29}2 entries of ledger match \/v1\/entries, none chosen: GET \/v1\/entries at ledger\/main\.py:6; POST \/v1\/entries at ledger\/main\.py:16\n {27}desk\/pages\/board\.html:5 {2}fetch GET \{\{ ledger_url \}\}\/entries\n {29}reaches GET \/v1\/entries at ledger\/main\.py:6\n/);
  assert.match(lens.stdout, /\n {6}pal-bridges\.toml:33 {2}\{settings\.ledger_url\}\/archive\n {27}to the address \/v1\/archive\n {27}matches no site: declared, nothing written matches; 2 sites of desk start with settings\.ledger_url, none written as declared\n/);
  assert.match(lens.stdout, /\n {27}to the address \/commands\/sync\n {27}runner has no addressed entries: a link reaches it by an entry's name \(to_name\)\n {27}matches 1 site:\n {27}desk\/main\.py:30 {2}http POST f"\{settings\.runner_url\}\/commands\/sync"\n\n/);
  assert.match(lens.stdout, /\n {27}desk\/main\.py:36 {2}http POST settings\.payments_url\n {29}also matched by the link at pal-bridges\.toml:77: resolved by neither\n/);
  assert.match(lens.stdout, /\n {2}Sites matched: 8; 2 resolved to one entry, 1 to sides outside this setup\. Problems: 6\.\n/);
  assert.match(runPublic(root, "survey").stdout, /\nBRIDGES {2}5 declared: 2 sites resolved, 1 site to sides outside this setup, 6 problems\n/);
  const json = (runPublic(root, ...LENS, "--json").json as { bridges: Record<string, any> }).bridges;
  assert.deepEqual(json["totals"], { resolved: 2, outside: 1, problems: 6 });
  assert.deepEqual(json["twice"].map((one: any) => [one.site.file, one.site.line, one.lines]), [["desk/main.py", 36, [65, 77]]]);
  assert.deepEqual(json["bridges"][1].links[0].unaddressed, true);
  assert.equal(json["bridges"][0].links[3].near, 2);
  assert.deepEqual(json["bridges"][0].links[2].sites.map((one: any) => [one.site.file, one.state, one.entries.length]), [["desk/pages/admin.html", "several", 2], ["desk/pages/board.html", "resolved", 1]]);
});

/** Commands whose output a bridges file does not change: the lenses that count links as written, and calls. */
const UNCHANGED = [
  ["survey", "--section", "templates"], ["survey", "--section", "templates", "--json"], ["calls", "desk/main.py::show_entry"], ["calls", "runner/cli.py::cmd_sync"],
];

test("a bridge link is never a certain link: the lenses that count links as written print what they print without the file", (t) => {
  const root = repository(t, BRIDGE_PROJECT);
  const before = UNCHANGED.map((args) => runPublic(root, ...args));
  const overview = runPublic(root, "survey");
  writeFileSync(join(root, "pal-bridges.toml"), BRIDGES_TOML);
  UNCHANGED.forEach((args, index) => {
    const now = runPublic(root, ...args);
    assert.equal(now.code, before[index]!.code, args.join(" "));
    assert.equal(now.raw, before[index]!.raw, args.join(" "));
  });
  // The overview gains its BRIDGES line and the lens's command alone.
  const lines = runPublic(root, "survey").raw.split("\n");
  const at = lines.findIndex((line) => line.startsWith("BRIDGES"));
  assert.deepEqual([...lines.slice(0, at), ...lines.slice(at + 3)], overview.raw.split("\n"));
  // The lens says each link resolved; the templates lens still counts every one of those sites as built at run time.
  assert.match(runPublic(root, ...LENS).stdout, /Sites matched: 7; 5 resolved to one entry, 2 to sides outside this setup\. Problems: none\./);
  const kinds = ((runPublic(root, "survey", "--section", "templates", "--json").json as any).sources[0].templates.requests as { kind: string; one: number; built: number }[]);
  assert.deepEqual(kinds.map(({ kind, one, built }) => [kind, one, built]), [["form", 3, 0], ["link", 1, 0], ["fetch", 0, 1], ["http", 0, 5]]);
});

test("a template's JSON holds no bridge fact (the value a link starts with, a literal's segments), file or no file", (t) => {
  const root = repository(t, { ...BRIDGE_PROJECT, "pal-bridges.toml": BRIDGES_TOML });
  for (const args of [["context", "desk/pages/board.html", "--json"], ["survey", "desk/pages/board.html", "--json"]]) {
    const text = runPublic(root, ...args).stdout;
    assert.match(text, /"\{\{ ledger_url \}\}\/entries"/, args.join(" "));
    assert.doesNotMatch(text, /"based"|"parts"/, args.join(" "));
  }
});

/** A workspace of one source that serves no HTTP, whose bridges reach its own command by name, a side, and nothing. */
const QUIET: Record<string, string> = {
  "pal.toml": toml(RUNNER_SOURCE), "pal/runner/": "", "runner/__init__.py": "", "runner/cli.py": RUNNER_CLI,
  "runner/settings.py": "class Settings:\n    ledger_url = \"x\"\n\n\nsettings = Settings()\n",
  "pal-bridges.toml": [
    "schema = 1", "", "[[sides]]", "name = \"tally\"", "about = \"the counting service\"", "reach = \"none\"", "",
    "[[bridges]]", "name = \"runner_to_runner\"", "protocol = \"queue\"", "from = \"runner\"", "to = \"runner\"", "",
    "[[bridges.links]]", "from = \"{settings.ledger_url}/entries\"", "to_name = \"report\"", "",
    "[[bridges.links]]", "from = \"{settings.ledger_url}/entries\"", "to = \"/report\"", "within = [\"runner/settings.py\"]", "",
    "[[bridges.links]]", "from = \"{settings.other}/jobs/{job_id}\"", "to_name = \"nothing_named_so\"", "",
    "[[bridges]]", "name = \"runner_to_tally\"", "protocol = \"queue\"", "from = \"runner\"", "to = \"tally\"", "",
    "[[bridges.links]]", "from = \"{settings.tally_whole}\"", "",
  ].join("\n"),
};

test("no web word: bridges that touch only a source that serves no HTTP are said in the lens's words; a site has no kind there", (t) => {
  const root = repository(t, QUIET);
  const lens = runPublic(root, ...LENS);
  assert.equal(lens.code, 0, lens.stderr);
  withinWidth(lens.raw);
  // The site by its place and its address as written, the command it reaches by its kind and label.
  assert.match(lens.stdout, /\n {27}runner\/cli\.py:9 {2}f"\{settings\.ledger_url\}\/entries"\n {29}reaches the command report at runner\/cli\.py:23\n/);
  assert.match(lens.stdout, /\n {27}runner has no addressed entries: a link reaches it by an entry's name \(to_name\)\n {27}matches no site: declared, nothing written matches; 1 site of runner starts with settings\.ledger_url, none written as declared\n/);
  assert.deepEqual(lens.raw.split("\n").filter((line) => WEB.test(line)), []);
  const overview = runPublic(root, "survey").raw.split("\n").filter((line) => line.startsWith("BRIDGES") || line.includes("--section bridges"));
  assert.equal(overview.length, 2);
  assert.deepEqual(overview.filter((line) => WEB.test(line)), []);
  // Without the file, a source that serves no HTTP has its requests read for no bridge: none is listed, in the same words.
  rmSync(join(root, "pal-bridges.toml"));
  const bare = runPublic(root, ...LENS).raw;
  assert.match(bare, /\nUNDECLARED {2}none: no site of this workspace builds its address at run time\n/);
  assert.deepEqual(bare.split("\n").filter((line) => WEB.test(line)), []);
});

/**
 * A second calling source in another language (a script that sends requests with its HTTP library), a source that
 * calls itself through a name bound once, and the rules of matching: a value as a whole segment, a query ignored, a
 * rest carried, the route declared first, a literal address from `/` with no base, `within`.
 */
const TWO_LANGUAGES: Record<string, string> = {
  "pal.toml": toml({ alias: "web", pal: "pal/web", path: "web", language: "typescript" }, { alias: "ledger", pal: "pal/ledger", path: "ledger", language: "python", frameworks: ["fastapi"] }),
  "pal/web/": "", "pal/ledger/": "",
  "web/client.ts": [
    "import axios from \"axios\";", "",
    "const config = { ledgerUrl: \"http://ledger\" };", "",
    "export async function load(id: string) {", "  return axios.get(`${config.ledgerUrl}/v1/entries/${id}?full=1`);", "}", "",
    "export async function fresh() {", "  return axios.get(`${config.ledgerUrl}/v1/entries/new`);", "}", "",
    "export async function deep(a: string, b: string) {", "  return axios.get(`${config.ledgerUrl}/files/${a}/${b}`);", "}", "",
    "export async function plain() {", "  return axios.get(\"/v1/entries\");", "}", "",
  ].join("\n"),
  "ledger/__init__.py": "",
  "ledger/settings.py": "class Settings:\n    self_url = \"http://ledger\"\n\n\nsettings = Settings()\n",
  "ledger/main.py": [
    "from fastapi import FastAPI", "", "app = FastAPI()", "", "",
    "@app.get(\"/v1/entries\")", "def list_entries():", "    return []", "", "",
    "@app.post(\"/v1/entries\")", "def add_entry():", "    return {}", "", "",
    "@app.get(\"/v1/entries/new\")", "def new_entry():", "    return {}", "", "",
    "@app.get(\"/v1/entries/{entry_id}\")", "def read_entry(entry_id: int):", "    return {}", "", "",
    "@app.get(\"/v1/files/{folder}/{name}\")", "def read_file(folder: str, name: str):", "    return {}", "",
  ].join("\n"),
  "ledger/client.py": [
    "import httpx", "", "from ledger.settings import settings", "",
    "REFRESH_URL = f\"{settings.self_url}/v1/entries\"", "", "",
    "def refresh():", "    return httpx.post(REFRESH_URL)", "",
  ].join("\n"),
  "pal-bridges.toml": [
    "schema = 1", "",
    "[[bridges]]", "name = \"web_to_ledger\"", "protocol = \"http\"", "from = \"web\"", "to = \"ledger\"", "",
    "[[bridges.links]]", "from = \"{config.ledgerUrl}/v1/entries/{id}\"", "to = \"/v1/entries/{id}\"", "",
    "[[bridges.links]]", "from = \"{ config.ledgerUrl }/files/{rest...}\"", "to = \"/v1/files/{rest...}\"", "",
    "[[bridges.links]]", "from = \"{config.ledgerUrl}/files/{a}/{b}\"", "to = \"/v1/files/{a}/{b}\"", "within = [\"web/other\"]", "",
    "[[bridges.links]]", "from = \"/v1/entries\"", "to = \"/v1/entries\"", "",
    "[[bridges]]", "name = \"ledger_to_itself\"", "protocol = \"http\"", "from = \"ledger\"", "to = \"ledger\"", "",
    "[[bridges.links]]", "from = \"{settings.self_url}/{path...}\"", "to = \"/{path...}\"", "",
  ].join("\n"),
};

test("matching and resolving: another language, a value segment, a query, a rest, the route declared first, a literal address, within, a name bound once", (t) => {
  const root = repository(t, TWO_LANGUAGES);
  const lens = runPublic(root, ...LENS);
  assert.equal(lens.code, 0, lens.stderr);
  withinWidth(lens.raw);
  // One link's rows: from its place to the next link's, each row with its newline.
  const link = (line: number) => {
    const start = lens.stdout.indexOf(`\n      pal-bridges.toml:${line}  `);
    const end = lens.stdout.indexOf("\n      pal-bridges.toml:", start + 1);
    return lens.stdout.slice(start, end < 0 ? undefined : end + 1);
  };
  // A value as a whole segment carried (the query ignored), and the text `new` carried: the route declared first serves it.
  assert.match(link(9), /\n +web\/client\.ts:6 {2}`\$\{config\.ledgerUrl\}\/v1\/entries\/\$\{id\}\?full=1`\n +reaches GET \/v1\/entries\/\{entry_id\} at ledger\/main\.py:21\n/);
  assert.match(link(9), /\n +web\/client\.ts:10 {2}`\$\{config\.ledgerUrl\}\/v1\/entries\/new`\n +reaches GET \/v1\/entries\/new at ledger\/main\.py:16 \(declared first of 2 entries that match \/v1\/entries\/new\)\n/);
  // A rest of two segments, the base written with spaces in the file; the same site left out of a link `within` elsewhere.
  assert.match(link(13), /\n +web\/client\.ts:14 {2}`\$\{config\.ledgerUrl\}\/files\/\$\{a\}\/\$\{b\}`\n +reaches GET \/v1\/files\/\{folder\}\/\{name\} at ledger\/main\.py:26\n/);
  assert.match(link(17), /\n +matches no site: declared, nothing written matches; 3 sites of web start with config\.ledgerUrl, none written as declared/);
  // A literal address from `/` that no entry of its own source has (the script serves nothing).
  assert.match(link(22), /\n +web\/client\.ts:18 {2}\/v1\/entries\n +reaches GET \/v1\/entries at ledger\/main\.py:6\n/);
  // A source to itself, through a name bound once to the literal; the method as the site writes it.
  assert.match(lens.raw, /\n {27}ledger\/client\.py:9 {2}http POST f"\{settings\.self_url\}\/v1\/entries"\n {29}through REFRESH_URL bound at ledger\/client\.py:5\n {29}reaches POST \/v1\/entries at ledger\/main\.py:11\n/);
  assert.match(lens.stdout, /Sites matched: 5; 5 resolved to one entry, 0 to sides outside this setup\. Problems: 1\./);
});

// A made-up template engine with a spelling of its own (`<<name>>` for a value the address starts with, `$x` for a
// value segment) and two made-up frameworks (an HTTP one whose parameters are `:name`, and a job runner): the same
// core matching, with no shipped plugin's reader on either side.
const TOY: TemplateEngineSpec = {
  extensions: [".toy"],
  scan(_path, text) {
    const requests = text.split("\n").flatMap((line, index) => {
      const found = /^@get (.*)$/.exec(line.trim());
      if (!found) return [];
      const written = found[1]!;
      const based = /^<<(\w+)>>((?:\/[^/]+)*)$/.exec(written);
      return [{ kind: "fetch" as const, method: "GET", path: written, parts: null, line: index + 1, conditions: [],
        ...(based ? { based: { base: based[1]!, parts: based[2]!.split("/").slice(1).map((part) => (part.startsWith("$") ? null : part)) } } : {}) }];
    });
    return { pulls: [], requests };
  },
  queries: {},
};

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
`,
  },
  refine: (entries: readonly EntryCandidate[], project: FrameworkProject) => entries.map((entry) => {
    const name = entry.name === undefined ? null : project.stringValue(entry.file, entry.name);
    const { name: _written, ...rest } = entry;
    return { ...rest, label: `job ${name ?? "<dynamic>"}`, ...(name ? { name } : {}) };
  }),
};

async function madeUp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pal-made-up-bridge-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "pal.toml": toml({ alias: "front", pal: "pal/front", path: "front", language: "python" }, { alias: "store", pal: "pal/store", path: "store", language: "python" },
      { alias: "night", pal: "pal/night", path: "night", language: "python" }),
    "pal/front/": "", "pal/store/": "", "pal/night/": "",
    "front/__init__.py": "", "front/views/shelf.toy": "@get <<store_base>>/items/$id\n@get <<store_base>>/jobs/nightly\n@get somewhere\n",
    "store/__init__.py": "", "store/main.py": "app = object()\n\n\n@app.route(\"GET\", \"/items/new\")\ndef new_item():\n    return {}\n\n\n@app.route(\"GET\", \"/items/:id\")\ndef get_item(id):\n    return {}\n",
    "night/__init__.py": "", "night/jobs.py": "chores = object()\n\n\n@chores.job(\"nightly\")\ndef nightly():\n    return 1\n",
    "pal-bridges.toml": [
      "schema = 1", "",
      "[[bridges]]", "name = \"front_to_store\"", "protocol = \"anything\"", "from = \"front\"", "to = \"store\"", "",
      "[[bridges.links]]", "from = \"{store_base}/items/{id}\"", "to = \"/items/{id}\"", "",
      "[[bridges]]", "name = \"front_to_night\"", "protocol = \"anything\"", "from = \"front\"", "to = \"night\"", "",
      "[[bridges.links]]", "from = \"{store_base}/jobs/nightly\"", "to_name = \"nightly\"", "",
    ].join("\n"),
  };
  for (const [path, text] of Object.entries(files)) {
    if (path.endsWith("/")) { mkdirSync(join(root, path), { recursive: true }); continue; }
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const framework = (id: string, spec: FrameworkSpec) => {
    const made = frameworkFromSpec(id, { name: id, version: "0.0.0", dir: root, kind: "framework", ids: [id], contract: 2, for: ["python"] }, spec, id);
    assert.ok(!("code" in made));
    return made;
  };
  const engine: LoadedTemplateEngine = { id: "toy", manifest: { name: "toy", version: "0.0.0", dir: root, kind: "tpl-engine", ids: ["toy"], contract: 1, for: ["python"] } as unknown as LoadedTemplateEngine["manifest"],
    spec: TOY, extensions: TOY.extensions ?? [], queries: {}, identity: "toy@0.0.0" };
  const workspace = await loadWorkspace(root);
  workspace.frameworks = new Map([["store", [framework("relay", RELAY)]], ["night", [framework("chores", CHORES)]]]);
  workspace.templates = new Map([["front", [engine]]]);
  return { root, mapping: buildMapping(workspace) };
}

test("a made-up engine and made-up frameworks: the same matching by text and segments, by address on `:name` routes and by name on a job", async (t) => {
  const { root, mapping } = await madeUp(t);
  const text = (await survey(undefined, { root, cwd: root, loaded: mapping, section: "bridges" } as unknown as Parameters<typeof survey>[1])).text;
  // The calling source has no HTTP framework: its sites are named by place and address as written, with no kind.
  assert.match(text, /\n +front\/views\/shelf\.toy:1 {2}<<store_base>>\/items\/\$id\n +reaches GET \/items\/:id at store\/main\.py:9\n/);
  assert.match(text, /\n +front\/views\/shelf\.toy:2 {2}<<store_base>>\/jobs\/nightly\n +reaches job nightly at night\/jobs\.py:4\n/);
  assert.match(text, /protocol {2}anything\n/);
  assert.match(text, /\nUNDECLARED {2}1 site built at run time that no link matches, by the value each starts with as written\n {2}front: 1 site\n {4}1 site built another way \(no value PAL reads at the start\): at front\/views\/shelf\.toy:3\n/);
});

test("the address a site starts with, through each preinstalled language plugin's literals and names", async () => {
  const cases: Record<string, [string, unknown][]> = {
    python: [
      ["f\"{settings.base}/a/{x}\"", { base: "settings.base", parts: ["a", null] }], ["f\"{settings.base}\"", { base: "settings.base", parts: [] }],
      ["f\"{settings.base}?q={x}\"", { base: "settings.base", parts: [] }], ["settings.token_url", { base: "settings.token_url", parts: [] }],
      ["authorize_url", { base: "authorize_url", parts: [] }], ["jwks_url()", { base: "jwks_url()", parts: [] }],
      ["base + \"/x\"", undefined], ["f\"{base}/a{x}\"", undefined], ["get(a)(b)", undefined],
    ],
    typescript: [
      ["`${baseUrl}/a/${x}`", { base: "baseUrl", parts: ["a", null] }], ["`${cfg.base}?q=1`", { base: "cfg.base", parts: [] }],
      ["cfg.tokenUrl", { base: "cfg.tokenUrl", parts: [] }], ["jwksUrl()", { base: "jwksUrl()", parts: [] }], ["a ? b : c", undefined], ["base + \"/x\"", undefined],
    ],
  };
  for (const [language, list] of Object.entries(cases)) {
    const adapter = await loadAdapter(language, {});
    assert.ok(!("code" in adapter));
    for (const [text, based] of list) {
      const read = hostPath(adapter as LanguageAdapter, text);
      assert.ok(read && "built" in read, `${language}: ${text} is built at run time`);
      assert.deepEqual(read.based, based, `${language}: ${text}`);
    }
  }
});

test("the bridge's modules read no entry's http part: matching is core's, called, never copied", () => {
  const src = fileURLToPath(new URL("../../../src/", import.meta.url));
  for (const file of ["engine/bridges.ts", "engine/bridge-pattern.ts", "engine/bridge-links.ts", "cli/bridges.ts", "cli/bridge-words.ts"]) {
    const text = readFileSync(join(src, file), "utf8");
    assert.doesNotMatch(text, /\.http\??\./, file);
    assert.doesNotMatch(text, /\bprotocol\s*(===|!==|==|!=)|(===|!==|==|!=)\s*[\w.]*protocol\b|switch\s*\([\w.]*protocol\)/, `${file}: protocol is printed, never compared`);
  }
});

/** Every printed line within the width, but a line that is one written token longer than a row. */
const fits = (raw: string) => assert.deepEqual(raw.split("\n").filter((line) => line.length > WIDTH && /\s/.test(line.trim())), [], "rows of at most 100 columns");

test("a bridges file outside the project, by a long path: named whole once, in the heading; every row places it by its base name, aligned as at the root", (t) => {
  const root = repository(t, { ...BRIDGE_PROJECT, "desk/pages/admin.html": ADMIN_PAGE });
  const outside = mkdtempSync(join(tmpdir(), "pal-bridges-a-folder-whose-name-is-long-enough-to-run-a-row-past-the-width-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const file = join(outside, "pal-bridges.toml");
  writeFileSync(file, PLANTED.replace("schema = 1", "schema = 1\nstray = 1"));
  assert.ok(file.length > 100);
  const env: NodeJS.ProcessEnv = { ...process.env, PAL_BRIDGES: file };
  delete env["NODE_TEST_CONTEXT"];
  const at = (args: string[]) => spawnSync(process.execPath, [MAIN, ...args], { cwd: root, encoding: "utf8", env }).stdout;
  const lens = at(LENS);
  fits(lens);
  // FAULTS, PROBLEMS, each bridge, link and side: the same rows as for the file at the root, but for the heading.
  writeFileSync(join(root, "pal-bridges.toml"), PLANTED.replace("schema = 1", "schema = 1\nstray = 1"));
  const inside = runPublic(root, ...LENS).raw;
  const body = (text: string) => text.slice(text.indexOf("FAULTS")).replace(/\nBRIDGES {2}5 declared in[^]*?\n(?=  a bridge is)/, "\nBRIDGES\n");
  assert.equal(body(lens), body(inside));
  assert.match(lens, /^FAULTS {2}1 in pal-bridges\.toml; /m);
  assert.equal(lens.split(file).length - 1, 1, "the path whole once");
  const overview = at(["survey"]);
  fits(overview);
  assert.match(overview.replace(/\n {2,}/g, " "), new RegExp(`BRIDGES {2}5 declared: 2 sites resolved, 1 site to sides outside this setup, 6 problems; 1 fault in pal-bridges\\.toml; read from ${file.replaceAll(/[./\\-]/g, "\\$&")} \\(PAL_BRIDGES\\)`));
});

test("UNDECLARED prints a value as written, its white space one space, cut with … when a row cannot hold it; a declared base the same", (t) => {
  const call = "build_page(validated_callback,\n        message=\"You have been logged out.\",\n        message_type=\"info\",\n        message_shown=False,\n    )";
  const root = repository(t, { ...BRIDGE_PROJECT,
    "desk/main.py": `${DESK_MAIN_WITH_CALL(call)}`,
    "pal-bridges.toml": `${BRIDGES_TOML}\n[[bridges.links]]\nfrom = "{ settings.mailer_url }/digest/{day}"\n` });
  const lens = runPublic(root, ...LENS).raw;
  fits(lens);
  assert.match(lens, /\n {4}1 site starts with build_page\(validated_callback, message="You have been …: at desk\/main\.py:48\n/);
  assert.doesNotMatch(lens, /message="Youhave/);
  // The declared base as the file writes it (its spaces trimmed), in the link's row and in the sentence of a link no site matches.
  assert.match(lens, /\n {6}pal-bridges\.toml:73 {2}\{settings\.mailer_url\}\/digest\/\{day\}\n/);
  assert.match(lens, /matches no site: declared, nothing written matches; 1 site of desk starts\s+with settings\.mailer_url, none/);
});

test("a site's address as written is never broken inside: it goes whole on the next row when it does not fit, and is cut with … only when no row holds it", (t) => {
  const long = "{{ base_url }}/sso/oidc/userinfo?access_token=${encodeURIComponent(accessToken)}";
  const longer = `{{ base_url }}/sso/report/${"x".repeat(90)}`;
  const root = repository(t, { ...BRIDGE_PROJECT,
    "desk/pages/login.html": `<script>\n  fetch(\`${long}\`);\n  fetch("${longer}");\n</script>\n`,
    "pal-bridges.toml": `${BRIDGES_TOML}\n[[bridges.links]]\nfrom = "{base_url}/sso/{rest...}"\nwithin = ["desk/pages"]\n` });
  const lens = runPublic(root, ...LENS).raw;
  fits(lens);
  assert.match(lens, new RegExp(`\\n {27}desk/pages/login\\.html:2 {2}fetch GET\\n {${WIDTH - long.length}}${escaped(long)}\\n {29}to mailer \\(through the hub, not resolved by this version\\)\\n`));
  assert.match(lens, /\n {27}desk\/pages\/login\.html:3 {2}fetch GET\n {4}\{\{ base_url \}\}\/sso\/report\/x+ …\n/);
  assert.doesNotMatch(lens, /\{\{ base_url\n/);
});
