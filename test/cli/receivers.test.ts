import { test } from "node:test";
import assert from "node:assert/strict";
import { repository, toml } from "../repository.js";
import { run } from "./run.js";

// Plan 057/002: a call PAL cannot place. The receiver decides, by written facts only: a written type (read as the
// language writes it, Optional[X] is an X), a literal, a call of the language's own type, an attribute the class binds;
// a call through something outside the project is counted with the calls that leave it, never offered candidates. A
// name built-in types also have, through an object no written type describes, is counted apart and never dropped. A
// parameter's default is no call of its routine. calls, context's CALLS and the flow view count the same call sites.

type Json = Record<string, any>;

const PYTHON: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/registry.py": [
    "class Registry:",
    "    def get(self, key):",
    "        return key",
    "",
    "    def close(self):",
    "        return None",
    "",
    "",
    "class Plugin:",
    "    def evaluate(self, value):",
    "        return value",
    "",
    "",
    "def get_registry() -> \"Registry\":",
    "    return Registry()",
    "",
  ].join("\n"),
  "app/models.py": [
    "from typing import Optional",
    "",
    "",
    "class Rule:",
    "    def to_dict(self):",
    "        return {}",
    "",
    "",
    "class Section:",
    "    rule: Optional[Rule] = None",
    "",
    "    def to_dict(self):",
    "        return self.rule.to_dict()",
    "",
  ].join("\n"),
  // A class of the project that derives from the language's own dict and defines get: a dict-typed value may be it.
  "app/bag.py": "class Bag(dict):\n    def get(self, key):\n        return key\n",
  "app/service.py": [
    "from typing import Any, Dict, Optional",
    "",
    "import httpx",
    "from fastapi import APIRouter, Query, Request",
    "",
    "from app.registry import Registry, get_registry",
    "",
    "router = APIRouter()",
    "client = httpx.Client()",
    "",
    "",
    "class Service:",
    "    def __init__(self):",
    "        self.registry = Registry()",
    "        self.http = httpx.Client()",
    "",
    "    def run(self, key):",
    "        self.registry.get(key)",
    "        return self.http.get(key)",
    "",
    "",
    "@router.get(\"/items\")",
    "def handle(request: Request, flow: Optional[Registry], payload: Dict[str, Any], quoted: \"Registry\", anything: Any, limit: int = Query(10)):",
    "    request.cookies.get(\"a\")",
    "    request.headers.get(\"b\")",
    "    flow.get(\"c\")",
    "    payload.get(\"d\")",
    "    quoted.close()",
    "    anything.get(\"e\")",
    "    cache = {}",
    "    cache.get(\"f\")",
    "    client.get(\"g\")",
    "    client.stream(\"h\")",
    "    get_registry().get(\"i\")",
    "    return limit",
    "",
    "",
    "def lifespan(app):",
    "    app.state.registry.close()",
    "",
    "",
    "def bagged(bag: dict):",
    "    return bag.get(\"k\")",
    "",
  ].join("\n"),
  "tests/test_service.py": [
    "def test_reads(response, plugin):",
    "    assert response.get(\"x\") is None",
    "    assert plugin.evaluate(1) == 1",
    "",
  ].join("\n"),
};

/** The commands an output prints as steps: `pal-cli …` to the end of a line, after a label or alone under one. */
function printedSteps(text: string): string[] {
  return [...new Set(text.split("\n").flatMap((line) => {
    const found = /(?:^|: |^\s+)(pal-cli(?: \S+)+)\s*$/.exec(line);
    return found ? [found[1]!] : [];
  }))];
}
const words = (command: string): string[] => [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);

test("each class of receiver: outside by a written type, literal or library attribute; certain by an unwrapped type, a field's type, an attribute the class binds; a built-in name kept apart", (t) => {
  const root = repository(t, PYTHON);
  // Every row, the calls on a name built-in types also have too (folded without --with-name-only, plan 057/006).
  const calls = run(root, "calls", "app/service.py::handle", "--with-name-only");
  assert.equal(calls.code, 0, calls.stderr);
  const out = calls.stdout;
  assert.match(run(root, "calls", "app/service.py::handle").stdout, /\nFolded: 3 calls \(3 on a name built-in types also have, name-only\): /);
  // Every call site of the body in one kind; the default in the signature named, not counted.
  assert.match(out, /\n11 calls: 4 certain, 3 on a name built-in types also have, 4 outside the project\n/);
  assert.match(out, /request\.cookies\.get\("a"\)[^\n]*outside[^\n]*\n +outside the project: receiver request: a parameter of handle, typed Request \(imported from fastapi, a module the project does not hold\)\n/);
  assert.match(out, /request\.headers\.get\("b"\)[^\n]*outside/);
  assert.match(out, /flow\.get\("c"\)[^\n]*certain/, "Optional[Registry] is a Registry");
  // Dict[str, Any] is a dict, and Bag, a class of the project, derives from dict and defines get: kept as a match.
  assert.match(out, /payload\.get\("d"\)[^\n]*name-only, built-in name[^\n]*\n +a name built-in types also have \(2 candidates by name: [^)]*\); receiver payload: a parameter of handle, typed Dict\[str, Any\] \(dict: the language's own type\)\n/);
  assert.match(out, /quoted\.close\(\)[^\n]*certain/, "a quoted annotation");
  assert.match(out, /anything\.get\("e"\)[^\n]*name-only, built-in name[^\n]*\n +a name built-in types also have \(2 candidates by name: [^)]*\); receiver anything: a parameter of handle, typed Any \(a type that may hold anything, or one PAL cannot read\)\n/);
  assert.match(out, /cache\.get\("f"\)[^\n]*outside[^\n]*\n +outside the project: receiver cache: bound to a literal \(dict, the language's own type\) at app\/service\.py:30\n/);
  // A value a library's call built: nothing written says what it holds, so a name the project has stays a match.
  assert.match(out, /client\.get\("g"\)[^\n]*name-only, built-in name[^\n]*\n[^\n]*receiver client: a value of app\/service\.py, bound to a call of httpx\.Client \(imported from httpx, a module the project does not hold\), which may give any object at app\/service\.py:9\n/);
  assert.match(out, /client\.stream\("h"\)[^\n]*outside/, "a name no member of the project has, through a value from outside");
  assert.match(out, /get_registry\.get[^\n]*certain|get_registry\(\)\.get\("i"\)[^\n]*certain/);
  assert.match(out, /\nIn its signature, not counted \(a parameter's default runs where the routine is defined or called\): 1 call \(Query 1\)\n/);
  assert.match(run(root, "calls", "app/service.py::handle").stdout, /\n {2}List \(every call, the folded ones too, and their candidates by name\):\s+pal-cli calls app\/service\.py::handle --with-name-only\n/);
  const json = run(root, "calls", "app/service.py::handle", "--json").json as Json;
  assert.deepEqual(json.counts, { total: 11, certain: 4, name_only: 0, builtin_name: 3, outside: 4, unresolved: 0 });
  assert.deepEqual(json.signature_calls, ["Query"]);
  assert.equal(json.sites.find((site: Json) => site.text.startsWith("request.cookies.get")).placed, "outside");
  assert.equal(json.sites.find((site: Json) => site.text.startsWith("anything.get")).builtin_name, true);
  const named = run(root, "calls", "app/service.py::handle", "--with-name-only").stdout;
  assert.match(named, /^calls: app\/service\.py::handle --with-name-only\n/);
  assert.match(named, /\n +a name built-in types also have \(2 candidates by name: app\/bag\.py:2, app\/registry\.py:2\); receiver anything:/);

  // The same kinds and counts in context's CALLS and the flow view.
  const context = run(root, "context", "app/service.py::handle").stdout;
  assert.match(context, /\nCALLS {3}11 calls: 4 certain, 3 on a name built-in types also have, 4 outside the project; the certain and name-only ones in written order/);
  assert.match(context, /\n {8}on a name built-in types also have: 3 calls \(anything\.get 1, client\.get 1, payload\.get 1\): only the name matches/);
  assert.match(context, /\n {8}outside the project: 4 calls \(cache\.get 1, client\.stream 1, request\.cookies\.get 1, request\.headers\.get 1\)\n/);
  assert.match(context, /\n {8}in its signature, not counted \(a parameter's default runs where the routine is defined or called\): 1 call \(Query 1\)\n/);
  const flow = run(root, "survey", "--view", "flow", "/items");
  assert.equal(flow.code, 0, flow.stderr);
  assert.match(flow.stdout, /also 4 calls outside the project \(cache\.get 1, client\.stream 1, request\.cookies\.get 1, request\.headers\.get 1\); 3 calls on a name built-in types also have \(anything\.get 1, client\.get 1, payload\.get 1\); 1 call in its signature, not counted \(Query 1\)/);
  assert.doesNotMatch(flow.stdout, /candidates by name: app\/bag\.py/, "no candidate is offered for a call outside the project or on a built-in name");
  assert.match(flow.stdout, /List \(every call of handle, with what PAL knows, candidates by name too\): pal-cli calls app\/service\.py::handle --with-name-only/);
  const view = (run(root, "survey", "--view", "flow", "/items", "--json").json as Json).view;
  const handler = view.nodes.find((node: Json) => node.label === "handle");
  assert.deepEqual([handler.facts.calls, handler.facts.byName, handler.facts.builtinName, handler.facts.outside, handler.facts.unresolved, handler.facts.signature], [4, 0, 3, 4, 0, 1]);

  // Certain by what is written: a field's type, an attribute the class binds in its constructor.
  assert.match(run(root, "calls", "app/models.py::Section.to_dict").stdout, /self\.rule\.to_dict\(\)[^\n]*certain/);
  assert.match(run(root, "calls", "app/service.py::Service.run").stdout, /self\.registry\.get\(key\)[^\n]*certain[^\n]*\n[^\n]*self\.http\.get\(key\)[^\n]*name-only, built-in name/);
});

test("refs keep every real caller: a certain one by an unwrapped type, a built-in name counted and listed on request, a subclass of the language's own type", (t) => {
  const root = repository(t, PYTHON);
  const get = run(root, "refs", "app/registry.py::Registry.get", "--up");
  assert.match(get.stdout, /UP \(2 of 2 users\)/);
  assert.match(get.stdout, /app\/service\.py::handle · certain/);
  assert.match(get.stdout, /app\/service\.py::Service\.run · certain/);
  // The certain sites only: handle's flow.get and get_registry().get, Service.run's self.registry.get.
  assert.match(get.stdout, /app\/service\.py::handle · certain · app\/service\.py:26:5, app\/service\.py:34:5\n/);
  assert.match(get.stdout, /\n {2}\d+ name-only sites on a name built-in types also have left out \(\d+ users have no other\): the object may be a built-in one\n {2}List \(with them\): pal-cli refs app\/registry\.py::Registry\.get --up 30 --down 0 --with-name-only\n/);
  const all = run(root, "refs", "app/registry.py::Registry.get", "--up", "--with-name-only", "--json").json as Json;
  const users = all.up.files.flatMap((file: Json) => file.symbols.map((symbol: Json) => symbol.id));
  // payload.get (Dict) and cache.get (a dict literal) are outside the project: no user, even on request.
  assert.ok(users.some((id: string) => id.endsWith("::bagged")), `bag: dict may be a Bag, which defines get: kept; ${users.join(", ")}`);
  assert.ok(!users.some((id: string) => id.endsWith("::lifespan")), "a close, not a get");
  // The guard of the plan: a chain through a bag the project fills (app.state.registry) is never decided: the only
  // caller of close stays, on request.
  const close = run(root, "refs", "app/registry.py::Registry.close", "--up", "--with-name-only", "--json").json as Json;
  const closers = close.up.files.flatMap((file: Json) => file.symbols.map((symbol: Json) => symbol.id));
  assert.ok(closers.some((id: string) => id.endsWith("::lifespan")), JSON.stringify(closers));
  assert.ok(closers.some((id: string) => id.endsWith("::handle")), "quoted: \"Registry\" is a Registry");
  // context's CALLERS counts the same users and the ones it leaves out.
  const context = run(root, "context", "app/registry.py::Registry.close").stdout;
  assert.match(context, /\nCALLERS 1 user: 1 in code \(1 file\), 0 in tests; 1 more user only by a name built-in types also have, left out\n/);
  assert.match(context, /List \(with those on a name built-in types also have\): pal-cli refs app\/registry\.py::Registry\.close --up all --with-name-only/);
});

test("test reach counts no match on a name built-in types also have; BY ENTRY counts call sites", (t) => {
  const root = repository(t, PYTHON);
  const [source] = (run(root, "survey", "--json").json as Json).sources;
  const registry = source.files.find((file: Json) => file.file.endsWith("registry.py"));
  // plugin.evaluate matches Plugin.evaluate by name; response.get matches Registry.get only by a name dict also has.
  assert.deepEqual(registry.tests_by_name, ["tests/test_service.py"]);
  const bag = source.files.find((file: Json) => file.file.endsWith("bag.py"));
  assert.deepEqual(bag.tests_by_name, [], "response.get is no reach of Bag.get");
  const entry = source.entry_points.find((one: Json) => one.label.endsWith("/items"));
  assert.equal(entry.name_only_calls, undefined);
  assert.equal(entry.builtin_name_calls, 3, "anything.get, client.get and payload.get: call sites, not candidates");
  assert.match(run(root, "survey", "app/registry.py").stdout, /by name {2}\(a call that matches by name only, not counting a name built-in types also have\) tests\/test_service\.py/);
});

test("G27: every step calls, context, refs and the flow print around a call PAL cannot place runs as printed", (t) => {
  const root = repository(t, PYTHON);
  const outputs = [
    run(root, "calls", "app/service.py::handle").raw,
    run(root, "calls", "app/service.py::handle", "--with-name-only").raw,
    run(root, "context", "app/service.py::handle").raw,
    run(root, "context", "app/registry.py::Registry.close").raw,
    run(root, "refs", "app/registry.py::Registry.get").raw,
    run(root, "refs", "h", "app/registry.py::Registry.close", "--up").raw,
    run(root, "survey", "--view", "flow", "/items").raw,
    run(root, "survey", "--section", "entry-points").raw,
  ];
  const steps = [...new Set(outputs.flatMap(printedSteps))];
  assert.ok(steps.some((step) => step.endsWith("--with-name-only")), steps.join("\n"));
  for (const step of steps) {
    const ran = run(root, ...words(step));
    assert.notEqual(ran.code, 2, `${step}\n${ran.raw}${ran.rawErr}`);
  }
});

test("typescript: a union with undefined is its class; a Map's get and a library's construction leave the project", (t) => {
  const root = repository(t, {
    "pal.toml": toml({ alias: "web", pal: "pal", path: "src", language: "typescript" }),
    "pal/": "",
    "src/user.ts": "export class User {\n  get(key: string): string {\n    return key;\n  }\n}\n",
    "src/use.ts": [
      "import { Client } from \"some-lib\";",
      "import { User } from \"./user\";",
      "",
      "export class Store {",
      "  client: Client;",
      "  constructor() {",
      "    this.client = new Client();",
      "  }",
      "  read(user: User | undefined, raw: any): string {",
      "    const seen = new Map<string, string>();",
      "    seen.get(\"a\");",
      "    this.client.get(\"b\");",
      "    raw.get(\"c\");",
      "    return user!.get(\"d\");",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  const json = run(root, "calls", "src/use.ts::Store.read", "--json").json as Json;
  const placed = Object.fromEntries(json.sites.map((site: Json) => [site.text.replace(/\(.*$/s, ""), site.builtin_name ? "built-in name" : site.placed]));
  assert.deepEqual(placed, { Map: "outside", "seen.get": "outside", "this.client.get": "outside", "raw.get": "built-in name", "user!.get": "certain" });
});
