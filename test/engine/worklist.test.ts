import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { buildMapping, buildWorklist, loadBase, loadWorkspace, type Mapping, type WorkItem, type Worklist } from "../../src/index.js";
import { unitDiff } from "../../src/engine/units.js";
import { BACKEND, commits, git, offline, repository, toml, WEB, write } from "../repository.js";

async function mapping(root: string): Promise<Mapping> {
  return buildMapping(await loadWorkspace(root, { install: offline }));
}

/** The worklist of the working tree against `HEAD`. */
async function worklist(root: string): Promise<Worklist> {
  const base = await loadBase(root, { install: offline });
  return buildWorklist(await mapping(root), base.mapping);
}

/** `<kind> <code_ref> <PAL line>: <action>` for every item. */
function actions(items: readonly WorkItem[]): string[] {
  return items.map((item) => `${item.kind} ${item.code_ref} ${item.pal?.line ?? "-"}: ${item.action}`);
}

// 13 §8, the 11th `verify_email`.

const CHECKOUT_PAL = (stages: string) => `!! [tx_per_request] one database transaction per request
class CheckoutService
  !! [idempotent_charge] the charge idempotency key is derived from the cart id
  routine submit_order(user, cart)
    return ${stages}
  ...
`;

const WALKTHROUGH = {
  "pal.toml": toml(BACKEND),
  "pal/_map.pal": "!! [api_envelope] every response uses the API envelope\n",
  "pal/backend/_map.pal": "!! [use_fastapi] HTTP goes through FastAPI\n",
  "pal/backend/checkout/service.pal": CHECKOUT_PAL("cart|validate_cart|...|charge_card|record_receipt"),
  "pal/backend/users/emails.pal": "routine verify_email(email)\n",
  "backend/app/main.py": `# pal-intent: api_envelope @workspace every response uses the API envelope
# pal-intent: use_fastapi @source HTTP goes through FastAPI
app = object()
`,
  "backend/app/users/emails.py": `import re


def verify_email(email: str) -> bool:
    return re.match(".+@.+", email) is not None
`,
  "backend/app/checkout/service.py": `from app.users.emails import verify_email


class CheckoutService:
    def submit_order(self, user, cart):
        self.validate_cart(cart)
        amount = cart.total()
        # pal-intent: idempotent_charge @CheckoutService the charge idempotency key is derived from the cart id
        # pal-intent: tx_per_request @module one database transaction per request
        charge = self.charge_card(cart, amount)
        return self.record_receipt(user, cart, charge)

    def validate_cart(self, cart): ...
    def charge_card(self, cart, amount): ...
    def record_receipt(self, user, cart, charge): ...
`,
};

test("the walkthrough of 13 §8: a shared stage added to a flow is stage_pending with its PAL diff, code, stage, target and governing intents", async (t) => {
  const root = repository(t, {});
  commits(root, [WALKTHROUGH]);
  write(root, { "pal/backend/checkout/service.pal": CHECKOUT_PAL("cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt") });

  const result = await worklist(root);
  assert.deepEqual(result.implement, [
    {
      kind: "stage_pending",
      reason: "missing",
      code_ref: "E301",
      pal: { file: "pal/backend/checkout/service.pal", line: 5, decl: "@backend/checkout/service.pal::CheckoutService.submit_order" },
      pal_diff: "@@ -5 +5 @@\n-    return cart|validate_cart|...|charge_card|record_receipt\n+    return cart|validate_cart|::verify_email(user)|...|charge_card|record_receipt",
      code: { file: "@backend/checkout/service.py", symbol: "@backend/checkout/service::CheckoutService.submit_order", range: [5, 11] },
      stage: {
        text: "::verify_email",
        kind: "shared",
        index: 2,
        after: "validate_cart",
        before: "...",
        target: { id: "@backend/users/emails::verify_email", range: [4, 5], signature: "verify_email(email: str)" },
      },
      governing_intents: ["api_envelope", "use_fastapi", "tx_per_request", "idempotent_charge"],
      action: "Call verify_email inside CheckoutService.submit_order after validate_cart and before charge_card.",
    },
  ]);
  assert.deepEqual(result.review, []);
  assert.deepEqual(
    result.pal_changes.map((change) => change.pal),
    [{ file: "pal/backend/checkout/service.pal", line: 4, decl: "@backend/checkout/service.pal::CheckoutService.submit_order" }],
  );

  write(root, {
    "backend/app/checkout/service.py": WALKTHROUGH["backend/app/checkout/service.py"].replace("        amount", "        verify_email(user.email)\n        amount"),
  });
  const after = await worklist(root);
  assert.deepEqual(after.implement, [], "implementing the call clears the item");
  assert.equal(after.pal_changes.length, 1, "the PAL change stays until it is committed or accepted");

  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "verify the email at checkout");
  assert.deepEqual((await worklist(root)).pal_changes, [], "after a commit the base has the change");
});

// Every implement kind, with the action of each stage kind.

const KINDS_PAL = `RATE = 5

routine place(order)
  order|validate|&audit|notify|::publish|ship

routine route(order: Order)
  order|tools::pack|order.weigh|ghost.run

routine poll(queue, limit = 3)

class Cart
  total: int

data Order
  ...

routine gone()
`;

const KINDS_PY = {
  "m.py": `RATE = 4


def validate(o): ...
def ship(o): ...


def place(order):
    ship(order)
    validate(order)


def route(order): ...
def poll(queue, limit=2): ...


class Cart:
    def extra(self): ...


class Order: ...


def helper(): ...
`,
  "other.py": "def notify(o): ...\n",
  "tools.py": "def wrap(o): ...\n",
};

const KINDS_TS = {
  "m.ts": `export const RATE = 4;

export function validate(o) {}
export function ship(o) {}

export function place(order) {
  ship(order);
  validate(order);
}

export function route(order) {}
export function poll(queue, limit = 2) {}

export class Cart {
  extra() {}
}

export class Order {}

export function helper() {}
`,
  "other.ts": "export function notify(o) {}\n",
  "tools.ts": "export function wrap(o) {}\n",
};

function project(source: typeof BACKEND, code: Record<string, string>): Record<string, string> {
  return {
    "pal.toml": toml(source),
    [`${source.pal}/m.pal`]: KINDS_PAL,
    [`${source.pal}/missing.pal`]: "routine x()\n",
    ...Object.fromEntries(Object.entries(code).map(([file, text]) => [`${source.path}/${file}`, text])),
  };
}

for (const [language, source, code] of [
  ["Python", BACKEND, KINDS_PY],
  ["TypeScript", WEB, KINDS_TS],
] as const) {
  test(`every implement kind has its code and action, and unresolved says what each stage kind needs (${language})`, async (t) => {
    const result = buildWorklist(await mapping(repository(t, project(source, code))));
    const file = Object.keys(code)[0]!;
    const real = `${source.path}/${file}`;
    assert.deepEqual(actions(result.implement), [
      `value_mismatch E307 1: Change RATE in ${real} to 5.`,
      "surface_exceeded E306 1: Make validate private, or write it in its PAL file as a declaration (e.g. routine validate(...); capture adds only marked code), or ... in its block; declaring it needs no approval (it is the map), but new behavior the product decides (a new endpoint, a bulk delete) is an intent to propose to the human; a declared class also needs its public members, or ... in its block (pal-cli docs writing/declarations).",
      "surface_exceeded E306 1: Make ship private, or write it in its PAL file as a declaration (e.g. routine ship(...); capture adds only marked code), or ... in its block; declaring it needs no approval (it is the map), but new behavior the product decides (a new endpoint, a bulk delete) is an intent to propose to the human; a declared class also needs its public members, or ... in its block (pal-cli docs writing/declarations).",
      "surface_exceeded E306 1: Make helper private, or write it in its PAL file as a declaration (e.g. routine helper(...); capture adds only marked code), or ... in its block; declaring it needs no approval (it is the map), but new behavior the product decides (a new endpoint, a bulk delete) is an intent to propose to the human; a declared class also needs its public members, or ... in its block (pal-cli docs writing/declarations).",
      "unresolved E202 4: Add pal-anchor: audit inside place.",
      `unresolved E202 4: Create notify in ${real}, or write ::notify in PAL, which resolves.`,
      `unresolved E202 4: Create publish outside ${real}, or import it.`,
      "stage_pending E302 4: Move the call to ship in place to after publish.",
      "unresolved E202 7: Create pack in tools.",
      "unresolved E202 7: Add weigh to Order.",
      "unresolved E202 7: Declare ghost in PAL as a parameter or assigned name of route.",
      "signature_mismatch E304 9: Change poll parameters to (queue, limit = 3), or, if the code is right, change the PAL routine line to match it (a fix: review lists the signature change).",
      "surface_exceeded E306 11: Make Cart.extra private, or write it in its PAL file as a declaration (e.g. routine extra(...); capture adds only marked code), or ... in its block; declaring it needs no approval (it is the map), but new behavior the product decides (a new endpoint, a bulk delete) is an intent to propose to the human; a declared class also needs its public members, or ... in its block (pal-cli docs writing/declarations).",
      "members_mismatch E305 12: Add total to Cart.",
      `decl_missing E204 17: Implement gone in ${real}, or, if you renamed it in code, rename its routine line in PAL to match (a rename is a fix).`,
      `module_missing E203 1: Create ${source.path}/missing.${file.split(".")[1]}, or move the PAL file to the mirrored path of the real file.`,
    ]);

    const at = `@${source.alias}/${file}`;
    const module = at.replace(/\.\w+$/, "");
    const by = (kind: string, action: string) => result.implement.find((item) => item.kind === kind && item.action.includes(action))!;
    assert.deepEqual(by("surface_exceeded", "Cart.extra").code, { file: at, symbol: `${module}::Cart.extra`, range: language === "Python" ? [18, 18] : [15, 15] });
    assert.deepEqual(by("decl_missing", "gone").code, { file: at, symbol: null, range: null });
    assert.deepEqual(by("members_mismatch", "total").pal, { file: `${source.pal}/m.pal`, line: 12, decl: `@${source.alias}/m.pal::Cart.total` });
    const ship = by("stage_pending", "ship");
    const line = language === "Python" ? 5 : 4;
    assert.deepEqual(ship.stage, { text: "ship", kind: "local", index: 5, after: "::publish", before: null, target: { id: `${module}::ship`, range: [line, line], signature: "ship(o)" } });
    assert.deepEqual(by("unresolved", "audit").stage, { text: "&audit", kind: "anchored", index: 2, after: "validate", before: "notify", target: null });
    assert.equal(ship.pal_diff?.split("\n")[0], "@@ -0,0 +3,2 @@", "without a base, every unit is new");
    assert.ok(result.implement.every((item) => item.governing_intents.length === 0));
  });
}

// Anchors.

const ANCHORS_PAL = `routine place(order)
  order|&audit|ship|&charge

routine other(order)

routine spare()

routine ship(o)
`;

const ANCHORS = {
  Python: {
    source: BACKEND,
    file: "m.py",
    code: `def ship(o): ...


def place(order):
    # pal-anchor: audit
    log(order)
    ship(order)


def other(order):
    # pal-anchor: charge
    pay(order)


def spare():
    # pal-anchor: unused
    pass
`,
    unused: [16, 17] as [number, number],
  },
  TypeScript: {
    source: WEB,
    file: "m.ts",
    code: `function ship(o) {}

export function place(order) {
  // pal-anchor: audit
  log(order);
  ship(order);
}

export function other(order) {
  // pal-anchor: charge
  pay(order);
}

export function spare() {
  // pal-anchor: unused
  return;
}
`,
    unused: [15, 16] as [number, number],
  },
};

for (const [language, { source, file, code, unused }] of Object.entries(ANCHORS)) {
  test(`anchors: anchor_elsewhere preserves the existing owner; an unnamed anchor is W601 and anchor_orphaned until the base has it (${language})`, async (t) => {
    const root = repository(t, {});
    const owned = ANCHORS_PAL.replace("routine other(order)", "routine other(order)\n  order|&charge");
    commits(root, [{ "pal.toml": toml(source), [`${source.pal}/m.pal`]: owned.replace("|&charge", ""), [`${source.path}/${file}`]: code }]);
    write(root, { [`${source.pal}/m.pal`]: owned });

    const working = await mapping(root);
    assert.deepEqual(
      working.diagnostics.filter(({ code }) => code === "W601").map(({ file, line }) => `${file}:${line}`),
      [`${source.path}/${file}:${unused[0]}`],
    );
    const result = await worklist(root);
    assert.deepEqual(actions(result.implement), ["stage_pending E303 2: pal-anchor: charge already marks code in other. If place already calls a shared helper for this step, use that callable as the PAL stage. Otherwise, use a distinct anchor for its inline region (after ship) and update the PAL stage."]);
    assert.deepEqual(result.review, [], "the base has the same anchor orphaned");

    const fresh = buildWorklist(working);
    const at = `@${source.alias}/${file}`;
    assert.ok(fresh.review.some((item) => item.kind === "span_changed"), "without a base governed content is new and can be checkpointed");
    assert.deepEqual(fresh.review.filter((item) => item.kind === "anchor_orphaned"), [
      {
        kind: "anchor_orphaned",
        code_ref: "W601",
        pal: { file: `${source.pal}/m.pal`, line: 7, decl: `@${source.alias}/m.pal::spare` },
        pal_diff: "@@ -0,0 +7 @@\n+routine spare()",
        accept_id: `anchor:${source.path}/${file}&spare&unused`,
        code: { file: at, symbol: `${at.replace(/\.\w+$/, "")}::spare`, range: unused },
        action: "Remove pal-anchor: unused, or reference it in PAL as &unused.",
        governing_intents: [],
      },
    ]);

    const repaired = code.replace(/^( +)ship\(order\);?$/m, (call, indent: string) =>
      `${call}\n${indent}${language === "Python" ? "#" : "//"} pal-anchor: place_charge\n${indent}pay(order)`);
    write(root, {
      [`${source.path}/${file}`]: repaired,
      [`${source.pal}/m.pal`]: owned.replace("|&charge", "|&place_charge"),
    });
    const fixed = await mapping(root);
    const chargeStages = fixed.references.filter(({ text }) => text === "&charge" || text === "&place_charge");
    assert.deepEqual(chargeStages.map(({ implementation }) => implementation?.state), ["implemented", "implemented"]);
    assert.ok(!fixed.diagnostics.some(({ code }) => code === "E602"));
  });

  test(`the tripwire: an edit inside an anchor is one span_changed for its stage; the unchanged stages raise none (${language})`, async (t) => {
    const root = repository(t, {});
    commits(root, [{ "pal.toml": toml(source), [`${source.pal}/m.pal`]: ANCHORS_PAL, [`${source.path}/${file}`]: code }]);
    write(root, { [`${source.path}/${file}`]: code.replace("log(order)", "log(order, 1)") });

    const at = `@${source.alias}/${file}`;
    const line = code.split("\n").findIndex((text) => text.includes("log(order)")) + 1;
    const changed = (await worklist(root)).review.filter((item) => item.kind === "span_changed");
    assert.deepEqual(
      changed.map(({ stage, ...item }) => ({ ...item, stage: stage?.text })),
      [
        {
          kind: "span_changed",
          pal: { file: `${source.pal}/m.pal`, line: 2, decl: `@${source.alias}/m.pal::place` },
          accept_id: `stage:${source.path}/${file}&place&audit`,
          code: { file: at, symbol: `${at.replace(/\.\w+$/, "")}::place`, range: [line, line] },
          stage: "&audit",
          governing_intents: [],
          action: "Confirm pal-anchor: audit still does what its name in PAL says.",
        },
      ],
    );
  });
}

// PAL changes.

test("unitDiff: hunks without context in file line numbers, insertions and deletions included", () => {
  const lines = (...texts: [number, string][]) => texts.map(([line, text]) => ({ line, text }));
  const before = lines([1, "routine a(x)"], [2, "  x|b"], [3, "  x|c"], [4, "  x|d"], [5, "  x|e"]);
  const after = lines([1, "routine a(x)"], [2, "  x|B"], [3, "  x|c"], [4, "  x|d"], [5, "  x|d2"], [6, "  x|e"]);
  assert.equal(unitDiff(before, after), "@@ -2 +2 @@\n-  x|b\n+  x|B\n@@ -4,0 +5 @@\n+  x|d2");
  assert.equal(unitDiff(after, before), "@@ -2 +2 @@\n-  x|B\n+  x|b\n@@ -5 +4,0 @@\n-  x|d2");
  assert.equal(unitDiff(before, before), null);
});

const CART = (add: string, drop: string, last: string) => `class Cart
  routine add(item)  # adds an item
    ${add}
${drop}

${last}
`;

test("PAL changes: a declaration's own lines against the base, a method alone, respacing and comments no change, new and deleted declarations", async (t) => {
  const root = repository(t, {});
  commits(root, [
    {
      "pal.toml": toml(BACKEND),
      "pal/backend/m.pal": CART("item|check", "  routine drop(item)", "routine old()"),
      "backend/app/m.py": "class Cart:\n    def add(self, item):\n        check(item)\n\n    def drop(self, item): ...\n\n\ndef check(i): ...\ndef old(): ...\ndef fresh(): ...\n",
    },
  ]);
  write(root, { "pal/backend/m.pal": CART("item|::check", "  # dropped items are kept\n  routine   drop( item )", "routine fresh()").replace("# adds an item", "# adds one item") });

  const result = await worklist(root);
  assert.deepEqual(result.pal_changes.map(({ accept_id, ...change }) => change), [
    { pal: { file: "pal/backend/m.pal", line: 2, decl: "@backend/m.pal::Cart.add" }, pal_diff: "@@ -3 +3 @@\n-    item|check\n+    item|::check" },
    { pal: { file: "pal/backend/m.pal", line: 7, decl: "@backend/m.pal::fresh" }, pal_diff: "@@ -0,0 +7 @@\n+routine fresh()" },
    { pal: { file: "pal/backend/m.pal", line: null, decl: "@backend/m.pal::old" }, pal_diff: "@@ -6 +0,0 @@\n-routine old()" },
  ]);
  const check = result.implement.find((item) => item.kind === "unresolved")!;
  assert.equal(check.action, "check is defined in backend/app/m.py itself: write the stage without `::` (`check`), which names this file's own code, or write check in PAL, which resolves.");
  assert.equal(check.pal_diff, result.pal_changes[0]!.pal_diff, "the kind change is in the item's pal_diff");

  const units = buildWorklist(await mapping(root)).pal_changes.map((change) => change.pal.decl);
  assert.deepEqual(units, ["@backend/m.pal::Cart", "@backend/m.pal::Cart.add", "@backend/m.pal::Cart.drop", "@backend/m.pal::fresh"], "without a base, every unit with lines is new");
});
