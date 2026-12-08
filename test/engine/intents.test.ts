import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { buildMapping, buildWorklist, governingIntents, loadWorkspace, type Mapping, type WorkItem } from "../../src/index.js";
import { ACME } from "../acme.js";
import { BACKEND, offline, repository, toml, WEB } from "../repository.js";

async function mapping(root: string): Promise<Mapping> {
  return buildMapping(await loadWorkspace(root, { install: offline }));
}

/** `<code> <file>:<line>` for the intents' codes. */
function codes(result: Mapping): string[] {
  return result.diagnostics.filter((item) => /^E(201|4|5)/.test(item.code)).map((item) => `${item.code} ${item.file}:${item.line}`);
}

/** The implement items of a kind, without `pal_diff`: without a base, every unit is a PAL change. */
function items(result: Mapping, kind: WorkItem["kind"]): WorkItem[] {
  return buildWorklist(result)
    .implement.filter((item) => item.kind === kind)
    .map(({ pal_diff: _diff, ...item }) => item);
}

// One project per language: an intent of every attachment, each with its marker or tag.

const CART_PAL = `!! [cart_rules] carts hold at most 50 lines

routine add(cart, item) -> Cart
  !! [no_dupes] an item already in the cart raises its quantity
  !! [checked_twice:prove{2,}] the stock check
     runs   twice
     ?? [in_stock] an item in stock is added
  !! store [store_once] a line is stored once
  return cart
    | check_stock
    !! [priced_then_stored] a line is priced before it is stored
    | price_line | store

routine checkout(cart)
  total = cart|sum_lines
  !! [audit_quietly] nothing between totalling and paying is logged with card data
  ...
  return total|pay

...
`;

interface Language {
  name: string;
  /** The line comment. */
  c: string;
  source: Record<string, string | string[]>;
  pal: string;
  code: string;
  test: string;
  /** A file of the same source outside `shop/`. */
  other: string;
  files: (c: string) => Record<string, string>;
}

const PY = (c: string) => `${c} pal-intent: cart_rules carts hold at most 50 lines
MAX_LINES = 50


def add(cart, item):
    ${c} pal-intent: no_dupes an item already in the cart raises its quantity
    existing = cart.find(item)
    ${c} pal-intent: checked_twice:prove{2,} @add the stock check runs twice
    cart = check_stock(cart, item)
    ${c} pal-intent: priced_then_stored a line is priced before it is stored
    line = price_line(cart, item)
    ${c} pal-intent: store_once -> store a line is stored once
    store(cart, line)
    ${c} /pal-intent: priced_then_stored
    return cart


def checkout(cart):
    total = sum_lines(cart)
    ${c} pal-intent: audit_quietly nothing between totalling and paying is logged with card data
    audit(total)
    return pay(total)


def check_stock(cart, item): ...
def price_line(cart, item): ...
def store(cart, line): ...
def sum_lines(cart): ...
def audit(total): ...
def pay(total): ...
`;

const TS = (c: string) => `${c} pal-intent: cart_rules carts hold at most 50 lines
export const MAX_LINES = 50;

export function add(cart: Cart, item: Item): Cart {
  ${c} pal-intent: no_dupes an item already in the cart raises its quantity
  const existing = cart.find(item);
  ${c} pal-intent: checked_twice:prove{2,} @add the stock check runs twice
  cart = check_stock(cart, item);
  ${c} pal-intent: priced_then_stored a line is priced before it is stored
  const line = price_line(cart, item);
  ${c} pal-intent: store_once -> store a line is stored once
  store(cart, line);
  ${c} /pal-intent: priced_then_stored
  return cart;
}

export function checkout(cart: Cart) {
  const total = sum_lines(cart);
  ${c} pal-intent: audit_quietly nothing between totalling and paying is logged with card data
  audit(total);
  return pay(total);
}

export function check_stock(cart: Cart, item: Item): Cart { return cart; }
export function price_line(cart: Cart, item: Item) {}
export function store(cart: Cart, line: unknown) {}
export function sum_lines(cart: Cart) { return 0; }
export function audit(total: number) {}
export function pay(total: number) {}
`;

const LANGUAGES: Language[] = [
  {
    name: "Python",
    c: "#",
    source: { ...BACKEND, tests: ["backend/tests/**/*.py"] },
    pal: "pal/backend/shop/cart.pal",
    code: "backend/app/shop/cart.py",
    test: "backend/tests/test_cart.py",
    other: "backend/app/billing.py",
    files: (c) => ({
      "backend/app/shop/cart.py": PY(c),
      "backend/tests/test_cart.py": `${c} pal-proof: checked_twice/in_stock an item in stock is added
def test_in_stock(): ...


${c} pal-proof: checked_twice/twice_for_two_items
def test_twice(): ...
`,
      "backend/app/billing.py": "def bill(): ...\n",
    }),
  },
  {
    name: "TypeScript",
    c: "//",
    source: { ...WEB, tests: ["frontend/src/**/*.test.ts"] },
    pal: "pal/web/shop/cart.pal",
    code: "frontend/src/shop/cart.ts",
    test: "frontend/src/shop/cart.test.ts",
    other: "frontend/src/billing.ts",
    files: (c) => ({
      "frontend/src/shop/cart.ts": TS(c),
      "frontend/src/shop/cart.test.ts": `${c} pal-proof: checked_twice/in_stock an item in stock is added
it("adds an item in stock", () => {});

${c} pal-proof: checked_twice/twice_for_two_items
it("checks twice", () => {});
`,
      "frontend/src/billing.ts": "export function bill() {}\n",
    }),
  },
];

function cart(t: TestContext, language: Language, edit: (files: Record<string, string>) => void = () => {}): string {
  const files: Record<string, string> = { "pal.toml": toml(language.source), [language.pal]: CART_PAL, ...language.files(language.c) };
  edit(files);
  return repository(t, files);
}

function replace(files: Record<string, string>, path: string, from: string, to: string): void {
  assert.ok(files[path]!.includes(from), `${path} holds ${JSON.stringify(from)}`);
  files[path] = files[path]!.replace(from, to);
}

/** The 1-based line of the first line of `path` that holds `text`. */
function lineOf(root: Mapping, path: string, text: string): number {
  const source = root.workspace.tree.read(path)!.toString("utf8").split("\n");
  const index = source.findIndex((line) => line.includes(text));
  assert.ok(index >= 0, `${path} holds ${text}`);
  return index + 1;
}

for (const language of LANGUAGES) {
  const { c } = language;

  test(`${language.name}: every intent is placed by its marker, every marker and tag agrees with PAL`, async (t) => {
    const result = await mapping(cart(t, language));
    assert.deepEqual(codes(result), []);
    assert.deepEqual(
      result.intents.intents.map((intent) => `${intent.slug} ${intent.state} ${intent.points.length}`),
      ["cart_rules placed 1", "no_dupes placed 1", "checked_twice placed 1", "store_once placed 1", "priced_then_stored placed 1", "audit_quietly placed 1"],
    );
    const checked = result.intents.intents.find((intent) => intent.slug === "checked_twice")!;
    assert.deepEqual(
      checked.cases.map((item) => `${item.name} ${item.written} ${item.tests.map((test) => test.test).join(",")}`),
      language.name === "Python" ? ["in_stock true test_in_stock", "twice_for_two_items false test_twice"] : ["in_stock true adds an item in stock", "twice_for_two_items false checks twice"],
    );
    for (const kind of ["intent_unplaced", "marker_stale", "proof_missing"] as const) assert.deepEqual(items(result, kind), [], kind);
  });

  test(`${language.name}: governed spans, marked and derived, give the governing intents of a line (08 §5, §7)`, async (t) => {
    const result = await mapping(cart(t, language));
    const at = (text: string) => lineOf(result, language.code, text);
    const span = (slug: string) => result.intents.intents.find((intent) => intent.slug === slug)!.spans.map((item) => `${item.from} ${item.start}-${item.end}`);
    const [price, store, audit, pay] = [at("line = price_line"), at("store(cart, line)"), at("audit(total)"), at("return pay")];

    assert.deepEqual(span("priced_then_stored"), [`marker ${price}-${store}`, `derived ${price}-${store}`]);
    assert.deepEqual(span("store_once"), [`marker ${store}-${store}`, `derived ${store}-${store}`], "a directed stage: each implemented occurrence");
    assert.deepEqual(span("audit_quietly"), [`derived ${audit - 1}-${pay - 1}`, `marker ${audit}-${audit}`], "a statement-level `...`: its fill");
    assert.deepEqual(span("cart_rules"), [`marker 1-${result.workspace.tree.read(language.code)!.toString("utf8").trimEnd().split("\n").length}`], "module level: enforcement points only");
    assert.equal(span("no_dupes").filter((item) => item.startsWith("derived")).length, 1, "an intent leading a routine block: the whole function");

    assert.deepEqual(
      governingIntents(result, language.code, price).map((item) => `${item.slug} ${item.level} ${item.state}`),
      ["cart_rules module placed", "no_dupes declaration placed", "checked_twice declaration placed", "priced_then_stored span placed"],
    );
    assert.deepEqual(governingIntents(result, language.code, store).map((item) => item.slug).slice(-2), ["store_once", "priced_then_stored"], "step 6 in PAL's order");
  });

  test(`${language.name}: a stage-line intent without a marker is E401 with intent_unplaced over its stages, and still governs them`, async (t) => {
    const result = await mapping(
      cart(t, language, (files) => {
        replace(files, language.code, `${c} pal-intent: priced_then_stored a line is priced before it is stored\n`, "");
        replace(files, language.code, `${c} /pal-intent: priced_then_stored\n`, "");
        for (const indent of ["    ", "  "]) files[language.code] = files[language.code]!.replace(new RegExp(`^${indent}\\n`, "m"), "");
      }),
    );
    assert.deepEqual(codes(result), [`E401 ${language.pal}:11`]);
    const price = lineOf(result, language.code, "line = price_line");
    const store = lineOf(result, language.code, "store(cart, line)");
    const [item] = items(result, "intent_unplaced");
    assert.deepEqual(item, {
      kind: "intent_unplaced",
      code_ref: "E401",
      pal: { file: language.pal, line: 11, decl: `@${language.source.alias}/shop/cart.pal::add` },
      code: { file: `@${language.source.alias}/shop/${language.code.split("/").at(-1)}`, symbol: `@${language.source.alias}/shop/cart::add`, range: [price, store] },
      intent: { slug: "priced_then_stored", prove: false, state: "stated" },
      governing_intents: ["cart_rules", "no_dupes", "checked_twice", "priced_then_stored"],
      action: "Place pal-intent: priced_then_stored a line is priced before it is stored above the code that enforces it, over the code of price_line and store.",
    });
    assert.ok(
      governingIntents(result, language.code, price).some((intent) => intent.slug === "priced_then_stored" && intent.state === "stated"),
      "the derived span governs the line without a marker",
    );
  });

  test(`${language.name}: a reworded marker is E404 with one marker_stale, and changes no span hash`, async (t) => {
    const before = await mapping(cart(t, language));
    const reworded = await mapping(cart(t, language, (files) => replace(files, language.code, "raises its quantity", "bumps its quantity")));
    const line = lineOf(reworded, language.code, "pal-intent: no_dupes");
    assert.deepEqual(codes(reworded), [`E404 ${language.code}:${line}`]);
    const stale = items(reworded, "marker_stale");
    assert.equal(stale.length, 1);
    const file = `@${language.source.alias}/shop/${language.code.split("/").at(-1)}`;
    assert.deepEqual(stale[0], {
      kind: "marker_stale",
      code_ref: "E404",
      pal: { file: language.pal, line: 4, decl: `@${language.source.alias}/shop/cart.pal::add` },
      code: { file, symbol: `@${language.source.alias}/shop/cart::add`, range: [line, line] },
      intent: { slug: "no_dupes", prove: false, state: "placed" },
      governing_intents: ["cart_rules", "no_dupes", "checked_twice"],
      action: `Update pal-intent: no_dupes an item already in the cart bumps its quantity at ${file}:${line} to pal-intent: no_dupes an item already in the cart raises its quantity.`,
    });
    assert.deepEqual(reworded.catalog.get(language.code)!.scan.spanHashes, before.catalog.get(language.code)!.scan.spanHashes, "a marker's text is not part of any hash");
  });

  test(`${language.name}: marker_stale points to the marker even when no earlier PAL unit establishes ownership`, async (t) => {
    const base = await mapping(cart(t, language));
    const changed = await mapping(cart(t, language, (files) => replace(files, language.pal, "raises its quantity", "adds one to its quantity")));
    const line = lineOf(changed, language.code, "pal-intent: no_dupes");
    const file = `@${language.source.alias}/shop/${language.code.split("/").at(-1)}`;
    const [stale] = buildWorklist(changed, base).implement.filter((item) => item.kind === "marker_stale");
    assert.equal(
      stale!.action,
      `Update pal-intent: no_dupes an item already in the cart raises its quantity at ${file}:${line} to pal-intent: no_dupes an item already in the cart adds one to its quantity.`,
    );
    const [unchanged] = buildWorklist(changed, changed).implement.filter((item) => item.kind === "marker_stale");
    assert.equal(unchanged!.action, stale!.action);
    const [unborn] = buildWorklist(changed, null).implement.filter((item) => item.kind === "marker_stale");
    assert.equal(unborn!.action, stale!.action);
  });

  const indent = language.name === "Python" ? "    " : "  ";
  const file = `@${language.source.alias}/shop/${language.code.split("/").at(-1)}`;
  const module = `@${language.source.alias}/shop/cart`;
  /** The `span_changed` items of an edited cart against the unedited one. */
  async function tripped(t: TestContext, edit: (files: Record<string, string>) => void): Promise<{ now: Mapping; items: WorkItem[] }> {
    const base = await mapping(cart(t, language));
    const now = await mapping(cart(t, language, edit));
    return { now, items: buildWorklist(now, base).review.filter((item) => item.kind === "span_changed") };
  }
  const subjects = (items: readonly WorkItem[]) => items.map((item) => item.intent?.slug ?? item.stage?.text);

  test(`${language.name}: the tripwire raises nothing for an unchanged tree, a comment or a blank line (08 §8)`, async (t) => {
    assert.deepEqual((await tripped(t, () => {})).items, []);
    const { items: noted } = await tripped(t, (files) => replace(files, language.code, "return pay(total)", `${c} a note\n\n${indent}return pay(total)`));
    assert.deepEqual(noted, []);
  });

  test(`${language.name}: the tripwire: an edit raises one span_changed for each intent that governs it, at its enforcement point`, async (t) => {
    const { now, items } = await tripped(t, (files) => replace(files, language.code, "audit(total)", "audit(total, cart)"));
    assert.deepEqual(subjects(items), ["cart_rules", "audit_quietly"], "the module-level intent and the one marked over the edit; checkout's stages are unchanged");
    const line = lineOf(now, language.code, "audit(total, cart)");
    const { pal_diff: _diff, ...audit } = items[1]!;
    assert.deepEqual(audit, {
      kind: "span_changed",
      pal: { file: language.pal, line: 16, decl: `@${language.source.alias}/shop/cart.pal::checkout` },
      accept_id: "intent:audit_quietly",
      code: { file, symbol: `${module}::checkout`, range: [line, line] },
      intent: { slug: "audit_quietly", prove: false, state: "placed" },
      governing_intents: ["cart_rules", "audit_quietly"],
      action: "Confirm [audit_quietly] still holds.",
    });
  });

  test(`${language.name}: the tripwire: a proven intent's item lists its proof tests`, async (t) => {
    const { items } = await tripped(t, (files) => replace(files, language.code, "cart = check_stock(cart, item)", `cart = check_stock(cart, item) ${language.name === "Python" ? "or" : "||"} cart`));
    assert.deepEqual(subjects(items), ["cart_rules", "no_dupes", "checked_twice"], "the intents leading add govern the whole function");
    const tests = language.name === "Python" ? ["test_in_stock", "test_twice"] : ["adds an item in stock", "checks twice"];
    const checked = items[2]!;
    assert.deepEqual(checked.proof_tests, tests.map((test) => ({ file: language.test, test })));
    assert.equal(checked.action, `Confirm [checked_twice] still holds; run proof tests: ${tests.map((test) => `${language.test}::${test}`).join(", ")}.`);
  });

  test(`${language.name}: the tripwire: an edit inside the symbol a stage maps to is a span_changed for the stage`, async (t) => {
    const { items } = await tripped(t, (files) =>
      language.name === "Python"
        ? replace(files, language.code, "def check_stock(cart, item): ...", "def check_stock(cart, item): return cart")
        : replace(files, language.code, "Cart { return cart; }", "Cart { return item ? cart : cart; }"),
    );
    assert.deepEqual(subjects(items), ["cart_rules", "check_stock"]);
    const stage = items[1]!;
    assert.deepEqual([stage.pal?.line, stage.accept_id, stage.code?.symbol, stage.action], [10, `stage:${language.code}#check_stock`, `${module}::check_stock`, "Confirm check_stock still does what its name in PAL says."]);
  });

  test(`${language.name}: the tripwire: a line inserted under a marker moves its enforcement point, and the intent's item shows where (T18)`, async (t) => {
    const { now, items } = await tripped(t, (files) => replace(files, language.code, "audit(total)", `${language.name === "Python" ? "ready = True" : "const ready = true;"}\n${indent}audit(total)`));
    assert.deepEqual(subjects(items), ["cart_rules", "audit_quietly"]);
    const line = lineOf(now, language.code, "ready = ");
    assert.deepEqual(items[1]!.code?.range, [line, line], "the marker now governs the inserted line");
  });

  test(`${language.name}: a count, position or target that differs from PAL is E404 with marker_stale; an owner that names nothing is E405`, async (t) => {
    const result = await mapping(
      cart(t, language, (files) => {
        replace(files, language.code, "checked_twice:prove{2,} @add", "checked_twice:prove{3,} @add");
        replace(files, language.code, `${c} pal-intent: cart_rules carts hold at most 50 lines\n`, "");
        replace(files, language.code, `${c} pal-intent: no_dupes an item`, `${c} pal-intent: cart_rules carts hold at most 50 lines\n    ${c} pal-intent: no_dupes an item`);
        replace(files, language.code, "pal-intent: store_once -> store", "pal-intent: store_once -> price_line");
        replace(files, language.code, `${c} pal-intent: audit_quietly nothing`, `${c} pal-intent: audit_quietly @nowhere nothing`);
      }),
    );
    const at = (text: string) => lineOf(result, language.code, text);
    assert.deepEqual(codes(result).sort(), [
      `E404 ${language.code}:${at("checked_twice:prove{3,}")}`,
      `E404 ${language.code}:${at("cart_rules")}`,
      `E404 ${language.code}:${at("store_once")}`,
      `E405 ${language.code}:${at("audit_quietly")}`,
    ].sort());
    const actions = items(result, "marker_stale").map((item) => item.action.slice(0, -1));
    assert.deepEqual(actions, [
      `Update pal-intent: cart_rules carts hold at most 50 lines at @${language.source.alias}/shop/${language.code.split("/").at(-1)}:${at("cart_rules")} to pal-intent: cart_rules @module carts hold at most 50 lines`,
      `Update pal-intent: checked_twice:prove{3,} @add the stock check runs twice at @${language.source.alias}/shop/${language.code.split("/").at(-1)}:${at("checked_twice")} to pal-intent: checked_twice:prove{2,} @add the stock check runs twice`,
      `Update pal-intent: store_once -> price_line a line is stored once at @${language.source.alias}/shop/${language.code.split("/").at(-1)}:${at("store_once")} to pal-intent: store_once -> store a line is stored once`,
    ]);
    assert.ok(result.diagnostics.some((item) => item.code === "E405" && item.message.includes("`@nowhere` names no declaration")));
  });

  test(`${language.name}: E405 for an owner or target PAL cannot hold, E403 outside the scope, E402 for an unknown slug`, async (t) => {
    const result = await mapping(
      cart(t, language, (files) => {
        replace(files, language.code, "pal-intent: no_dupes an item", "pal-intent: no_dupes @package:elsewhere an item");
        replace(files, language.code, "pal-intent: store_once -> store", "pal-intent: store_once -> ghost");
        files[language.other] = `${c} pal-intent: no_dupes an item already in the cart raises its quantity\n${c} pal-intent: no_such_rule some rule\n${language.name === "Python" ? "x = 1" : "const x = 1;"}\n`;
      }),
    );
    const at = (text: string) => lineOf(result, language.code, text);
    assert.deepEqual(codes(result).sort(), [
      `E402 ${language.other}:2`,
      `E403 ${language.other}:1`,
      `E404 ${language.code}:${at("store_once")}`,
      `E405 ${language.code}:${at("no_dupes @package")}`,
      `E405 ${language.code}:${at("store_once")}`,
    ].sort());
    const message = (code: string) => result.diagnostics.filter((item) => item.code === code).map((item) => item.message);
    assert.match(message("E402")[0]!, /PAL has no intent `\[no_such_rule\]`/);
    assert.match(message("E403")[0]!, /declared in `pal\/[a-z]+\/shop\/cart\.pal`, whose scope/);
    assert.ok(message("E405").some((text) => text.includes("`@package:elsewhere` names no package map")));
    assert.ok(message("E405").some((text) => text.includes("`-> ghost` is no flow input, stage or parameter of `add`")));
  });

  test(`${language.name}: a stage-line marker whose span holds other stages is E404, naming the stages it must hold`, async (t) => {
    const result = await mapping(
      cart(t, language, (files) => {
        replace(files, language.code, `${c} /pal-intent: priced_then_stored\n`, "");
        replace(files, language.code, `${c} pal-intent: store_once -> store`, `${c} /pal-intent: priced_then_stored\n${language.name === "Python" ? "    " : "  "}${c} pal-intent: store_once -> store`);
      }),
    );
    const line = lineOf(result, language.code, "pal-intent: priced_then_stored");
    assert.deepEqual(codes(result), [`E404 ${language.code}:${line}`]);
    const [item] = items(result, "marker_stale");
    assert.match(item!.action, /to pal-intent: priced_then_stored a line is priced before it is stored, with its span over the code of price_line and store\.$/);
    assert.match(result.diagnostics.find((d) => d.code === "E404")!.message, /its position puts the intent on the stage line of `price_line`; PAL declares it on the stage line of `price_line`, `store` in `add`/);
  });

  test(`${language.name}: proof tags against PAL: E501 with proof_missing, E502, E503, and E404 for a tag's text`, async (t) => {
    const result = await mapping(
      cart(t, language, (files) => {
        files[language.test] = `${c} pal-proof: checked_twice/in_stock an item in stock gets added
${language.name === "Python" ? "def test_in_stock(): ..." : 'it("adds", () => {});'}

${c} pal-proof: no_dupes/twice, ghost_rule/x
${language.name === "Python" ? "def test_plain(): ..." : 'it("plain", () => {});'}

${c} pal-proof: checked_twice/unwritten with a text
${language.name === "Python" ? "def test_unwritten(): ..." : 'it("unwritten", () => {});'}
`;
        files[language.code] = `${files[language.code]}\n${c} pal-proof: checked_twice/in_code\n${language.name === "Python" ? "y = 2" : "const y = 2;"}\n`;
      }),
    );
    const at = (text: string) => lineOf(result, language.test, text);
    assert.deepEqual(codes(result).sort(), [
      `E404 ${language.test}:1`,
      `E501 ${language.pal}:5`,
      `E502 ${language.test}:${at("no_dupes/twice")}`,
      `E502 ${language.test}:${at("no_dupes/twice")}`,
      `E502 ${language.test}:${at("unwritten")}`,
      `E503 ${language.code}:${lineOf(result, language.code, "checked_twice/in_code")}`,
    ].sort());
    const missing = items(result, "proof_missing");
    assert.deepEqual(
      missing.map((item) => [item.pal?.line, item.proof_case ?? null, item.action]),
      [[5, null, "Add 1 more case to checked_twice: tag each test pal-proof: checked_twice/<a name for the behaviour>, without text."]],
    );
    const stale = items(result, "marker_stale");
    assert.deepEqual(stale.map((item) => [item.pal?.line, item.proof_case]), [[7, { id: "checked_twice/in_stock", text: "an item in stock is added", written: true }]]);
    assert.match(stale[0]!.action, /^Update pal-proof: checked_twice\/in_stock an item in stock gets added at .* to pal-proof: checked_twice\/in_stock an item in stock is added\.$/);
  });

  test(`${language.name}: a written case without a proof test is E501 with proof_missing naming the tests glob`, async (t) => {
    const result = await mapping(cart(t, language, (files) => replace(files, language.test, `${c} pal-proof: checked_twice/in_stock an item in stock is added\n`, "")));
    assert.deepEqual(codes(result), [`E501 ${language.pal}:7`]);
    const [item] = items(result, "proof_missing");
    assert.deepEqual(item?.proof_case, { id: "checked_twice/in_stock", text: "an item in stock is added", written: true });
    assert.equal(item?.action, `Write a test in ${(language.source.tests as string[])[0]} tagged pal-proof: checked_twice/in_stock an item in stock is added, asserting it.`);
    assert.deepEqual(item?.intent, { slug: "checked_twice", prove: true, state: "placed" });
  });
}

test("E201: a slug is unique across the workspace; E505: a tag in the tests of a source the intent does not govern", async (t) => {
  const root = repository(t, {
    "pal.toml": toml({ ...BACKEND, tests: ["backend/tests/**/*.py"] }, { ...WEB, tests: ["frontend/src/**/*.test.ts"] }),
    "pal/backend/auth.pal": "!! [same_rule:prove] one rule\n",
    "pal/web/auth.pal": "!! [same_rule] the same rule again\n",
    "backend/app/auth.py": "# pal-intent: same_rule:prove one rule\nx = 1\n",
    "frontend/src/auth.ts": "export const y = 1;\n",
    "frontend/src/auth.test.ts": '// pal-proof: same_rule/a_case\nit("works", () => {});\n',
  });
  const result = await mapping(root);
  assert.deepEqual(codes(result), ["E201 pal/web/auth.pal:1", "E505 frontend/src/auth.test.ts:1", "E501 pal/backend/auth.pal:1"]);
  assert.match(result.diagnostics.find((item) => item.code === "E201")!.message, /already the slug of the intent at `pal\/backend\/auth\.pal:1`/);
  assert.deepEqual(items(result, "intent_unplaced"), [], "a duplicate is not listed again");
});

test("05 §4's worker: a top-level marker over the whole flow places an intent on the flow statement; one over a single stage is E404", async (t) => {
  const worker = (marker: string) => `def get_args(): ...
def validate(args): ...
def run_worker(args): ...

${marker}`;
  const files = (code: string) => ({
    "pal.toml": toml(BACKEND),
    "pal/backend/jobs/worker.pal": `routine get_args()
routine validate(args)
routine run_worker(args)

!! [worker_exits_cleanly] invalid arguments exit with status 2 before any job is touched
get_args|validate|run_worker
`,
    "backend/app/jobs/worker.py": code,
  });
  const whole = await mapping(
    repository(
      t,
      files(worker(`# pal-intent: worker_exits_cleanly invalid arguments exit with status 2 before any job is touched
args = get_args()
if validate(args):
    run_worker(args)
# /pal-intent: worker_exits_cleanly
`)),
    ),
  );
  assert.deepEqual(codes(whole), []);
  assert.deepEqual(whole.intents.intents[0]!.spans.map((span) => `${span.from} ${span.start}-${span.end}`), ["marker 6-8", "derived 6-8"]);

  const first = await mapping(repository(t, files(worker("# pal-intent: worker_exits_cleanly invalid arguments exit with status 2 before any job is touched\nargs = get_args()\nif validate(args):\n    run_worker(args)\n"))));
  assert.deepEqual(codes(first), ["E404 backend/app/jobs/worker.py:5"]);
  assert.match(items(first, "marker_stale")[0]!.action, /with its span over the code of get_args, validate and run_worker\.$/);
});

test("chapter 12: every intent of Acme is placed by its markers, and no intent or proof code is raised", async (t) => {
  const result = await mapping(repository(t, ACME));
  assert.deepEqual(codes(result), []);
  assert.deepEqual(result.intents.intents.filter((intent) => intent.state !== "placed").map((intent) => intent.slug), []);
  assert.equal(result.intents.intents.length, 22);
  for (const kind of ["intent_unplaced", "marker_stale", "proof_missing"] as const) assert.deepEqual(items(result, kind), [], kind);

  const authenticate = lineOf(result, "backend/app/main.py", "    authenticate(request)");
  assert.deepEqual(
    governingIntents(result, "backend/app/main.py", authenticate).map((item) => `${item.slug} ${item.level}`),
    ["api_envelope workspace", "token_storage workspace", "cross_tenant_403 workspace", "use_fastapi module", "use_supabase module", "tx_per_request module", "no_secret_logs module", "request_lifecycle declaration", "auth_before_tenant span"],
    "08 §7 for a line inside the stage-line intent's span",
  );
  assert.deepEqual(
    governingIntents(result, "backend/app/checkout/pricing.py", lineOf(result, "backend/app/checkout/pricing.py", "result = max")).map((item) => `${item.slug} ${item.level}`),
    ["api_envelope workspace", "token_storage workspace", "cross_tenant_403 workspace", "use_fastapi source", "use_supabase source", "tx_per_request source", "no_secret_logs source", "money_decimal package", "total_floor declaration"],
  );
});
