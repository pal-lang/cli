import assert from "node:assert/strict";
import { test } from "node:test";
import { repository, toml } from "../repository.js";
import { run as runCli } from "./run.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { entryOf, templateFacts } from "../../src/engine/templates.js";

// A request or a redirect written by an entry's name (the framework's `name` of the entry): one entry of that name is a
// certain link, several are candidates, none is said to name no entry, with the name.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const MAIN = [
  "from fastapi import FastAPI, Request",
  "from fastapi.responses import RedirectResponse",
  "from fastapi.templating import Jinja2Templates",
  "",
  "app = FastAPI()",
  "templates = Jinja2Templates(directory=\"app/templates\")",
  "",
  "",
  "@app.get(\"/home\", name=\"home\")",
  "def show_home(request: Request):",
  "    return templates.TemplateResponse(request, \"page.html\", {})",
  "",
  "",
  "@app.get(\"/a\", name=\"twin\")",
  "def first_twin():",
  "    return {}",
  "",
  "",
  "@app.post(\"/b\", name=\"twin\")",
  "def second_twin():",
  "    return {}",
  "",
  "",
  "@app.post(\"/leave\")",
  "def leave(request: Request):",
  "    return RedirectResponse(url=request.url_for(\"home\"), status_code=303)",
  "",
  "",
  "@app.post(\"/lost\")",
  "def lost(request: Request):",
  "    return RedirectResponse(app.url_path_for(\"nowhere\"))",
  "",
].join("\n");

const PAGE = [
  "<a href=\"{{ url_for('home') }}\">Home</a>",
  "<a href=\"{{ url_for('twin') }}\">Twin</a>",
  "<a href=\"{{ url_for('missing') }}\">Missing</a>",
  "<a href=\"{{ url_for(next_page) }}\">Next</a>",
  "",
].join("\n");

const FILES = {
  "pal.toml": toml({ alias: "web", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], templates: ["jinja"] }),
  "pal/": "", "app/__init__.py": "", "app/main.py": MAIN, "app/templates/page.html": PAGE,
};

test("links by an entry's name: one entry is a certain link, several are candidates, none names no entry; a name built at run time is not followed", async (t) => {
  const root = repository(t, FILES);
  const mapping = buildMapping(await loadWorkspace(root));
  const facts = templateFacts(mapping);
  const label = (key: string) => entryOf(mapping, key)?.label ?? key;
  const [page] = facts.templates;
  assert.deepEqual(page!.requests.map((one) => [one.line, one.name ?? null, one.built ?? false, one.entries.map(label)]), [
    [1, "home", false, ["GET /home"]],
    [2, "twin", false, ["GET /a", "POST /b"]],
    [3, "missing", false, []],
    [4, null, true, []],
  ]);
  assert.deepEqual(facts.redirects.map((one) => [one.in, one.name ?? null, one.method, one.entries.map(label)]), [
    ["leave", "home", "GET", ["GET /home"]],
    ["lost", "nowhere", null, []],
  ]);
  const context = run(root, "context", "app/templates/page.html").stdout;
  assert.match(context, /app\/templates\/page\.html:1 {2}link GET \{\{ url_for\('home'\) \}\}\n +-> GET \/home\n/);
  assert.match(context, /app\/templates\/page\.html:2 {2}link GET \{\{ url_for\('twin'\) \}\}\n +several entries have the name twin, none certain: GET \/a, POST \/b\n/);
  assert.match(context, /app\/templates\/page\.html:3 {2}link GET \{\{ url_for\('missing'\) \}\}\n +names no entry: no entry has the name missing\n/);
  assert.match(context, /app\/templates\/page\.html:4 {2}link GET \{\{ url_for\(next_page\) \}\}\n +not followed: the path is built at run time\n/);
  assert.match(context, /or an entry's name written as a literal\)/);
  // The flow of a handler that redirects by a name no entry has says so, with the name.
  assert.match(run(root, "survey", "--view", "flow", "POST /lost").stdout, /redirects to app\.url_path_for\("nowhere"\) \(names no entry: nowhere\) at app\/main\.py:31/);
  assert.match(run(root, "survey", "--view", "flow", "POST /leave").stdout, /redirects to GET \/home at app\/main\.py:26\n/);
  const home = run(root, "survey", "--view", "flow", "GET /home").stdout;
  assert.match(home, /a literal path or an entry's name matched to one entry/);
  assert.match(home, /NEXT ENTRIES: literal paths or entries' names that match one entry/);
  const lens = run(root, "survey", "--section", "templates").stdout;
  assert.match(lens, /by name: 5 of them name their entry, matched to the entries the framework gives that name/);
  assert.match(lens, /NO ENTRY HAS THE NAME {2}2\n +app\/templates\/page\.html:3 +link GET by the name missing\n +app\/main\.py:\d+ +redirect by the name nowhere\n/);
  const [source] = (run(root, "survey", "--json").json as { sources: { entry_points: { label: string; name?: string }[] }[] }).sources;
  assert.deepEqual(source!.entry_points.map((one) => [one.label, one.name]), [["GET /home", "home"], ["GET /a", "twin"], ["POST /b", "twin"], ["POST /leave", "leave"], ["POST /lost", "lost"]]);
});
