import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKEND, repository, toml, WEB } from "../repository.js";

import { run } from "./run.js";

function apply(root: string, target: string) {
  const preview = run(root, "capture", target, "--json");
  assert.equal(preview.code, 0, preview.stderr);
  const { snapshot } = preview.json as { snapshot: string };
  return run(root, "capture", target, "--apply", "--snapshot", snapshot);
}

test("draft uses an exact mirror for same-stem code and refuses to overwrite an ambiguous generic map", (t) => {
  const files = {
    "pal.toml": toml({ ...WEB, language: "javascript" }),
    "frontend/src/limits.mjs": "export function clamp(x) {\n  // pal-intent: floor clamp to one\n  return Math.max(1, x);\n}\n",
    "frontend/src/limits.ts": "export function other() {}\n",
  };
  const generic = repository(t, { ...files, "pal/web/limits.pal": "routine clamp(x)\n" });
  const blocked = run(generic, "capture", "frontend/src/limits.mjs");
  assert.equal(blocked.code, 1);
  assert.match(blocked.stderr + blocked.stdout, /E208/);
  assert.equal(existsSync(join(generic, "pal/web/limits.mjs.pal")), false);
  const fresh = repository(t, { ...files, "pal/web/_map.pal": "" });
  assert.equal(apply(fresh, "frontend/src/limits.mjs").code, 0);
  assert.ok(existsSync(join(fresh, "pal/web/limits.mjs.pal")));
  assert.equal(run(fresh, "verify", "--details").code, 0);
});

const PRICING = `from decimal import Decimal


def total(cart: Cart) -> Decimal:
    # pal-anchor: sum_lines
    amount = sum((line.price * line.quantity for line in cart.lines), Decimal("0"))
    # pal-anchor: apply_discounts
    for coupon in cart.coupons:
        amount -= coupon.amount
    loyalty = _loyalty_for(cart.customer_id)
    # pal-anchor: apply_discounts
    if loyalty.tier == "gold":
        amount -= amount * Decimal("0.10")
    # pal-anchor: clamp_total
    # pal-intent: total_floor:prove{2,4} @total a discount never pushes the total below zero
    amount = max(amount, Decimal("0"))
    return amount.quantize(Decimal("0.01"))


def _loyalty_for(customer_id): ...
`;

test("draft and check map an inline Vue script to its own PAL file", (t) => {
  const root = repository(t, {
    "pal.toml": toml(WEB),
    "pal/web/": "",
    "frontend/src/Todos.ts": "export const other = 1;\n",
    "frontend/src/Todos.vue": '<template><div>{{ save() }}</div></template>\n<script lang="ts">\nexport function save(text: string) {\n  // pal-intent: trim_input @save trim the todo text\n  return text.trim();\n}\n</script>\n',
    "frontend/src/consumer.ts": 'import { save as saveTodo } from "./Todos.vue";\nexport function submit(text: string) { return saveTodo(text); }\n',
  });
  const draft = apply(root, "frontend/src/Todos.vue");
  assert.equal(draft.code, 0, draft.stderr);
  assert.match(readFileSync(join(root, "pal/web/Todos.vue.pal"), "utf8"), /routine save\(text\)/);
  const checked = run(root, "verify", "--details", "pal/web/Todos.vue.pal");
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
  const context = run(root, "context", "@web/Todos.vue::save", "--json");
  assert.equal(context.code, 0, context.stderr);
  assert.equal(JSON.parse(context.stdout).target.id, "@web/Todos.vue::save");
  const calls = run(root, "calls", "@web/consumer::submit", "--json");
  assert.equal(calls.code, 0, calls.stderr);
  assert.equal(JSON.parse(calls.stdout).sites[0].match, "certain");
});

test("draft prints the report of 16 §3, writes the file, and a second run writes nothing", (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/": "", "backend/app/checkout/pricing.py": PRICING });
  const first = apply(join(root, "backend"), "app/checkout/pricing.py");
  assert.equal(first.stderr, "");
  assert.equal(first.code, 0);
  assert.match(first.stdout, /1 written/);
  const written = readFileSync(join(root, "pal/backend/checkout/pricing.pal"), "utf8");
  assert.match(written, /^routine total\(cart\) -> Decimal\n/);

  const second = run(root, "capture", "backend/app", "--json");
  assert.equal(second.code, 0);
  const envelope = JSON.parse(second.stdout) as Record<string, unknown>;
  assert.deepEqual(envelope.written, []);
  assert.deepEqual(envelope.files, []);
  assert.equal(readFileSync(join(root, "pal/backend/checkout/pricing.pal"), "utf8"), written);
});

test("capture's apply line is the exact command for ten paths, and a count only when too long to copy", (t) => {
  const marked = (n: number) => `def check_${n}(x):\n    # pal-intent: rule_${n} x is refused when negative\n    if x < 0:\n        raise ValueError("negative")\n`;
  const ten = Array.from({ length: 10 }, (_, n) => `backend/app/area_${n}/limits_${n}.py`);
  const root = repository(t, {
    "pal.toml": toml(BACKEND), "pal/backend/": "",
    ...Object.fromEntries(ten.map((path, n) => [path, marked(n)])),
  });
  const preview = run(root, "capture", ...ten);
  assert.equal(preview.code, 0, preview.stderr);
  const { snapshot, followUp } = (run(root, "capture", ...ten, "--json").json as { snapshot: string; followUp: string[] });
  assert.match(preview.raw, new RegExp(`^  Run \\(apply it\\):\\n    pal-cli capture ${ten.join(" ")} --apply --snapshot ${snapshot}$`, "m"));
  assert.deepEqual(followUp, ["pal-cli", "capture", ...ten, "--apply", "--snapshot", snapshot]);
  assert.doesNotMatch(preview.stdout, /<the same/);

  const long = Array.from({ length: 20 }, (_, n) => `backend/app/a_rather_long_folder_name_${n}/limits_module_${n}.py`);
  const wide = repository(t, {
    "pal.toml": toml(BACKEND), "pal/backend/": "",
    ...Object.fromEntries(long.map((path, n) => [path, marked(n)])),
  });
  const counted = run(wide, "capture", ...long);
  assert.equal(counted.code, 0, counted.stderr);
  // The exact command however long (a JSON field is no command to copy).
  assert.match(counted.stdout, new RegExp(`^ {2}Run \\(apply it\\):\\s+pal-cli capture ${long.map((path) => path.replace(/[.]/g, "\\.")).join(" ")} --apply --snapshot \\S+$`, "m"));
});

test("draft --dry-run --json prints the diff and writes nothing; skipped intents and E404/E405 exit 1", (t) => {
  const root = repository(t, {
    "pal.toml": toml(BACKEND),
    "pal/backend/": "",
    "backend/app/checkout/pricing.py": PRICING,
    "backend/app/checkout/rules.py": "def a():\n    # pal-intent: one first text\n    x = 1\n\n\ndef b():\n    # pal-intent: one second text\n    y = 2\n",
  });
  const result = run(root, "capture", "backend", "--json");
  assert.equal(result.code, 1);
  const envelope = JSON.parse(result.stdout) as { written: string[]; files: { pal: string; created: boolean; pal_diff: string }[]; skipped: unknown[]; errors: { code: string }[] };
  assert.deepEqual(envelope.written, []);
  assert.deepEqual(
    envelope.files.map((file) => [file.pal, file.created]),
    [
      ["pal/backend/checkout/pricing.pal", true],
      ["pal/backend/checkout/rules.pal", true],
    ],
  );
  assert.match(envelope.files[0]!.pal_diff, /^@@ -0,0 \+1,3 @@\n\+routine total\(cart\) -> Decimal\n/);
  assert.equal((envelope.skipped[0] as { reason: string }).reason, "markers_disagree");
  assert.deepEqual(
    envelope.errors.map((item) => item.code),
    ["E404"],
  );
  assert.equal(existsSync(join(root, "pal/backend/checkout")), false);

  const text = run(root, "capture", "backend");
  assert.match(text.stdout, /Skipped intents/);
  assert.match(text.stdout, /E404/);
});

test("draft refuses paths that do not exist or leave the root, and a missing pal.toml, with exit 2", (t) => {
  const root = repository(t, { "pal.toml": toml(BACKEND), "backend/app/x.py": "" });
  const missing = run(root, "capture", "backend/nothing.py");
  assert.equal(missing.code, 2);
  // An error ends in one labelled command (round 5, G27): the command's own help, when the error names none.
  assert.equal(missing.stderr, "error: backend/nothing.py: no such file or directory\n  More (its arguments and an example): pal-cli capture --help\n");
  const outside = run(root, "capture", "..");
  assert.equal(outside.code, 2);
  assert.match(outside.stderr, /^error: \.\.: outside the repository root /);

  const bare = repository(t, { "src/x.py": "" });
  const config = run(bare, "capture", "src", "--root", bare);
  assert.equal(config.code, 2);
  assert.match(config.stderr, /E001 /);
  assert.equal(config.stdout, "");
});

// Stages through a facade or re-export module: capture writes the spelling the call is written with, and the
// resolver follows the re-export to the definition, as the code's call resolves it. Capture never writes a stage the
// resolver then refuses (E202, E207) or finds performed by no call (E301).
const SHOP = { alias: "shop", pal: "pal/shop", path: "shop", language: "python" };

/** Captures `target` into a fresh project of `files`: the PAL capture wrote, and the whole workspace's verify after it. */
function captureThenVerify(t: Parameters<typeof repository>[0], files: Record<string, string>, target: string, config = toml(SHOP)) {
  const root = repository(t, { "pal.toml": config, "pal/shop/": "", ...files });
  const applied = apply(root, target);
  assert.equal(applied.code, 0, applied.stderr || applied.stdout);
  const pal = readFileSync(join(root, (config.includes('"web"') ? "pal/web/" : "pal/shop/") + target.replace(/^.*?\/(?=[^/]*$)/, "").replace(/\.\w+$/, ".pal")), "utf8");
  return { pal, verify: run(root, "verify") };
}

const BILLING = "def charge(amount):\n    return amount\n\n\nclass Gateway:\n    def capture(self, amount):\n        return amount\n\n    @staticmethod\n    def void(amount):\n        return amount\n\n\ngateway = Gateway()\n";

test("capture writes a call through a package's re-exports by its module, and verify resolves it to the definition", (t) => {
  const { pal, verify } = captureThenVerify(t, {
    "shop/__init__.py": "",
    "shop/services/__init__.py": "from .billing import charge\nfrom .refunds import refund as refund\nfrom . import ledger\nfrom .payments import *\nfrom .billing import Gateway\n",
    "shop/services/billing.py": BILLING,
    "shop/services/refunds.py": "def refund(amount):\n    return -amount\n",
    "shop/services/ledger.py": "def post(amount):\n    return amount\n",
    "shop/services/payments.py": "def settle(amount):\n    return amount\n",
    "shop/checkout.py": "from shop import services\nimport shop.services as svc\n\n\ndef checkout(amount):\n    # pal-intent: pay_first the customer pays first\n" +
      "    services.charge(amount)\n    svc.refund(amount)\n    services.ledger.post(amount)\n    services.settle(amount)\n    services.Gateway.void(amount)\n    return amount\n",
  }, "shop/checkout.py");
  assert.match(pal, /\| services::charge\n *\| svc::refund\n *\| services::ledger::post\n *\| services::settle\n *\| services::Gateway::void\n/);
  assert.equal(verify.code, 0, verify.stdout);
  assert.match(verify.stdout, /Map: agrees with the code/);
});

test("capture writes a call through a module imported by its dotted path, and verify resolves it", (t) => {
  const { pal, verify } = captureThenVerify(t, {
    "shop/__init__.py": "",
    "shop/services/__init__.py": "from .billing import charge\n",
    "shop/services/billing.py": BILLING,
    "shop/services/hidden.py": "def secret(amount):\n    return amount\n",
    "shop/checkout.py": "import shop.services\nimport shop.services.hidden\n\n\ndef checkout(amount):\n    # pal-intent: pay_first the customer pays first\n" +
      "    shop.services.charge(amount)\n    shop.services.hidden.secret(amount)\n    return amount\n",
  }, "shop/checkout.py");
  assert.match(pal, /\| shop::services::charge\n *\| shop::services::hidden::secret\n/);
  assert.equal(verify.code, 0, verify.stdout);
});

test("capture writes no :: stage for a method called through an imported object: no spelling names it, so the flow keeps ...", (t) => {
  const { pal, verify } = captureThenVerify(t, {
    "shop/__init__.py": "",
    "shop/billing.py": BILLING,
    "shop/checkout.py": "from shop.billing import charge, gateway, Gateway\n\n\ndef checkout(amount):\n    # pal-intent: pay_first the customer pays first\n" +
      "    charge(amount)\n    gateway.capture(amount)\n    Gateway.void(amount)\n    return amount\n",
  }, "shop/checkout.py");
  assert.doesNotMatch(pal, /gateway::capture/);
  assert.match(pal, /\| ::charge\n *\| \.\.\.\n *\| Gateway::void\n/);
  assert.equal(verify.code, 0, verify.stdout);
});

test("a stage written through an imported object resolves to its method; a member it lacks is never called a value that is not a value", (t) => {
  const files = { "pal.toml": toml(SHOP), "pal/shop/_map.pal": "", "shop/__init__.py": "", "shop/billing.py": BILLING,
    "shop/checkout.py": "from shop.billing import gateway\n\n\ndef pay(amount):\n    return gateway.capture(amount)\n" };
  const good = repository(t, { ...files, "pal/shop/checkout.pal": "routine pay(amount)\n  return amount|gateway.capture\n" });
  const verified = run(good, "verify");
  assert.equal(verified.code, 0, verified.stdout);
  assert.match(verified.stdout, /Map: agrees with the code/);
  const wrong = run(repository(t, { ...files, "pal/shop/checkout.pal": "routine pay(amount)\n  return amount|gateway.refund\n" }), "verify");
  assert.notEqual(wrong.code, 0);
  assert.doesNotMatch(wrong.stdout + wrong.stderr, /is a value, not a value/);
  assert.doesNotMatch(wrong.stdout + wrong.stderr, /E207/);
});

test("capture writes a function a package re-exports under another name by its real name, and verify finds the call", (t) => {
  const { pal, verify } = captureThenVerify(t, {
    "shop/__init__.py": "",
    "shop/services/__init__.py": "from .impl import notify as alert\n",
    "shop/services/impl.py": "def notify(order):\n    return order\n",
    "shop/checkout.py": "from shop.services import alert\nfrom shop import services\n\n\ndef checkout(order):\n    # pal-intent: tell_first the customer is told first\n" +
      "    alert(order)\n    services.alert(order)\n    return order\n",
  }, "shop/checkout.py");
  assert.match(pal, /\| ::notify\n *\| services::alert\n/);
  assert.equal(verify.code, 0, verify.stdout);
  assert.doesNotMatch(verify.stdout, /E301/);
});

test("capture writes calls through TypeScript barrels (export *, export { x } from, export { x as y } from) and a path alias, and verify resolves them", (t) => {
  const { pal, verify } = captureThenVerify(t, {
    "pal/web/": "",
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./frontend/src/*"] } } }\n',
    "frontend/src/services/billing.ts": "export function charge(amount: number): number {\n  return amount;\n}\n\nexport class Gateway {\n  capture(amount: number): number {\n    return amount;\n  }\n\n  static void(amount: number): number {\n    return amount;\n  }\n}\n\nexport const gateway = new Gateway();\n",
    "frontend/src/services/impl.ts": "export function ship(order: number): number {\n  return order;\n}\n\nexport function notify(order: number): number {\n  return order;\n}\n",
    "frontend/src/services/index.ts": 'export * from "./billing";\nexport { ship } from "./impl";\nexport { notify as alert } from "./impl";\n',
    "frontend/src/checkout.ts": 'import * as services from "./services";\nimport * as aliased from "@/services";\nimport { alert, gateway } from "./services";\n\n' +
      "export function checkout(amount: number): number {\n  // pal-intent: pay_first the customer pays first\n  services.charge(amount);\n  services.ship(amount);\n" +
      "  aliased.charge(amount);\n  services.Gateway.void(amount);\n  alert(amount);\n  gateway.capture(amount);\n  return amount;\n}\n",
  }, "frontend/src/checkout.ts", toml(WEB));
  assert.match(pal, /\| services::charge\n *\| services::ship\n *\| aliased::charge\n *\| services::Gateway::void\n *\| ::notify\n *\| \.\.\.\n/);
  assert.equal(verify.code, 0, verify.stdout);
  assert.match(verify.stdout, /Map: agrees with the code/);
});
