import { test } from "node:test";
import assert from "node:assert/strict";
import { repository, toml } from "../repository.js";
import { run as runCli } from "./run.js";

// Reader round 1's fixes (plan 057/006): a test that requests a route through a client a method builds; a guard a
// factory builds and the raises in it; a binding that may hold either of two values; a string-only link that is no
// request; a file that only passes names on; returned error responses; then the overview's ENTRIES and ADOPTION, the
// entry path filter, the hubs' order and what each decides, an area's deciders, and the folded lists.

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

const LONG = "app/routes_with_a_rather_long_name_that_pushes_the_access_row_past_the_width.py";

const FIXES: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python", frameworks: ["fastapi"], tests: ["tests/**/*.py"] }),
  "pal/": "",
  "app/__init__.py": "",
  "app/gates.py": [
    "from fastapi import HTTPException", "", "",
    "def has_role(claims, role):", "    return role in claims", "", "",
    "def require_role(*roles):", "    async def dependency(request):", "        if not has_role({}, roles[0]):",
    "            raise HTTPException(status_code=403, detail=\"Forbidden here\")", "        return True", "",
    "    return dependency", "", "",
    "require_owner = require_role(\"admin\")", "", "",
    "def body_of(model):", "    async def dependency(request):", "        raise HTTPException(status_code=415, detail=\"Unsupported body\")", "",
    "    return dependency", "",
  ].join("\n"),
  "app/service.py": [
    "class Manager:", "    def redirect(self):", "        return \"/next\"", "", "",
    "def validate(value):", "    if value is None:", "        raise ValueError(\"value is required\")", "    if value == 1:", "        raise ValueError(\"one is refused\")",
    "    if value == 2:", "        raise ValueError(\"two is refused\")", "    if value == 3:", "        raise ValueError(\"three is refused\")",
    "    if value == 4:", "        raise ValueError(\"four is refused\")", "    return value", "",
  ].join("\n"),
  "app/tokens/__init__.py": "",
  "app/tokens/issuer.py": "def issue():\n    return 1\n",
  "app/tokens/verify.py": "def verify():\n    return 2\n",
  "app/facade.py": "from app.tokens.issuer import issue\nfrom app.tokens.verify import verify\n",
  "app/consumer.py": "from app import facade\n\n\ndef use():\n    return facade.issue()\n",
  "app/checker.py": "from app.facade import verify\n\n\ndef check():\n    return verify()\n",
  "app/routes.py": [
    "from fastapi import APIRouter, Depends", "from fastapi.responses import JSONResponse", "",
    "from app.checker import check", "from app.consumer import use", "from app.gates import body_of, require_owner", "from app.service import Manager, validate", "",
    "router = APIRouter(prefix=\"/api/things\")", "", "",
    "@router.post(\"/items\")", "async def create_item(user=Depends(require_owner)):", "    validate(1)", "    return {\"ok\": use()}", "", "",
    "@router.post(\"/exchange\")", "async def exchange(body=Depends(body_of(dict))):", "    validate(str(len(\"x\")) + str(int(\"2\")))",
    "    return JSONResponse({\"error\": \"bad\"}, status_code=400)", "", "",
    "@router.get(\"/pick\")", "async def pick(result=None):", "    manager = result.manager if result else Manager()", "    check()", "    return manager.redirect()", "",
  ].join("\n"),
  [LONG]: "from fastapi import APIRouter\n\nrouter = APIRouter()\n\n\n@router.get(\"/long/one\")\ndef one():\n    return 1\n\n\n@router.get(\"/long/two\")\ndef two():\n    return 2\n",
  "app/main.py": [
    "from fastapi import Depends, FastAPI", "",
    "from app.gates import require_owner", "from app.routes import router", "from app.routes_with_a_rather_long_name_that_pushes_the_access_row_past_the_width import router as long_router", "",
    "app = FastAPI()", "app.include_router(router)", "app.include_router(long_router)", "", "",
    "@app.get(\"/\")", "def home(user=Depends(require_owner)):", "    return \"home\"", "",
  ].join("\n"),
  // Files with code enough for parts: the overview of a larger source.
  ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`app/extra_${index}.py`, `def extra_${index}():\n    return ${index}\n`])),
  "tests/test_routes.py": [
    "from fastapi import FastAPI", "from fastapi.testclient import TestClient", "", "",
    "class TestApi:", "    @staticmethod", "    def _build_client():", "        from app.routes import router", "",
    "        app = FastAPI()", "        app.include_router(router)", "        return TestClient(app)", "",
    "    def test_create(self):", "        response = self._build_client().post(\"/api/things/items\", json={})", "        assert response.status_code == 200", "", "",
    "def test_url_helper(settings):", "    base = settings.base_url.rstrip(\"/\")", "    assert base", "",
  ].join("\n"),
  "tests/test_many.py": `from app.service import validate\n${Array.from({ length: 7 }, (_, index) => `\n\ndef test_value_${index}():\n    assert validate(${index + 10}) == ${index + 10}\n`).join("")}`,
};

test("W1, W5: a test requests a route through a client a method builds; a call that only names a path in a string requests nothing", (t) => {
  const root = repository(t, FIXES);
  const entries = json(root, "survey").sources[0].entry_points as Json[];
  const label = (one: string) => entries.find((entry) => entry.label === one);
  // self._build_client().post("/api/things/items"): the site on the method's result requests the route.
  assert.match(label("POST /api/things/items").tests[0], /tests\/test_routes\.py$/);
  // settings.base_url.rstrip("/") names "/" but is no request: the home route stays untested.
  assert.equal(label("GET /").tests, undefined, "a call the framework plugin does not name as a request is no request");
  const file = run(root, "survey", "app/routes.py").stdout;
  assert.match(file, /app\/routes\.py:\d+ {2}POST \/api\/things\/items\n {8}tests: tests\/test_routes\.py/);
  // The guard's code is reached by the request, not called: said apart, with its own label.
  const gates = run(root, "survey", "app/gates.py").stdout;
  assert.match(gates, /\n {2}requested by test \(1 test function in 1 test file, each calling none of its code but requesting a route it handles or guards, by the route's path, which runs that code\):\n {4}tests\/test_routes\.py:\d+\n {6}TestApi::test_create\n/);
  assert.doesNotMatch(gates, /test_url_helper/);
  assert.doesNotMatch(gates, /called by test/);
});

test("W2, W3: a name bound to a factory's call is the routine the factory returns; a guard written as a call runs it", (t) => {
  const root = repository(t, FIXES);
  // require_owner = require_role("admin"): the entries it runs before reach require_role.dependency and has_role.
  const impact = run(root, "survey", "--view", "impact", "app/gates.py::has_role").stdout;
  // Its callers: require_role.dependency, then the name require_owner that holds it (a caller of the routine it holds).
  assert.match(impact, /\n {8}2 callers in code within 4 calls up; 2 entries reach it within 5 calls \(its handler or guards, then calls\);/);
  const raises = run(root, "survey", "app/gates.py", "--section", "refusals").stdout;
  assert.match(raises, /gates\.py:\d+ {2}in require_role\.dependency\n[^\n]*\n {6}entries reaching it \(2\): GET \/, POST \/api\/things\/items\n/);
  // Depends(body_of(dict)): the framework runs what body_of returns, so its raise is the route's.
  assert.match(raises, /gates\.py:\d+ {2}in body_of\.dependency\n[^\n]*\n {6}entries reaching it \(1\): POST \/api\/things\/exchange\n/);
  const access = run(root, "survey", "--view", "access").stdout;
  assert.match(access, /\n {2}require_owner = require_role\("admin"\)(?: {3}|\n {4})app\/gates\.py:\d+ · runs first for 2 entries in 2 groups/);
  assert.match(access, /\n {2}body_of\.dependency {3}app\/gates\.py:\d+ · runs first for 1 entry in 1 group/);
  const refs = run(root, "refs", "app/gates.py::require_role.dependency", "--up").stdout;
  assert.match(refs, /require_owner/, "CALLERS name the name that holds it");
});

test("W4: a binding that may hold either of two values says where it is bound, and limits the candidates without making the call certain", (t) => {
  const root = repository(t, FIXES);
  const flow = run(root, "survey", "--view", "flow", "/api/things/pick").stdout;
  assert.match(flow, /manager\.redirect: 1 candidate among the classes it may hold, not certain: app\/service\.py:2; receiver manager: bound at app\/routes\.py:\d+ to one of 2 values: a value PAL cannot type \(result\.manager\), or a call of Manager/);
  assert.doesNotMatch(flow, /receiver manager: nothing written says what it holds/);
  assert.match(run(root, "calls", "app/routes.py::pick").stdout, /\n\d+ +manager\.redirect\(\) +- +- +name-only +PAL no\n/, "never certain by a guess");
});

test("W6: a family with no guard says so on its own line when the row is too wide, never a blank runs first", (t) => {
  const root = repository(t, FIXES);
  const access = run(root, "survey", "--view", "access").raw;
  assert.doesNotMatch(access, /runs first:\n/, "no colon with nothing after it");
  // A group's row names its file and family (plan 057/008 W3): its file, then the path its routes share.
  assert.match(access, new RegExp(`\\n {2}${LONG.replace(/[./]/g, "\\$&")} \\S+ {3}2 entries\\n {6}no guard runs first\\n`));
});

test("W7: a file that only passes names on says so, and ranks by the files importing through it", (t) => {
  const root = repository(t, FIXES);
  const facade = json(root, "survey").sources[0].files.find((file: Json) => file.file.endsWith("app/facade.py"));
  assert.deepEqual(facade.reexports, { names: 2, from: 2, through: 2 });
  assert.match(run(root, "survey", "app/facade.py").stdout, /\nFILE {2}app\/facade\.py {2}[^\n]*re-exports 2 names from 2 files; 2 files import through it/);
});

test("C10: an error response the code returns is counted beside raises, and listed on the file screen", (t) => {
  const root = repository(t, FIXES);
  const routes = json(root, "survey").sources[0].files.find((file: Json) => file.file.endsWith("app/routes.py"));
  assert.equal(routes.returns_error.length, 1);
  assert.match(routes.returns_error[0].text, /^return JSONResponse\(\{"error": "bad"\}, status_code=400\)$/);
  assert.equal(routes.returns_error[0].in, "exchange");
  assert.match(run(root, "survey", "app/routes.py").stdout, /\nRETURNS AN ERROR {2}1 {2}\(error responses its code returns, which the framework plugin recognises: refusals counted apart\)\n {2}app\/routes\.py:\d+ {2}in exchange\n/);
});

test("C6: the overview gives the families of entries after the parts, then ADOPTION in four lines; the slices are their lens's", (t) => {
  const root = repository(t, FIXES);
  const out = run(root, "survey").stdout;
  const at = (heading: string) => out.indexOf(`\n${heading}`);
  // ADOPTION is the overview's last block (plan 057/008 N9).
  assert.ok(at("PARTS") < at("ENTRIES") && at("ENTRIES") < at("LENSES") && at("LENSES") < at("NEXT") && at("NEXT") < at("VIEWS") && at("VIEWS") < at("ADOPTION"), "parts, entries, lenses, next, views, adoption");
  assert.match(out, /\nENTRIES {2}3 families of 6 entries \(6 routes\), the most entries first\n/);
  assert.match(out, /\n {2}FAMILY +FILE +ENTRIES +RUNS FIRST\n {2}\/api\/things +app\/routes\.py +3\n {6}runs first: body_of\.dependency \(1 of 3\), require_owner \(1 of 3\)\n {2}\/long +app\/routes_with[^\n]* +2\n {6}runs first: none\n/);
  // A row past 100 columns (the long file name widens every row) puts its RUNS FIRST cell on the line under it.
  assert.match(out, /\n {2}\/ +app\/main\.py +1\n {6}runs first: require_owner\n/);
  assert.match(out, /\n {2}List \(one family's entries, \/api\/things for example\): pal-cli survey --section entry-points \/api\/things\n/);
  assert.doesNotMatch(out, /\nSUGGESTED FIRST SLICES/);
  const adoption = out.slice(at("ADOPTION"));
  assert.match(adoption, /^\nADOPTION {2}PAL maps [^\n]*\n {2}See \(PAL files, refusals left, intents and proofs, slices\): pal-cli survey --section adoption\n$/, "two lines: what PAL maps, and the lens, last");
  const lens = run(root, "survey", "--section", "adoption").stdout;
  assert.match(lens, /\n {2}slices +\d+ suggested slices to map first \(\d+ ranked, from the bottom up\):\n {4}pal-cli survey --section slices\n/);
  assert.match(run(root, "survey", "--section", "slices").stdout, /\nSUGGESTED FIRST SLICES \(a suggestion: you choose\)\n {2}This lens is for adopting PAL, choosing what to map first/);
  for (const step of printedSteps(run(root, "survey").raw)) assert.equal(run(root, ...words(step)).code, 0, step);
});

test("C1: the entry-points lens takes a route path, or a method and path", (t) => {
  const root = repository(t, FIXES);
  const family = run(root, "survey", "--section", "entry-points", "/api/things");
  assert.equal(family.code, 0, family.stderr);
  assert.match(family.stdout, /^survey: the whole workspace --section entry-points \/api\/things\n/);
  assert.match(family.stdout, /\nENTRY POINTS {2}3 {2}\(route 3\)\n/);
  assert.doesNotMatch(family.stdout, /GET \/long\/one/);
  const one = run(root, "survey", "--section", "entry-points", "POST /api/things/exchange").stdout;
  assert.match(one, /\nENTRY POINTS {2}1 {2}\(route 1\)\n/);
  assert.deepEqual(json(root, "survey", "--section", "entry-points", "/api/things").sources[0].entry_points.map((entry: Json) => entry.label),
    ["POST /api/things/items", "POST /api/things/exchange", "GET /api/things/pick"]);
  const none = run(root, "survey", "--section", "entry-points", "/nope");
  assert.equal(none.code, 2);
  assert.match(none.stderr, /^error: no entry has the path '\/nope', or a path under it\.\n {2}List \(every entry, by file\): pal-cli survey --section entry-points --limit \d+\n$/);
  for (const step of printedSteps(none.rawErr)) assert.equal(run(root, ...words(step)).code, 0, step);
  assert.match(run(root).stdout, /\n {2}Which entries does this path have\? +pal-cli survey --section entry-points <route path>\n/);
});

test("C2: hubs say how many entries reach them and what they decide; --by entries orders them so", (t) => {
  const root = repository(t, FIXES);
  const hubs = json(root, "survey", "--section", "hubs").sources[0].hubs as Json[];
  const validate = hubs.find((hub) => hub.symbol.endsWith("::validate"));
  assert.deepEqual([validate.entries, validate.raises, validate.intents], [2, 5, 0]);
  const lens = run(root, "survey", "--section", "hubs").stdout;
  assert.match(lens, /\n {4}LINE +SYMBOL +CALLERS +FROM FILES +ENTRIES\n/);
  assert.match(lens, /\n +\d+ +app\/service\.py::validate +\d+ +\d+ +2\n {8}refuses: 5 refusals in its own body\n/);
  const byEntries = run(root, "survey", "--section", "hubs", "--by", "entries");
  assert.equal(byEntries.code, 0, byEntries.stderr);
  assert.match(byEntries.stdout, /^survey: the whole workspace --section hubs --by entries\n/);
  assert.match(byEntries.stdout, /\nHUBS {2}\d+ {2}\(code with two or more certain callers, the most entries reaching it first, then the most caller files; tests not counted\)\n/);
  for (const step of printedSteps(byEntries.raw)) assert.equal(run(root, ...words(step)).code, 0, step);
  assert.equal(run(root, "survey", "--by", "entries").code, 2, "--by is the hubs lens's");
  assert.match(run(root, "survey", "--section", "hubs", "--by", "callerz").stderr, /^error: --by: one of callers, entries\./);
});

test("C3: an area names its deciders, code that refuses or holds intents, by the entries that reach it", (t) => {
  const root = repository(t, FIXES);
  const area = json(root, "survey").sources[0].areas.areas.find((one: Json) => one.name === "api/things");
  assert.ok(area, JSON.stringify(json(root, "survey").sources[0].areas.areas.map((one: Json) => one.name)));
  assert.deepEqual(area.deciders.map((one: Json) => [one.symbol.split("::")[1], one.entries, one.raises, one.intents]), [["validate", 2, 5, 0]]);
  const one = run(root, "survey", "--section", "areas", "api/things").stdout;
  assert.match(one, /\n {2}deciders {2}1 {2}\(N of 3 · intents and refusals · its name · where it is defined\)\n {4}2 of 3 +5 refusals +validate +app\/service\.py:6\n/);
  assert.match(run(root, "survey", "--section", "areas").stdout, /\n {2}AREA +ENTRIES +FILES +TESTS +PAL +FIRST DECIDER +FIRST HUB\n/);
});

test("C5: long lists fold to their first rows with a count and the command for all, and that command runs", (t) => {
  const root = repository(t, FIXES);
  // A file screen's test functions: the count per test file, the first five, the command for every one.
  const service = run(root, "survey", "app/service.py").stdout;
  assert.match(service, /\n {2}called by test \(7 test functions in 1 test file, each calling its code directly\):\n {4}per test file: tests\/test_many\.py \(7\)\n {4}the first 5:\n/);
  assert.match(service, /\n {4}List \(all 7\): pal-cli survey app\/service\.py --limit 7\n/);
  assert.equal((run(root, "survey", "app/service.py", "--limit", "7").stdout.match(/\n {6}test_value_\d\n/g) ?? []).length, 7);
  // A routine's refusals in a flow: three, then the rest counted, with the command that lists them.
  const flow = run(root, "survey", "--view", "flow", "POST /api/things/items").stdout;
  assert.equal((flow.match(/refuses here, no intent marked: raise ValueError/g) ?? []).length, 3);
  assert.match(flow, /\n +… 2 more in validate\.\n +List: pal-cli survey app\/service\.py --section refusals\n/);
  // Only the LIMITS sentences that applied: no call here is matched by name only.
  assert.doesNotMatch(flow, /A call matched by name only/);
  for (const step of printedSteps(run(root, "survey", "--view", "flow", "POST /api/things/items").raw)) assert.equal(run(root, ...words(step)).code, 0, step);
  // calls: three or more calls of a name the language provides fold into one counted line.
  const calls = run(root, "calls", "app/routes.py::exchange").stdout;
  assert.match(calls, /\nFolded: 4 calls \(4 of a name the language itself provides, outside the project\): str 2, int 1, len 1\n/);
  assert.doesNotMatch(calls, /\n\d+ +str\(/);
  assert.match(run(root, "calls", "app/routes.py::exchange", "--with-name-only").stdout, /\n\d+ +str\(len\("x"\)\)/);
});

test("C7 (and plan 057/008 N10): pal-cli alone prints the guide; pal-cli --help the usage and commands, naming the guide", (t) => {
  const root = repository(t, FIXES);
  const bare = run(root).stdout;
  const help = run(root, "--help").stdout;
  assert.match(bare, /^PAL keeps this project's agreed intents[\s\S]*\nUsage: pal-cli[\s\S]*\npal-cli --help prints the usage and the commands alone\.\n$/);
  assert.match(help, /^Usage: pal-cli/);
  assert.doesNotMatch(help, /By question:/);
  assert.match(help, /\nThe guide \(by question, what PAL gives, the cycle, targets\): pal-cli\n$/);
  assert.doesNotMatch(run(root, "survey", "--help").stdout, /The guide/);
});

test("C8: a context briefing past 120 lines names --brief under its TARGET, and that step runs", async (t) => {
  const { withBriefStep } = await import("../../src/cli/context.js");
  const long = ["TARGET  app/x.py:1   in f", ...Array.from({ length: 130 }, (_, index) => `line ${index}`)].join("\n");
  assert.match(withBriefStep(long, "app/x.py::f"), /^TARGET {2}app\/x\.py:1 {3}in f\n {8}See \(one line per item, as this briefing runs past 120 lines\): pal-cli context app\/x\.py::f --brief\n/);
  assert.equal(withBriefStep("TARGET  app/x.py:1\nshort", "app/x.py::f"), "TARGET  app/x.py:1\nshort");
  assert.equal(withBriefStep(long, null), long, "--brief and --details print no step");
});

test("a context briefing whose WORK starts past 40 lines names its first item for you under TARGET; WORK keeps how", async () => {
  const { withBriefStep, withWorkStep } = await import("../../src/cli/context.js");
  const body = Array.from({ length: 45 }, (_, index) => `line ${index}`);
  const work = (first: string) => ["TARGET  app/x.py", ...body, `WORK    ${first}`, "          Next: Implement f in app/x.py", "NEXT    none"].join("\n");
  assert.match(withWorkStep(work("A PAL declaration has no code at pal/x.pal:3")), /^TARGET {2}app\/x\.py\n {8}Next \(WORK below says how\): A PAL declaration has no code at pal\/x\.pal:3\nline 0\n/);
  for (const first of ["none", "for you: none", "for the human: [a] proposed (its words not agreed yet)"]) assert.equal(withWorkStep(work(first)), work(first), first);
  const short = ["TARGET  app/x.py", "WORK    A PAL declaration has no code at pal/x.pal:3"].join("\n");
  assert.equal(withWorkStep(short), short, "a short briefing shows WORK on its first screen");
  // Under the --brief step when both are printed.
  const long = ["TARGET  app/x.py", ...Array.from({ length: 130 }, (_, index) => `line ${index}`), "WORK    A PAL declaration has no code at pal/x.pal:3"].join("\n");
  assert.match(withWorkStep(withBriefStep(long, "app/x.py")), /^TARGET[^\n]*\n {8}See \(one line per item[^\n]*\n {8}Next \(WORK below says how\): /);
});

test("C6: with no framework the source's lines say entries are unknown and no ENTRIES block is printed; a framework that finds none says so", async (t) => {
  const { viewsFixture } = await import("../views-fixture.js");
  const plain: Record<string, string> = { ...viewsFixture(), "pal/": "" };
  const plainRoot = repository(t, plain);
  const none = run(plainRoot, "survey").stdout;
  assert.doesNotMatch(none, /\nENTRIES /);
  assert.match(none, /\n {2}entries {2}unknown: no framework is named/);
  assert.match(run(plainRoot, "survey", "--section", "adoption").stdout, /\nADOPTION {2}\(how much PAL maps yet: not where the code is\)\n {2}PAL {6}maps /);
  const framed = run(repository(t, { ...plain, "pal.toml": plain["pal.toml"]!.replace('languages = ["python"]', 'languages = ["python"]\nframeworks = ["fastapi"]') }), "survey").stdout;
  assert.match(framed, /\nENTRIES {2}none: the framework plugins named \(fastapi\) find no route or other entry in this source\n/);
});
