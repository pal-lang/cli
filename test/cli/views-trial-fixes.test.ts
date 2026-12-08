import { test } from "node:test";
import assert from "node:assert/strict";
import { viewText } from "../../src/views/text.js";
import { VIEW_SCHEMA, type View } from "../../src/views/model.js";
import { repository, toml } from "../repository.js";
import { FOCUSED } from "../focused-fixture.js";
import { run } from "./run.js";

// Plan 056 (survey views), 006 section 4: the gaps the first closing trial's agent fought. A call through a module a
// package binds, to a name that module re-exports, resolves; what PAL knows of a call it cannot place is said; the PAL
// line of a routine with no PAL routine names the file's others without describing them; intent words are whole, once
// per output; a flow starts at a route as the framework reports it.

const PACKAGE: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python" }),
  "pal/": "",
  "app/__init__.py": "",
  "app/services/__init__.py": "from app.services.other import Helper\n",
  "app/services/issuer.py": "def issue(value):\n    return value\n",
  // The module re-exports what it imports, as a compatibility module does.
  "app/services/tokens.py": "from app.services.issuer import issue\n",
  "app/services/other.py": "class Helper:\n    def get(self, key):\n        return key\n\n\nclass Other:\n    def get(self, key):\n        return key\n",
  "app/services/exchange.py": [
    "from app.services import tokens",
    "",
    "",
    "def run(value):",
    "    return tokens.issue(value)",
    "",
    "",
    "def look(item):",
    "    return item.get(1)",
    "",
    "",
    "def miss(value):",
    "    return tokens.vanished(value)",
    "",
  ].join("\n"),
};

test("a call through a module its package binds, to a name that module re-exports, is certain; TypeScript's namespace import too", (t) => {
  const root = repository(t, PACKAGE);
  const calls = run(root, "calls", "app/services/exchange.py::run");
  assert.equal(calls.code, 0, calls.stderr);
  assert.match(calls.stdout, /\n5 {2}tokens\.issue\(value\) +scoped +tokens::issue +certain +PAL no +at app\/services\/issuer\.py:1\n/);
  const refs = run(root, "refs", "app/services/issuer.py::issue", "--up");
  assert.match(refs.stdout, /app\/services\/exchange\.py:5/);
  const web = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["typescript"]\n',
    "pal/web/": "",
    "src/lib/issuer.ts": "export function issue(a: string) { return a; }\n",
    "src/lib/other.ts": "export function revoke(a: string) { return a; }\n",
    "src/lib/tokens.ts": 'export { issue } from "./issuer";\nexport * from "./other";\n',
    "src/main.ts": 'import * as tokens from "./lib/tokens";\n\nexport function go() {\n  tokens.issue("a");\n  tokens.revoke("b");\n}\n',
  });
  const ts = run(web, "calls", "src/main.ts::go");
  assert.equal(ts.code, 0, ts.stderr);
  assert.match(ts.stdout, /\n4 {2}tokens\.issue\("a"\) +scoped +tokens::issue +certain/);
  assert.match(ts.stdout, /\n5 {2}tokens\.revoke\("b"\) +scoped +tokens::revoke +certain/);
});

test("a call PAL cannot place says what PAL knows: the candidates by name, or the receiver and where it is imported from", (t) => {
  const root = repository(t, PACKAGE);
  // A name built-in types also have, through a parameter with no written type: counted apart, its receiver said, its
  // candidates named on request.
  const look = run(root, "calls", "app/services/exchange.py::look").stdout;
  assert.match(look, /\n9 {2}item\.get\(1\)[^\n]*name-only, built-in name[^\n]*\n {5}a name built-in types also have \(2 candidates by name, listed with --with-name-only\); receiver item: a parameter of look, with no written type\n/);
  const named = run(root, "calls", "app/services/exchange.py::look", "--with-name-only").stdout;
  assert.match(named, /\n {5}a name built-in types also have \(2 candidates by name: app\/services\/other\.py:2, app\/services\/other\.py:7\); receiver item: a parameter of look, with no written type\n/);
  const miss = run(root, "calls", "app/services/exchange.py::miss").stdout;
  assert.match(miss, /\n {6}receiver tokens: imported from app\.services \(as tokens\), app\/services\/__init__\.py; nothing named vanished in the project\n/);
  const context = run(root, "context", "app/services/exchange.py::miss").stdout;
  assert.match(context, /\n {8}not resolved: 1 call \(tokens\.vanished 1\)\n {10}tokens\.vanished: receiver tokens: imported from app\.services/);
  assert.match(run(root, "context", "app/services/exchange.py::look").stdout, /\nCALLS {3}1 call: 0 certain, 1 on a name built-in types also have\n {8}on a name built-in types also have: 1 call \(item\.get 1\): only the name matches, through an object no written type describes, which may be a built-in one\n {8}List \(those calls, with their candidates by name\):/);
});

test("intent words are printed whole, once per output; again, the slug and its state with (words above)", () => {
  const words = "An order needs a positive amount; only then is it saved, and an order of zero or less is refused before anything is written to the store.";
  const intent = { id: "intent:a", kind: "intent" as const, label: "[a]", words, place: "pal/a.pal:1", group: null, states: ["agreed"], notes: [], facts: {}, open: "pal-cli survey --view intents '!a'" };
  const code = (id: string, line: number) => ({ id: `symbol:app/x.py::${id}`, kind: "symbol" as const, label: id, words: null, place: `app/x.py:${line}`, group: null, states: [], notes: [], facts: {}, open: `pal-cli context app/x.py::${id}` });
  const view: View = {
    schema: VIEW_SCHEMA, name: "flow", title: "flow: app/x.py::h", target: "app/x.py::h", level: "flow", question: "flow: what h calls", command: "pal-cli survey --view flow app/x.py::h",
    summary: [], legend: [], groups: [], nodes: [code("h", 1), code("one", 5), code("two", 9), intent],
    edges: [
      { from: "intent:a", to: "symbol:app/x.py::one", kind: "marked", states: [], reason: null, count: 1, place: "app/x.py:6" },
      { from: "intent:a", to: "symbol:app/x.py::two", kind: "marked", states: [], reason: null, count: 1, place: "app/x.py:10" },
      { from: "symbol:app/x.py::h", to: "symbol:app/x.py::one", kind: "calls", states: [], reason: null, count: 1, place: "app/x.py:2" },
      { from: "symbol:app/x.py::h", to: "symbol:app/x.py::two", kind: "calls", states: [], reason: null, count: 1, place: "app/x.py:3" },
    ],
    limits: [], omitted: [], next: [], picture: { centre: "symbol:app/x.py::h", columns: [{ side: "centre", heading: "the routine", nodes: ["symbol:app/x.py::h"] }] },
    around: { left: { heading: "l", end: "to" }, right: { heading: "r", end: "from" } },
  };
  const out = viewText(view);
  assert.ok(out.includes(`“${words}”`), "the words whole");
  assert.equal(out.split(words).length - 1, 1, "once");
  assert.match(out, /\[a\] · agreed \(words above\)/);
  assert.doesNotMatch(out, /…”/);
});

test("a flow starts at a route as the framework reports it; a name that is no routine lists the file's entries; no target ranks the routes", (t) => {
  const root = repository(t, { ...FOCUSED, "app/routes.py": `${FOCUSED["app/routes.py"]}\n\n@router.get("/orders")\ndef list_orders():\n    return []\n` });
  const plain = repository(t, FOCUSED);
  // The path alone, or with its method; both name the same entry as its line does.
  const byLine = run(plain, "survey", "--view", "flow", "app/routes.py:9", "--json").json as { view: View };
  for (const target of ["/orders", "POST /orders", "post /orders"]) {
    const result = run(plain, "survey", "--view", "flow", target, "--json");
    assert.equal(result.code, 0, `${target}\n${result.stderr}`);
    assert.deepEqual((result.json as { view: View }).view.nodes, byLine.view.nodes, target);
  }
  assert.match(run(plain, "survey", "--view", "flow", "/orders").stdout, /^survey: \/orders --view flow\n/);
  // Two entries with that path: each with its place, and the first as a command that runs.
  const both = run(root, "survey", "--view", "flow", "/orders");
  assert.equal(both.code, 2);
  assert.match(both.rawErr, /^error: 2 entries have the path \/orders: POST \/orders at app\/routes\.py:9, GET \/orders at\s+app\/routes\.py:\d+\.\n {2}Run \(the first\): pal-cli survey --view flow app\/routes\.py:9\n$/);
  assert.equal(run(root, "survey", "--view", "flow", "GET /orders").code, 0);
  assert.equal(run(root, "survey", "--view", "flow", "/nowhere").code, 2);
  // A name that is no routine of a file with entries: the command that lists them, and it lists them.
  const wrong = run(plain, "survey", "--view", "flow", "app/routes.py::sign_in");
  assert.equal(wrong.code, 2);
  assert.match(wrong.rawErr, /\n {2}List \(the entries of this file\): pal-cli survey app\/routes\.py --section entry-points\n$/);
  assert.match(run(plain, "survey", "app/routes.py", "--section", "entry-points").stdout, /POST \/orders/);
  assert.match(run(plain, "survey", "--view", "flow", "app/store.py::nope").rawErr, /\n {2}List \(every entry, with its place\): pal-cli survey --section entry-points\n$/);
  // With no target: the routes with the most intents in reach, each a command that runs.
  const guide = run(plain, "survey", "--view", "flow").stdout;
  assert.match(guide, /\n {2}See \(how POST \/orders travels, 2 intents in reach\): pal-cli survey --view flow \/orders\n/);
  assert.equal(run(plain, "survey", "--view", "flow", "/orders").code, 0);
});
