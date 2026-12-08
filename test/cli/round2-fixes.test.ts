import { test } from "node:test";
import assert from "node:assert/strict";
import { repository, toml } from "../repository.js";
import { run as runCli } from "./run.js";

// Reader round 2's fixes (plan 057/007), on one FastAPI project with Jinja templates: a route path as every view's
// target; a source map's intents that serve others; an area with more deciders than it shows; a redirect through a name
// bound once to a path; a path that starts with a value; the overview's steps; the candidate a binding names; then the
// entry rows' raise counts, mentions, hubs in a flow, the flow header, ADOPTION, middleware reach, conditions, constant
// values, code only tests call, the tests nearest an untested route, the journey view, the hubs that decide, the slices'
// order, the smaller folds and what a template loads.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const json = (root: string, ...args: string[]): Json => {
  const result = run(root, ...args, "--json");
  assert.equal(result.code, 0, result.stderr);
  return result.json as Json;
};

/** The commands an output prints as steps: `pal-cli …` to the end of a line, after a label or alone under one. */
function printedSteps(text: string): string[] {
  return [...new Set(text.split("\n").flatMap((line) => {
    const found = /(?:^|: |^\s+)(pal-cli(?: \S+)+)\s*$/.exec(line);
    return found ? [found[1]!] : [];
  }))];
}

/** A shell-like split of a printed command: words, and a single-quoted word as one. */
function words(command: string): string[] {
  return [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);
}

/** Every step an output prints runs (G27), and no line of its raw text is wider than 100 columns (a command alone aside). */
function stepsRun(root: string, args: readonly string[]): string {
  const result = run(root, ...args);
  assert.equal(result.code, 0, result.stderr);
  for (const line of result.raw.split("\n")) {
    if ([...line].length > 100) assert.match(line.trim(), /^pal-cli /, `wider than 100 columns: ${line}`);
  }
  for (const step of printedSteps(result.stdout)) {
    const ran = run(root, ...words(step));
    assert.equal(ran.code, 0, `${step}: ${ran.stderr}`);
  }
  return result.stdout;
}

const CALLERS = Array.from({ length: 10 }, (_, at) => at);

const SHOP: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal/app", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "requirements.txt": "fastapi\njinja2\nhttpx\n",
  "pal/_map.pal": "!! [journey]\n   A user signs in to an app and the app receives its tokens.\n",
  "pal/app/_map.pal": "!! [sign_in_checked]\n   The sign-in starts only for a known app.\n   ^^ [journey]\n",
  "app/__init__.py": "",
  "app/settings.py": "class Settings:\n    base = \"http://localhost\"\n\n\nsettings = Settings()\n",
  "app/authz.py": [
    "ADMIN = \"admin\"", "EDITOR = \"editor\"", "", "",
    "def has_role(claims, role):", "    return role in claims", "",
  ].join("\n"),
  "app/gates.py": [
    "from fastapi import HTTPException", "", "from app.authz import ADMIN, EDITOR, has_role", "", "",
    "def require_role(*roles):", "    async def dependency(request):", "        if not has_role({}, roles[0]):",
    "            raise HTTPException(status_code=403, detail=\"Forbidden here\")", "        return True", "",
    "    return dependency", "", "",
    "require_viewer = require_role(ADMIN, EDITOR)", "",
  ].join("\n"),
  "app/middleware.py": [
    "from fastapi import HTTPException", "from starlette.middleware.base import BaseHTTPMiddleware", "", "from app.authz import has_role", "",
    "PUBLIC_PATH_PREFIXES = {\"/acct/\", \"/health/\"}", "", "",
    "def is_public_route(path):", "    for prefix in PUBLIC_PATH_PREFIXES:", "        if path.startswith(prefix):", "            return True", "    return False", "", "",
    "class AuthMiddleware(BaseHTTPMiddleware):", "    async def dispatch(self, request, call_next):", "        if is_public_route(request.url.path):",
    "            return await call_next(request)", "        if not has_role({}, \"admin\"):", "            raise HTTPException(status_code=401, detail=\"Sign in\")",
    "        return await call_next(request)", "",
  ].join("\n"),
  "app/audit.py": "def record(action):\n    return action\n",
  ...Object.fromEntries(CALLERS.map((at) => [`app/users${at}.py`, `from app.audit import record\n\n\ndef act${at}():\n    return record(\"act${at}\")\n`])),
  "app/models.py": [
    "from beanie import Document", "", "",
    "class Key(Document):", "    kid: str", "", "    def to_summary_dict(self):", "        return {\"kid\": self.kid}", "", "",
    "class Other(Document):", "    def to_summary_dict(self):", "        return {}", "",
  ].join("\n"),
  "app/schemas.py": "from pydantic import BaseModel\n\n\nclass Item(BaseModel):\n    name: str\n\n    class Config:\n        orm_mode = True\n",
  "app/keys.py": [
    "from app.models import Key", "", "",
    "def check_status(key):", "    if key is None:", "        raise ValueError(\"no key\")", "    return key", "", "",
    "def retire_key(kid):", "    return kid", "",
  ].join("\n"),
  "app/templating.py": "from fastapi.templating import Jinja2Templates\n\ntemplates = Jinja2Templates(directory=\"app/templates\")\n",
  "app/templates/landing.html": [
    "<html><head>", "<script src=\"/static/js/csrf.js\"></script>", "<script defer src=\"{{ asset_url('/static/js/app.js') }}\"></script>",
    "<script src=\"https://cdn.example.com/lib.js\"></script>", "</head><body>",
    "<form method=\"post\" action=\"/acct/submit\"><input name=\"hint\"></form>", "</body></html>", "",
  ].join("\n"),
  "app/static/js/csrf.js": "window.csrf = true;\n",
  "app/static/js/app.js": "window.app = true;\n",
  "app/routes_auth.py": [
    "import httpx", "from fastapi import APIRouter, Request", "from fastapi.responses import RedirectResponse", "",
    "from app.settings import settings", "from app.templating import templates", "",
    "router = APIRouter(prefix=\"/acct\")", "", "",
    ...["one", "two", "three", "four", "five", "six", "seven"].flatMap((word, at) => [`def check_${word}(value):`, `    if value == ${at + 1}:`, `        raise ValueError("${word}")`, "", ""]),
    "def check_all(value):", ...["one", "two", "three", "four", "five", "six", "seven"].map((word) => `    check_${word}(value)`), "    return value", "", "",
    "def issue(state):", "    return state", "", "",
    "def succeed(state):", "    return state", "", "",
    "@router.get(\"/login\")", "async def login(request: Request, state: str = \"\"):", "    check_all(1)",
    "    if state == \"token\":", "        issue(state)", "    else:", "        succeed(state)",
    "    return templates.TemplateResponse(\"landing.html\", {\"request\": request})", "", "",
    "@router.post(\"/submit\")", "async def submit(hint: str = \"\"):", "    check_all(2)", "    return RedirectResponse(url=f\"{settings.base}/acct/login\", status_code=302)", "", "",
    "@router.get(\"/start\")", "async def start(query: str = \"\"):", "    target = f\"/acct/login?hint={query}\"", "    return RedirectResponse(url=target, status_code=302)", "", "",
    "@router.get(\"/back\")", "async def back(request: Request):", "    client: httpx.AsyncClient = request.app.state.client",
    "    exchange_url = f\"{settings.base}/acct/exchange\"", "    await client.post(exchange_url)", "    return RedirectResponse(url=\"/acct/login\", status_code=302)", "", "",
    "@router.post(\"/exchange\")", "async def exchange():", "    return {\"ok\": True}", "",
  ].join("\n"),
  "app/routes_admin.py": [
    "from fastapi import APIRouter, Depends", "", "from app.audit import record", "from app.gates import require_viewer", "from app.keys import check_status", "from app.models import Key", "",
    "router = APIRouter(prefix=\"/admin\")", "", "",
    "@router.get(\"/keys\")", "async def keys_page(user=Depends(require_viewer)):", "    check_status(1)", "    return {\"keys\": []}", "", "",
    "@router.post(\"/keys/{kid}/retire\")", "async def retire(kid: str, user=Depends(require_viewer)):", "    key = await Key.find_one(Key.kid == kid)",
    "    check_status(key)", "    record(\"retire\")", "    return key.to_summary_dict()", "",
  ].join("\n"),
  "app/main.py": [
    "from fastapi import FastAPI", "", "from app.middleware import AuthMiddleware", "from app.routes_admin import router as admin_router", "from app.routes_auth import router as auth_router", "",
    "app = FastAPI()", "app.add_middleware(AuthMiddleware)", "app.include_router(auth_router)", "app.include_router(admin_router)", "",
  ].join("\n"),
  "docs/flow.md": "# Sign-in\n\nIt starts at /acct/start, shows /acct/login, posts /acct/submit and ends at /acct/exchange.\n",
  "docs/incident.md": "# Incident\n\nA bad hint at /acct/submit.\n",
  "tests/__init__.py": "",
  "tests/test_keys.py": [
    "from app.keys import check_status, retire_key", "", "",
    "def test_retire():", "    assert retire_key(\"k\") == \"k\"", "", "",
    "def test_status():", "    assert check_status(1) == 1", "",
  ].join("\n"),
};

test("W1: every view takes a route path, with or without its method, and a prefix where it lists several", (t) => {
  const root = repository(t, SHOP);
  const access = run(root, "survey", "--view", "access", "/admin");
  assert.equal(access.code, 0, access.stderr);
  assert.match(access.stdout, /^survey: \/admin --view access/);
  assert.match(access.stdout, /first GET \/admin\/keys at app\/routes_admin\.py:\d+/);
  assert.doesNotMatch(access.stdout, /no entry is at or under/);
  const one = run(root, "survey", "--view", "access", "GET /admin/keys");
  assert.match(one.stdout, /app\/routes_admin\.py \/admin\/keys {3}1 entry {3}runs first: require_viewer\n\s+first GET \/admin\/keys/);
  // A view that starts at one entry: the exact route, or the entries under a prefix with the command for the first.
  assert.match(run(root, "survey", "--view", "impact", "/admin/keys").stdout, /what keys_page reaches upward/);
  const prefix = run(root, "survey", "--view", "flow", "/admin");
  assert.equal(prefix.code, 2);
  assert.match(prefix.stderr, /2 entries are under \/admin, none at exactly that path \(GET \/admin\/keys, POST \/admin\/keys\/\{kid\}\/retire\): a flow starts at one entry\.\n\s+Run \(the first\): pal-cli survey --view flow 'GET \/admin\/keys'/);
  assert.match(run(root, "survey", "--view", "access", "/nowhere").stderr, /no entry has the path \/nowhere, or a path under it\./);
  // A lens reads the file that declares the route.
  assert.match(run(root, "survey", "/admin/keys", "--section", "hubs").stdout, /^survey: app\/routes_admin\.py --section hubs/);
  assert.match(run(root, "survey", "--help").stdout, /Target forms \(the same for the path, a lens and every view\):\n[\s\S]*\/admin {29}a path prefix: every entry at it or under it/);
});

test("W2: a source map's intents that only serve others stand before no entry: one line names the file and the rule", (t) => {
  const root = repository(t, SHOP);
  const access = run(root, "survey", "--view", "access", "app/routes_admin.py").stdout;
  assert.match(access, /pal\/app\/_map\.pal holds 1 intent that, by PAL's rule for a source map, apply to every file of its source; none is marked over these entries, so none is listed before them\.\n\s+See \(their words\): pal-cli decisions pal\/app\/_map\.pal/);
  assert.doesNotMatch(access, /Before every family here/);
});

test("W3: an area's deciders say how many there are, with one definition, and every one is in the JSON", (t) => {
  const root = repository(t, SHOP);
  const area = run(root, "survey", "--section", "areas", "acct").stdout;
  assert.match(area, /deciders: a decider is a function, method or class that holds an intent \(marked over its lines\) or refuses \(in its own body\)/);
  assert.match(area, /deciders {2}6 of 7 /);
  assert.match(area, /List \(each list whole\): pal-cli survey --section areas acct --limit 7/);
  const all = json(root, "survey", "--section", "areas", "acct").sources[0].areas.areas[0].deciders;
  assert.equal(all.length, 7);
  assert.match(run(root, "survey", "--section", "areas", "acct", "--limit", "7").stdout, /deciders {2}7 /);
  assert.match(run(root, "survey", "--view", "flow", "/acct/login").stdout, /On the way: \d+ deciders? \(code that holds an intent or refuses\)/);
});

test("W4: a redirect through a name bound once to a path is followed; a path that starts with a value stays built at run time", (t) => {
  const root = repository(t, SHOP);
  const start = run(root, "survey", "--view", "flow", "/acct/start").stdout;
  assert.match(start, /NEXT ENTRIES {2}1 .*\n[\s\S]*GET \/acct\/login {3}app\/routes_auth\.py:\d+ {2}login\n[\s\S]*from app\/routes_auth\.py:\d+ {2}redirect GET \/acct\/login\?hint=\{query\} through target, bound at app\/routes_auth\.py:\d+/);
  // W5 is not built (the owner's decision): no target is offered for a path that starts with a value; its text is kept whole.
  const back = run(root, "survey", "--view", "flow", "/acct/back").stdout;
  assert.doesNotMatch(back, /possible/);
  assert.match(back, /app\/routes_auth\.py:\d+ {2}http POST f"\{settings\.base\}\/acct\/exchange" through exchange_url, bound at\s+app\/routes_auth\.py:\d+: built at run time/);
  const submit = run(root, "survey", "--view", "flow", "POST /acct/submit").stdout;
  assert.match(submit, /redirect GET f"\{settings\.base\}\/acct\/login": built at run time/);
});

test("W6 and C5: the overview's ADOPTION is two lines and its steps only read; the adoption lens says where status writes", (t) => {
  const root = repository(t, { ...SHOP, "pal/app/routes_auth.pal": "!! [login_checked]\n   A login is checked.\n   ^^ [sign_in_checked]\n" });
  const overview = run(root, "survey").stdout;
  assert.match(overview, /\nADOPTION {2}PAL maps \d+ of \d+ code files and holds \d+ intents? \(\d+ marked in code\); how much it maps, not where the code is\n {2}See \(PAL files, refusals left, intents and proofs, slices\): pal-cli survey --section adoption\n/);
  assert.doesNotMatch(overview, /pal-cli status/);
  assert.match(overview, /AuthMiddleware \(app\/main\.py:\d+\) runs around every request, before any guard/);
  const lens = run(root, "survey", "--section", "adoption").stdout;
  assert.match(lens, /ADOPTION {2}\(how much PAL maps yet: not where the code is\)/);
  assert.match(lens, /intents {2}/);
});

test("W7: the candidate of the class the receiver's binding names comes first, in one sentence, still not certain", (t) => {
  const root = repository(t, SHOP);
  const calls = run(root, "calls", "app/routes_admin.py::retire").stdout;
  assert.match(calls, /2 candidates by name, not certain; first app\/models\.py:\d+ \(Key\.to_summary_dict\), the class key's binding names \(key: the awaited result of Key\.find_one, at app\/routes_admin\.py:\d+\); then app\/models\.py:\d+/);
});

test("C1, C10: an entry row counts its raises with the command that lists them, and names the tests nearest an untested route", (t) => {
  const root = repository(t, SHOP);
  const rows = stepsRun(root, ["survey", "--section", "entry-points", "/acct"]);
  assert.match(rows, /app\/routes_auth\.py:\d+ {2}GET \/acct\/login\n\s+no test reaches it\n\s+refuses: 7 within 3 certain calls/);
  assert.match(rows, /List \(each refusal of one entry, GET \/acct\/login for example\): pal-cli survey --section entry-points 'GET \/acct\/login' --details/);
  assert.doesNotMatch(rows, /raise ValueError\("one"\)/);
  const details = run(root, "survey", "--section", "entry-points", "GET /acct/login", "--details").stdout;
  assert.match(details, /raise ValueError\("one"\)/);
  const admin = run(root, "survey", "app/routes_admin.py").stdout;
  assert.match(admin, /POST \/admin\/keys\/\{kid\}\/retire\n\s+no test reaches it; tests reach what it calls: tests\/test_keys\.py \(1 test\)/);
});

test("C2: a doc that names many of a family's routes comes first", (t) => {
  const root = repository(t, SHOP);
  const rows = run(root, "survey", "--section", "entry-points", "POST /acct/submit").stdout;
  assert.match(rows, /mentioned in docs\/flow\.md:3 \(it names 4 of its family's 5 entries\); 2 lines in 2 text files in all/);
});

test("C3, C4, C7: a hub prints its row, not its calls; the flow header is about the request; a call says the condition around it", (t) => {
  const root = repository(t, SHOP);
  const flow = stepsRun(root, ["survey", "--view", "flow", "POST /admin/keys/{kid}/retire", "--depth", "2"]);
  assert.match(flow, /-> record {3}app\/audit\.py:1-2\n\s+a hub: called from 11 files; its calls are not listed here\.\n\s+See \(its own flow\): pal-cli survey --view flow app\/audit\.py::record/);
  assert.doesNotMatch(flow, /Open items:/);
  const login = run(root, "survey", "--view", "flow", "/acct/login").stdout;
  assert.match(login, /-> issue {3}app\/routes_auth\.py:\d+-\d+\n\s+inside: if state == "token" \(app\/routes_auth\.py:\d+\)/);
  assert.match(login, /-> succeed {3}app\/routes_auth\.py:\d+-\d+\n\s+inside: the other branch of: if state == "token" \(app\/routes_auth\.py:\d+\)/);
});

test("C6, C8, C7: middleware is counted where it reaches; a guard's constant arguments show their values; a path set's reads", (t) => {
  const root = repository(t, SHOP);
  const impact = run(root, "survey", "--view", "impact", "app/authz.py::has_role").stdout;
  assert.match(impact, /reach it within 5 calls \(its handler or guards, then calls\), and every request, through AuthMiddleware \(app\/middleware\.py:\d+\)/);
  assert.match(run(root, "survey", "--section", "hubs", "--by", "entries").stdout, /and every request, through AuthMiddleware \(app\/middleware\.py:\d+\)/);
  const access = stepsRun(root, ["survey", "--view", "access"]);
  assert.match(access, /require_viewer = require_role\(ADMIN = "admin", EDITOR = "editor"\)/);
  assert.match(access, /named in app\/middleware\.py:6 PUBLIC_PATH_PREFIXES \("\/acct\/"\)\n\s+read at app\/middleware\.py:\d+ in is_public_route\n\s+AuthMiddleware, around every request, tests it at app\/middleware\.py:\d+: if is_public_route\(request\.url\.path\)/);
  assert.match(access, /A guard's arguments are as written, a name bound once to a literal with its value\./);
});

test("C9: code only tests call, as a lens, on the file screen of a file that imports it, and in context on a handler", (t) => {
  const root = repository(t, SHOP);
  const lens = stepsRun(root, ["survey", "--section", "test-only"]);
  assert.match(lens, /TEST ONLY {2}1 in 1 file/);
  assert.match(lens, /app\/keys\.py {2}retire_key \(\d+\)\n\s+called by 1 test in tests\/test_keys\.py/);
  assert.match(run(root, "survey").stdout, /test-only {6}1 {2}functions and methods only tests call/);
  assert.match(run(root, "survey", "app/routes_admin.py").stdout, /test only app\/keys\.py: retire_key is called only by tests/);
  assert.match(run(root, "context", "app/routes_admin.py::retire").stdout, /TEST ONLY app\/keys\.py \(its file imports it\): retire_key is called only by tests/);
});

test("C11: a journey walks the links from one entry, says each hop and where it stops", (t) => {
  const root = repository(t, SHOP);
  const journey = stepsRun(root, ["survey", "--view", "journey", "/acct/start"]);
  assert.match(journey, /HOPS .*\n {2}1 {2}GET \/acct\/start -> GET \/acct\/login\n\s+redirect GET \/acct\/login\?hint=\{query\} through target, bound at app\/routes_auth\.py:\d+/);
  assert.match(journey, / {2}2 {2}GET \/acct\/login -> POST \/acct\/submit\n\s+form POST \/acct\/submit, at app\/templates\/landing\.html:6/);
  assert.doesNotMatch(journey, /POSSIBLE|possible/);
  assert.match(journey, /STOPS {2}1 link PAL cannot follow[^\n]*\n {2}POST \/acct\/submit {3}redirect GET f"\{settings\.base\}\/acct\/login"\n\s+at app\/routes_auth\.py:\d+: built at run time/);
  assert.match(run(root, "survey", "--view").stdout, /journey {5}how a journey goes from one entry to the next/);
  assert.match(run(root).stdout, /Where does a journey lead next\? {6}pal-cli survey --view journey <route path>/);
  assert.equal(json(root, "survey", "--view", "journey", "/acct/start").view.walk.hops[0].to, "GET /acct/login");
});

test("C12, C13, C14, C15: the hubs that decide, the slices' order, smaller folds, and what a template loads", (t) => {
  const root = repository(t, SHOP);
  const hubs = stepsRun(root, ["survey", "--section", "hubs", "--refusing"]);
  assert.match(hubs, /code with two or more certain callers that refuses or holds intents/);
  assert.doesNotMatch(hubs, /app\/audit\.py::record/);
  assert.match(run(root, "survey", "--section", "slices").stdout, /This lens is for adopting PAL, choosing what to map first/);
  const area = run(root, "survey", "--section", "areas", "acct").stdout;
  assert.match(area, /sensitive|routes/);
  const structure = run(root, "survey", "--section", "structure").stdout;
  assert.doesNotMatch(structure, /\n {4}level \d+ /);
  const base = run(root, "context", "app/templates/landing.html").stdout;
  assert.match(base, /LOADS {5}2 scripts and stylesheets by a literal path/);
  assert.match(base, /app\/templates\/landing\.html:2 loads script \/static\/js\/csrf\.js: app\/static\/js\/csrf\.js, a file no plugin of this source reads/);
  assert.match(base, /landing\.html:3 loads script \/static\/js\/app\.js \(through asset_url, as written\)/);
  assert.doesNotMatch(base, /cdn\.example\.com/);
  assert.match(run(root, "survey", "--section", "templates").stdout, /loads {6}2 scripts and stylesheets by a literal path in 1 template: 2 are files no plugin of this source reads/);
});

test("C14, follow-up: the config entries the overview counts are listed by the command it names; middleware reads as one sentence", (t) => {
  const root = repository(t, SHOP);
  const overview = run(root, "survey").stdout;
  assert.match(overview, /the 1 config entry with --details\n\s+List \(every entry, the config ones too\): pal-cli survey --section entry-points --details\n/);
  assert.match(overview, /\n {2}AuthMiddleware \(app\/main\.py:\d+\) runs around every request, before any guard\n/);
  const details = stepsRun(root, ["survey", "--section", "entry-points", "--details"]);
  assert.match(details, /config +Pydantic +Item\.Config/);
  assert.doesNotMatch(run(root, "survey", "--section", "entry-points").stdout, /Item\.Config/);
  assert.match(run(root).stdout, /What did my change touch\? +pal-cli survey --view impact changed/);
});
