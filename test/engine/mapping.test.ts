import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { buildMapping, loadWorkspace, type Mapping } from "../../src/index.js";
import { BACKEND, offline, repository, toml } from "../repository.js";
import { codes, PYTHON, references, TYPESCRIPT } from "./fixtures.js";

async function mapping(t: TestContext, files: Record<string, string>): Promise<Mapping> {
  return buildMapping(await loadWorkspace(repository(t, files), { install: offline }));
}

/** A one-module Python source: `pal/backend/m.pal` over `backend/app/m.py`, plus any other files. */
function module(pal: string, code: string, others: Record<string, string> = {}): Record<string, string> {
  return { "pal.toml": toml(BACKEND), "pal/backend/m.pal": pal, "backend/app/m.py": code, ...others };
}

function lookup(result: Mapping, text: string): string {
  return references(result, "pal/backend/m.pal").find((line) => line.split(" ")[1] === text) ?? `no reference ${text}`;
}

test("the catalog: the source's files, tests wherever their globs reach, without excluded or gitignored files", async (t) => {
  const result = await mapping(t, PYTHON);
  const files = [...result.catalog.values()].map((file) => `${file.path}${file.test ? " (test)" : ""}`);
  assert.ok(files.includes("backend/tests/test_register.py (test)"));
  assert.ok(files.includes("backend/app/auth/register.py"));
  assert.ok(!files.some((path) => path.includes("migrations") || path.includes("vendor")), files.join(", "));
  assert.deepEqual(files, [...files].sort());
});

test("declarations map to the symbol of the same qualified name; a missing one is E204", async (t) => {
  const result = await mapping(t, PYTHON);
  const mapped = Object.fromEntries(result.declarations.filter((item) => item.file === "pal/backend/auth/register.pal").map((item) => [item.qualifiedName, item.symbol?.id ?? null]));
  assert.deepEqual(mapped, {
    MAX: "MAX",
    normalize_email: "normalize_email",
    register: "register",
    workspace: "workspace",
    "workspace.validate": "workspace.validate",
    Registrar: "Registrar",
    "Registrar.store": "Registrar.store",
    "Registrar.submit": "Registrar.submit",
    signup: "signup",
    cart_total: "cart_total",
    missing_one: null,
  });
  assert.ok(codes(result).includes("E204 pal/backend/auth/register.pal:25"));
});

test("a declaration maps only to a symbol of a kind it can be", async (t) => {
  const result = await mapping(t, module("routine Thing(x)\nclass helper\n", "class Thing: ...\ndef helper(): ...\n"));
  assert.deepEqual(result.declarations.map((item) => item.symbol), [null, null]);
  const messages = result.diagnostics.filter(({ code }) => code === "E204").map(({ message }) => message);
  assert.match(messages[0]!, /`Thing` there is a class, which a routine cannot be/);
  assert.match(messages[1]!, /`helper` there is a function, which a class cannot be/);
});

test("one PAL file maps to Python functions and methods, and to TypeScript functions, arrow functions and methods", async (t) => {
  const python = await mapping(t, PYTHON);
  const kinds = (result: Mapping, file: string) =>
    Object.fromEntries(result.declarations.filter((item) => item.file === file && item.symbol).map((item) => [item.qualifiedName, result.catalog.get(item.symbol!.file)!.scan.symbols.find((symbol) => symbol.id === item.symbol!.id)!.kind]));
  assert.equal(kinds(python, "pal/backend/auth/register.pal")["register"], "function");
  assert.equal(kinds(python, "pal/backend/auth/register.pal")["Registrar.submit"], "method");
  const typescript = await mapping(t, TYPESCRIPT);
  assert.deepEqual(kinds(typescript, "pal/web/api/client.pal"), {
    request: "function",
    toUrl: "function",
    ApiClient: "class",
    "ApiClient.get": "method",
    Envelope: "interface",
    "Envelope.ok": "field",
    Status: "enum",
    "Status.OK": "enum_member",
    "Status.FAILED": "enum_member",
  });
  const toUrl = typescript.catalog.get("frontend/src/api/client.ts")!.scan.symbols.find((symbol) => symbol.id === "toUrl")!;
  assert.deepEqual(toUrl.params.map((param) => param.name), ["path"], "an arrow function assigned to a name is a function with its parameters");
});

test("each stage kind resolves where 13 §5.1 says, in Python", async (t) => {
  const lines = references(await mapping(t, PYTHON), "pal/backend/auth/register.pal");
  const expected = [
    "@backend/auth/register.pal::register@0.1 normalize_email mapped -> declaration @backend/auth/register.pal::normalize_email = backend/app/auth/register.py::normalize_email",
    "@backend/auth/register.pal::register@1.1 &create_user mapped -> anchor backend/app/auth/register.py#create_user in register",
    "@backend/auth/register.pal::register@1.2 ::verify_email mapped -> function backend/app/users/emails.py::verify_email",
    "@backend/auth/register.pal::register@1.3 emails::send_template mapped -> function backend/app/users/emails.py::send_template",
    "@backend/auth/register.pal::workspace@0.1 load unresolved",
    "@backend/auth/register.pal::workspace@0.2 workspace::validate mapped -> declaration @backend/auth/register.pal::workspace.validate = backend/app/auth/register.py::workspace.validate",
    "@backend/auth/register.pal::workspace@0.3 validate mapped -> declaration @backend/auth/register.pal::workspace.validate = backend/app/auth/register.py::workspace.validate",
    "@backend/auth/register.pal::Registrar#0 RegistrationError mapped -> class backend/app/core/errors.py::RegistrationError",
    "@backend/auth/register.pal::Registrar.submit@0.1 check mapped -> method backend/app/auth/register.py::Registrar.check",
    "@backend/auth/register.pal::Registrar.submit@0.2 &persist mapped -> anchor backend/app/auth/register.py#persist in Registrar.submit",
    "@backend/auth/register.pal::Registrar.submit@0.3 store.add mapped -> declaration @backend/auth/register.pal::Registrar.store = backend/app/auth/register.py::Registrar.store",
    "@backend/auth/register.pal::Registrar.submit@0.4 &elsewhere mapped -> anchor backend/app/auth/register.py#elsewhere in Registrar.check",
    "@backend/auth/register.pal::signup@0.1 service.check_username unresolved",
    "@backend/auth/register.pal::signup@0.2 channel.send mapped -> parameter channel",
    "@backend/auth/register.pal::cart_total@0.1 checkout::pricing::total mapped -> function backend/app/checkout/pricing.py::total",
    "@backend/auth/register.pal::cart_total@0.2 @backend/checkout/pricing::total mapped -> function backend/app/checkout/pricing.py::total",
    "@backend/auth/register.pal::cart_total@0.3 users::emails::UserService::check_username mapped -> method backend/app/users/emails.py::UserService.check_username",
  ];
  for (const line of expected) assert.ok(lines.includes(line), `${line}\nnot in:\n${lines.join("\n")}`);
});

test("each stage kind resolves where 13 §5.1 says, in TypeScript", async (t) => {
  assert.deepEqual(references(await mapping(t, TYPESCRIPT), "pal/web/api/client.pal"), [
    "@web/api/client.pal::request#0 Envelope mapped -> declaration @web/api/client.pal::Envelope = frontend/src/api/client.ts::Envelope",
    "@web/api/client.pal::request@0.0 path mapped -> parameter path",
    "@web/api/client.pal::request@0.1 toUrl mapped -> declaration @web/api/client.pal::toUrl = frontend/src/api/client.ts::toUrl",
    "@web/api/client.pal::request@0.2 ::withAuth mapped -> function frontend/src/api/auth.ts::withAuth",
    "@web/api/client.pal::request@0.3 &send mapped -> anchor frontend/src/api/client.ts#send in request",
    "@web/api/client.pal::ApiClient.get@0.0 path mapped -> parameter path",
    "@web/api/client.pal::ApiClient.get@0.1 request mapped -> declaration @web/api/client.pal::request = frontend/src/api/client.ts::request",
    "@web/api/client.pal::Envelope.ok#0 boolean mapped -> builtin boolean",
  ]);
});

test("file-level statements resolve against the covered file's top-level code", async (t) => {
  const result = await mapping(t, PYTHON);
  assert.deepEqual(references(result, "pal/backend/jobs/worker.pal"), [
    "@backend/jobs/worker.pal@0.0 get_args mapped -> function backend/app/jobs/worker.py::get_args",
    "@backend/jobs/worker.pal@0.1 validate mapped -> function backend/app/jobs/worker.py::validate",
    "@backend/jobs/worker.pal@0.2 &run mapped -> anchor backend/app/jobs/worker.py#run in top level",
    "@backend/jobs/worker.pal@0.3 ::helper unresolved",
    "@backend/jobs/worker.pal@0.4 ve unresolved (hint ::ve)",
  ]);
  const input = result.references.find((reference) => reference.key === "@backend/jobs/worker.pal@0.0")!;
  assert.equal(input.call, true, "an input that is a routine is the flow's first call");
});

test("a bare name never resolves to an imported name, an anchor or another file's symbol", async (t) => {
  const result = await mapping(
    t,
    module("routine f(x)\n  return x|verify|mark|other\n", "from app.v import verify\n\ndef f(x):\n    # pal-anchor: mark\n    verify(x)\n    other(x)\n", { "backend/app/v.py": "def verify(x): ...\n", "backend/app/o.py": "def other(x): ...\n" }),
  );
  assert.equal(lookup(result, "verify"), "@backend/m.pal::f@0.1 verify unresolved (hint ::verify)");
  assert.equal(lookup(result, "mark"), "@backend/m.pal::f@0.2 mark unresolved (hint &mark)");
  assert.equal(lookup(result, "other"), "@backend/m.pal::f@0.3 other unresolved (hint ::other)");
});

test("the hint names `&name` only for an anchor of the routine itself", async (t) => {
  const result = await mapping(t, module("routine f(x)\n  x|&mark\n\nroutine g(x)\n  return x|mark\n", "def f(x):\n    # pal-anchor: mark\n    x.done = True\n\ndef g(x):\n    return x\n"));
  assert.equal(lookup(result, "mark"), "@backend/m.pal::g@0.1 mark unresolved", "the anchor is in `f`, so `&mark` in `g` would only be anchor_elsewhere");
});

test("a shared stage resolves outside the covered file only; two equally good matches are E205", async (t) => {
  const result = await mapping(t, module("routine f(x)\n  return x|::own|::dup|::alias_target\n", "from app.a import alias_target as at\n\ndef own(x): ...\ndef f(x): ...\n", {
    "backend/app/a.py": "def dup(): ...\ndef alias_target(): ...\n",
    "backend/app/b.py": "def dup(): ...\ndef alias_target(): ...\n",
  }));
  assert.equal(lookup(result, "::own"), "@backend/m.pal::f@0.1 ::own unresolved (hint own)");
  assert.equal(lookup(result, "::dup"), "@backend/m.pal::f@0.2 ::dup unresolved");
  assert.equal(lookup(result, "::alias_target"), "@backend/m.pal::f@0.3 ::alias_target mapped -> function backend/app/a.py::alias_target", "the import decides between two files");
  assert.deepEqual(codes(result), ["E202 pal/backend/m.pal:2", "E205 pal/backend/m.pal:2"], "`::own` is unresolved; `::dup` is ambiguous only");
});

test("a symbol imported twice, directly and under an alias, is one target of a shared stage", async (t) => {
  const result = await mapping(t, module("routine f(x)\n  x|::verify\n", "from app.v import verify\nfrom app.v import verify as ve\n\ndef f(x):\n    ve(x)\n", { "backend/app/v.py": "def verify(x): ...\n" }));
  assert.equal(lookup(result, "::verify"), "@backend/m.pal::f@0.1 ::verify mapped -> function backend/app/v.py::verify");
});

test("`from app import pricing` names the module app/pricing.py, with or without app/__init__.py", async (t) => {
  for (const init of [{}, { "backend/app/__init__.py": "" }]) {
    const code = "from app import pricing\n\ndef f(cart):\n    return pricing.base(cart)\n";
    const result = await mapping(t, module("routine f(cart)\n  return pricing::base|cart.total\n", code, { "backend/app/pricing.py": "def base(cart): ...\n", ...init }));
    assert.equal(lookup(result, "pricing::base"), "@backend/m.pal::f@0.0 pricing::base mapped -> function backend/app/pricing.py::base");
    const input = result.references.find((reference) => reference.text === "pricing::base")!;
    assert.equal(input.call, true, "a scoped input that is a function is the flow's first call");
    assert.equal(input.implementation?.state, "implemented", "the call is a ref to the module's function");
  }
});

test("a routine scope is written only inside that routine's block (E206)", async (t) => {
  const result = await mapping(t, module("routine outer(x)\n  routine inner(y)\n  return x|outer::inner\n\nroutine other(x)\n  return x|outer::inner\n", "def outer(x):\n    def inner(y): ...\n    inner(x)\n\ndef other(x): ...\n"));
  assert.equal(lookup(result, "outer::inner"), "@backend/m.pal::outer@0.1 outer::inner mapped -> declaration @backend/m.pal::outer.inner = backend/app/m.py::outer.inner");
  assert.deepEqual(codes(result), ["E206 pal/backend/m.pal:6"]);
});

test("an unresolved scoped stage names the first scope segment that lacks the next, even a package without a module of its own", async (t) => {
  const result = await mapping(t, module("routine f(x)\n  return x|users::nothing::verify|users::emails::absent\n", "def f(x): ...\n", { "backend/app/users/emails.py": "def verify(x): ...\n" }));
  assert.deepEqual(result.references.filter((reference) => reference.role === "stage").map((reference) => reference.fix), ["Create nothing in users", "Create absent in users::emails"]);
});

test("wrong separators are E207 in both directions, with the other spelling", async (t) => {
  const result = await mapping(t, module("routine f(x)\n  return x|Service.run|x::run\n", "class Service:\n    def run(self): ...\n\ndef f(x): ...\n"));
  const messages = result.diagnostics.filter(({ code }) => code === "E207").map(({ message }) => message);
  assert.equal(messages.length, 2);
  assert.match(messages[0]!, /`Service` is a class, not a value: write `Service::run`/);
  assert.match(messages[1]!, /`x` is a value, not a module, class or routine: write `x\.run`/);
});

test("a member stage on a typed value must exist on every alternative; untyped or `?` values are not checked", async (t) => {
  const pal = "routine f(a: Svc, b: Svc or Other, c, d: ?)\n  return a|a.run|b.run|c.anything|d.whatever\n";
  const code = "class Svc:\n    def run(self): ...\n\nclass Other:\n    def stop(self): ...\n\ndef f(a, b, c, d): ...\n";
  const result = await mapping(t, module(pal, code));
  assert.equal(lookup(result, "a.run"), "@backend/m.pal::f@0.1 a.run mapped -> method backend/app/m.py::Svc.run");
  assert.equal(lookup(result, "b.run"), "@backend/m.pal::f@0.2 b.run unresolved (hint Svc::run)", "never another value's member, which would change the value");
  assert.equal(lookup(result, "c.anything"), "@backend/m.pal::f@0.3 c.anything mapped -> parameter c");
  assert.equal(lookup(result, "d.whatever"), "@backend/m.pal::f@0.4 d.whatever mapped -> parameter d");
  assert.match(result.diagnostics.find(({ code }) => code === "E202")!.message, /`Other` has no member `run`: add it to `Other`/);
});

test("an alternative that names no class of the source leaves only itself unchecked", async (t) => {
  const pal = "routine f(a: OrderedDict or Svc, b: OrderedDict or Svc, c: OrderedDict)\n  return a|a.run|b.stop|c.move_to_end\n";
  const code = "from collections import OrderedDict\n\nclass Svc:\n    def run(self): ...\n\ndef f(a, b, c): ...\n";
  const result = await mapping(t, module(pal, code));
  assert.equal(lookup(result, "a.run"), "@backend/m.pal::f@0.1 a.run mapped -> method backend/app/m.py::Svc.run");
  assert.equal(lookup(result, "b.stop"), "@backend/m.pal::f@0.2 b.stop unresolved", "the member must still exist on `Svc`");
  assert.equal(lookup(result, "c.move_to_end"), "@backend/m.pal::f@0.3 c.move_to_end mapped -> parameter c");
});

test("a hint names a member of a typed value, or the one scope that resolves the name", async (t) => {
  const pal = "routine f(svc: Svc)\n  return svc|run|::stop|tools::halt|again\n";
  const code = "from app import tools\n\nclass Svc:\n    def run(self): ...\n\nclass Tool:\n    def stop(self): ...\n    def halt(self): ...\n    def again(self): ...\n\nclass Kit:\n    def again(self): ...\n\ndef f(svc): ...\n";
  const result = await mapping(t, module(pal, code, { "backend/app/tools.py": "def other(): ...\n" }));
  const hints = result.references.filter((reference) => reference.role === "stage").map((reference) => [reference.text, reference.hint]);
  assert.deepEqual(hints, [["run", "svc.run"], ["::stop", "Tool::stop"], ["tools::halt", "Tool::halt"], ["again", null]], "`again` is in two classes, so no single scope is hinted");
});

test("a member inherited from a base class exists on the type", async (t) => {
  const result = await mapping(t, module("routine f(a: Child)\n  return a|a.run\n", "class Base:\n    def run(self): ...\n\nclass Child(Base): ...\n\ndef f(a): ...\n"));
  assert.equal(lookup(result, "a.run"), "@backend/m.pal::f@0.1 a.run mapped -> method backend/app/m.py::Base.run");
});

test("an assigned name resolves in later statements of its block and nowhere else", async (t) => {
  const pal = `routine f(x)
  early = later|use
  later = x|make
  return later|later.id

  routine nested(y)
    return y|later

routine g(y)
  return y|later
`;
  const result = await mapping(t, module(pal, "def f(x):\n    def nested(y): ...\n\ndef g(y): ...\n"));
  const lines = references(result, "pal/backend/m.pal");
  assert.ok(lines.includes("@backend/m.pal::f@0.0 later unresolved"), "not before its statement");
  assert.ok(lines.includes("@backend/m.pal::f@2.0 later mapped -> assigned later"));
  assert.ok(lines.includes("@backend/m.pal::f@2.1 later.id mapped -> assigned later"));
  assert.ok(lines.includes("@backend/m.pal::f.nested@0.1 later unresolved"), "not in a nested routine");
  assert.ok(lines.includes("@backend/m.pal::g@0.1 later unresolved"), "not in another routine");
});

test("a reference to a PAL declaration with no code is declared", async (t) => {
  const result = await mapping(t, module("routine f(x)\n  return x|planned\n\nroutine planned(x)\n", "def f(x): ...\n"));
  assert.equal(lookup(result, "planned"), "@backend/m.pal::f@0.1 planned mapped -> declaration @backend/m.pal::planned".replace("mapped", "declared"));
  assert.deepEqual(codes(result), ["E204 pal/backend/m.pal:4"], "declared is valid; only the declaration itself is E204");
});

test("an input that is a value is not a call; every stage is", async (t) => {
  const result = await mapping(t, module("routine f(x)\n  return x|g\n", "def f(x): ...\ndef g(x): ...\n"));
  assert.deepEqual(result.references.map((reference) => [reference.role, reference.call]), [["input", false], ["stage", true]]);
});

test("a member input is a value even when its member is a method; as a stage it is a call", async (t) => {
  const result = await mapping(t, module("routine f(basket: Basket)\n  return basket.total|basket.total\n\nclass Basket\n  routine total()\n", "def f(basket): ...\n\nclass Basket:\n    def total(self): ...\n"));
  const flow = result.references.filter((reference) => reference.role === "input" || reference.role === "stage");
  assert.deepEqual(flow.map((reference) => [reference.role, reference.text, reference.call, reference.implementation?.state ?? null]), [
    ["input", "basket.total", false, null],
    ["stage", "basket.total", true, "pending"],
  ]);
});

test("reference keys do not change when comment and blank lines are inserted", async (t) => {
  const pal = "routine f(x: Svc)\n  y = x|g\n  return y|h(x)\n";
  const moved = "# a comment\n\nroutine f(x: Svc)\n\n  # why\n  y = x|g\n\n  return y|h(x)\n";
  const code = "class Svc: ...\ndef f(x): ...\ndef g(x): ...\ndef h(x): ...\n";
  const keys = async (text: string) => (await mapping(t, module(text, code))).references.map((reference) => `${reference.key} ${reference.text}`);
  assert.deepEqual(await keys(pal), ["@backend/m.pal::f#0 Svc", "@backend/m.pal::f@0.0 x", "@backend/m.pal::f@0.1 g", "@backend/m.pal::f@1.0 y", "@backend/m.pal::f@1.1 h", "@backend/m.pal::f#1 x"]);
  assert.deepEqual(await keys(moved), await keys(pal));
});
