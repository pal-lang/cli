import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { commits, repository, toml } from "../repository.js";
import { CYCLE_FILES } from "../cycle-fixture.js";
import { run } from "./run.js";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const json = (root: string, ...args: string[]): Json => {
  const result = run(root, ...args, "--json");
  assert.equal(result.code, 0, result.stderr);
  return result.json as Json;
};

const APP = { alias: "app", pal: "pal", path: "app", language: "python" };

/** Four classes define `fetch`; it is called by name eight times. `record` has three certain callers. */
const HUBS: Record<string, string> = {
  "pal.toml": toml(APP),
  "pal/": "",
  "app/__init__.py": "",
  "app/stores.py": ["A", "B", "C", "D"].map((name) => `class ${name}:\n    def fetch(self, key):\n        return key\n`).join("\n\n"),
  "app/audit.py": "def record(event):\n    return event\n",
  "app/one.py": "from . import audit\n\n\ndef first(store):\n    audit.record('one')\n    return store.fetch(1), store.fetch(2)\n",
  "app/two.py": "from .audit import record\n\n\ndef second(store):\n    record('two')\n    return store.fetch(3), store.fetch(4)\n",
  "app/three.py": "from . import audit\n\n\ndef third(store):\n    audit.record('three')\n    return store.fetch(5), store.fetch(6)\n\n\ndef fourth(store):\n    return store.fetch(7), store.fetch(8)\n",
};

test("001 hubs rank by certain callers; a member name many classes define is a common name, not a hub", (t) => {
  const root = repository(t, HUBS);
  const [source] = json(root, "survey").sources;
  assert.equal(source.hubs[0].symbol, "@app/audit::record");
  assert.deepEqual({ certain: source.hubs[0].certain, name_only: source.hubs[0].name_only, files: source.hubs[0].files }, { certain: 3, name_only: 0, files: 3 });
  assert.ok(!source.hubs.some((hub: Json) => hub.symbol.endsWith(".fetch")), "a method reached by name only is no hub");
  assert.deepEqual(source.common_names, [{ name: "fetch", classes: 4, certain: 0, name_only: 8 }]);
  assert.deepEqual(source.totals.refs, { certain: 3, name_only: 16 }, "four callers reach each of the four `fetch` methods by name");
  const text = run(root, "survey", "--section", "hubs").stdout;
  assert.match(text, /HUBS {2}1 {2}\(code with two or more certain callers, the most caller files first; tests not counted\)\n {2}key {2}CALLERS: [^\n]*\n {7}under a row: what it decides[^\n]*\n {4}LINE +SYMBOL +CALLERS +FROM FILES\n {2}app\/audit\.py\n +1 +app\/audit\.py::record +3 +3\n/);
  assert.match(run(root, "survey").stdout, /\nLENSES {2}\d+ [^\n]*\n(?: {2}[^\n]*\n)*? {2}hubs +1 {2}/, "hubs are a lens: counted on the map, listed with --section hubs");
  assert.match(run(root, "survey", "--section", "structure").stdout, /\n {4}app\/audit\.py +reached by 3 \(60%\) +record 3\n/);
});

test("001 refs headers split certain and name-only neighbours", (t) => {
  const root = repository(t, HUBS);
  const result = run(root, "internal", "refs", "app/stores.py::A.fetch", "--up", "2");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /UP \(2 of 4 users · 0 certain, 4 name-only\) · 2 omitted/);
  const json = run(root, "internal", "refs", "app/audit.py::record", "--json").json as Json;
  assert.deepEqual([json.up.total, json.up.certain, json.up.name_only], [3, 3, 0]);
});

test("037 turn 9: refs count apart, and list on request and last, name-only matches on a name built-in types also have; omitted callers are named by file", (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP),
    "pal/": "",
    "app/__init__.py": "",
    "app/cache.py": "class Cache:\n    def get(self, key):\n        return key\n\n    def fill(self, key):\n        return key\n",
    "app/audit.py": "def record(actor):\n    return actor.get(\"id\")\n\n\ndef load(cache):\n    return cache.get(1), cache.fill(1)\n",
  });
  // A real caller through an untyped object is never dropped (a dict's get and the project's get look the same
  // statically): counted by default, with the command that lists it.
  const text = run(root, "internal", "refs", "app/cache.py::Cache.get").stdout;
  assert.match(text, /UP \(no users found but name-only matches on a name built-in types also have, left out below\)\n {2}2 name-only sites on a name built-in types also have left out \(2 users have no other\): the object may be a built-in one\n {2}List \(with them\): pal-cli refs app\/cache\.py::Cache\.get --with-name-only\n/);
  assert.equal((run(root, "internal", "refs", "app/cache.py::Cache.get", "--json").json as Json).up.builtin_hidden, 2);
  const listed = run(root, "internal", "refs", "app/cache.py::Cache.get", "--with-name-only").stdout;
  assert.match(listed, /^refs: app\/cache\.py::Cache\.get --with-name-only\n/, "the title names the flag");
  assert.match(listed, /UP \(2 of 2 users · 0 certain, 2 name-only \(2 of them on a name built-in types also have, so the object may be a built-in one: listed last\)\)/);
  assert.match(listed, /record · name-only, built-in name · /);
  const json = run(root, "internal", "refs", "app/cache.py::Cache.get", "--with-name-only", "--json").json as Json;
  assert.equal(json.up.builtin_name, 2);
  const fill = run(root, "internal", "refs", "app/cache.py::Cache.fill", "--json").json as Json;
  assert.equal(fill.up.builtin_name, undefined, "fill is no built-in method's name");
  const many = repository(t, { ...HUBS });
  assert.match(run(many, "internal", "refs", "app/stores.py::A.fetch", "--up", "1").stdout, /\n {2}omitted, by file \(how many symbols each\): in code files: app\/\S+\.py \d+/);
});

/** A test calls a route handler; the handler calls a service, which calls audit. Another test reaches a store by name only. */
const REACH: Record<string, string> = {
  "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/routes.py": "from . import service\n\n\ndef pay(order):\n    return service.charge(order)\n",
  "app/service.py": "from . import audit\n\n\ndef charge(order):\n    audit.record(order)\n    return order\n",
  "app/audit.py": "def record(event):\n    return event\n",
  "app/store.py": "class Store:\n    def lookup_by_code(self, code):\n        return code\n",
  "app/plain.py": "def lonely():\n    return 1\n",
  "tests/test_routes.py": "from app import routes\n\n\ndef test_pay():\n    assert routes.pay(1) == 1\n",
  "tests/test_store.py": "def test_lookup(store):\n    assert store.lookup_by_code(2) == 2\n",
};

test("004 test reach: three certain calls by default, one more per --depth level; name-only reach is marked", (t) => {
  const root = repository(t, REACH);
  assert.equal(json(root, "survey").sources[0].test_reach.depth, 3);
  const [one] = json(root, "survey", "--depth", "1").sources;
  const reach = (source: Json) => Object.fromEntries(source.test_reach.files.map((file: Json) => [file.file, [file.tests, file.symbols, file.match]]));
  assert.equal(one.test_reach.depth, 1);
  assert.deepEqual(reach(one), {
    "@app/routes.py": [["tests/test_routes.py"], { certain: 1, name_only: 0 }, "certain"],
    "@app/store.py": [["tests/test_store.py"], { certain: 0, name_only: 1 }, "name"],
  });
  assert.deepEqual(one.untested, ["@app/audit.py", "@app/plain.py", "@app/service.py"]);
  const [two] = json(root, "survey", "--depth", "2").sources;
  assert.deepEqual(two.untested, ["@app/audit.py", "@app/plain.py"]);
  assert.deepEqual(reach(two)["@app/service.py"], [["tests/test_routes.py"], { certain: 1, name_only: 0 }, "certain"]);
  const [three] = json(root, "survey", "--depth", "3").sources;
  assert.deepEqual(three.untested, ["@app/plain.py"]);
  const text = run(root, "survey", "--depth", "1", "--section", "untested").stdout;
  assert.match(text, /UNTESTED {2}4 {2}\(files no test reaches by a direct import or call; --depth 1 to 5 sets how many\)\n {2}app\/audit\.py\n {2}app\/plain\.py\n {2}app\/service\.py\n {2}app\/store\.py +only a name matches\n/);
  assert.equal(run(root, "survey", "--depth", "9").code, 2);
});

test("008 not scanned: files under the source's path no language reads, by extension and directory; assets together", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, exclude: ["app/legacy/**"] }),
    "pal/": "",
    ".gitignore": "app/cache/\n*.log\n",
    "app/main.py": "def index():\n    return 1\n",
    "app/legacy/old.py": "def old():\n    return 0\n",
    "app/templates/index.html": "<p>{{ name }}</p>\n",
    "app/templates/base.html": "<html></html>\n",
    "app/templates/mail/welcome.html": "<p>hi</p>\n",
    "app/static/site.css": "p {}\n",
    "app/static/logo.png": "png",
    "app/static/font.woff2": "font",
    "app/cache/x.html": "<p></p>\n",
    "app/run.log": "log\n",
    "app/.hidden.html": "<p></p>\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.not_scanned, {
    files: 7,
    by_extension: [
      { extension: ".html", files: 3, dirs: [{ dir: "templates/", files: 3 }] },
      { extension: ".css", files: 1, dirs: [{ dir: "static/", files: 1 }] },
    ],
    assets: { files: 2, extensions: [{ extension: ".png", files: 1 }, { extension: ".woff2", files: 1 }] },
    excluded: { files: 1, dirs: [{ dir: "legacy/", files: 1 }] },
    ignored: ["@app/cache/", "@app/run.log"],
  });
  const text = run(root, "survey", "--section", "not-scanned").stdout;
  assert.match(run(root, "survey").stdout, /\n {2}not read 7 files \(\.html 3, \.css 1, assets 2\): no language plugin of this source reads them\.\n {4}List: pal-cli survey --section not-scanned\n/);
  assert.match(text, /NOT SCANNED \(7 files under app that no language of this source reads: PAL sees nothing in them\)\n {2}\.html +3 files +templates\/ 3\n {2}\.css +1 file +static\/ 1\n {2}assets +2 files +\.png 1 · \.woff2 1\n {2}excluded +1 file +by exclude: legacy\/ 1\n {2}gitignored {2}app\/cache\/, app\/run\.log\n/);
  assert.match(text, /pal-cli docs plugins\/tpl-engine/);
});

test("007 the project's named owners come first, with certain callers, tests and PAL; an unknown owner is a warning", (t) => {
  const root = repository(t, {
    ...REACH,
    "pal.toml": `${toml({ ...APP, tests: ["tests/**/*.py"] })}\n[survey]\nowners = ["@app/audit::record", "@app/service.py", "app/nowhere.py::gone", "app"]\n`,
  });
  const result = run(root, "survey", "--json", "--depth", "3");
  assert.equal(result.code, 0, result.stderr);
  const { sources: [source], owner_warnings: warnings } = result.json as Json;
  assert.deepEqual(source.owners, [
    { owner: "@app/audit::record", kind: "symbol", symbol: "@app/audit::record", file: "@app/audit.py", certain: 1, name_only: 0, imported_by: 0, tests: ["tests/test_routes.py"], pal: { covered: false, declaration: null } },
    { owner: "@app/service.py", kind: "file", file: "@app/service.py", certain: 1, name_only: 0, imported_by: 0, tests: ["tests/test_routes.py"], pal: { covered: false } },
  ]);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /^\[survey\] owners: `app\/nowhere\.py::gone` names no symbol or file/);
  assert.match(warnings[1], /^\[survey\] owners: `app` is a directory; an owner is a real-code symbol or file\.$/);
  const text = run(root, "survey").stdout;
  assert.match(run(root, "survey", "--section", "owners").stdout, /\nsource app\/ .*\n\nOWNERS \(named in \[survey\] owners\)\n {2}app\/audit\.py::record +1 certain +1 test file +no PAL yet\n {2}app\/service\.py +1 certain +1 test file +no PAL yet\n/);
  assert.match(text, /\nwarning \[survey\] owners: `app` is a directory/);
});

test("003 references from top-level code, a class body, an annotation and a decorator argument count; the rest is split by why", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/specs.py": "class Spec:\n    def __init__(self, name):\n        self.name = name\n\n\nSPECS = {\"a\": Spec(\"a\")}\n",
    "app/status.py": "import enum\n\n\nclass Status(enum.Enum):\n    ACTIVE = \"active\"\n\n\nclass Key:\n    status: str = Status.ACTIVE\n",
    "app/models.py": "from pydantic import BaseModel\n\n\nclass Event:\n    pass\n\n\nclass Out(BaseModel):\n    name: str\n\n    class Config:\n        orm_mode = True\n\n\ndef publish(event: Event) -> None:\n    return None\n",
    "app/routes.py": "from fastapi import APIRouter\nfrom .models import Out\nfrom .handlers import Handlers\n\nrouter = APIRouter()\n\n\n@router.get(\"/x\", response_model=Out)\ndef read():\n    return getattr(Handlers(), \"on_refund\")()\n",
    "app/handlers.py": "class Handlers:\n    def on_refund(self):\n        return 1\n\n    def never(self):\n        return 2\n",
    "app/unused.py": "def is_dev():\n    return False\n",
  });
  const [source] = json(root, "survey").sources;
  const names = (list: Json[]) => list.map((item) => item.symbol.slice(item.symbol.indexOf("::") + 2));
  assert.deepEqual(names(source.unreferenced).sort(), ["Handlers.never", "Key", "is_dev", "publish"].sort(),
    "Spec (top-level call), Status (class-body default), Event (annotation), Out (decorator argument) and Out.Config (config) are referenced");
  assert.deepEqual(source.not_followed.map((item: Json) => [item.symbol, item.reason, item.site.text]), [
    ["@app/handlers::Handlers.on_refund", "dynamic", "getattr(Handlers(), \"on_refund\")"],
  ], "Spec.__init__ is called by the language on Spec, which a top-level call uses: reached, not unknown");
  assert.deepEqual(source.entry_kinds, [{ kind: "config", count: 1 }, { kind: "route", count: 1 }]);
  assert.deepEqual(source.no_callers, { entry: 2, language: 1, unreferenced: 4, not_followed: 1 }, "read and Out.Config are called by the framework");
  const text = run(root, "survey", "--section", "unreferenced").stdout + run(root, "survey", "--section", "not-followed").stdout + run(root, "survey").stdout;
  assert.match(text, /\nUNREFERENCED {2}4 {2}\(no caller found, not even by name; a registry or runtime may still call it\)\n/);
  assert.match(text, /\nNOT FOLLOWED {2}1 {2}\(no reference PAL can follow; SITE is what may call it\)\n {4}LINE +SYMBOL +MAY BE CALLED BY +SITE\n {2}app\/handlers\.py\n +\d+ +app\/handlers\.py::Handlers\.on_refund +a string(?: +| *\n +site: )app\/routes\.py:10: getattr\(Handlers\(\), "on_refund"\)\n/);
  assert.doesNotMatch(text, /\n {2}config +Pydantic Config/, "config entries are counted, not listed");
});

test("003 a member read through module-level data, or a method of a class based outside the source, is not followed", (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP),
    "pal/": "",
    "app/__init__.py": "",
    "app/config.py": "from pydantic_settings import BaseSettings\n\n\nclass Settings(BaseSettings):\n    @property\n    def issuer_url(self):\n        return 'x'\n\n    def redirect_uri(self):\n        return 'y'\n\n\nsettings = Settings()\n",
    "app/loader.py": "class Loaded:\n    @property\n    def issuer_url(self):\n        return 'x'\n\n\ndef load():\n    return Loaded()\n\n\nloaded = load()\n",
    "app/auth.py": "from .config import settings\nfrom .loader import loaded\n\n\ndef issuer():\n    return settings.issuer_url, loaded.issuer_url\n",
  });
  const [source] = json(root, "survey").sources;
  // `settings = Settings()`: the plugin reports the constructor, so settings.issuer_url is that property, certain.
  // `loaded = load()` holds what a function returns: the read through it is module-level data, not followed.
  assert.deepEqual(source.not_followed.map((item: Json) => [item.symbol, item.reason]), [
    ["@app/config::Settings.redirect_uri", "base"], ["@app/loader::Loaded.issuer_url", "data"],
  ]);
  assert.deepEqual(names(source.unreferenced), ["issuer"]);
});

function names(list: Json[]): string[] {
  return list.map((item) => item.symbol.slice(item.symbol.indexOf("::") + 2));
}

/** Two route groups, each with its own service; both services record through one audit helper. */
const AREAS: Record<string, string> = {
  "pal.toml": toml({ ...APP, frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/audit.py": "def record(event):\n    return event\n",
  "app/billing.py": "from . import audit\n\n\ndef charge(order):\n    audit.record('charge')\n    return order\n",
  "app/acct.py": "from . import audit\n\n\ndef start_login(user):\n    audit.record('login')\n    return user\n",
  "app/routes_billing.py": "from fastapi import APIRouter\nfrom . import billing\n\nrouter = APIRouter()\n\n\n@router.post(\"/billing/charge\")\ndef charge_route():\n    return billing.charge(1)\n\n\n@router.get(\"/billing/invoices\")\ndef invoices():\n    return billing.charge(2)\n",
  "app/routes_acct.py": "from fastapi import APIRouter\nfrom . import acct\n\nrouter = APIRouter()\n\n\n@router.get(\"/acct/login\")\ndef login():\n    return acct.start_login(1)\n",
  "tests/test_acct.py": "from app import acct\n\n\ndef test_login():\n    assert acct.start_login(1) == 1\n",
};

test("005 areas: entry points along certain calls, one area per route group, a helper both reach cut out as shared", (t) => {
  const root = repository(t, AREAS);
  const [source] = json(root, "survey", "--depth", "1").sources;
  const { areas } = source;
  assert.equal(areas.basis, "entry points");
  assert.deepEqual(areas.areas.map((area: Json) => [area.name, area.entries.map((entry: Json) => entry.label), area.files, area.uses, area.tests, area.pal]), [
    ["billing", ["POST /billing/charge", "GET /billing/invoices"], [{ dir: "./", files: ["billing.py", "routes_billing.py"] }], ["@app/audit.py"], [], { covered_files: 0, files: 2 }],
    ["acct/login", ["GET /acct/login"], [{ dir: "./", files: ["acct.py", "routes_acct.py"] }], ["@app/audit.py"], ["tests/test_acct.py"], { covered_files: 0, files: 2 }],
    ["audit", [], [{ dir: "./", files: ["audit.py"] }], [], [], { covered_files: 0, files: 1 }],
  ], "the shared helper no walk enters follows as an area of its own");
  assert.equal(source.structure.roles["@app/audit.py"].role, "shared", "the helper both reach is shared: the walk stops there");
  assert.deepEqual(areas.shared, [], "no file of an area is reached by the other");
  assert.match(areas.areas[0].id, /^area-[0-9a-f]{10}$/);
  assert.equal(json(root, "survey").sources[0].areas.areas[0].id, areas.areas[0].id, "ids are stable");
  // The lens: one row per area, the files another area holds counted, its first two hubs, and the command for one.
  const text = run(root, "survey", "--section", "areas", "--depth", "1").stdout;
  assert.match(text, /AREAS {2}3 {2}\(from entry points along certain calls, stopping at shared and core files: 2 of entries, then 1 shared file, each an area of its own\)\n/);
  assert.match(text, /\n {2}AREA +ENTRIES +FILES +TESTS +PAL +FIRST DECIDER +FIRST HUB\n {2}billing +2 routes +2 +0 +0\/2 +- +record\n {2}acct\/login +1 route +2 +1 +0\/2 +- +-\n {2}also 1 shared file, an area each: no entry grows them; the areas above use them\n {4}List \(them too\): pal-cli survey --section areas --shared\n/);
  // The areas of one shared file each are listed with --shared (plan 057/008 N7).
  assert.match(run(root, "survey", "--section", "areas", "--depth", "1", "--shared").stdout, /\n {2}audit +a shared file +1 +0 +0\/1 +- +record\n/);
  assert.match(text, /\n {2}Open \(one area whole: [^)]*; billing for example\): pal-cli survey --section areas billing\n/);
  // One area whole: what both its entries reach, the shared helper too, each in its place.
  const one = run(root, "survey", "--section", "areas", "billing", "--depth", "1");
  assert.equal(one.code, 0, one.stderr);
  assert.match(one.stdout, /^survey: the whole workspace --section areas billing\n/);
  assert.match(one.stdout, /\nAREA {2}billing {2}2 routes · 2 files · called from 0 other files · uses 1 shared or core file · no tests · PAL 0\/2\n/);
  assert.match(one.stdout, /\n {2}hubs {2}2 {2}\(N of 2 · certain callers · its name · where it is defined\)\n {4}2 of 2 +2 +record +app\/audit\.py:1\n {4}2 of 2 +2 +charge +app\/billing\.py:4\n/, "the shared helper is a hub: the walk meets it");
  assert.match(one.stdout, /\n {2}files {2}2, by how many of its 2 entries reach them \(its own files first in a row\)\n {4}reached by 2 of 2 +app\/billing\.py, app\/routes_billing\.py\n/);
  assert.match(one.stdout, /\n {2}uses {3}1 shared file: app\/audit\.py\n/);
  const area = areas.areas[0];
  assert.deepEqual(area.hubs, [{ symbol: "@app/audit::record", certain: 2, entries: 2, file: "@app/audit.py", line: 1 }, { symbol: "@app/billing::charge", certain: 2, entries: 2, file: "@app/billing.py", line: 4 }]);
  assert.deepEqual(area.file_reach, [{ file: "@app/billing.py", entries: 2 }, { file: "@app/routes_billing.py", entries: 2 }]);
  assert.equal(area.shared_files, 0);
  assert.equal(json(root, "survey", "--section", "areas", "billing").sources[0].areas.areas.length, 1, "--json narrows to the area asked for");
});

test("005 without a framework named, areas are the source's top directories, and survey says so", (t) => {
  const root = repository(t, { ...REACH, "app/billing/__init__.py": "", "app/billing/charge.py": "def charge():\n    return 1\n" });
  const [source] = json(root, "survey").sources;
  assert.equal(source.areas.basis, "directories");
  assert.deepEqual(source.areas.areas.map((area: Json) => area.name), ["./", "billing"]);
  const text = run(root, "survey", "--section", "areas").stdout;
  assert.match(text, /AREAS {2}2 {2}\(no framework named, so areas are directories\)\n/);
  // An area named as a path ("./") is opened by its id, which the printed command gives.
  const step = /Open \(one area whole: [^)]*\): (pal-cli survey --section areas (area-[0-9a-f]{10}))\n/.exec(text);
  assert.ok(step, text);
  assert.equal(run(root, "survey", "--section", "areas", step[2]!).code, 0);
});

/** A guarded admin route whose service calls out over HTTP and handles a token; an open route that does neither. */
const RISK: Record<string, string> = {
  "pal.toml": toml({ ...APP, frameworks: ["fastapi"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/gates.py": "def require_owner():\n    return True\n",
  "app/keys.py": "import httpx\n\n\ndef rotate(api_token):\n    return httpx.post('https://idp.invalid/rotate', data=api_token)\n",
  "app/notes.py": "def list_notes():\n    return []\n",
  "app/admin.py": "from fastapi import APIRouter, Depends\nfrom .gates import require_owner\nfrom . import keys\n\nrouter = APIRouter()\n\n\n@router.post(\"/admin/rotate\")\ndef rotate_route(user=Depends(require_owner)):\n    return keys.rotate('t')\n",
  "app/public.py": "from fastapi import APIRouter\nfrom . import notes\n\nrouter = APIRouter()\n\n\n@router.get(\"/notes\")\ndef notes_route():\n    return notes.list_notes()\n",
};

test("006 risk signals per area and module: guarded, outbound effects from the lang plugin, sensitive names, churn from Git", (t) => {
  const root = repository(t, RISK);
  commits(root, [{}, { "app/keys.py": `${RISK["app/keys.py"]}\n# rotated\n` }]);
  const [plain] = json(root, "survey").sources;
  assert.equal(plain.signals.sources.churn, null, "survey reads no Git history unless asked");
  const [source] = json(root, "survey", "--churn").sources;
  const area = (name: string) => source.areas.areas.find((one: Json) => one.name === name);
  assert.deepEqual(area("admin/rotate").signals, { guarded: { entries: 1, guards: ["@app/gates::require_owner"] }, effects: { http: 1 }, sensitive: 1, churn: 4 }, "admin.py, keys.py (twice) and gates.py, the guard it calls");
  assert.deepEqual(area("notes").signals, { guarded: { entries: 0, guards: [] }, effects: {}, sensitive: 0, churn: 2 });
  assert.deepEqual(source.signals.modules.find((one: Json) => one.file === "@app/keys.py"),
    { file: "@app/keys.py", guarded: ["@app/gates::require_owner"], effects: { http: 1 }, sensitive: ["rotate(api_token)"], churn: 2 });
  assert.deepEqual(source.signals.sources, { guarded: "entry point guards (framework plugins)", effects: "the lang plugins' effects", sensitive: "default words: token, secret, cookie, password", churn: "Git: commits in the last 90 days" });
  assert.match(run(root, "survey", "--churn", "--section", "areas", "admin/rotate", "--limit", "5").stdout, /\nAREA {2}admin\/rotate {2}1 route · 3 files · called from 0 other files · PAL 0\/3\n[\s\S]*\n {2}signals {2}guarded 1 · http 1 · sensitive 1 · churn 4\n[\s\S]*\n {2}sensitive {2}1 name with a sensitive word \(default words: token, secret, cookie, password\): rotate\(api_token\)\n/, "the sensitive row prints, as the key promises");
});

test("006 [survey] sensitive replaces the default words; churn is left out unless asked, and without Git survey says so", (t) => {
  const root = repository(t, { ...RISK, "pal.toml": `${toml({ ...APP, frameworks: ["fastapi"] })}\n[survey]\nsensitive = ["note"]\n` });
  const [source] = json(root, "survey").sources;
  assert.equal(source.signals.sources.sensitive, "[survey] sensitive words: note");
  assert.equal(source.signals.sources.churn, null);
  assert.deepEqual(source.signals.modules.find((one: Json) => one.file === "@app/notes.py")?.sensitive, ["list_notes"]);
  assert.deepEqual(source.signals.modules.find((one: Json) => one.file === "@app/keys.py")?.sensitive, []);
  assert.match(run(root, "survey", "--section", "areas").stdout, /churn left out\.\n\s+See \(read from Git history\): pal-cli survey --churn/);
  assert.equal(json(root, "survey", "--churn").sources[0].signals.sources.churn_note, "no Git history here");
  assert.match(run(root, "survey", "--churn", "--section", "areas").stdout, /churn left out: no Git history here/);
});

test("009 one screen per section in the shared order, --section and --limit, and suggested first slices with their reasons", (t) => {
  const root = repository(t, RISK);
  const text = run(root, "survey").stdout;
  const order = ["ENTRY POINTS", "FILES", "HUBS", "UNTESTED", "UNREFERENCED", "NOT FOLLOWED", "NEXT"]
    .map((title) => text.indexOf(`\n${title}`)).filter((at) => at >= 0);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections in the shared order");
  assert.match(text, /^survey: [^\n]*\n\nLEFT TO YOU .*\n.*\n.*\n\nsource app\/ · python · fastapi\n {2}code +6 files \([^)]*\) · \d+ symbols\n/);
  assert.doesNotMatch(text, /\n(AREAS|STRUCTURE)/, "groupings PAL derives are printed on request");
  assert.match(text, /\nADOPTION {2}[^\n]*\n {2}See \(PAL files, refusals left, intents and proofs, slices\): pal-cli survey --section adoption\n/, "the overview's ADOPTION is two lines: the lens holds the slices");
  assert.match(run(root, "survey", "--section", "slices").stdout, /\nSUGGESTED FIRST SLICES \(/, "the slices are their lens's");
  const head = "SUGGESTED FIRST SLICES (a suggestion: you choose)\n"
    + "  This lens is for adopting PAL, choosing what to map first; to find where something is, read the areas, the entries or a view.\n"
    + "  It is not a statement of what matters most to the business.\n"
    + "  Order: as the adopt guide maps first, the most names with a sensitive word (sign-in, roles, secrets); then by kinds of risk signal, small (at most 12 files) and tested first, refusals, and how many files call into it.\n"
    + "  Refusals are where the code refuses; \"called from\" counts the other files with a certain call into its code; test files reach it within 3 certain calls (+N by name: only a name matches).\n"
    + "  How (the adopt guide): pal-cli docs workflow/adopt\n";
  const slices = run(root, "survey", "--section", "slices").stdout;
  assert.ok(slices.includes(`\n${head}  All 2 ranked slices are reached by no test.\n  1. admin/rotate (3 files): behind require_owner (runs first), http calls, 1 name with a sensitive word\n       1 name with a sensitive word: rotate(api_token)\n       files: app/admin.py, app/gates.py, app/keys.py\n  2. notes (2 files): as above\n       files: app/notes.py, app/public.py\n`), `a reason every slice has is said once; sensitive names are named\n${slices}`);
  assert.doesNotMatch(slices, /sign-in, roles and secrets first\)/, "the heading promises no order the list does not keep");
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.slices.map((slice: Json) => [slice.name, slice.signals]), [["admin/rotate", 3], ["notes", 0]]);
  const only = run(root, "survey", "--section", "slices", "--limit", "1").stdout;
  assert.equal(only, `survey: the whole workspace --section slices --limit 1\n\nsource app/ · python · fastapi\n\n${head}  1. admin/rotate (3 files): behind require_owner (runs first), http calls, 1 name with a sensitive word, no test reaches it\n       1 name with a sensitive word: rotate(api_token)\n       files: app/admin.py, app/gates.py, app/keys.py\n  … 1 more ranked.\n    List: pal-cli survey --section slices --limit 2\n\nNEXT  Open (back to the overview): pal-cli survey app\n      Open (a file, app/admin.py for example, the first file listed): pal-cli survey app/admin.py\n`);
  assert.equal(run(root, "survey", "--section", "nope").code, 2);
  assert.equal(run(root, "survey", "--limit", "0").code, 2);
});

/** One file serves two route families through local objects; HTTP tests call the routes by path. */
const TRIAL: Record<string, string> = {
  "pal.toml": toml({ ...APP, frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/accounts.py": "# pal-intent: same_error registering a taken email fails like an invalid one\nclass AccountStore:\n    def sign_in_user(self, email):\n        return email\n",
  "app/tasks.py": "class TaskStore:\n    def list_tasks(self, owner):\n        return []\n",
  "app/main.py": "from fastapi import FastAPI\nfrom .accounts import AccountStore\nfrom .tasks import TaskStore\n\n\ndef create_app():\n    app = FastAPI()\n    accounts = AccountStore()\n    tasks = TaskStore()\n\n    @app.post(\"/api/auth/login\")\n    def login(email: str):\n        return accounts.sign_in_user(email)\n\n    @app.post(\"/api/auth/logout\")\n    def logout(email: str):\n        return accounts.sign_in_user(email)\n\n    @app.get(\"/api/tasks/{owner}\")\n    def list_route(owner: str):\n        return tasks.list_tasks(owner)\n\n    @app.get(\"/api/tasks\")\n    def all_route():\n        return tasks.list_tasks(None)\n\n    return app\n",
  "tests/test_http.py": "def test_login(client):\n    assert client.post(\"/api/auth/login\", json={}).status_code == 200\n\n\ndef test_list(client):\n    assert client.get(f\"/api/tasks/{1}\").json() == []\n",
};

test("009 trial fixes: route families of one file, calls through local objects, tests by route path, markers, --section in JSON", (t) => {
  const root = repository(t, TRIAL);
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.areas.areas.map((area: Json) => [area.name, area.files[0].files, area.tests]), [
    ["api/auth", ["accounts.py", "main.py"], ["tests/test_http.py"]],
    ["api/tasks", ["main.py", "tasks.py"], ["tests/test_http.py"]],
  ], "a name only one method has is followed; a test calling the route's path reaches it");
  assert.deepEqual(source.markers, { intents: 1, anchors: 0, proofs: 0, without_pal: ["@app/accounts.py"], distinct_intents: 1 });
  assert.match(run(root, "survey", "--section", "adoption").stdout, /\nADOPTION {2}[^\n]*\n {2}PAL +no PAL file yet\n {2}intents +no intent in PAL yet; 1 `pal-intent:` marker, 0 anchors, 0 proof tags in tests\n/);
  assert.match(run(root, "survey", "--section", "files").stdout, /\n {2}app\/accounts\.py +\d+ +1 +\d+ +- \(1 intent\)/);
  const narrowed = json(root, "survey", "--section", "areas").sources[0];
  assert.deepEqual(Object.keys(narrowed).sort(), ["alias", "areas", "language", "path", "signals", "totals"]);
});

test("009 a component template's bindings use what they name: a Vue handler is no unreferenced code", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "javascript" }),
    "pal/": "",
    "src/App.vue": "<template>\n  <button @click=\"addTodo\">Add</button>\n</template>\n\n<script setup>\nfunction addTodo() {\n  return 1;\n}\n\nfunction unusedHelper() {\n  return 2;\n}\n</script>\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(names(source.unreferenced), ["unusedHelper"]);
});

test("009 round 2 fixes: a test reaching code through a local object or by a file path, and --section areas naming files and tests", (t) => {
  const root = repository(t, {
    ...TRIAL,
    "tests/test_store.py": "from app.tasks import TaskStore\n\n\ndef test_store():\n    store = TaskStore()\n    assert store.list_tasks(1) == []\n",
    "tests/test_load.py": "def test_load(server):\n    assert server.load_module(\"/app/accounts.py\")\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.areas.areas.map((area: Json) => [area.name, area.tests]), [
    ["api/auth", ["tests/test_http.py", "tests/test_load.py"]],
    ["api/tasks", ["tests/test_http.py", "tests/test_store.py"]],
  ]);
  const text = run(root, "survey", "--section", "areas", "api/auth", "--depth", "1").stdout;
  assert.match(text, /\n {2}files {2}2, 1 also in other areas, by how many of its 2 entries reach them \(its own files first in a row\)\n {4}reached by 2 of 2 +app\/accounts\.py, app\/main\.py \(2 areas\)\n {2}tests {2}2 test files: tests\/test_http\.py \(1\), tests\/test_load\.py \(1\)\n/);
});

test("035 deckot trial fixes: certain-only hub counts, unique area names, adoptable slices first, bootstrap coverage, empty sections, flat packages split", (t) => {
  // A flat package with no framework: one directory, in two families that call each other. STRUCTURE splits it.
  const flat: Record<string, string> = { "pal.toml": toml({ ...APP, bootstrap: "app/cli.py" }), "pal/": "", "app/cli.py": "def main():\n    return 1\n" };
  for (const family of ["config", "runner"]) for (let i = 0; i < 7; i++) {
    flat[`app/${family}_${i}.py`] = i === 0 ? `${Array.from({ length: 6 }, (_, j) => `from .${family}_${j + 1} import ${family}_${j + 1}`).join("\n")}\n\n\ndef ${family}_0():\n    return ${Array.from({ length: 6 }, (_, j) => `${family}_${j + 1}()`).join(" + ")}\n`
      : `def ${family}_${i}():\n    return ${i}\n`;
  }
  const root = repository(t, flat);
  run(root, "init", "--yes");
  const [source] = json(root, "survey").sources;
  assert.equal(source.areas.basis, "structure");
  assert.ok(source.areas.areas.length >= 2, `a flat package splits: ${source.areas.areas.map((area: Json) => area.name).join(" | ")}`);
  assert.ok(source.areas.areas.some((area: Json) => area.name.includes("config_0")) && source.areas.areas.some((area: Json) => area.name.includes("runner_0")));
  assert.equal(new Set(source.areas.areas.map((area: Json) => area.name)).size, source.areas.areas.length, "area names are unique");
  assert.equal(source.covered_only_bootstrap, true);
  assert.match(run(root, "survey", "--section", "adoption").stdout, /\n {2}PAL +no PAL file yet \(only the bootstrap\)/);
  assert.match(run(root, "survey", "--section", "files", "--limit", "20").stdout, /\n {2}app\/cli\.py +\d+ +0 +bootstrap/);
  assert.match(run(root, "survey", "--section", "owners").stdout, /OWNERS {2}none named: list the code the project names as canonical in pal\.toml/);
});

test("035 area hub counts and slices count certain callers only, and a large or untested area ranks after a small tested one", (t) => {
  const root = repository(t, TRIAL);
  const [source] = json(root, "survey").sources;
  for (const area of source.areas.areas) for (const hub of area.hubs) {
    const certain = source.hubs.find((one: Json) => one.symbol === hub.symbol)?.certain ?? 0;
    assert.equal(hub.certain, certain, `${hub.symbol}: an area counts certain callers only`);
  }
  assert.deepEqual(source.slices.map((slice: Json) => [slice.name, slice.adoptable, slice.files]), [["api/auth", true, 2], ["api/tasks", true, 2]]);
});

/** A three-file cycle (a → b → c → a) under two control files (x, y), over one shared file (s). */
const LAYERED: Record<string, string> = {
  "pal.toml": toml(APP),
  "pal/": "",
  "app/s.py": "def base():\n    return 1\n",
  "app/a.py": "from .b import bee\n\n\ndef ay():\n    return bee()\n",
  "app/b.py": "from .c import see\n\n\ndef bee():\n    return see()\n",
  "app/c.py": "from .s import base\n\n\ndef see():\n    from .a import ay\n    return base() + (0 if ay else 1)\n",
  "app/x.py": "from .a import ay\n\n\ndef ex():\n    return ay()\n",
  "app/y.py": "from .a import ay\n\n\ndef why():\n    return ay()\n",
};

test("036 structure: a cycle under two control files over a shared file gives core, control, shared, levels 0-2 and the propagation cost", (t) => {
  const root = repository(t, LAYERED);
  const { structure } = json(root, "survey").sources[0];
  assert.equal(structure.basis, "core-periphery");
  assert.deepEqual(structure.cycles, [{ files: ["@app/a.py", "@app/b.py", "@app/c.py"], local_imports: [{ file: "@app/c.py", line: 5 }],
    loop: [{ file: "@app/a.py", line: 1, kind: "import", to: "@app/b.py" }, { file: "@app/b.py", line: 1, kind: "import", to: "@app/c.py" }, { file: "@app/c.py", line: 5, kind: "import", to: "@app/a.py", inside: true }] }],
  "c's import of a is inside see(); the loop is written as its imports, path:line");
  assert.deepEqual(structure.levels, [{ level: 0, files: ["@app/s.py"] }, { level: 1, files: ["@app/a.py", "@app/b.py", "@app/c.py"] }, { level: 2, files: ["@app/x.py", "@app/y.py"] }]);
  assert.deepEqual(structure.roles["@app/a.py"], { role: "core", level: 1, vfi: 5, vfo: 4 });
  assert.deepEqual(structure.roles["@app/s.py"], { role: "shared", level: 0, vfi: 6, vfo: 1 });
  assert.deepEqual(structure.roles["@app/x.py"], { role: "control", level: 2, vfi: 1, vfo: 5 });
  assert.equal(structure.propagation_cost, (1 + 3 * 4 + 2 * 5) / 36, "sum of fan-out over n squared");
  assert.deepEqual(structure.split, { vfi: 5, vfo: 4 });
  const text = run(root, "survey", "--section", "structure").stdout;
  assert.match(text, /STRUCTURE \(6 files · \d+ edges; core-periphery: the largest cycle holds 3 of 6 files; propagation cost 64%\)\n/);
  // Reach and reached by count other files here as on every screen: a file does not count itself (one number per fact).
  assert.match(text, /\n {2}control +2 files\n {8}reach at least the core's 3 other files, reached by fewer than the core's 4\n {4}levels +1 +files per level, the deepest first: 2: 2\n {8}List \(each level with its files\): pal-cli survey --section structure --limit 1\n {2}core +3 files +a cycle of 3, each reaches 3 other files, reached by 4:\n {8}app\/a\.py\n {8}app\/b\.py\n {8}app\/c\.py\n {2}shared +1 file\n {8}reached by at least the core's 4 other files, reach fewer than the core's 3\n {4}app\/s\.py +reached by 5 \(83%\) +base 1\n {2}periphery 0 files · isolated 0 files/);
  assert.equal(json(root, "survey", "--section", "structure").sources[0].structure.files, 6, "--section structure keeps the structure in JSON");
});

test("036 structure: a pure hierarchy splits roles at the median, and files with no edge are isolated", (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/util.py": "def helper():\n    return 1\n",
    "app/one.py": "from .util import helper\n\n\ndef first():\n    return helper()\n",
    "app/two.py": "from .util import helper\n\n\ndef second():\n    return helper()\n",
    "app/top.py": "from .one import first\nfrom .two import second\n\n\ndef main():\n    return first() + second()\n",
    "app/alone.py": "def alone():\n    return 0\n",
  });
  const { structure } = json(root, "survey").sources[0];
  assert.equal(structure.basis, "median");
  assert.deepEqual(structure.cycles, []);
  assert.deepEqual(structure.isolated, ["@app/alone.py"]);
  assert.deepEqual(Object.fromEntries(Object.entries(structure.roles).map(([file, one]: [string, Json]) => [file, one.role])),
    { "@app/one.py": "periphery", "@app/top.py": "control", "@app/two.py": "periphery", "@app/util.py": "shared" });
  assert.match(run(root, "survey", "--section", "structure").stdout, /STRUCTURE \(5 files · 4 edges; a hierarchy: no cycle holds 5% of the files, so roles split at the median reach and fan-in; propagation cost \d+%\)/);
});

test("036 areas: two route groups sharing one helper give two areas and one shared file, with no tuned constant left", (t) => {
  const root = repository(t, AREAS);
  const { areas, structure } = json(root, "survey").sources[0];
  assert.deepEqual(areas.areas.map((area: Json) => [area.name, area.uses]), [["billing", ["@app/audit.py"]], ["acct/login", ["@app/audit.py"]], ["audit", []]]);
  assert.equal(structure.roles["@app/audit.py"].role, "shared");
  assert.ok(areas.areas.filter((area: Json) => area.entries.length).every((area: Json) => !area.files.some((dir: Json) => dir.files.includes("audit.py"))), "the walk stops at the shared file");
  const source = readFileSync(fileURLToPath(new URL("../../../src/engine/survey-areas.ts", import.meta.url)), "utf8");
  for (const name of ["SHARED_SHARE", "MERGE_OVERLAP", "SPLIT_FILES"]) assert.ok(!source.includes(name), `${name} is gone`);
  assert.doesNotMatch(source, /export const [A-Z_]+ = [\d.]+/, "no numeric constant in areas");
});

test("036 containers: an npm workspace of two packages, one using the other, gives two containers, the dependency declared and seen, and a bin entry", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "ws", pal: "pal", path: "packages", language: "typescript" }),
    "pal/": "",
    "package.json": JSON.stringify({ name: "ws", private: true, workspaces: ["packages/*"] }),
    "packages/a/package.json": JSON.stringify({ name: "a", bin: { tool: "src/cli.ts" }, dependencies: { b: "*", leftpad: "1" } }),
    "packages/a/src/cli.ts": "import { greet } from \"../../b/src/lib\";\n\nexport function run(): string {\n  return greet(\"x\");\n}\n",
    "packages/b/package.json": JSON.stringify({ name: "b" }),
    "packages/b/src/lib.ts": "export function greet(name: string): string {\n  return name;\n}\n",
  });
  const output = json(root, "survey");
  const [source] = output.sources;
  assert.deepEqual(source.containers.map((one: Json) => [one.name, one.manifest, one.files, one.uses]), [
    ["a", "packages/a/package.json", 1, [{ container: "b", declared: true, seen: 1 }]],
    ["b", "packages/b/package.json", 1, []],
  ]);
  assert.ok(source.containers.every((one: Json) => typeof one.propagation_cost === "number"), "propagation cost per container");
  assert.deepEqual(source.entry_points.map((entry: Json) => [entry.kind, entry.label, entry.handler, entry.file]), [["command", "tool (package.json)", "@ws/a/src/cli::(module)", "@ws/a/src/cli.ts"]]);
  assert.deepEqual(json(root, "survey", "--section", "containers").containers.map((one: Json) => [one.name, one.dir, one.member_of ?? null]), [["ws", ".", null], ["a", "packages/a", "package.json"], ["b", "packages/b", "package.json"]]);
  const text = run(root, "survey", "--section", "containers").stdout;
  assert.match(text, /\nWORKSPACE \(3 containers, from the manifests the language plugins declare\)\n/);
  assert.match(text, /\nCONTAINERS \(2, from the manifests the language plugins declare\)\n {2}a +packages\/a\/package\.json +1 file +uses b \(declared, seen 1\) +command tool\n/);
});

test("036 containers: a pyproject [project.scripts] entry is a command entry that resolves to its function", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "app", pal: "pal", path: "src", language: "python" }),
    "pal/": "",
    "pyproject.toml": "[project]\nname = \"tool\"\ndependencies = [\"httpx>=0.27\"]\n\n[project.scripts]\ntool = \"tool.cli:main\"\n",
    "src/tool/__init__.py": "",
    "src/tool/cli.py": "def main():\n    return 0\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.containers.map((one: Json) => [one.name, one.manifest, one.entries]), [["tool", "pyproject.toml", [{ kind: "command", name: "tool", target: "tool.cli:main", file: "@app/tool/cli.py", handler: "@app/tool/cli::main" }]]]);
  assert.deepEqual(source.entry_points.map((entry: Json) => [entry.kind, entry.label, entry.handler]), [["command", "tool (pyproject.toml)", "@app/tool/cli::main"]]);
  assert.ok(!source.unreferenced.some((one: Json) => one.symbol === "@app/tool/cli::main"), "a declared program is no unreferenced code");
});

test("036 turn 3: a definition passed by name in its own file is used, the bootstrap's top level is an entry, empty sections say so in one line", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, bootstrap: "app/main.py" }),
    "pal/": "",
    "app/__init__.py": "",
    "app/actions.py": "def listing():\n    return []\n\n\ndef register(table):\n    return table\n\n\nTABLE = register({\"list\": listing})\n",
    "app/main.py": "from .actions import TABLE\n\n\ndef start():\n    return TABLE\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.unreferenced.map((item: Json) => item.symbol), [], "listing is passed as a value; start is the bootstrap's own code");
  assert.equal(source.no_callers.entry, 1);
  const text = run(root, "survey").stdout;
  assert.match(text, /\n {2}entries +unknown: no framework is named/, "unknown entries are said once, in the overview");
  assert.doesNotMatch(text, /\nENTRY POINTS /);
  assert.match(text, /\nLENSES {2}9 [^\n]*\n {2}entry-points +unknown [^\n]*\n {2}refusals +0 [^\n]*\n {2}untested +unknown [^\n]*\n {2}unreferenced +0 [^\n]*\n {2}not-followed +0 [^\n]*\n {2}hubs +0 [^\n]*\n {2}areas +\d+ [^\n]*\n {2}slices +\d+ /, "one caller is no hub; the lenses say what is empty");
  assert.match(text, /\n {2}tests +none configured \(tests = \[\] in pal\.toml\), so what is untested is unknown\n/);
  assert.doesNotMatch(text, /\nUNTESTED /);
  assert.match(run(root, "survey", "--section", "untested").stdout, /\nUNTESTED {2}unknown: no tests configured/);
});

test("037 turn 4: a member of what a function returns matches by name, so it is no unreferenced code", (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP),
    "pal/": "",
    "app/__init__.py": "",
    "app/service.py": "class Pairings:\n    def deny(self, code):\n        return code\n\n    def unused(self):\n        return 0\n",
    "app/routes.py": "from .service import Pairings\n\n\ndef service(request):\n    return request.app.state.pairings\n\n\ndef deny(request):\n    return service(request).deny(1)\n\n\ndef make():\n    return Pairings()\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(names(source.unreferenced).filter((name: string) => name.startsWith("Pairings")), ["Pairings.unused"], "deny is called through service(request)");
  const refs = run(root, "internal", "refs", "app/service.py::Pairings.deny").stdout;
  assert.match(refs, /app\/routes\.py::deny · name-only/);
});

test("037 turn 4: a TypeScript re-export uses the file it names", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "relay", pal: "pal", path: "src", language: "typescript" }),
    "pal/": "",
    "src/index.ts": "export { Relay } from \"./relay\";\nexport * from \"./types\";\n",
    "src/relay.ts": "export class Relay {\n  run(): number {\n    return 1;\n  }\n}\n",
    "src/types.ts": "export function kind(): string {\n  return \"relay\";\n}\n",
  });
  const [source] = json(root, "survey").sources;
  const usedBy = Object.fromEntries(source.files.map((file: Json) => [file.file, file.used_by]));
  assert.deepEqual(usedBy["src/relay.ts"], ["src/index.ts"]);
  assert.deepEqual(usedBy["src/types.ts"], ["src/index.ts"]);
  assert.ok(!names(source.unreferenced).includes("Relay"), "the class the index re-exports is used");
});

test("037 turn 4: areas follow a component imported whole; containers list a source under its nearest manifest", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "javascript" }),
    "pal/": "",
    "package.json": "{\"name\": \"root\"}\n",
    "src/package.json": "{\"name\": \"web\"}\n",
    "src/main.js": "import App from \"./App.vue\";\nexport const app = App;\n",
    "src/App.vue": "<template>\n  <ExportButton />\n</template>\n\n<script setup>\nimport ExportButton from \"./ExportButton.vue\";\nfunction load() {\n  return 1;\n}\n</script>\n",
    "src/ExportButton.vue": "<template>\n  <a :href=\"link()\">Export</a>\n</template>\n\n<script setup>\nfunction link() {\n  return \"/export\";\n}\n</script>\n",
  });
  const [source] = json(root, "survey").sources;
  const inAreas = new Set(source.areas.areas.flatMap((area: Json) => area.files.flatMap((dir: Json) => dir.files)));
  assert.ok(inAreas.has("ExportButton.vue"), "the button App.vue imports is in an area");
  const containers = json(root, "survey", "--section", "containers").containers;
  assert.deepEqual(containers.map((one: Json) => [one.name, one.sources]), [["root", []], ["web", ["@web"]]].sort());
});

test("037 turn 4: the default layout drops empty columns, shares one line for empty sections, points to the column docs, warns on --churn without Git", (t) => {
  const root = repository(t, {
    ...HUBS,
  });
  const text = run(root, "survey").stdout;
  assert.match(text, /\n {2}FILE +LINES +USED BY\n/, "no PAL and no library calls: those columns are left out");
  assert.match(text, /\nLENSES {2}9 {2}\(each across the files[^\n]*\n(?: {2}[a-z-]+ +(?:\d+|unknown) {2}[^\n]*\n){9} {2}See \(one lens across the files, the hubs for example\): pal-cli survey --section hubs\n/, "a source with no parts: across its files");
  assert.doesNotMatch(text, /RUNS FIRST|EFFECT CALLS|ENTRY POINTS|\nKEY\n/, "no column key on every run: docs survey explains them");
  assert.match(text, /^survey: the whole workspace\n\nLEFT TO YOU {2}survey reads the code and runs nothing; these are yours:\n {13}your task's words · guard clauses inside a handler · code a registry or a string calls\n {13}How \(survey reads the code\): pal-cli docs survey\n\nsource /);
  assert.doesNotMatch(text, /pal-cli status/, "before adoption status has nothing to say");
  assert.match(text, /\n {6}How \(adoption: no PAL file yet; to start from a slice\): pal-cli docs workflow\/adopt$/m);
  const churn = run(root, "survey", "--churn");
  assert.match(churn.stdout, /\nwarning --churn: no Git history here, so churn is left out\n$/);
});

test("037 turn 5: a method called through what a variable holds matches by name; --section files names users and tests; status points to adoption", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/test_*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/service.py": "class Revocations:\n    def retry(self):\n        return 1\n",
    "app/main.py": "from .service import Revocations\n\n\nclass State:\n    pass\n\n\napp = State()\napp.revocations = Revocations()\n\n\ndef start():\n    return app.revocations.retry()\n",
    "tests/test_service.py": "from app.service import Revocations\n\n\ndef test_retry():\n    assert Revocations().retry() == 1\n",
  });
  const [source] = json(root, "survey").sources;
  assert.ok(!names(source.unreferenced).includes("Revocations.retry"), "app.revocations.retry() matches retry by name");
  const files = run(root, "survey", "--section", "files").stdout;
  assert.match(files, /\n {2}app\/service\.py +\d+ +1 +1\n {6}used by {2}app\/main\.py\n {6}tests {4}tests\/test_service\.py\n/);
  assert.match(run(root, "status").stdout, /No PAL file yet beyond the bootstrap\.\n\s+See \(the code, mapped\): pal-cli survey\n {2}How \(to start\): pal-cli docs workflow\/adopt\n/);
});

test("037 turn 7: a name built from a class is typed in its function and in functions inside it; an import follows a package's re-export", (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP),
    "pal/": "",
    "app/__init__.py": "",
    "app/stores/__init__.py": "from .auth import AuthStore\n",
    "app/stores/auth.py": "class AuthStore:\n    def verify(self, token):\n        return token\n\n    def unused(self):\n        return 0\n",
    "app/main.py": "from app.stores import AuthStore\n\n\ndef create_app(path):\n    auth = AuthStore(path)\n\n    def login(token):\n        return auth.verify(token)\n\n    return login\n",
  });
  const refs = run(root, "internal", "refs", "app/stores/auth.py::AuthStore.verify").stdout;
  assert.match(refs, /app\/main\.py::create_app\.login · certain/, "auth = AuthStore(path) types auth inside login too");
  const [source] = json(root, "survey").sources;
  assert.deepEqual(names(source.unreferenced).filter((name: string) => name.startsWith("AuthStore")), ["AuthStore.unused"]);
  assert.equal(source.test_reach.depth, 3);
});


test("037 turn 8: a test helper's calls are the test's; a file named by its path in a string is used; slices lead before adoption", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["app/tests/test_*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/main.py": "from pathlib import Path\n\n\ndef create_app(secret):\n    return secret\n\n\ndef child():\n    return str(Path(__file__).with_name(\"worker.py\"))\n",
    "app/worker.py": "print(1)\n",
    "app/tests/__init__.py": "",
    "app/tests/helpers.py": "from app.main import create_app\n\n\ndef make_app():\n    return create_app(\"x\")\n",
    "app/tests/test_main.py": "from app.tests.helpers import make_app\n\n\ndef test_app():\n    assert make_app() == \"x\"\n",
  });
  const [source] = json(root, "survey").sources;
  const byFile = Object.fromEntries(source.files.map((file: Json) => [file.file, file]));
  assert.deepEqual(byFile["app/main.py"].tests, ["app/tests/test_main.py"], "the test reaches create_app through its helper");
  assert.deepEqual(byFile["app/worker.py"].used_by, ["app/main.py"], "with_name(\"worker.py\") names the file");
  assert.doesNotMatch(run(root, "survey").stdout, /\nSUGGESTED FIRST SLICES/, "one slice says nothing a source's map does not: shown with two or more");
  assert.match(run(root, "survey", "--section", "slices").stdout, /\n {2}1\. [^\n]+\n {7}1 name with a sensitive word: create_app\(secret\)/, "the sensitive names are in the lens");
});

test("037 turn 8: --section files lists each raise with its line and function; FILES counts them", (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP),
    "pal/": "",
    "app/__init__.py": "",
    "app/devices.py": "class Refused(Exception):\n    pass\n\n\ndef submit(device):\n    if device.get(\"archived\"):\n        raise Refused(\"device_archived\")\n    return device\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.files.find((file: Json) => file.file === "app/devices.py").raises, [{ line: 7, text: "raise Refused(\"device_archived\")", in: "submit" }]);
  assert.match(run(root, "survey").stdout, /\n {2}FILE +LINES +USED BY +REFUSALS\n {2}app\/devices\.py +\d+ +0 +1\n/);
  assert.match(run(root, "survey", "--section", "files").stdout, /\n {6}refusals +7 +submit +raise Refused\("device_archived"\)\n/);
});

test("038 turn 10: the PAL line names where PAL and the code differ; files name the test functions that call them; a middleware row says it once", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
    "pal/service.py.pal": "routine charge(order)\n  !! [positive] a charge is never negative\nroutine refund(order)\n",
    "app/__init__.py": "",
    "app/service.py": "def charge(order):\n    # pal-intent: positive\n    if order < 0:\n        raise ValueError(\"negative\")\n    return order\n",
    "app/main.py": "from fastapi import FastAPI\nfrom . import service\n\napp = FastAPI()\n\n\n@app.middleware(\"http\")\nasync def stamp(request, call_next):\n    return await call_next(request)\n\n\n@app.get(\"/pay\")\ndef pay():\n    return service.charge(1)\n",
    "tests/test_service.py": "from app import service\n\n\ndef test_charge():\n    assert service.charge(1) == 1\n\n\ndef test_other():\n    assert True\n",
  });
  const [source] = json(root, "survey").sources;
  assert.ok(source.pal_differs.some((one: Json) => one.kind === "decl_missing" && one.count === 1), "refund is declared in PAL, not in the code");
  assert.deepEqual(source.unproven, ["positive"]);
  const text = run(root, "survey", "--section", "adoption").stdout;
  assert.match(text, /\n {2}intents +[^\n]*; 1 with no proof case \(\[positive\]\); differs from the code: [^\n]*1 declared in PAL, not in the code \(refund\)[^\n]*\n {4}See \(each; status also records the code baselines it has not seen before\):\n? *pal-cli status\n/);
  const service = source.files.find((file: Json) => file.file === "service.py" || file.file.endsWith("app/service.py"));
  assert.ok(service.test_functions.some((unit: string) => unit.endsWith("test_service.py::test_charge")) && !service.test_functions.some((unit: string) => unit.endsWith("::test_other")));
  assert.match(run(root, "survey", "--section", "files").raw, /\n {6}called by test \(1 test function in 1 test file, each calling its code directly\):\n {8}tests\/test_service\.py:\d+\n {10}test_charge\n/);
  const entries = run(root, "survey", "--section", "entry-points").stdout;
  assert.match(entries, /\n +\d+ +middleware +http middleware +stamp/);
  assert.doesNotMatch(entries, /http middleware stamp/, "the handler's name is not repeated in the entry");
  assert.match(run(root, "docs", "survey").stdout, /WHAT SURVEY DOES NOT MAP: FILL IT IN YOURSELF\n {2}How sources connect\./);
});

test("039 turn 10: context counts certain users over all of them; refs shows the one row a default limit would cut; capture puts a span over a repeated stage on that stage, and status agrees", (t) => {
  const callers = Array.from({ length: 6 }, (_, index) => `def caller_${index}():\n    return audit.record(${index})\n`).join("\n\n");
  const root = repository(t, {
    "pal.toml": toml(APP),
    "pal/": "",
    "app/__init__.py": "",
    "app/audit.py": "def record(event):\n    return event\n",
    "app/callers.py": `from . import audit\n\n\n${callers}`,
    "app/codec.py": "def unb64(text):\n    return text\n\n\ndef b64(text):\n    return text\n\n\ndef proof(raw, key):\n    claims = unb64(raw)\n    # pal-intent: bound a proof names this key\n    if claims != key:\n        raise ValueError(\"wrong key\")\n    expected = unb64(key)\n    # /pal-intent: bound\n    return b64(expected)\n",
  });
  const refs = run(root, "internal", "refs", "app/audit.py::record").stdout;
  assert.match(refs, /UP \(6 of 6 users\)/, "six callers, a default of five: the sixth is shown, not cut");
  assert.match(run(root, "context", "app/audit.py::record").stdout, /\nCALLERS 6 users: 6 in code \(1 file\), 0 in tests\n/, "all six are users, each listed");
  const capture = run(root, "capture", "app/codec.py");
  assert.equal(capture.code, 0, capture.stderr);
  assert.match(capture.stdout, /\+ {4}\| \.\.\.\n *\+ {4}!! \[bound\] a proof names this key\n *\+ {4}\| unb64\(key\)\n */, "on the second unb64, the stage in the span");
  const token = /--snapshot ([0-9a-f]+)/.exec(capture.stdout)![1]!;
  assert.equal(run(root, "capture", "app/codec.py", "--apply", "--snapshot", token).code, 0);
  assert.match(run(root, "status").stdout, /Map and code agree|; no map problems/, "the second call is the second stage: the marker agrees");
  assert.match(run(root, "context", "app/codec.py:14").stdout, /\n {8}> unb64 +implemented +app\/codec\.py:14 /, "context maps the second stage to the second call");
});

test("040 turn 11: entries list their tests and the raises they reach; a name match is no start for test reach; a global like fetch is an effect", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/service.py": "from . import audit\n\n\ndef charge(order):\n    if order < 0:\n        raise ValueError(\"negative\")\n    return audit.record(order)\n",
    "app/audit.py": "def record(event):\n    return event\n",
    "app/worker.py": "from . import audit\n\n\nclass Worker:\n    def start(self):\n        return audit.record(1)\n",
    "app/main.py": "from fastapi import FastAPI\nfrom . import service\n\napp = FastAPI()\n\n\n@app.get(\"/pay\")\ndef pay():\n    return service.charge(1)\n",
    "tests/test_pay.py": "from app import main\n\n\ndef test_pay():\n    assert main.pay() == 1\n",
    "tests/test_site.py": "def test_site(site):\n    site.start()\n",
  });
  const [source] = json(root, "survey").sources;
  const pay = source.entry_points.find((entry: Json) => entry.label.endsWith("/pay"));
  assert.ok(pay.tests.some((test: string) => test.endsWith("test_pay.py")));
  assert.deepEqual(pay.raises.map((one: Json) => [one.line, one.in]), [[6, "charge"]], "the raise in what the handler calls");
  assert.match(run(root, "survey", "--section", "entry-points", "--details").stdout, /\n {2}BY ENTRY {2}tests that reach it · refusals it can reach within 3 certain calls, each listed[^\n]*\n {4}app\/main\.py:\d+ +GET \/pay\n {8}tests: tests\/test_pay\.py\n {8}app\/service\.py:6 +charge +raise ValueError\("negative"\)\n/);
  assert.match(run(root, "survey", "--section", "entry-points").stdout, /\n {4}app\/main\.py:\d+ +GET \/pay\n {8}tests: tests\/test_pay\.py\n {8}refuses: 1 within 3 certain calls\n/);
  const audit = source.files.find((file: Json) => file.file.endsWith("audit.py"));
  assert.ok(!audit.tests.some((test: string) => test.endsWith("test_site.py")), "site.start() matches Worker.start by name only: nothing it calls is reached");
});

test("040 turn 11: a call to a global the language plugin lists (fetch) is an effect call", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "javascript" }),
    "pal/": "",
    "src/api.js": "export async function load() {\n  return fetch(\"/api/todos\");\n}\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.files[0].effects, { fetch: [2] });
  assert.match(run(root, "survey", "--section", "files").stdout, / {2}FILE [^\n]*EFFECT CALLS\n {2}src\/api\.js +[^\n]*fetch\n/);
});

test("041 turn 12: a guard's raises are listed once; an entry says which calls it could not follow; effects follow the plugin's category order; a fixture is no test function", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/store.py": "import os\nimport sqlite3\n\n\ndef path():\n    return os.environ.get(\"DB\")\n\n\nclass Store:\n    def connect(self):\n        return sqlite3.connect(path())\n",
    "app/main.py": "from fastapi import Depends, FastAPI, HTTPException\nfrom .store import Store\n\napp = FastAPI()\n\n\ndef user():\n    raise HTTPException(401, \"sign in\")\n\n\ndef service():\n    return Store()\n\n\n@app.get(\"/a\")\ndef a(who=Depends(user)):\n    return service().connect()\n\n\n@app.get(\"/b\")\ndef b(who=Depends(user)):\n    return Store().connect()\n",
    "tests/test_store.py": "import pytest\nfrom app.store import Store, path\n\n\n@pytest.fixture\ndef db():\n    return path()\n\n\ndef test_connect(db):\n    assert path()\n",
  });
  const [source] = json(root, "survey").sources;
  assert.deepEqual(source.guard_raises.map((one: Json) => [one.guard.split("::").at(-1), one.raises.length]), [["user", 1]]);
  const a = source.entry_points.find((entry: Json) => entry.label.endsWith("/a"));
  assert.equal(a.raises, undefined, "the guard's raise is not repeated under the entry");
  assert.equal(a.name_only_calls, 1, "service().connect() matches by name only");
  const text = run(root, "survey", "--section", "entry-points").stdout;
  // Counted by call site, as calls counts them, with the command that says what PAL knows of each.
  assert.match(text, /GET \/a\n\s+no test reaches it\n\s+not followed: 1 call by name only\.\n\s+List \(each with what PAL knows\): pal-cli calls app\/main\.py::a\n/);
  assert.match(text, /\n {2}GUARDS {2}the refusals each RUNS FIRST dependency can reach\n {4}user {2}refuses: 1 refusal within 3 certain calls\n/);
  const file = source.files.find((one: Json) => one.file.endsWith("store.py"));
  assert.deepEqual(Object.keys(file.effects), ["sqlite3", "os"], "database before system, as the plugin lists them");
  assert.deepEqual(file.test_functions, [file.test_functions.find((unit: string) => unit.endsWith("::test_connect"))].filter(Boolean), "the fixture db is no test function");
});

test("042 turn 14: FILES says tests that reach a file by a name match only; refs down counts built-in-name matches instead of listing them", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/store.py": "class Store:\n    def get(self, key):\n        return key\n\n    def lookup_by_code(self, code):\n        return code\n",
    "app/use.py": "def read(headers):\n    return headers.get(\"id\")\n",
    "tests/test_store.py": "def test_lookup(store):\n    assert store.lookup_by_code(2) == 2\n",
  });
  assert.match(run(root, "survey", "--section", "files").stdout, /\n {2}app\/store\.py +\d+ +\d+ +0 \(\+1 by name\)/);
  const down = run(root, "internal", "refs", "app/use.py::read").stdout;
  assert.match(down, /DOWN \(no dependencies found but name-only matches on a name built-in types also have, left out below\)\n {2}1 name-only site on a name built-in types also have left out \(1 dependency has no other\): the object may be a built-in one\n {2}List \(with them\): pal-cli refs app\/use\.py::read --with-name-only\n/);
  assert.match(run(root, "internal", "refs", "app/store.py::Store.get").stdout, /UP \(no users found but name-only matches on a name built-in types also have, left out below\)\n {2}1 name-only site/, "up counts it");
  assert.match(run(root, "internal", "refs", "app/store.py::Store.get", "--with-name-only").stdout, /UP \(1 of 1 user · 0 certain, 1 name-only \(1 of them on a name built-in types also have/, "and lists it on request");
});

test("043 turn 15: init names the project from its manifest; entries a program declares are counted when a framework's are unknown; a site that registers a definition is said apart from a string", (t) => {
  const root = repository(t, {
    "pyproject.toml": "[project]\nname = \"toolbox\"\n[project.scripts]\ntoolbox = \"app.cli:main\"\n",
    "app/__init__.py": "",
    "app/cli.py": "import sys\n\n\ndef main():\n    return run(sys.argv)\n\n\ndef run(args):\n    return 0\n\n\nif __name__ == \"__main__\":\n    main()\n",
    "app/hooks.py": "from .registry import registry\n\n\n@registry.register\ndef cached():\n    return 1\n",
    "app/registry.py": "class Registry:\n    def register(self, fn):\n        return fn\n\n\nregistry = Registry()\n",
  });
  const init = run(root, "init");
  assert.match(init.stdout + init.stderr, /\[project\]\n {2}name = "toolbox"\n/, "the manifest's name, not the folder's");
  assert.equal(run(root, "init", "--yes").code, 0);
  const text = run(root, "survey").stdout;
  assert.match(text, /\n {2}entries +1 entry from the code and its manifests; a framework's are unknown: no framework is named/);
  assert.match(run(root, "survey", "--section", "not-followed").stdout, /\n +4 +app\/hooks\.py::cached +what decorates it +@registry\.register\n/, "the plugin's target capture, not an @ in core");
});

test("044 turn 15: a test helper's request reaches the route; a raise names the tests that hold its code or message; slices count raises and certain tests; refs splits cut callers into code and tests", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, frameworks: ["fastapi"], tests: ["app/tests/test_*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/main.py": "from fastapi import FastAPI, HTTPException\n\napp = FastAPI()\n\n\n@app.post(\"/api/accounts\")\ndef register(email: str):\n    if not email:\n        raise HTTPException(status_code=409, detail=\"Unable to create account\")\n    return email\n",
    "app/tests/__init__.py": "",
    "app/tests/helpers.py": "def signed_in(client):\n    return client.post(\"/api/accounts\", json={})\n",
    "app/tests/test_flow.py": "from app.tests.helpers import signed_in\n\n\ndef test_flow(client):\n    assert signed_in(client).status_code == 409\n",
  });
  const entries = run(root, "survey", "--section", "entry-points").stdout;
  assert.match(entries, /POST \/api\/accounts\n\s+tests: app\/tests\/test_flow\.py/, "through the helper's request by path");
  const raises = run(root, "survey", "--section", "refusals").stdout;
  assert.match(raises, /\n {4}\S+:9 {2}in register\n {8}raise HTTPException\(status_code=409, detail="Unable to create account"\)\n {8}entries reaching it \(1\): POST \/api\/accounts\n {8}tests holding it: app\/tests\/test_flow\.py \(its code, not its message\)\n/, "409 in a test that reaches it: its code only");
  const slices = run(root, "survey", "--section", "slices").stdout;
  assert.match(slices, /1 refusal, /);
});

test("044 turn 15: refs names cut callers in code apart from cut tests", (t) => {
  const callers = Array.from({ length: 7 }, (_, index) => `def caller_${index}():\n    return audit.record(${index})\n`).join("\n\n");
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/audit.py": "def record(event):\n    return event\n",
    "app/callers.py": `from . import audit\n\n\n${callers}`,
    "tests/test_audit.py": "from app import audit\n\n\ndef test_record():\n    assert audit.record(1) == 1\n",
  });
  assert.match(run(root, "internal", "refs", "app/audit.py::record").stdout, /\n {2}omitted, by file \(how many symbols each\): in code files: app\/callers\.py \d+; in test files: \S*test_audit\.py 1\n/);
});

test("045 turn 16: files list the environment variables they read; a raise of the source's own class names the test that holds it; hubs called from one file only leave the default", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/limits.py": "import os\n\n\nclass Limited(Exception):\n    pass\n\n\ndef check(count):\n    if count > int(os.getenv(\"MAX_TRIES\", \"3\")):\n        raise Limited()\n    return _ok(count) and _ok(count)\n\n\ndef again(count):\n    return _ok(count)\n\n\ndef _ok(count):\n    return count >= 0\n",
    "tests/test_limits.py": "import pytest\nfrom app.limits import Limited, check\n\n\ndef test_limited():\n    with pytest.raises(Limited):\n        check(9)\n",
  });
  const files = run(root, "survey", "--section", "files").stdout;
  assert.match(files, /\n {6}environment \(variables it reads by name\): MAX_TRIES at app\/limits\.py:9\n/);
  assert.match(run(root, "survey", "--section", "refusals").stdout, /\n {4}\S+:10 {2}in check\n {8}raise Limited\(\)\n {8}tests holding it: tests\/test_limits\.py\n/, "the class it raises, in a test that reaches it");
  const text = run(root, "survey").stdout;
  assert.match(text, /\nLENSES {2}\d+ [^\n]*\n(?: {2}[^\n]*\n)*? {2}hubs +1 {2}/);
  assert.match(run(root, "survey", "--section", "hubs").stdout, /\n +18 +app\/limits\.py::_ok +2 +1\n/);
});

test("046 turn 17: refs says which calls pass each optional parameter; FILES shows churn with --churn; raises say what a dash means", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }),
    "pal/": "",
    "app/__init__.py": "",
    "app/service.py": "def inspect(device, parameters=None, expected=None):\n    if expected is not None and expected != device:\n        raise ValueError(\"definition changed\")\n    return device\n",
    "app/routes.py": "from .service import inspect\n\n\ndef route(device):\n    return inspect(device, {})\n",
    "app/actions.py": "from .service import inspect\n\n\ndef act(device, generation):\n    return inspect(device, parameters={}, expected=generation)\n",
  });
  const refs = run(root, "internal", "refs", "app/service.py::inspect").stdout;
  assert.match(refs, /\nOPTIONAL PARAMETERS {2}which certain calls from code pass each \(tests not counted\)\n {2}parameters {2}passed at app\/actions\.py:5, app\/routes\.py:5\n {2}expected {2}passed at app\/actions\.py:5 · left out at app\/routes\.py:5\n/);
});

test("047 turn 17: --churn adds a commits column to FILES; an entry names its handler's own line; targets quoted as one say so", (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP),
    "pal/": "",
    "pyproject.toml": "[project]\nname = \"tool\"\n[project.scripts]\ntool = \"app.cli:main\"\n",
    "app/__init__.py": "",
    "app/cli.py": "import sys\n\n\ndef main():\n    return 0\n\n\nif __name__ == \"__main__\":\n    main()\n",
    "app/other.py": "def helper():\n    return 1\n",
  });
  commits(root, [{}, { "app/cli.py": "import sys\n\n\ndef main():\n    return 1\n\n\nif __name__ == \"__main__\":\n    main()\n" }]);
  assert.match(run(root, "survey", "--churn").stdout, /\n {2}FILE +LINES +USED BY +COMMITS \(90d\)\n {2}app\/cli\.py +\d+ +0 +2\n/);
  assert.match(run(root, "survey").stdout, /\n +\d+ +main · tool \(pyproject\.toml\) +main \(\S+:4\)\n|handled by main \(\S+:4\)/);
  const quoted = run(root, "status", "app/cli.py app/other.py");
  assert.match(quoted.stdout + quoted.stderr, /is several targets in one argument: pass each as its own argument/);
});

/** Four features of routes, service and models over two shared helpers, under a main: more files than a first slice. */
const WALK: Record<string, string> = (() => {
  const files: Record<string, string> = { "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }), "pal/": "", "app/__init__.py": "",
    "app/util/__init__.py": "", "app/util/errors.py": "def to_envelope(error):\n    return {\"error\": error}\n",
    "app/util/clock.py": "def now():\n    return 0\n" };
  const features = ["orders", "users", "billing", "audit"];
  for (const name of features) {
    files[`app/${name}/__init__.py`] = "";
    files[`app/${name}/models.py`] = `class ${name[0]!.toUpperCase()}${name.slice(1)}:\n    pass\n`;
    files[`app/${name}/service.py`] = `from app.util.errors import to_envelope\nfrom app.util.clock import now\nfrom app.${name}.models import ${name[0]!.toUpperCase()}${name.slice(1)}\n\n\ndef handle(value):\n    if value is None:\n        raise ValueError("${name} needs a value")\n    return to_envelope(now()) or ${name[0]!.toUpperCase()}${name.slice(1)}()\n`;
    files[`app/${name}/routes.py`] = `from app.${name}.service import handle\n\n\ndef route(value):\n    return handle(value)\n`;
  }
  files["app/main.py"] = `${features.map((name) => `from app.${name}.routes import route as ${name}_route`).join("\n")}\n\n\ndef main():\n    return [${features.map((name) => `${name}_route(1)`).join(", ")}]\n`;
  files["tests/test_orders.py"] = "from app.orders.service import handle\n\n\ndef test_handle():\n    assert handle(1)\n";
  return files;
})();

test("048 the walk: a large source's map is its parts and lenses; --part opens one by folder; a file opens itself; JSON narrows the same way", (t) => {
  const root = repository(t, WALK);
  const map = run(root, "survey").stdout;
  assert.match(map, /\nPARTS {2}\d+\n {2}key {2}control: reaches much of the code, little reaches it\n(?: {7}[^\n]*\n)+ {2}PART +FILES +LINES +ENTRIES +TESTS +REFUSALS +PAL\n {2}control +\d+[^\n]*\n {6}key files: /);
  // What a part is and is not, in the key; nothing in it reads as importance.
  assert.match(map, /\n {7}part: where a file sits in the links between files, not how much it matters to the business\n/);
  assert.doesNotMatch(map, /starts work|the centre|used across/);
  assert.match(map, /\n {7}key files: a part's first two files below app\/, by its rank:\n {9}calls into the most files for control; called from the most files for core and shared;\n {9}most lines for periphery\n/);
  // The files in no part are the empty package files: said for what they are.
  assert.match(map, /\n {2}none +6 {2}not in a part: files with no code of their own \(no definition and no import in them\)\n {6}files: app\/__init__\.py, /);
  assert.match(map, /\nLENSES {2}10 {2}\(each across the parts[^\n]*\n {2}entry-points +unknown [^\n]*\n {2}refusals +4 [^\n]*\n(?: {2}[a-z-]+ +\d+ {2}[^\n]*\n){8} {2}See \(one lens across the parts, the hubs for example\): pal-cli survey --section hubs\n/);
  assert.doesNotMatch(map, /\n(FILES|HUBS|UNTESTED|UNREFERENCED|NOT FOLLOWED) {2}\d/, "the lenses are counted on the map, not listed");
  assert.match(map, /\nNEXT {2}The walk has 3 levels: this overview, then a part, then one file\. For a task, search the code for its words, then open the files they hit \(survey takes no search terms\)\.\n {6}Open \(a part\): pal-cli survey app --part control\n {6}Open \(a file, \S+ for example\): pal-cli survey \S+\n {6}Open \(a lens, the hubs for example\): pal-cli survey --section hubs\n/);
  const { sources: [source] } = json(root, "survey");
  assert.deepEqual(source.parts.map((part: Json) => part.role), source.parts.map((part: Json) => part.role).filter((role: string) => ["control", "core", "shared", "periphery", "isolated"].includes(role)));
  const shared = source.parts.find((part: Json) => part.role === "shared");
  assert.ok(shared.files.includes("app/util/errors.py"), "the helpers every service calls are shared");

  const part = run(root, "survey", "--part", "shared").stdout;
  assert.match(part, /\nPART shared {2}\d+ files, below app\/\n(?: {2}(?:entries|hubs) [^\n]*\n(?: {4,}[^\n]*\n)*)* {2}key {2}shared: much reaches it, it reaches little\n {7}part: where a file sits in the links between files, not how much it matters to the business\n {7}called from: [^\n]*\n {7}calls into: [^\n]*\n {7}reach, reached by: other files it reaches, and that reach it, directly or through others\n(?: {7}(?:tests|effect calls): [^\n]*\n)* {7}order: the files are grouped by folder\. The folders follow the rank of their best file;\s+inside a folder, by rank: the file called from the most files first, ties by path\.\n(?: {7}PAL: [^\n]*\n)? {7}-: none[^\n]*\n {4}app\/\S+\n {6}called from \d+ files? · calls into \d+ · reach \d+ · reached by \d+/, "a column no file has is left out");
  // The key explains only the terms its rows use (plan 057/006): no re-export, no returned error here.
  assert.doesNotMatch(part, /\n {7}re-exports: |returns an error: /);
  assert.match(part, /\n {4}app\/util\/clock\.py\n {6}called from 4 files · calls into 0 · reach 0 · reached by 9 · 2 lines · tests 1 · refusals - · PAL -\n/, "each file whole; its direct measure first, then reach");
  // Ranked by the direct measure, ties by path; no cycle here, so no cycle block.
  const rows = [...part.matchAll(/\n {4}(app\/\S+)\n {6}called from (\d+)/g)].map((match) => [match[1]!, Number(match[2])] as const);
  assert.deepEqual(rows.map(([, n]) => n), [...rows.map(([, n]) => n)].sort((a, b) => b - a), "rows by called from (one folder each here)");
  assert.doesNotMatch(part, /\n {2}cycle /);
  // A part with no entry points offers none.
  assert.match(part, /\nNEXT {2}The walk has 3 levels: the overview, then a part \(here\), then one file\.\n {6}Open \(a file, its first row for example\): pal-cli survey app\/\S+\n(?: {6}Open \(another part\): pal-cli survey app --part [a-z]+\n)+ {6}Open \(back to the overview\): pal-cli survey app\n/);
  assert.equal(json(root, "survey", "--part", "shared").sources[0].files.every((file: Json) => shared.files.includes(file.file)), true, "the JSON holds the part's files only");

  const file = run(root, "survey", "app/orders/service.py").stdout;
  assert.match(file, /\nFILE {2}app\/orders\/service\.py {2}part \w+ · called from 1 file · calls into 3 · reaches \d+ other files?, reached by \d+ \(directly or through others\)\n {2}9 lines · 1 definition · no PAL file\n {2}used by +app\/orders\/routes\.py\n {2}tests +tests\/test_orders\.py\n/);
  assert.match(file, /\n {2}uses +app\/orders\/models\.py, app\/util\/clock\.py, app\/util\/errors\.py\n/);
  assert.match(file, /\nREFUSALS {2}1\n {2}key {2}tests holding it: [^\n]*\n(?: {7}[^\n]*\n)* {2}\S+:8 {2}in handle\n {6}raise ValueError\("orders needs a value"\)\n {6}tests holding it: none\n/, "with tests configured the column is always there");
  assert.match(file, /\nEND {3}the file is the walk's last level: read its code, or follow a symbol\n(?: {6}See \(a symbol's callers, \S+ for example\): pal-cli refs app\/orders\/service\.py::\S+\n)? {6}Open \(what governs it\): pal-cli context app\/orders\/service\.py\n {6}Open \(back to its part\): pal-cli survey app --part \w+\n {6}Open \(back to the overview\): pal-cli survey app\n/);
  assert.match(run(root, "survey", "app/orders/service.py", "--section", "refusals").stdout, /\nREFUSALS {2}1\n[\s\S]*:8 +in handle/, "a lens on one file reads the file's slice");
  const alias = run(root, "survey", "app/orders/service.py", "--section", "raises");
  assert.equal(alias.stdout, run(root, "survey", "app/orders/service.py", "--section", "refusals").stdout, "raises, the lens's older name, opens the same lens, its header naming refusals");
  assert.deepEqual(json(root, "survey", "app/orders/service.py", "--section", "raises"), json(root, "survey", "app/orders/service.py", "--section", "refusals"));
  assert.match(run(root, "survey", "--help").stdout, /not-followed,\s+refusals\s+\(raises:\s+its\s+old\s+name\),\s+not-scanned/, "the help says the old name once");
  assert.deepEqual(json(root, "survey", "app/orders/service.py").sources[0].files.map((one: Json) => one.file), ["app/orders/service.py"]);

  assert.equal(run(root, "survey", "--part", "middle").code, 2);
  assert.equal(run(root, "survey", "--part", "core", "--section", "refusals").code, 2);
});

test("048 a small source has no parts: --part says so, and its map lists its files", (t) => {
  const root = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/__init__.py": "", "app/a.py": "def one():\n    return 1\n", "app/b.py": "from .a import one\n\n\ndef two():\n    return one()\n" });
  assert.match(run(root, "survey").stdout, /\nFILES {2}2 /);
  assert.match(run(root, "survey", "--part", "control").stdout, /\nPART control {2}this source has no parts: its files fit one list\n {2}List: pal-cli survey app\n/);
});

test("049 turn 19: a test asserting the raised class through the lang plugin's raisesAssertion holds the raise, built-in classes too", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }), "pal/": "", "app/__init__.py": "",
    "app/check.py": "def check(value):\n    if value < 0:\n        raise ValueError(\"negative\")\n    return value\n",
    "tests/test_check.py": "import pytest\nfrom app.check import check\n\n\ndef test_negative():\n    with pytest.raises(ValueError):\n        check(-1)\n",
  });
  assert.match(run(root, "survey", "--section", "refusals").stdout, /\n {4}\S+:3 {2}in check\n {8}raise ValueError\("negative"\)\n {8}tests holding it: tests\/test_check\.py\n/);
});

test("050 turn 20: a class the source raises in several places is no specific link: a test asserting it is 'class only'", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...APP, tests: ["tests/**/*.py"] }), "pal/": "", "app/__init__.py": "",
    "app/check.py": "def check(value):\n    if value < 0:\n        raise ValueError(\"negative\")\n    if value > 9:\n        raise ValueError(\"too large\")\n    return value\n",
    "tests/test_check.py": "import pytest\nfrom app.check import check\n\n\ndef test_negative():\n    with pytest.raises(ValueError, match=\"negative\"):\n        check(-1)\n",
  });
  const raises = run(root, "survey", "--section", "refusals").stdout;
  assert.match(raises, /\n {4}\S+:3 {2}in check\n {8}raise ValueError\("negative"\)\n {8}tests holding it: tests\/test_check\.py\n/, "its message is in the test");
  assert.match(raises, /\n {4}\S+:5 {2}in check\n {8}raise ValueError\("too large"\)\n {8}tests holding it: tests\/test_check\.py \(its class, not its message\)\n/, "only the shared class is");
});

test("057 a cycle is said once where its numbers are: its shortest loop as written, a rank by the direct measure, one number per fact", (t) => {
  const root = repository(t, CYCLE_FILES);
  const { sources: [source] } = json(root, "survey");
  const row = (path: string) => source.files.find((file: Json) => file.file === path);
  // An import of a submodule through its package links to the submodule; the package's own file only for what it defines.
  assert.deepEqual(row("app/services/store.py").uses, ["app/services/mail.py"], "`from app.services import mail` uses mail.py");
  assert.deepEqual(row("app/services/__init__.py").used_by, [], "no import uses the package file for a name it does not define");
  assert.deepEqual(row("app/routes/r5.py").uses, ["app/services/store.py"], "a name the package re-exports links to its definition");
  assert.deepEqual(source.structure.cycles.map((cycle: Json) => cycle.files),
    [["@app/services/a.py", "@app/services/b.py", "@app/services/c.py", "@app/services/d.py"]], "one cycle, closed by c's import of a through the package");
  // The cycle's shortest loop: a and d import each other; of equally short loops the first by path.
  assert.deepEqual(source.structure.cycles[0].loop, [{ file: "@app/services/a.py", line: 2, kind: "import", to: "@app/services/d.py" },
    { file: "@app/services/d.py", line: 1, kind: "import", to: "@app/services/a.py" }]);
  // Each member's own nearest loop, as written: b's goes through c's import of a at line 5, inside a function.
  assert.deepEqual(row("app/services/b.py").loop, [{ file: "app/services/b.py", line: 1, kind: "import", to: "app/services/c.py" },
    { file: "app/services/c.py", line: 5, kind: "import", to: "app/services/a.py", inside: true }, { file: "app/services/a.py", line: 1, kind: "import", to: "app/services/b.py" }]);
  for (const file of source.files) for (const step of file.loop ?? []) {
    const written = CYCLE_FILES[step.file]!.split("\n")[step.line - 1]!;
    assert.match(written, new RegExp(`import .*\\b${step.to.split("/").at(-1)!.replace(".py", "")}\\b|from ${step.to.replace(/\.py$/, "").replace(/\//g, "\\.")} import`), `${step.file}:${step.line}`);
  }
  assert.equal(row("app/util.py").loop, undefined, "a file in no cycle has no loop");
  // The direct measures tell the cycle's files apart; reach does not.
  assert.deepEqual(["a", "b", "c", "d"].map((name) => [row(`app/services/${name}.py`).called_from, row(`app/services/${name}.py`).calls_into]), [[4, 3], [3, 1], [3, 1], [2, 1]]);
  const core = source.parts.find((part: Json) => part.role === "core");
  assert.deepEqual(core.files, ["app/services/a.py", "app/services/b.py", "app/services/c.py", "app/services/d.py"], "by called from, ties by path");
  const control = source.parts.find((part: Json) => part.role === "control");
  assert.deepEqual(control.files.slice(0, 2), ["app/routes/r2.py", "app/routes/r6.py"], "control by calls into, ties by path");
  const { vfo, vfi } = source.structure.roles["@app/services/a.py"];

  // The part screen opens with the cycle: its size, its one reach and why, the rank instead, its loop and the list.
  const part = run(root, "survey", "app", "--part", "core").stdout;
  assert.match(part, new RegExp(`\\nPART core {2}4 files, below app/\\n(?: {2}(?:entries|hubs) [^\\n]*\\n(?: {4,}[^\\n]*\\n)*)* {2}cycle {2}the 4 files of this part are one cycle: each reaches every other, so they share one reach \\(${vfo - 1} other files\\) and one reached by \\(${vfi - 1}\\)\\. Reach cannot rank them; they go by how many files they are called from\\.\\n {9}Its shortest loop, 2 files \\(of equally short loops, the first by path at each step\\):\\n {13}app/services/a\\.py:2 imports app/services/d\\.py\\n {13}app/services/d\\.py:1 imports app/services/a\\.py\\n {7}List \\(the cycle's 4 files\\): pal-cli survey app --section structure\\n {2}key {2}core: `));
  assert.match(part, new RegExp(`\\n {4}app/services/a\\.py\\n {6}called from 4 files · calls into 3 · reach ${vfo - 1} · reached by ${vfi - 1} \\(shared by its cycle of 4 files\\) · 7 lines · `));
  assert.deepEqual([...part.matchAll(/\n {4}(app\/\S+)\n/g)].map((match) => match[1]), core.files, "the rows in the rank");
  // Every sentence of the key is true of the rows: called from descends, ties by path.
  const measured = [...part.matchAll(/\n {4}(app\/\S+)\n {6}called from (\d+) files?/g)].map((match) => [match[1]!, Number(match[2])] as const);
  for (let i = 1; i < measured.length; i++) assert.ok(measured[i - 1]![1] > measured[i]![1] || (measured[i - 1]![1] === measured[i]![1] && measured[i - 1]![0] < measured[i]![0]), measured.join(" "));
  assert.doesNotMatch(part, /the most others reach|the centre|starts work/);

  // The overview says the cycle on core's row, what a part is, the structure lens, and what the files in no part are.
  const map = run(root, "survey").stdout;
  assert.match(map, /\n {2}core +4 [^\n]*\n {6}in a cycle of 4 files: each reaches every other, so they share one reach\n {6}key files: app\/services\/a\.py, app\/services\/b\.py\.\n {8}List: pal-cli survey app --part core\n/);
  assert.match(map, /\n {2}structure +1 {2}cycles in the file graph \(the largest of 4 files\), and its \d+ levels\n/);
  assert.match(map, /\n {2}none +2 {2}not in a part: files with no code of their own \(no definition and no import in them\)\n {6}files: app\/__init__\.py, app\/routes\/__init__\.py\n/);

  // A member's file screen: which cycle and its nearest loop, path:line, not every file joined by an arrow.
  const file = run(root, "survey", "app/services/b.py").stdout;
  assert.match(file, new RegExp(`\\nFILE {2}app/services/b\\.py {2}part core · called from 3 files · calls into 1 · reaches ${vfo - 1} other files, reached by ${vfi - 1} \\(directly or through others\\)\\n {2}5 lines · 1 definition · no PAL file\\n {2}cycle {4}one of the 4 files of a cycle \\(in part core\\): each reaches every other, so all share this reach\\.\\n {11}Its shortest loop through it, 3 files \\(of equally short loops, the first by path at each step\\):\\n {15}app/services/b\\.py:1 imports app/services/c\\.py\\n {15}app/services/c\\.py:5 imports app/services/a\\.py \\(inside a function\\)\\n {15}app/services/a\\.py:1 imports app/services/b\\.py\\n {11}List \\(the cycle's 4 files\\): pal-cli survey app --section structure\\n`));
  assert.doesNotMatch(file, /⇄/);
  assert.doesNotMatch(run(root, "survey", "app/util.py").stdout, /\n {2}cycle /, "a file in no cycle says none");
  // The FILES lens names each cycle by its size and loop.
  assert.match(run(root, "survey", "--section", "files").stdout, /\n {2}cycle {2}4 files reach each other; its shortest loop: app\/services\/a\.py:2 imports app\/services\/d\.py, app\/services\/d\.py:1 imports app\/services\/a\.py {2}\(app\/services\/c\.py:5 imports inside a function\)\n {9}List \(every cycle's files\): pal-cli survey app --section structure\n/);
  // One number per fact: the structure lens says the same reach as the part and file screens.
  assert.match(run(root, "survey", "app", "--section", "structure").stdout, new RegExp(`\\n {2}core +4 files +a cycle of 4, each reaches ${vfo - 1} other files, reached by ${vfi - 1}:\\n`));
});

test("057 a source with no cycle: no cycle block, no loop, and the part ranks by its direct measure", (t) => {
  const root = repository(t, WALK);
  const { sources: [source] } = json(root, "survey");
  assert.deepEqual(source.structure.cycles, []);
  assert.ok(source.files.every((file: Json) => file.loop === undefined && Number.isInteger(file.called_from) && Number.isInteger(file.calls_into)));
  for (const part of source.parts) assert.doesNotMatch(run(root, "survey", "--part", part.role).stdout, /\n {2}cycle /, part.role);
  assert.doesNotMatch(run(root, "survey").stdout, /in a cycle of|holds \d+ cycles?/);
});

test("the FILE table keeps every row within 100 columns: a long EFFECT CALLS list wraps under its column, and a column that starts too late moves under each row", (t) => {
  const calls = "import hashlib\nimport hmac\nimport os\nimport secrets\nimport shutil\nimport smtplib\nimport sqlite3\nimport subprocess\nimport tempfile\n\n\ndef keep(path):\n    sqlite3.connect(path)\n    hashlib.sha256(b'x')\n    secrets.token_hex(8)\n    subprocess.run(['true'])\n    smtplib.SMTP('localhost')\n    shutil.copy(path, path)\n    tempfile.mkdtemp()\n    hmac.new(b'k')\n    os.remove(path)\n";
  const libraries = "subprocess, sqlite3, smtplib, hashlib, hmac, secrets, os, shutil, tempfile";
  const near = repository(t, { "pal.toml": toml(APP), "pal/": "", "app/store.py": calls, "app/use.py": "from app.store import keep\n\n\ndef go():\n    keep('x')\n" });
  const lines = run(near, "survey", "--section", "files").raw.split("\n");
  const head = lines.findIndex((line) => line.startsWith("  FILE "));
  const start = lines[head]!.indexOf("EFFECT CALLS");
  assert.deepEqual(lines.slice(head, head + 3).map((line) => line.length <= 100), [true, true, true], lines.join("\n"));
  assert.ok(lines[head + 1]!.startsWith("  app/store.py") && lines[head + 1]!.endsWith(","), "the row breaks after a whole name");
  assert.equal(lines[head + 2]!.slice(0, start).trim(), "", "the rest of the list under the column's start");
  assert.equal(`${lines[head + 1]!.slice(start)} ${lines[head + 2]!.trim()}`, libraries, "every library, in order, none cut");

  const deep = "app/a_folder_with_a_long_name/the_module_with_the_effects.py";
  const far = repository(t, { "pal.toml": toml(APP), "pal/": "", [deep]: calls });
  const moved = run(far, "survey", "--section", "files").raw;
  assert.match(moved, /\n {2}FILE +LINES +USED BY\n/, "the column too late for its names leaves the heading");
  assert.match(moved, new RegExp(`\\n {2}${deep.replace(/[./]/g, "\\$&")} +\\d+ +0\\n {6}EFFECT CALLS: ${libraries}\\n`), "and its row says it on the line under it");
  assert.match(moved, /\n {2}EFFECT CALLS: libraries it calls/, "the line above the table says it with the same label");
  assert.ok(moved.split("\n").filter((line) => line.startsWith("  FILE") || line.startsWith(`  ${deep}`) || line.startsWith("      EFFECT CALLS")).every((line) => line.length <= 100), moved);
});
