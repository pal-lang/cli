import { test } from "node:test";
import assert from "node:assert/strict";
import { repository, toml } from "../repository.js";
import { run as runCli } from "./run.js";

// Reader round 3's fixes (plan 057/008), on one FastAPI project with Jinja templates: the journey as deep as the flow,
// a test's request through a name bound once, the access view's groups, one hubs layout, what runs first by its kind,
// survey on a template; then a parameter's literal default handed on, route order, middleware lines in the flow, where
// code writes a condition's name, calls' definition places, routes nothing requests; and the noise folds.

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
    if ([...line].length > 100) assert.match(line.trim(), /^pal-cli |^\S+$/, `wider than 100 columns: ${line}`);
  }
  for (const step of printedSteps(result.stdout)) {
    const ran = run(root, ...words(step));
    assert.equal(ran.code, 0, `${step}: ${ran.stderr}`);
  }
  return result.stdout;
}

const CALLERS = Array.from({ length: 10 }, (_, at) => at);
/** Names with a sensitive word, more than a slice names. */
const TOKENS = ["issue_token", "refresh_token", "revoke_token", "token_hash", "token_ttl", "check_token", "store_token"];

const SHOP: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal/app", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "requirements.txt": "fastapi\njinja2\n",
  "pal/_map.pal": "!! [orders_kept]\n   An order is kept once it is placed.\n",
  "pal/app/routes_items.pal": "!! [items_listed]\n   Every item a user may see is listed.\n   ^^ [orders_kept]\n",
  "app/__init__.py": "",
  "app/templating.py": "from fastapi.templating import Jinja2Templates\n\ntemplates = Jinja2Templates(directory=\"app/templates\")\n",
  "app/audit.py": "def record(action):\n    return action\n",
  ...Object.fromEntries(CALLERS.map((at) => [`app/users${at}.py`, `from app.audit import record\n\n\ndef act${at}():\n    return record(\"act${at}\")\n`])),
  "app/middleware.py": [
    "from starlette.middleware.base import BaseHTTPMiddleware", "",
    "PUBLIC_PATHS = {\"/auth/\", \"/health/\"}", "", "",
    "def is_public_route(path):", "    for prefix in PUBLIC_PATHS:", "        if path.startswith(prefix):", "            return True", "    return False", "", "",
    "class AuthMiddleware(BaseHTTPMiddleware):", "    async def dispatch(self, request, call_next):", "        request.state.user_role = \"editor\"",
    "        if is_public_route(request.url.path):", "            return await call_next(request)", "        return await call_next(request)", "",
  ].join("\n"),
  "app/roles.py": [
    "def _normalize(raw):", "    if raw is None:", "        raise ValueError(\"no roles\")", "    return list(raw)", "", "",
    "def roles_of(claims):", "    return _normalize(claims)", "", "",
    "def roles_again(claims):", "    return _normalize(claims)", "",
  ].join("\n"),
  "app/gates.py": "from fastapi import HTTPException\n\n\ndef require_editor():\n    raise HTTPException(status_code=403, detail=\"Editors only\")\n",
  "app/schemas.py": [
    "from pydantic import BaseModel, field_validator", "", "",
    "class Order(BaseModel):", "    name: str", "", "    @field_validator(\"name\")", "    @classmethod", "    def check_name(cls, value):", "        return value.strip()", "",
  ].join("\n"),
  "app/wizard.py": [
    "from app.templating import templates", "", "",
    "def render_step(request, form_action: str = \"/auth/step_done\"):",
    "    return templates.TemplateResponse(\"step.html\", {\"request\": request, \"form_action\": form_action})", "",
  ].join("\n"),
  "app/chain.py": [
    "from app.templating import templates", "", "",
    "def render_final(request):", "    return templates.TemplateResponse(\"final.html\", {\"request\": request})", "", "",
    "def step_four(request):", "    return render_final(request)", "", "",
    "def step_three(request):", "    return step_four(request)", "", "",
    "def step_two(request):", "    return step_three(request)", "", "",
    "def step_one(request):", "    return step_two(request)", "",
  ].join("\n"),
  "app/util.py": "def merge(data):\n    data.setdefault(\"kind\", \"order\")\n    print(str(data))\n    return data\n",
  "app/routes_auth.py": [
    "from fastapi import APIRouter, Request", "", "from app.chain import step_one", "from app.roles import roles_again, roles_of",
    "from app.schemas import Order", "from app.util import merge", "from app.wizard import render_step", "",
    "router = APIRouter(prefix=\"/auth\")", "", "",
    ...TOKENS.flatMap((name) => [`def ${name}(value):`, "    return value", "", ""]),
    "@router.get(\"/login\")", "async def login(request: Request):", "    roles_of({})", "    roles_again({})", "    merge({})", "    return render_step(request)", "", "",
    "@router.get(\"/callback\")", "async def callback(request: Request):", "    roles_of({})", "    return step_one(request)", "", "",
    "@router.post(\"/finish\")", "async def finish():", "    roles_again({})", "    return {\"ok\": True}", "", "",
    "@router.post(\"/step_done\")", "async def step_done():", "    return {\"ok\": True}", "", "",
    "@router.post(\"/autocomplete\")", "async def autocomplete():", "    return {\"ok\": True}", "", "",
    "@router.post(\"/exchange\")", "async def exchange(order: Order):",
    ...TOKENS.map((name) => `    ${name}(order)`),
    "    return {\"ok\": True}", "",
  ].join("\n"),
  "app/routes_items.py": [
    "from fastapi import APIRouter, Depends, Request", "", "from app.gates import require_editor", "from app.templating import templates", "",
    "router = APIRouter(prefix=\"/items\")", "", "",
    "@router.get(\"\")", "async def list_items(request: Request):", "    return templates.TemplateResponse(\"items.html\", {\"request\": request})", "", "",
    "@router.get(\"/new\")", "async def new_item(user=Depends(require_editor)):", "    return {}", "", "",
    "@router.get(\"/{item_id}\")", "async def get_item(item_id: str):", "    return {\"id\": item_id}", "",
  ].join("\n"),
  "app/main.py": [
    "from fastapi import FastAPI", "", "from app.middleware import AuthMiddleware", "from app.routes_auth import router as auth_router",
    "from app.routes_items import router as items_router", "",
    "app = FastAPI()", "app.add_middleware(AuthMiddleware)", "app.include_router(auth_router)", "app.include_router(items_router)", "",
  ].join("\n"),
  "app/templates/step.html": "<form method=\"post\" action=\"{{ form_action }}\"><input name=\"answer\"></form>\n",
  "app/templates/final.html": "<form method=\"post\" action=\"/auth/finish\"><button>Done</button></form>\n",
  "app/templates/items.html": [
    "<html><body>", "{% if request.state.user_role == \"editor\" %}", "<a href=\"/items/new\">New</a>", "{% endif %}",
    "<script>fetch(\"/items/new\");</script>", "</body></html>", "",
  ].join("\n"),
  "docs/flow.md": "# Sign-in\n\nIt starts at /auth/login, then /auth/callback, and ends at /auth/finish.\n",
  "tests/__init__.py": "",
  "tests/test_auth.py": [
    "LOGIN_PATH = \"/auth/login\"", "", "",
    "def test_login(client):", "    response = client.get(LOGIN_PATH)", "    assert response.status_code == 200", "",
  ].join("\n"),
};

test("W1: the journey takes --depth as the flow's NEXT ENTRIES; a zero a deeper walk contradicts says so, with the command", (t) => {
  const root = repository(t, SHOP);
  const journey = stepsRun(root, ["survey", "--view", "journey", "/auth/callback"]);
  assert.match(journey, /From GET \/auth\/callback: 0 entries reached in 0 steps, by 0 certain links, each link within 4\s+certain calls of an entry's handler\./);
  assert.match(journey, /Deeper than 4 calls \(up to 6\), the entries walked render 1 more page and link to 1 more entry\s+\(POST \/auth\/finish\): --depth 6 walks them\./);
  assert.match(journey, /See \(the journey 6 calls deep\): pal-cli survey --view journey \/auth\/callback --depth 6/);
  const deep = stepsRun(root, ["survey", "--view", "journey", "/auth/callback", "--depth", "6"]);
  assert.match(deep, /\n {2}1 {2}GET \/auth\/callback -> POST \/auth\/finish\n {7}form POST \/auth\/finish, at app\/templates\/final\.html:1\n/);
  assert.doesNotMatch(deep, /Deeper than/);
  assert.match(run(root, "survey", "--view", "journey", "/auth/callback", "--depth", "7").stderr, /--depth: with --view journey, a whole number from 1 to 6/);
  assert.equal(json(root, "survey", "--view", "journey", "/auth/callback").view.walk.deeper.entries[0], "POST /auth/finish");
});

test("W2: a test's request through a name bound once to a literal path reaches the route", (t) => {
  const root = repository(t, SHOP);
  const rows = run(root, "survey", "--section", "entry-points", "GET /auth/login").stdout;
  assert.match(rows, /app\/routes_auth\.py:\d+ {2}GET \/auth\/login\n\s+tests: tests\/test_auth\.py\n/);
});

test("W3: the access view's groups are the overview's families split by what runs first, and say so", (t) => {
  const root = repository(t, SHOP);
  const access = stepsRun(root, ["survey", "--view", "access"]);
  assert.match(access, /A group is one family's entries that run the same guards first: the overview's 2 families \(a\s+file's routes under their first path segment, or its other entries by kind\), 1 more where a\s+family's entries run different guards\./);
  assert.match(access, /\nGROUPS {2}3 groups of entries/);
  assert.match(access, /\n {2}app\/routes_items\.py \/items {3}1 entry {3}runs first: require_editor\n/);
  assert.match(run(root, "survey").stdout, /\nENTRIES {2}2 families of /);
});

test("W4: the hubs lens keeps one layout in every order: a long name stands alone, its counts under their columns", (t) => {
  const long = "def a_helper_with_a_name_long_enough_to_push_the_hubs_table_past_its_width_on_every_row(x):\n    return x\n";
  const root = repository(t, { ...SHOP, "app/long.py": long,
    ...Object.fromEntries([0, 1].map((at) => [`app/use_long${at}.py`, `from app.long import a_helper_with_a_name_long_enough_to_push_the_hubs_table_past_its_width_on_every_row as f\n\n\ndef go${at}():\n    return f(${at})\n`])) });
  for (const order of [[], ["--by", "entries"], ["--refusing"]]) {
    const hubs = run(root, "survey", "--section", "hubs", ...order).stdout;
    assert.match(hubs, /\n {4}LINE {2}SYMBOL +CALLERS {2}FROM FILES {2}ENTRIES\n/, order.join(" "));
    assert.doesNotMatch(hubs, /\n\s+entries: \d+\n/, order.join(" "));
  }
  const all = run(root, "survey", "--section", "hubs", "--limit", "40").stdout;
  assert.match(all, /\n +1 {2}app\/long\.py::a_helper_with_a_name_long_enough_to_push_the_hubs_table_past_its_width_on_every_row\n +2 +2 +0\n/);
});

test("W5: a check of what the handler takes is counted on the entry by its kind, not listed as a guard", (t) => {
  const root = repository(t, SHOP);
  const flow = stepsRun(root, ["survey", "--view", "flow", "POST /auth/exchange"]);
  assert.match(flow, /\nRUNS FIRST none: the framework plugin reports no guard for this entry\n/);
  assert.match(flow, /also before the handler, on what it takes \(no guard\): 1 validator of the request body:\s+Order\.check_name \(app\/schemas\.py:\d+\)/);
  const rows = run(root, "survey", "--section", "entry-points", "POST /auth/exchange").stdout;
  assert.match(rows, /before the handler, on what it takes \(no guard\): 1 validator of the request body\n/);
  assert.match(run(root, "survey", "--section", "entry-points", "POST /auth/exchange", "--details").stdout, /1 validator of the request body: Order\.check_name \(app\/schemas\.py:\d+\)/);
  assert.doesNotMatch(run(root, "survey", "--view", "access").stdout, /\n {2}Order\.check_name/);
  const entry = json(root, "survey", "--section", "entry-points").sources[0].entry_points.find((one: Json) => one.label === "POST /auth/exchange");
  assert.deepEqual(entry.guards, []);
  assert.equal(entry.checks[0].kind, "validator of the request body");
});

test("W6: survey on a template prints its briefing, as context does", (t) => {
  const root = repository(t, SHOP);
  const page = stepsRun(root, ["survey", "app/templates/items.html"]);
  assert.match(page, /^survey: app\/templates\/items\.html\n\nTARGET {4}app\/templates\/items\.html {3}a template, read by tpl-engine jinja/);
  assert.match(run(root, "survey", "--help").stdout, /src\/templates\/page\.html {12}a template: its briefing, as context gives it \(no lens\)/);
  assert.match(run(root, "survey", "app/templates/items.html", "--section", "hubs").stderr, /a lens or a part reads code files[\s\S]*pal-cli survey app\/templates\/items\.html/);
});

test("F1: a path handed through a parameter's literal default no call passes is a certain link, said as the default", (t) => {
  const root = repository(t, SHOP);
  const flow = stepsRun(root, ["survey", "--view", "flow", "/auth/login"]);
  assert.match(flow, /POST \/auth\/step_done {3}app\/routes_auth\.py:\d+ {2}step_done\n[\s\S]*from app\/wizard\.py:\d+ {2}\/auth\/step_done through form_action, handed by its default at\s+app\/wizard\.py:4/);
  // A call that passes its own value leaves the default one of the values: not followed.
  const passed = repository(t, { ...SHOP, "app/routes_auth.py": SHOP["app/routes_auth.py"]!.replace("return render_step(request)", "return render_step(request, form_action=\"/auth/finish\")") });
  const other = run(passed, "survey", "--view", "flow", "/auth/login").stdout;
  assert.doesNotMatch(other, /POST \/auth\/step_done {3}/);
  assert.match(other, /\/auth\/step_done through form_action, its default at app\/wizard\.py:4, handed to app\/templates\/step\.html by the render at app\/wizard\.py:5: the default is one of its values: 1 call passes its own or matches by name only \(app\/routes_auth\.py:\d+\)/);
});

test("F2: of two routes of one file that match a path, the one declared first is the link, said so", (t) => {
  const root = repository(t, SHOP);
  const page = run(root, "context", "app/templates/items.html").stdout;
  assert.match(page, /fetch GET \/items\/new\n\s+-> GET \/items\/new \(declared before \/items\/\{item_id\}, which the path also matches\)/);
  assert.doesNotMatch(page, /several entries match/);
  assert.match(run(root, "survey", "--section", "templates").stdout, /one entry by route order: 2 of them match several routes of one file, and the framework\s+serves the first declared/);
});

test("F3: the flow says under RUNS FIRST what the access view says of middleware and the path sets naming the entry", (t) => {
  const root = repository(t, SHOP);
  const flow = run(root, "survey", "--view", "flow", "/auth/login").stdout;
  assert.match(flow, /\nRUNS FIRST none: the framework plugin reports no guard for this entry\n {2}around every request: AuthMiddleware \(app\/main\.py:\d+\)\n {2}named in app\/middleware\.py:3 PUBLIC_PATHS \("\/auth\/"\)\n {4}read at app\/middleware\.py:\d+ in is_public_route\n {4}AuthMiddleware, around every request, tests it at app\/middleware\.py:\d+: if\s+is_public_route\(request\.url\.path\)\n/);
  assert.doesNotMatch(flow, /is not drawn/);
});

test("F4: a template's condition says where code writes the same dotted name, matched by name", (t) => {
  const root = repository(t, SHOP);
  const page = run(root, "context", "app/templates/items.html").stdout;
  assert.match(page, /inside: if request\.state\.user_role == "editor" \(app\/templates\/items\.html:2\)\s+request\.state\.user_role is written at app\/middleware\.py:15 \(a write of the same dotted\s+name, matched by name, not certain\)/);
  assert.equal(page.match(/is written at/g)?.length, 1, "said once in a briefing");
});

test("F5: a certain call names where its callee is defined", (t) => {
  const root = repository(t, SHOP);
  const calls = run(root, "calls", "app/routes_auth.py::callback").stdout;
  assert.match(calls, /step_one\(request\)\s+shared +::step_one +certain +PAL no(?: +at |\s+defined at )app\/chain\.py:\d+/);
});

test("F6: a route nothing of the source requests by a literal path says so, and the templates lens counts them", (t) => {
  const root = repository(t, SHOP);
  const rows = run(root, "survey", "--section", "entry-points", "/auth").stdout;
  assert.match(rows, /\n +\d+ {2}POST \/auth\/autocomplete {2}[^\n]*\n {8}nothing of this source requests it by a literal path \(no template, redirect or code; tests apart\)\n/);
  assert.doesNotMatch(rows, /POST \/auth\/finish[^\n]*\n[^\n]*nothing of this source requests/);
  const lens = stepsRun(root, ["survey", "--section", "templates"]);
  assert.match(lens, /\n {2}NOT REQUESTED {2}\d+ routes nothing of this source requests by a literal path/);
  assert.match(run(root, "survey").stdout, /routes? nothing of this source requests by a literal path\n/);
});

test("N1: what every entry of a family shares is said once under its file, the rows only what differs", (t) => {
  const root = repository(t, SHOP);
  const rows = stepsRun(root, ["survey", "--section", "entry-points", "/auth"]);
  assert.match(rows, /\n {2}app\/routes_auth\.py\n {4}every entry is named in app\/middleware\.py:3 PUBLIC_PATHS \("\/auth\/"\)\n {4}docs\/flow\.md names 3 of these 6 entries \(each row: the line it names it on\)\n/);
  assert.equal(rows.match(/PUBLIC_PATHS/g)?.length, 1);
  assert.doesNotMatch(rows, /it names \d+ of its family's/);
});

test("N2, N3: the language's own calls are counted, not named; a built-in member name on an unplaced receiver is counted with those", (t) => {
  const root = repository(t, SHOP);
  const flow = run(root, "survey", "--view", "flow", "app/util.py::merge").stdout;
  assert.match(flow, /also 2 calls outside the project \(2 of the language's own names, not listed\); 1 call on a name\s+built-in types also have \(data\.setdefault 1\)/);
  const calls = run(root, "calls", "app/util.py::merge").stdout;
  assert.match(calls, /3 calls: 0 certain, 1 on a name built-in types also have, 2 outside the project/);
  assert.doesNotMatch(calls, /nothing named setdefault in the project/);
  assert.match(run(root, "context", "app/util.py::merge").stdout, /outside the project: 2 calls \(2 of the language's own names, not listed\)/);
});

test("N4, N6: a slice names five of its sensitive names with the count; a helper of a file's public routines folds under them", (t) => {
  const root = repository(t, SHOP);
  assert.match(run(root, "survey", "--section", "slices").stdout, /\n {7}7 names with a sensitive word, the first five: [^\n]*(?:\n {7,}[^\n]*)?\n/);
  const hubs = run(root, "survey", "--section", "hubs", "--by", "entries").stdout;
  assert.match(hubs, /helpers it shares with other public routines of its file: _normalize \(1, \d+ entries, 2\s+routines\)/);
  assert.doesNotMatch(hubs, /\n +1 {2}app\/roles\.py::_normalize /);
});

test("N5, N7, N9: a file's intents once in the access view; the areas lens lists the entries' areas; ADOPTION last", (t) => {
  const root = repository(t, SHOP);
  const access = run(root, "survey", "--view", "access").stdout;
  assert.equal(access.match(/on its file: \[items_listed\]/g)?.length, 1);
  const areas = stepsRun(root, ["survey", "--section", "areas"]);
  assert.match(areas, /\n {2}also [^\n]*shared files?, an area each: no entry grows them; the areas above use them\n {4}List \(them too\): pal-cli survey --section areas --shared\n/);
  assert.match(run(root, "survey", "--section", "areas", "--shared").stdout, /a shared file/);
  assert.match(run(root, "survey", "--section", "hubs", "--shared").stderr, /--shared: the areas lens's/);
  const overview = run(root, "survey").stdout;
  assert.match(overview, /\nVIEWS {2}[\s\S]*\n\nADOPTION {2}PAL maps [^\n]*\n {2}See \(PAL files, refusals left, intents and proofs, slices\): pal-cli survey --section adoption\n$/);
});

test("N8: a view's LIMITS are the lines it triggered, each one line, then the topic", (t) => {
  const root = repository(t, SHOP);
  for (const args of [["survey", "--view", "flow", "/auth/login"], ["survey", "--view", "journey", "/auth/login"], ["survey", "--view", "access"], ["survey", "--view", "impact", "app/roles.py::roles_of"]]) {
    const raw = run(root, ...args).raw;
    const limits = raw.slice(raw.indexOf("\nLIMITS  "), raw.indexOf("\n\nNext step"));
    const lines = limits.split("\n").filter(Boolean);
    assert.equal(lines.at(-1), "        More: pal-cli docs views", args.join(" "));
    for (const line of lines) assert.ok([...line].length <= 100 && !/^ {10}/.test(line), `${args.join(" ")}: ${line}`);
  }
});

test("N10: pal-cli --help is the usage and the commands, naming bare pal-cli for the guide", (t) => {
  const root = repository(t, SHOP);
  const help = run(root, "--help").stdout;
  assert.match(help, /^Usage: pal-cli/);
  assert.doesNotMatch(help, /By question/);
  assert.match(help, /The guide \(by question, what PAL gives, the cycle, targets\): pal-cli\n$/);
  assert.match(run(root).stdout, /^PAL keeps this project's agreed intents/);
});

test("N11: a part screen opens with the entry families and the hubs that sit in it", (t) => {
  const root = repository(t, SHOP);
  const parts = [...run(root, "survey").stdout.matchAll(/Open \(a part\): (pal-cli survey app --part \w+)/g)].map((one) => one[1]!);
  const roles = ["control", "core", "shared", "periphery", "isolated"].filter((role) => run(root, "survey", "app", "--part", role).stdout.includes(`PART ${role}  `));
  assert.ok(parts.length + roles.length > 0);
  const screens = roles.map((role) => stepsRun(root, ["survey", "app", "--part", role]));
  assert.ok(screens.some((one) => /\nPART \w+ {2}\d+ files, below app\/\n {2}entries {2}\d+ entr(?:y|ies)[^\n]* in \d+ famil(?:y|ies), the most first: /.test(one)));
  assert.ok(screens.some((one) => /\n {2}hubs {5}\d+ hubs?, the most caller files first: /.test(one)));
});

test("the writes a lang plugin reports reach the scan: an attribute path written in code, with its routine and line", (t) => {
  const root = repository(t, SHOP);
  const scan = run(root, "context", "app/templates/items.html", "--json").json as Json;
  assert.ok(scan.template.requests.some((one: Json) => one.over?.length === 1 && one.entries.length === 1), "a link chosen by route order keeps the routes it was chosen over");
});
