import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { buildMapping, loadWorkspace, type Mapping } from "../../src/index.js";
import { BACKEND, offline, repository, toml, WEB } from "../repository.js";

async function mapping(t: TestContext, files: Record<string, string>): Promise<Mapping> {
  return buildMapping(await loadWorkspace(repository(t, files), { install: offline }));
}

/** One module: `pal/<source>/m.pal` over `m.py` or `m.ts`, plus any other files of the source. */
function python(pal: string, code: string, others: Record<string, string> = {}): Record<string, string> {
  return { "pal.toml": toml(BACKEND), "pal/backend/m.pal": pal, "backend/app/m.py": code, ...Object.fromEntries(Object.entries(others).map(([path, text]) => [`backend/app/${path}`, text])) };
}

function typescript(pal: string, code: string, others: Record<string, string> = {}): Record<string, string> {
  return { "pal.toml": toml(WEB), "pal/web/m.pal": pal, "frontend/src/m.ts": code, ...Object.fromEntries(Object.entries(others).map(([path, text]) => [`frontend/src/${path}`, text])) };
}

/** `<owner> <stage> <state or reason> <code line>` for every checked stage. */
function stages(result: Mapping): string[] {
  return result.references
    .filter((reference) => reference.implementation)
    .map((reference) => {
      const implementation = reference.implementation!;
      const state = implementation.state === "implemented" ? `implemented ${implementation.at.line}` : implementation.reason;
      return `${reference.owner.split("::").at(-1)} ${reference.text} ${state}`;
    });
}

function conformance(result: Mapping): string[] {
  return result.diagnostics.filter(({ code }) => code.startsWith("E3")).map(({ code, line }) => `${code} ${line}`);
}

const FLOWS_PAL = `...
routine place(order)
  order|validate|...|charge(ten percent off)|notify
  saved = order|store
  return saved|ship
`;

test("flows: stages in run order at any depth, nested calls first, the cursor across statements, `...` and arguments unchecked (Python)", async (t) => {
  const result = await mapping(t, python(FLOWS_PAL, `def validate(o): ...
def charge(o, amount): ...
def notify(o): ...
def store(o): ...
def ship(o): ...

def place(order):
    if order:
        for item in order:
            while item:
                charge(validate(order), 1)
    log(order)
    notify(order)
    saved = store(order)
    return ship(saved)
`));
  assert.deepEqual(stages(result), ["place validate implemented 11", "place charge implemented 11", "place notify implemented 13", "place store implemented 14", "place ship implemented 15"]);
  assert.deepEqual(conformance(result), []);
});

test("flows: the same in TypeScript, with an arrow callback's calls counted in its function", async (t) => {
  const result = await mapping(t, typescript(FLOWS_PAL, `export function validate(o) {}
export function charge(o, amount) {}
export function notify(o) {}
export function store(o) {}
export function ship(o) {}

export function place(order) {
  if (order) {
    for (const item of order) {
      order.forEach(() => charge(validate(order), 1));
    }
  }
  notify(order);
  const saved = store(order);
  return ship(saved);
}
`));
  assert.deepEqual(stages(result), ["place validate implemented 10", "place charge implemented 10", "place notify implemented 13", "place store implemented 14", "place ship implemented 15"]);
  assert.deepEqual(conformance(result), []);
});

test("flows: missing, out of order and anchor elsewhere, each with its code", async (t) => {
  const result = await mapping(t, python(`...
routine place(order)
  order|notify|validate|refund|&audit
`, `def validate(o): ...
def notify(o): ...
def refund(o): ...

def place(order):
    validate(order)
    notify(order)

def other():
    # pal-anchor: audit
    write()
`));
  assert.deepEqual(stages(result), ["place notify implemented 7", "place validate out_of_order", "place refund missing", "place &audit anchor_elsewhere"]);
  assert.deepEqual(conformance(result), ["E302 3", "E301 3", "E303 3"]);
});

test("flows: an anchor inside the function is implemented at its first part, in order with calls", async (t) => {
  const result = await mapping(t, typescript(`...
routine place(order)
  order|validate|&persist|notify
`, `export function validate(o) {}
export function notify(o) {}
export function place(order) {
  validate(order);
  // pal-anchor: persist
  db.save(order);
  notify(order);
}
`));
  assert.deepEqual(stages(result), ["place validate implemented 4", "place &persist implemented 6", "place notify implemented 7"]);
});

test("flows: an anchor with a part outside the function is elsewhere, from whichever function holds its first part", async (t) => {
  const result = await mapping(t, python(`...
routine a()
  return &twice|...
routine b()
  return &twice|...
`, `def a():
    # pal-anchor: twice
    return 1

def b():
    # pal-anchor: twice
    return 2
`));
  assert.deepEqual(stages(result), ["a &twice anchor_elsewhere", "b &twice anchor_elsewhere"]);
  assert.deepEqual(conformance(result), ["E303 3", "E303 5"]);
});

test("flows: file-level statements are checked against the top-level code, in file order", async (t) => {
  const result = await mapping(t, python("...\nsetup|serve\n", "def setup(): ...\ndef serve(): ...\n\nserve()\nsetup()\n\ndef later():\n    serve()\n"));
  assert.deepEqual(stages(result), ["@backend/m.pal setup implemented 5", "@backend/m.pal serve out_of_order"]);
  assert.deepEqual(conformance(result), ["E302 2"]);
});

test("flows: a shared or scoped stage counts refs to its symbol, under an alias or through a module, and not another function of the same name", async (t) => {
  const result = await mapping(t, python(`...
routine a(u)
  u|::verify_email
routine b(u)
  u|emails::verify_email
routine c(u)
  u|::verify_email
routine d(u)
  u|::verify_email
`, `from app.users.emails import verify_email as ve
from app.users import emails
import app.users.emails

def a(u):
    ve(u)

def b(u):
    emails.verify_email(u)

def c(u):
    app.users.emails.verify_email(u)

def d(u):
    def verify_email(x): ...
    verify_email(u)
`, { "users/__init__.py": "", "users/emails.py": "def verify_email(email): ...\n" }));
  assert.deepEqual(stages(result), ["a ::verify_email implemented 6", "b emails::verify_email implemented 9", "c ::verify_email implemented 12", "d ::verify_email missing"]);
});

test("flows: a method through an untyped value is a name-only ref; a written type makes it certain", async (t) => {
  const result = await mapping(t, typescript(`...
routine untyped(mailer)
  mailer|Mailer::send
routine typed(mailer)
  mailer|Mailer::send
routine pal_typed(mailer: Other)
  mailer|Mailer::send
`, `export class Mailer { send(x) {} }
export class Other { send(x) {} }
export function untyped(mailer) { mailer.send(1); }
export function typed(mailer: Other) { mailer.send(1); }
export function pal_typed(mailer) { mailer.send(1); }
`));
  assert.deepEqual(stages(result), ["untyped Mailer::send implemented 3", "typed Mailer::send missing", "pal_typed Mailer::send missing"]);
});

test("flows: a scoped value continued by members matches like a member stage, through the module or the imported value", async (t) => {
  const result = await mapping(t, python(`...
routine a(x)
  x|config::client.send
routine b(x)
  x|config::client.send
routine c(x)
  x|config::client.send
`, `from app import config
from app.config import client

def a(x):
    config.client.send(x)

def b(x):
    client.send(x)

def c(x):
    config.send(x)
`, { "config.py": "class Client:\n    def send(self, x): ...\n\nclient = Client()\n" }));
  assert.deepEqual(stages(result), ["a config::client.send implemented 5", "b config::client.send implemented 8", "c config::client.send missing"]);
});

test("flows: a receiver call is a certain ref to the class's own method", async (t) => {
  const result = await mapping(t, python(`...
class Shop
  ...
  routine pay(amount)
    amount|Shop::charge
  routine refund(amount)
    amount|Shop::charge
class Bank
  ...
  routine settle(amount)
    amount|Shop::charge
`, `class Shop:
    def charge(self, amount): ...
    def pay(self, amount):
        self.charge(amount)
    def refund(self, amount):
        self.other.charge(amount)

class Bank:
    def charge(self, amount): ...
    def settle(self, amount):
        self.charge(amount)
`));
  assert.deepEqual(stages(result), ["Shop.pay Shop::charge implemented 4", "Shop.refund Shop::charge implemented 6", "Bank.settle Shop::charge missing"]);
});

test("signatures: names, order and count, open at `...`, literal defaults normalised, async; the receiver ignored", async (t) => {
  const result = await mapping(t, python(`...
routine exact(a, b)
routine open(a, ...)
routine middle(..., z)
routine wrong(a, b)
routine defaults(a = 1, b = "x")
routine bad_default(a = 2)
async routine waits(a)
async routine not_async(a)
class Box
  ...
  routine put(item)
`, `def exact(a, b): ...
def open(a, b, *rest): ...
def middle(x, y, z): ...
def wrong(b, a): ...
def defaults(a=1.0, b='x'): ...
def bad_default(a=3): ...
async def waits(a): ...
def not_async(a): ...

class Box:
    def put(self, item): ...
`));
  assert.deepEqual(conformance(result), ["E304 5", "E304 7", "E304 9"]);
  const messages = result.diagnostics.filter(({ code }) => code === "E304").map(({ message }) => message);
  assert.match(messages[0]!, /its parameters are \(b, a\); PAL writes \(a, b\)/);
  assert.match(messages[1]!, /`a` defaults to `3`; PAL writes `2`/);
  assert.match(messages[2]!, /it is not async in code/);
});

test("members: written bases, fields and enum members must exist (E305); extra public members without `...` are E306", async (t) => {
  const result = await mapping(t, python(`...
class Shop(Base, Missing)
  name: str
  stock: int
  routine buy(item)
class Open
  ...
data Order
  id: int
enum Color
  RED
  GREEN
`, `class Base: ...

class Shop(Base):
    name = ""
    def buy(self, item): ...
    def sell(self, item): ...
    def _helper(self): ...

class Open:
    def anything(self): ...

class Order:
    id = 0
    total = 0

class Color:
    RED = 1
    BLUE = 2
`));
  const messages = result.diagnostics.filter(({ code }) => code.startsWith("E3")).map(({ code, line, message }) => `${code} ${line} ${message}`);
  assert.ok(messages.some((line) => /^E305 2 .*`Missing` among its bases/.test(line)), messages.join("\n"));
  assert.ok(messages.some((line) => /^E305 4 .*no field `stock`/.test(line)), messages.join("\n"));
  assert.ok(messages.some((line) => /^E306 2 .*`sell`/.test(line) && !/_helper/.test(line)), messages.join("\n"));
  assert.ok(messages.some((line) => /^E306 8 .*`total`/.test(line)), messages.join("\n"));
  assert.ok(messages.some((line) => /^E305 12 .*no member `GREEN`/.test(line)), messages.join("\n"));
  assert.ok(messages.some((line) => /^E306 10 .*`BLUE`/.test(line)), messages.join("\n"));
  assert.equal(messages.length, 6, messages.join("\n"));
});

test("signatures, members, surface and constants in TypeScript", async (t) => {
  const result = await mapping(t, typescript(`...
routine exact(a, b)
routine wrong(a, b)
async routine waits(a)
async routine not_async(a)
routine defaults(a = 1)
class Shop(Base)
  name: string
  routine buy(item)
enum Color
  RED
data Order
  id: number
LIMIT = 10
`, `export function exact(a, b) {}
export function wrong(b, a) {}
export async function waits(a) {}
export function not_async(a) {}
export function defaults(a = 2) {}
export class Base {}
export class Shop extends Base {
  name = "";
  buy(item) {}
  sell(item) {}
  private hidden() {}
}
export enum Color { RED, BLUE }
export interface Order { id: number; total: number }
export const LIMIT = 11;
`));
  const messages = result.diagnostics.filter(({ code }) => code.startsWith("E3")).map(({ code, line, message }) => `${code} ${line} ${message}`);
  assert.deepEqual(messages.map((line) => line.split(" ").slice(0, 2).join(" ")), ["E304 3", "E304 5", "E304 6", "E306 7", "E306 10", "E306 12", "E307 14"], messages.join("\n"));
  assert.ok(/`sell`/.test(messages[3]!) && !/hidden/.test(messages[3]!), messages[3]);
});

test("constants: a literal must match the code's literal (E307); a reference value is not compared", async (t) => {
  const result = await mapping(t, python(`...
LIMIT = 10
NAME = "shop"
WRONG = 3
OTHER = LIMIT
`, `LIMIT = 10
NAME = 'shop'
WRONG = 4
OTHER = 99
`));
  assert.deepEqual(conformance(result), ["E307 4"]);
});

test("module surface: public top-level functions, classes and types PAL does not write are E306, unless a top-level `...` opens the module; variables are the top-level code's own", async (t) => {
  const closed = await mapping(t, python("routine run()\n", "def run(): ...\ndef extra(): ...\ndef _private(): ...\nargs = run()\n"));
  assert.deepEqual(conformance(closed), ["E306 1"]);
  assert.match(closed.diagnostics.find(({ code }) => code === "E306")!.message, /exposes `extra`, which PAL does not write/);
  const open = await mapping(t, python("routine run()\n...\n", "def run(): ...\ndef extra(): ...\n"));
  assert.deepEqual(conformance(open), []);
  const ts = await mapping(t, typescript("routine run()\n", "export function run() {}\nfunction local() {}\n"));
  assert.deepEqual(conformance(ts), [], "a function that is not exported is not public");
});
