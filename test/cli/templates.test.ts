import { test } from "node:test";
import assert from "node:assert/strict";
import { repository, toml, write } from "../repository.js";
import { run as runCli } from "./run.js";

// Templates and literal paths (plan 057/004): a FastAPI project with Jinja templates. A page a route renders, a base
// template, an include, a macro import, a form posting to a route, a link inside a condition, a fetch in an inline
// script, a parameterised path, a path built at run time, a template nothing renders, a redirect between entries, a
// literal path set in code and a doc that names a route.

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

/** Every step an output prints runs (G27), and no line of it is wider than 100 columns (but quoted code, `code`). */
function stepsRun(root: string, output: string, code = false): void {
  for (const step of printedSteps(output)) assert.equal(run(root, ...words(step)).code, 0, step);
  if (!code) for (const line of output.split("\n")) assert.ok([...line].length <= 100, `${[...line].length} columns: ${line}`);
}

const SHOP: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "requirements.txt": "fastapi\njinja2\n",
  "pal/": "",
  "app/__init__.py": "",
  "app/templating.py": "from starlette.templating import Jinja2Templates\n\ntemplates = Jinja2Templates(directory=\"app/templates\")\n",
  "app/gates.py": "def require_owner():\n    return True\n",
  "app/middleware.py": "PUBLIC_PATHS = (\n    \"/login\",\n    \"/static/\",\n)\n\n\ndef is_public(path):\n    return path in PUBLIC_PATHS\n",
  "app/routes.py": [
    "from fastapi import APIRouter, Depends",
    "from fastapi.responses import RedirectResponse",
    "",
    "from app.gates import require_owner",
    "from app.templating import templates",
    "",
    "router = APIRouter()",
    "",
    "",
    "def render_error(request):",
    "    return templates.TemplateResponse(\"error.html\", {\"request\": request})",
    "",
    "",
    "@router.get(\"/items\")",
    "def items_page(request, user=Depends(require_owner)):",
    "    return templates.TemplateResponse(\"items.html\", {\"request\": request, \"form_action\": \"/items/new\"})",
    "",
    "",
    "@router.post(\"/items/new\")",
    "def create_item(request):",
    "    return RedirectResponse(url=\"/items\", status_code=302)",
    "",
    "",
    "@router.get(\"/api/items\")",
    "def list_items():",
    "    return []",
    "",
    "",
    "@router.get(\"/api/items/{item_id}\")",
    "def get_item(item_id):",
    "    return {}",
    "",
    "",
    "@router.get(\"/login\")",
    "def login(request):",
    "    return render_error(request)",
    "",
    "",
    "@router.get(\"/next\")",
    "def go(request, target):",
    "    return RedirectResponse(url=target)",
    "",
    "",
    "@router.get(\"/dynamic\")",
    "def dynamic(request, name):",
    "    return templates.TemplateResponse(name, {\"request\": request})",
    "",
  ].join("\n"),
  "app/main.py": "from fastapi import FastAPI\n\nfrom app.routes import router\n\napp = FastAPI()\napp.include_router(router)\n",
  "app/templates/base.html": "<html><body>\n{% include \"partials/menu.html\" %}\n{% block content %}{% endblock %}\n</body></html>\n",
  "app/templates/partials/menu.html": "<nav>\n{% if user.is_admin %}\n  <a href=\"/items\">Items</a>\n{% endif %}\n<a href=\"/nowhere\">Nowhere</a>\n</nav>\n",
  "app/templates/macros.html": "{% macro field(name) %}<input name=\"{{ name }}\">{% endmacro %}\n",
  "app/templates/items.html": [
    "{% extends \"base.html\" %}",
    "{% import \"macros.html\" as m %}",
    "{% block content %}",
    "<form method=\"post\" action=\"{{ form_action }}\">{{ m.field(\"title\") }}</form>",
    "<form method=\"post\" action=\"/items/new\"><button>Add</button></form>",
    "<script>",
    "  async function load() { return fetch('/api/items'); }",
    "  async function one(id) { return fetch(`/api/items/${id}`); }",
    "  async function any(url) { return fetch(url); }",
    "</script>",
    "{% endblock %}",
    "",
  ].join("\n"),
  "app/templates/error.html": "{% extends \"base.html\" %}\n{% block content %}<p>Sorry</p>{% endblock %}\n",
  "app/templates/orphan.html": "<p>Nothing renders this.</p>\n",
  "docs/flow.md": "# Flow\n\nThe page at /items posts to /items/new, which redirects back.\n",
  "tests/__init__.py": "",
};

test("survey reads the templates: counted as read, the templates lens with its totals, what is not followed and its places", (t) => {
  const root = repository(t, SHOP);
  const overview = run(root, "survey");
  assert.equal(overview.code, 0, overview.stderr);
  assert.doesNotMatch(overview.stdout, /not read \d+ files? \(\.html/, "the templates are read");
  assert.match(overview.stdout, /\n {2}templates 6 templates read by jinja: 2 rendered from code, 3 pulled in by another, 1 neither;/);
  assert.match(overview.stdout, /\n {2}templates +6 +templates jinja reads: what renders each, what it pulls in, its forms, links and fetches; 3 routes nothing of this source requests by a literal path\n/);
  const lens = run(root, "survey", "--section", "templates");
  assert.equal(lens.code, 0, lens.stderr);
  const text = lens.stdout;
  assert.match(text, /\nTEMPLATES {2}6 {2}\(read by tpl-engine jinja; names resolve under app\/templates\)\n/);
  assert.match(text, /\n {2}read {7}2 rendered from code, 3 pulled in by another template, 1 neither: app\/templates\/orphan\.html\n/);
  assert.match(text, /\n {2}renders {4}3 renders in code, 2 naming a template here, 1 by a name built at run time \(not followed\); 2 of 7 routes render one within 4 certain calls\n/);
  assert.match(text, /\n {13}app\/routes\.py:46 {3}name\n/);
  assert.match(text, /\n {4}form +2 +1 +0 +0 +1\n/);
  assert.match(text, /\n {4}link +2 +1 +0 +1 +0\n/);
  assert.match(text, /\n {4}fetch +3 +2 +0 +0 +1\n/);
  assert.match(text, /\n {4}redirect +2 +1 +0 +0 +1\n/);
  assert.match(text, /\n {4}handed +1 +1 +0 +0 +0\n/);
  assert.match(text, /\n {2}NO ENTRY HAS THE PATH {2}1\n {4}app\/templates\/partials\/menu\.html:5 {3}link GET \/nowhere\n/);
  assert.match(text, /\n {2}BUILT AT RUN TIME {2}3 {2}\(counted, not followed\)\n/);
  assert.match(text, /\n {4}app\/templates\/items\.html:4 {3}form \{\{ form_action \}\}\n/);
  assert.match(text, /\n {4}app\/templates\/items\.html:9 {3}fetch url\n/);
  assert.match(text, /\n {4}app\/routes\.py:41 {3}redirect target\n/);
  assert.match(text, /\n {2}PATH SETS {2}1 .*\n {4}app\/middleware\.py:1 {3}PUBLIC_PATHS {3}2 paths, naming 1 entry\n/);
  stepsRun(root, lens.raw);
  stepsRun(root, overview.raw);
  // The JSON keeps the same facts.
  const templates = json(root, "survey", "--section", "templates").sources[0].templates;
  assert.deepEqual([templates.files, templates.rendered, templates.pulled, templates.neither], [6, 2, 3, ["@app/templates/orphan.html"]]);
  assert.deepEqual(templates.roots, ["app/templates"]);
  // NOT SCANNED lists no template.
  assert.doesNotMatch(run(root, "survey", "--section", "not-scanned").stdout, /\.html/);
});

test("an entry's row says what it renders, the path sets that hold its path and the text files that name it", (t) => {
  const root = repository(t, SHOP);
  const lens = run(root, "survey", "--section", "entry-points");
  assert.equal(lens.code, 0, lens.stderr);
  assert.match(lens.stdout, /\n +\d+ +GET \/items +items_page +require_owner\n {8}renders app\/templates\/items\.html \(app\/routes\.py:16\) · mentioned in docs\/flow\.md:3[^\n]*\n/);
  assert.match(lens.stdout, /\n +\d+ +GET \/login +login +-\n {8}renders app\/templates\/error\.html \(app\/routes\.py:11 via render_error\) · named in app\/middleware\.py:1 PUBLIC_PATHS \("\/login"\) · nothing of this source requests it by a literal path \(no template, redirect or code; tests apart\)\n/);
  const entries = json(root, "survey", "--section", "entry-points").sources[0].entry_points as Json[];
  const items = entries.find((entry) => entry.label === "GET /items");
  assert.deepEqual(items.renders, [{ template: "@app/templates/items.html", file: "@app/routes.py", line: 16, via: [] }]);
  assert.deepEqual([items.mentions, items.mentioned_in], [1, [{ file: "docs/flow.md", line: 3 }]]);
  const create = entries.find((entry) => entry.label === "POST /items/new");
  assert.deepEqual(create.redirects, [{ path: "/items", file: "@app/routes.py", line: 21, to: ["GET /items"] }]);
  stepsRun(root, lens.raw);
});

test("context on a template: what renders it and the entries reaching it, what it pulls in, and each request with its entry", (t) => {
  const root = repository(t, SHOP);
  const page = run(root, "context", "app/templates/items.html");
  assert.equal(page.code, 0, page.stderr);
  const text = page.stdout;
  assert.match(text, /^context: app\/templates\/items\.html\n\nTARGET {4}app\/templates\/items\.html {3}a template, read by tpl-engine jinja \(11 lines\)\n/);
  assert.match(text, /\nRENDERED {2}by 1 render in code, each with the entries that reach it within 4 certain calls up/);
  assert.match(text, /\n {10}app\/routes\.py:16 {2}items_page renders "items\.html"\n {12}entry GET \/items {3}app\/routes\.py:14 \(its handler\)\n {14}runs first: require_owner \(app\/gates\.py:1\) · no intent marked\n {14}redirected to from app\/routes\.py:21 {2}redirect GET \/items\n {14}linked from app\/templates\/partials\/menu\.html:3 {2}link GET \/items\n {16}inside: if user\.is_admin \(app\/templates\/partials\/menu\.html:2\)\n/);
  assert.match(text, /\nPULLS IN {2}2 templates, each by the file its written name resolves to\n {10}app\/templates\/items\.html:1 {2}extends app\/templates\/base\.html\n {10}app\/templates\/items\.html:2 {2}import app\/templates\/macros\.html\n {10}and through them: app\/templates\/partials\/menu\.html\n/);
  assert.match(text, /\nPULLED IN by no template\n/);
  assert.match(text, /\nREQUESTS {2}5 requests, as written; 3 reach one entry each/);
  assert.match(text, /\n {10}app\/templates\/items\.html:4 {2}form POST \{\{ form_action \}\}\n {12}not followed: the path is built at run time\n/);
  assert.match(text, /\n {10}app\/templates\/items\.html:5 {2}form POST \/items\/new\n {12}-> POST \/items\/new\n {15}handler create_item {3}app\/routes\.py:19\n {15}no guard runs first · no intent marked\n/);
  assert.match(text, /\n {10}app\/templates\/items\.html:8 {2}fetch GET \/api\/items\/\$\{id\}\n {12}-> GET \/api\/items\/\{item_id\}\n/);
  assert.match(text, /\nALSO {6}on the page from what it pulls in: 2 requests in app\/templates\/partials\/menu\.html \(2\)\n/);
  stepsRun(root, page.raw);
  // A line of it: that request alone.
  const one = run(root, "context", "app/templates/items.html:7").stdout;
  assert.match(one, /\nREQUESTS {2}1 request at line 7, as written; 1 reaches one entry each/);
  assert.doesNotMatch(one, /items\.html:5 /);
  // A template nothing renders or pulls in says so.
  assert.match(run(root, "context", "app/templates/orphan.html").stdout, /\nRENDERED {2}by no render in code, and no template pulls it in: nothing PAL reads uses it\n/);
  // A layout is rendered by no code: other templates pull it in.
  assert.match(run(root, "context", "app/templates/base.html").stdout, /\nPULLED IN by 2 templates: app\/templates\/error\.html:1, app\/templates\/items\.html:1\n/);
  assert.equal(json(root, "context", "app/templates/items.html").template.requests.length, 5);
});

test("context on a routine: RENDERS with the path it hands the template, and REDIRECT with the entry it reaches", (t) => {
  const root = repository(t, SHOP);
  const page = run(root, "context", "app/routes.py::items_page").stdout;
  assert.match(page, /\nRENDERS 1 render: 1 in its own body\n {10}app\/routes\.py:16 {2}app\/templates\/items\.html\n {12}app\/routes\.py:16 {2}handed \/items\/new\n {14}-> POST \/items\/new\n/);
  assert.match(page, /\n {10}See \(the template: what it pulls in, its requests and their entries\): pal-cli context app\/templates\/items\.html\n/);
  const login = run(root, "context", "app/routes.py::login").stdout;
  assert.match(login, /\nRENDERS 1 render: 0 in its own body, 1 within 4 certain calls\n {10}app\/routes\.py:11 {2}app\/templates\/error\.html \(via render_error\)\n/);
  const create = run(root, "context", "app/routes.py::create_item").stdout;
  assert.match(create, /\nREDIRECT 1 redirect, in its own body or within 4 certain calls\n {10}app\/routes\.py:21 {2}redirect GET \/items\n {12}-> GET \/items\n/);
  assert.match(run(root, "context", "app/routes.py::go").stdout, /\n {10}app\/routes\.py:41 {2}redirect target\n {12}not followed: the path is built at run time\n/);
  stepsRun(root, run(root, "context", "app/routes.py::items_page").raw, true);
});

test("refs on a handler --up: the templates and code that request its entry by path, apart from its callers", (t) => {
  const root = repository(t, SHOP);
  const refs = run(root, "refs", "app/routes.py::create_item", "--up");
  assert.equal(refs.code, 0, refs.stderr);
  assert.match(refs.raw, /\nREQUESTED BY \(2 of 2: what names its entry's path as written, apart from the code that calls it\)\n {2}POST \/items\/new {3}app\/routes\.py:19\n {4}app\/routes\.py:16 {2}handed \/items\/new {2}\(handed to app\/templates\/items\.html in items_page\)\n {4}app\/templates\/items\.html:5 {2}form POST \/items\/new\n/);
  const items = run(root, "refs", "app/routes.py::items_page", "--up").raw;
  assert.match(items, /\n {4}app\/templates\/partials\/menu\.html:3 {2}link GET \/items\n {6}inside: if user\.is_admin \(app\/templates\/partials\/menu\.html:2\)\n/);
  assert.match(items, /\n {4}app\/routes\.py:21 {2}redirect GET \/items {2}\(a redirect in create_item\)\n/);
  assert.deepEqual(json(root, "refs", "app/routes.py::create_item", "--up").requested_by.map((one: Json) => [one.kind, one.line]), [["handed", 16], ["form", 5]]);
  stepsRun(root, refs.raw);
  // A routine that handles no entry gets no such block.
  assert.doesNotMatch(run(root, "refs", "app/routes.py::render_error", "--up").stdout, /REQUESTED BY/);
});

test("the flow view: a stage that renders says so, and NEXT ENTRIES walks the journey from page to entry", (t) => {
  const root = repository(t, SHOP);
  const flow = run(root, "survey", "--view", "flow", "GET /items");
  assert.equal(flow.code, 0, flow.stderr);
  const text = flow.raw;
  assert.match(text, /\nHANDLER items_page {3}app\/routes\.py:14-16\n(?: .*\n)* {10}renders app\/templates\/items\.html at app\/routes\.py:16\n/);
  assert.match(text, /\nRENDERS 1 template \(each where the render is written\)\n {2}app\/templates\/items\.html {3}at app\/routes\.py:16\n/);
  assert.match(text, /\nNEXT ENTRIES {2}3 {2}\(/);
  assert.match(text, /\n {2}POST \/items\/new {3}app\/routes\.py:19 {2}create_item\n {4}no guard runs first · no intent marked\n {4}from app\/routes\.py:16 {2}\/items\/new, handed to app\/templates\/items\.html by the render at\s+app\/routes\.py:16\n {4}from app\/templates\/items\.html:5 {2}form POST \/items\/new\n/);
  assert.match(text, /\n {2}GET \/api\/items\/\{item_id\} {3}app\/routes\.py:29 {2}get_item\n/);
  assert.match(text, /\n {2}not followed: 2 \(a path or name built at run time, or no single entry matches\)\n {4}app\/templates\/items\.html:4 {2}form POST \{\{ form_action \}\}: built at run time\n {4}app\/templates\/items\.html:9 {2}fetch GET url: built at run time\n/);
  assert.match(text, /\n {2}also on the pages, from what they pull in: 2 requests \(app\/templates\/partials\/menu\.html 2\)\n/);
  assert.match(flow.stdout, /\n {2}See \(how the first next entry travels, POST \/items\/new\): pal-cli survey --view flow 'POST \/items\/new'\n/);
  stepsRun(root, flow.raw);
  // A redirect between entries: POST /items/new sends the client back to GET /items.
  const back = run(root, "survey", "--view", "flow", "POST /items/new").raw;
  assert.match(back, /\nNEXT ENTRIES {2}1 {2}\(/);
  assert.match(back, /\n {2}GET \/items {3}app\/routes\.py:14 {2}items_page\n {4}runs first: require_owner \(app\/gates\.py:1\) · no intent marked\n {4}from app\/routes\.py:21 {2}redirect GET \/items\n/);
  assert.equal(json(root, "survey", "--view", "flow", "GET /items").view.journey.next.length, 3);
});

test("the access view names the templates that request a family and the path sets that hold its paths; impact the templates of an entry; coverage counts templates read", (t) => {
  const root = repository(t, SHOP);
  const access = run(root, "survey", "--view", "access");
  assert.equal(access.code, 0, access.stderr);
  assert.match(access.stdout, /\n {4}requested by 1 form, link or fetch in 1 template:\n {6}app\/templates\/partials\/menu\.html:3 {2}link GET \/items\n {8}inside: if user\.is_admin \(app\/templates\/partials\/menu\.html:2\)\n/);
  assert.match(access.stdout, /\n {4}named in app\/middleware\.py:1 PUBLIC_PATHS \("\/login"\)\n/);
  assert.match(access.stdout, /\n {8}named in: a path set in code holds its path or a prefix of it; the code's use is not said\.\n/);
  stepsRun(root, access.raw);
  const impact = run(root, "survey", "--view", "impact", "app/routes.py::create_item").stdout;
  assert.match(impact, /entry POST \/items\/new at app\/routes\.py:19 · requested by 1 form, link or fetch in templates, first app\/templates\/items\.html:5 form POST \/items\/new/);
  const coverage = run(root, "survey", "--view", "coverage").stdout;
  assert.match(coverage, /\n {8}Files read: 6 code files and 6 templates \(tpl-engine jinja\); a template holds no PAL file or refusal, so the rows count code files: pal-cli survey --section templates\n/);
});

test("a source turns a template engine on and off: unwritten it is on when the project depends on it; templates = [] is off; templates = [\"jinja\"] on", (t) => {
  const without = repository(t, { ...SHOP, "requirements.txt": "fastapi\n" });
  const off = run(without, "survey").stdout;
  assert.match(off, /\n {2}not read 6 files \(\.html 6\): no language plugin of this source reads them/);
  assert.match(run(without, "survey", "--section", "templates").stdout, /\nTEMPLATES {2}none: no template engine plugin reads this source's files \(pal-cli plugin list --kind tpl-engine\)\n/);
  const named = repository(t, { ...SHOP, "requirements.txt": "fastapi\n", "pal.toml": SHOP["pal.toml"]!.replace("frameworks = [\"fastapi\"]", "frameworks = [\"fastapi\"]\ntemplates = [\"jinja\"]") });
  assert.match(run(named, "survey").stdout, /\n {2}templates 6 templates read by jinja/);
  const none = repository(t, { ...SHOP, "pal.toml": SHOP["pal.toml"]!.replace("frameworks = [\"fastapi\"]", "frameworks = [\"fastapi\"]\ntemplates = []") });
  assert.match(run(none, "survey").stdout, /\n {2}not read 6 files \(\.html 6\)/);
  const unknown = repository(t, { ...SHOP, "pal.toml": SHOP["pal.toml"]!.replace("frameworks = [\"fastapi\"]", "frameworks = [\"fastapi\"]\ntemplates = [\"twig\"]") });
  const failed = run(unknown, "survey");
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /E003 .*No tpl-engine plugin `twig`/);
  // plugin list and show say where it is on and why.
  const list = run(SHOP_ROOT(t), "plugin", "list", "--kind", "tpl-engine").stdout;
  assert.match(list, /\ntpl-engine +jinja +preinstalled +@pal-lang\/tpl-engine-jinja@0\.1\.0 +app\/ +preinstalled\n/);
  const show = run(SHOP_ROOT(t), "plugin", "show", "tpl-engine", "jinja").stdout;
  assert.match(show, /\nExtensions: \.html, \.jinja, \.jinja2, \.j2\nOn in: app\/, without a templates line: it finds the source uses it \(templates = \[\] in a \[\[sources\]\] table turns it off\)\n/);
  assert.match(show, /\nMore \(topic\): pal-cli docs tpl-engine\/jinja\n/);
  assert.match(run(SHOP_ROOT(t), "docs", "tpl-engine/jinja").stdout, /^# tpl-engine\/jinja: what PAL reads in Jinja templates\n/);
});

const SHOP_ROOT = (t: Parameters<typeof repository>[0]) => repository(t, SHOP);

// A second engine, local to the project, in a syntax of its own: the contract assumes no Jinja. `@pull name` pulls a
// template in; `@link /path` and `@post /path` request one; `@if cond` … `@end` is a condition around them.
const ENGINE = [
  "export default {",
  "  extensions: [\".tpl\"],",
  "  scan(path, text) {",
  "    const pulls = [], requests = [], open = [];",
  "    text.split(\"\\n\").forEach((line, index) => {",
  "      const [word, rest = \"\"] = line.trim().split(/\\s+(.*)/);",
  "      if (word === \"@pull\") pulls.push({ kind: \"pull\", name: rest.startsWith(\"$\") ? null : rest, text: rest, line: index + 1 });",
  "      if (word === \"@if\") open.push({ text: `if ${rest}`, line: index + 1 });",
  "      if (word === \"@end\") open.pop();",
  "      if (word === \"@link\" || word === \"@post\") {",
  "        const parts = rest.startsWith(\"/\") ? rest.split(\"/\").slice(1).map((part) => (part.startsWith(\"$\") ? null : part)) : null;",
  "        requests.push({ kind: word === \"@link\" ? \"link\" : \"form\", method: word === \"@link\" ? \"GET\" : \"POST\", path: rest, parts, line: index + 1, conditions: [...open] });",
  "      }",
  "    });",
  "    return { pulls, requests };",
  "  },",
  "  queries: { python: \"((call function: (identifier) @_f arguments: (argument_list . (_) @render.name)) @render (#eq? @_f \\\"render_tpl\\\")) ((call function: (identifier) @_l arguments: (argument_list . (string) @root.dir)) @root (#eq? @_l \\\"Loader\\\"))\" },",
  "};",
  "",
].join("\n");

const TOY: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], templates: ["toy"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/views.py": [
    "from fastapi import FastAPI", "", "from app.toy import Loader, render_tpl", "", "loader = Loader(\"app/views\")", "app = FastAPI()", "", "",
    "@app.get(\"/home\")", "def home():", "    return render_tpl(\"home.tpl\")", "", "",
    "@app.post(\"/save\")", "def save():", "    return {}", "",
  ].join("\n"),
  "app/toy.py": "class Loader:\n    def __init__(self, folder):\n        self.folder = folder\n\n\ndef render_tpl(name):\n    return name\n",
  "app/views/home.tpl": "@pull frame.tpl\n@if user.admin\n@post /save\n@end\n@link /home\n@link /$page\n",
  "app/views/frame.tpl": "@link /home\n",
  ".pal/plugins/tpl-engine/toy/package.json": JSON.stringify({ name: "pal-plugin-tpl-engine-toy", version: "1.0.0", type: "module", main: "index.js", pal: { plugin: 1, kind: "tpl-engine", id: "toy", contract: 1, for: ["python"] } }),
  ".pal/plugins/tpl-engine/toy/index.js": ENGINE,
};

test("a second engine is a plugin: a local one is refused until trusted, as every kind is, then reads its own syntax through the same contract", (t) => {
  const root = repository(t, TOY);
  const refused = run(root, "survey");
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /^error: pal\.toml:7:1: E006 .*The local plugin `tpl-engine\/toy` is not trusted for this project on this machine\. .*run `pal-cli plugin trust tpl-engine toy`/);
  const trusted = run(root, "plugin", "trust", "tpl-engine", "toy");
  assert.equal(trusted.code, 0, trusted.stderr);
  const lens = run(root, "survey", "--section", "templates").stdout;
  assert.match(lens, /\nTEMPLATES {2}2 {2}\(read by tpl-engine toy; names resolve under app\/views\)\n {2}read {7}1 rendered from code, 1 pulled in by another template, 0 neither\n/);
  const page = run(root, "context", "app/views/home.tpl").raw;
  assert.match(page, /\nPULLS IN {2}1 template, each by the file its written name resolves to\n {10}app\/views\/home\.tpl:1 {2}pull app\/views\/frame\.tpl\n/);
  assert.match(page, /\n {10}app\/views\/home\.tpl:3 {2}form POST \/save\n {12}inside: if user\.admin \(app\/views\/home\.tpl:2\)\n {12}-> POST \/save\n/);
  assert.match(page, /\n {10}app\/views\/home\.tpl:6 {2}link GET \/\$page\n {12}not followed: the path is built at run time\n/);
  assert.match(run(root, "plugin", "list", "--kind", "tpl-engine").stdout, /\ntpl-engine +toy +local +pal-plugin-tpl-engine-toy@1\.0\.0 +app\/ +trusted\n/);
  // A change to its files needs trust again.
  write(root, { ".pal/plugins/tpl-engine/toy/index.js": `${ENGINE}// changed\n` });
  assert.match(run(root, "survey").stderr, /E006 .*The local plugin `tpl-engine\/toy` changed since it was trusted\./);
});
