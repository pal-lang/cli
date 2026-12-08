import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// A value bound at module level that a rule's marked code reads by name (an allow list, a limit): a change to its
// definition is the human's item on that rule, as a changed condition in a helper the rule calls is.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const access = "export const OPEN_PATHS = [\n  \"/login\",\n  \"/health\",\n];\n\n" +
  "export const LOG_PREFIX = \"access\";\n\n" +
  "export function isOpen(path) {\n  // pal-intent: open_paths only /login and /health are open without signing in\n" +
  "  for (const prefix of OPEN_PATHS) if (path.startsWith(prefix)) return true;\n  return false;\n  // /pal-intent: open_paths\n}\n\n" +
  "export function guard(path, user) {\n  if (!isOpen(path) && !user) throw new Error(`${LOG_PREFIX}: sign in first`);\n  return true;\n}\n";
const config = "export const MAX_ITEMS = 5;\n\nexport const SHOP_NAME = \"shop\";\n";
const cart = 'import { MAX_ITEMS, SHOP_NAME } from "./config.js";\n\n' +
  "export function addItem(cart, item) {\n  // pal-intent: cart_limit a cart holds at most five items; a sixth is refused\n" +
  "  if (cart.length >= MAX_ITEMS) throw new Error(\"cart is full\");\n  // /pal-intent: cart_limit\n  cart.push(item);\n  return cart;\n}\n\n" +
  "export function label() {\n  return SHOP_NAME;\n}\n";
const pals = {
  "pal/web/access.js.pal": "...\n\nroutine isOpen(path)\n  !! [open_paths] only /login and /health are open without signing in\n",
  "pal/web/cart.js.pal": "...\n\nroutine addItem(cart, item)\n  !! [cart_limit] a cart holds at most five items; a sixth is refused\n",
};

const agreed = (t: Parameters<typeof repository>[0]) => {
  const root = repository(t, { "pal.toml": toml, ...pals, "src/access.js": access, "src/config.js": config, "src/cart.js": cart });
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr);
  run(root, "status");
  assert.doesNotMatch(run(root, "status", ".").stdout, /Open items/);
  return root;
};
const edit = (root: string, file: string, from: string, to: string) => {
  const text = readFileSync(join(root, file), "utf8");
  assert.ok(text.includes(from), from);
  write(root, { [file]: text.replace(from, to) });
};
const recordText = (root: string) => readFileSync(join(root, "pal/web/.pal-record"), "utf8");

test("a module-level value a marked check reads is recorded once by its name; a change to it is the human's item and verify leaves it open", (t) => {
  const root = agreed(t);
  assert.match(recordText(root), /^fn \.\/access\.js OPEN_PATHS [0-9a-f]{16} conds=\[[0-9a-f,*.]*\]/m);
  // Only values read in a rule's own marked code: a value only other code reads is not recorded.
  assert.doesNotMatch(recordText(root), / LOG_PREFIX | SHOP_NAME /);
  edit(root, "src/access.js", "  \"/health\",\n", "  \"/health\",\n  \"/api/tokens/\",\n");
  const status = run(root, "status", ".").stdout;
  assert.match(status, /Changes a value an intent's code reads: OPEN_PATHS \(src\/access\.js:1\), read by the code of \[open_paths\]\. It is the human's/, status);
  assert.match(status, /Open items: 1 for the human, on [^;]*; none for you/, status);
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Needs human decision[\s\S]*Dependency impact · \[open_paths\] OPEN_PATHS · a value its code reads changed since its last review \(src\/access\.js:1\): what \[open_paths\] allows may have changed \(the human's to judge\)/, review);
  assert.match(review, /1 code item is the human's to judge \(a changed value\)/, review);
  const verify = run(root, "verify", ".").stdout;
  assert.match(verify, /Open items: 1 for the human, on [^;]*; none for you/, verify);
  assert.match(run(root, "status", ".").stdout, /Open items: 1 for the human/);
});

test("an unchanged value opens nothing: an edit beside it, or a value no rule's code reads, changed", (t) => {
  const root = agreed(t);
  edit(root, "src/access.js", "export const LOG_PREFIX = \"access\";", "export const LOG_PREFIX = \"gate\";");
  edit(root, "src/access.js", "export const OPEN_PATHS = [", "// the open list\nexport const OPEN_PATHS = [");
  const review = run(root, "review", ".").stdout;
  assert.doesNotMatch(review, /OPEN_PATHS|LOG_PREFIX|Needs human decision/, review);
});

test("a value imported by name from another module of the source is followed to its definition", (t) => {
  const root = agreed(t);
  assert.match(recordText(root), /^fn \.\/config\.js MAX_ITEMS [0-9a-f]{16}/m);
  edit(root, "src/config.js", "MAX_ITEMS = 5", "MAX_ITEMS = 6");
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Dependency impact · \[cart_limit\] MAX_ITEMS · a value its code reads changed since its last review \(src\/config\.js:1\): what \[cart_limit\] allows may have changed/, review);
  assert.match(run(root, "verify", ".").stdout, /Open items: 1 for the human, on intent \[cart_limit\]/);
  // The imported value a routine no rule marks reads is not followed.
  edit(root, "src/config.js", "MAX_ITEMS = 6", "MAX_ITEMS = 5");
  edit(root, "src/config.js", "SHOP_NAME = \"shop\"", "SHOP_NAME = \"store\"");
  assert.doesNotMatch(run(root, "status", ".").stdout, /Open items/);
});

test("a record from before values were followed opens nothing: status records them quietly, then a change opens the item", (t) => {
  const root = agreed(t);
  writeFileSync(join(root, "pal/web/.pal-record"), recordText(root).replace(/^fn \.\/(access|config)\.js (OPEN_PATHS|MAX_ITEMS) .*\n/gm, ""));
  assert.doesNotMatch(recordText(root), /OPEN_PATHS|MAX_ITEMS/);
  // A map problem elsewhere (a malformed tag in a test file) does not keep them from being recorded.
  write(root, { "src/cart.test.js": "// pal-proof: cart_limit/sixth-item a sixth is refused\n" });
  assert.doesNotMatch(run(root, "review", ".").stdout, /Open items: \d/);
  const first = run(root, "status", ".").stdout;
  assert.doesNotMatch(first, /Open items: \d/, first);
  assert.match(recordText(root), /^fn \.\/access\.js OPEN_PATHS /m);
  assert.match(recordText(root), /^fn \.\/config\.js MAX_ITEMS /m);
  const again = recordText(root);
  run(root, "status", ".");
  assert.equal(recordText(root), again);
  edit(root, "src/access.js", "\"/login\"", "\"/signin\"");
  assert.match(run(root, "status", ".").stdout, /For the human: 1 item on intent \[open_paths\]/);
});

test("context on a value's lines names the rules whose code reads it, not that no review lists an edit there", (t) => {
  const root = agreed(t);
  const here = run(root, "context", "src/access.js:2").stdout;
  assert.match(here, /NOTE {4}line 2 is in OPEN_PATHS \(lines 1-4\), a value the code of \[open_paths\] \(src\/access\.js:\d+\) reads by name: review lists an edit here under that intent, for the human/, here);
  assert.doesNotMatch(here, /listed by no review/);
  const other = run(root, "context", "src/access.js:6").stdout;
  assert.match(other, /listed by no review/, other);
});
