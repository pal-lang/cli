import { test } from "node:test";
import assert from "node:assert/strict";
import { format as formatResult, meaning, parse, type Intent } from "../../src/index.js";
import { inGlossaryOrder, opensSlot, readSlots, sameNames, slotsText } from "../../src/parser/slots.js";

const names = (read: ReturnType<typeof readSlots>) => ({
  categories: read.categories?.map(({ name }) => name) ?? null,
  entities: read.entities?.map(({ name }) => name) ?? null,
});

test("readSlots reads one slot, both, in either order, with free spaces, and where the text goes on", () => {
  const one = readSlots("{categories: tax, accounting} VAT is charged.");
  assert.deepEqual(names(one), { categories: ["tax", "accounting"], entities: null });
  assert.equal("{categories: tax, accounting} VAT is charged.".slice(one.end), "VAT is charged.");
  assert.deepEqual(one.problems, []);
  assert.deepEqual(names(readSlots("{ entities :Invoice ,TaxRate }{categories:tax} text")), { categories: ["tax"], entities: ["Invoice", "TaxRate"] });
  assert.deepEqual(readSlots("{categories: tax} text").categories, [{ name: "tax", offset: 13 }]);
  // No slot: the text starts where it started.
  const none = readSlots("Every response is {data, error}.");
  assert.deepEqual([names(none), none.end, none.problems], [{ categories: null, entities: null }, 0, []]);
});

test("a `{` followed by a word and `:`, or by a key, is a slot; any other `{` stays text", () => {
  assert.equal(opensSlot("{categories: tax}"), true);
  assert.equal(opensSlot("  {entities X}"), true);
  assert.equal(opensSlot("{category:security}"), true);
  assert.equal(opensSlot("{data, error, trace_id}"), false);
  assert.equal(opensSlot("{ 2, }"), false);
  assert.equal(opensSlot("text {categories: tax}"), false);
});

test("readSlots names each break of the grammar, and still reads the valid names", () => {
  const problems = (text: string) => readSlots(text).problems.map(({ message }) => message);
  assert.match(problems("{categories: tax text")[0]!, /no closing `\}`/);
  assert.match(problems("{category: tax} text")[0]!, /is no slot: the keys are `categories` and `entities`\. Write `\{categories: …\}`\./);
  assert.match(problems("{entity: Invoice} text")[0]!, /Write `\{entities: …\}`\./);
  assert.match(problems("{categories tax} text")[0]!, /`categories` is not followed by `:`/);
  assert.match(problems("{categories: a} {categories: b} text")[0]!, /written twice/);
  assert.match(problems("{entities:} text")[0]!, /names no entity/);
  assert.match(problems("{categories: a,, b} text")[0]!, /an empty name/);
  assert.match(problems("{categories: Tax} text")[0]!, /`Tax` is not a valid category/);
  assert.match(problems("{entities: 1st} text")[0]!, /`1st` is not a valid entity/);
  assert.match(problems("{entities: Invoice, invoice} text")[0]!, /`invoice` is named twice/);
  const read = readSlots("{categories: tax, Bad, accounting} text");
  assert.deepEqual(names(read).categories, ["tax", "accounting"]);
});

test("slotsText writes categories first; glossary order and caseless equality for entities", () => {
  assert.equal(slotsText(["tax"], ["Invoice"]), "{categories: tax} {entities: Invoice}");
  assert.equal(slotsText([], ["Invoice"]), "{entities: Invoice}");
  assert.equal(slotsText([], []), "");
  assert.deepEqual(inGlossaryOrder(["security", "zeta", "tax"], ["tax", "accounting", "security"]), ["tax", "security", "zeta"]);
  assert.deepEqual(inGlossaryOrder(["invoice"], ["Invoice"], true), ["Invoice"]);
  assert.equal(sameNames(["Invoice", "TaxRate"], ["taxrate", "invoice"], true), true);
  assert.equal(sameNames(["tax"], ["tax", "accounting"]), false);
});

/** The formatted text, which a source without diagnostics always has. */
function format(source: string, order?: Parameters<typeof formatResult>[1]): { text: string } {
  const result = formatResult(source, order);
  assert.ok(result.ok, JSON.stringify(result));
  return { text: result.text };
}

const intentOf = (source: string): Intent => {
  const { file, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
  return file.items.find((item): item is Intent => item.type === "intent")!;
};
const slotNames = (intent: Intent) => [intent.categories.map(({ name, pos }) => `${name}@${pos.line}:${pos.col}`), intent.entities.map(({ name }) => name)];

test("an intent reads its slots after the [slug], in either order; its text is what follows", () => {
  const none = intentOf("!! [rule] text\nroutine f()\n");
  assert.deepEqual(slotNames(none), [[], []]);
  const one = intentOf("!! [vat] {categories: tax, accounting} VAT is charged after discounts.\nroutine f()\n");
  assert.deepEqual(slotNames(one), [["tax@1:23", "accounting@1:28"], []]);
  assert.equal(one.text, "VAT is charged after discounts.");
  const both = intentOf("!! [vat:prove] {entities: Invoice} {categories: tax} VAT.\n   ?? [a] one\nroutine f()\n");
  assert.deepEqual(slotNames(both), [["tax@1:49"], ["Invoice"]]);
  assert.equal(both.text, "VAT.");
  // Slots on the `!!` line, the text on the lines below.
  const below = intentOf("!! [vat] {categories: tax}\n   VAT is charged\n   after discounts.\nroutine f()\n");
  assert.deepEqual(slotNames(below), [["tax@1:23"], []]);
  assert.equal(below.text, "VAT is charged after discounts.");
  // A `{` that opens no slot stays text.
  const braces = intentOf("!! [api_envelope] {data, error} is every body\nroutine f()\n");
  assert.deepEqual(slotNames(braces), [[], []]);
  assert.equal(braces.text, "{data, error} is every body");
});

test("E110 points at the slot's problem, with the form to write", () => {
  const { diagnostics } = parse("!! [vat] {categories: tax, tax} text\nroutine f()\n");
  assert.deepEqual(diagnostics.map(({ code, line, col }) => [code, line, col]), [["E110", 1, 28]]);
  assert.match(diagnostics[0]!.message, /`tax` is named twice in `\{categories: …\}`\. A slot is `\{categories: a, b\}` or `\{entities: X, Y\}`, directly after the `\[slug\]`\./);
  const onCase = parse("!! [rule:prove] text\n   ?? [a] {categories: tax} one\nroutine f()\n").diagnostics[0]!;
  assert.match(onCase.message, /A slot belongs to an `!!` line only/);
  const firstLine = parse("!! [rule]\n   {categories: tax} text\nroutine f()\n").diagnostics[0]!;
  assert.match(firstLine.message, /Write the slot on the `!!` line, directly after the `\[slug\]`/);
});

test("fmt writes slots categories first, in glossary order, one space apart, and never moves a slot into the text", () => {
  const source = "!!   [vat]   {entities:invoice ,TaxRate}{categories:  security,tax }   VAT is charged.\nroutine f()\n";
  const order = { categories: ["tax", "accounting", "security", "vulnerability"], entities: ["TaxRate", "Invoice"] };
  const once = format(source, order);
  assert.equal(once.text.split("\n")[0], "!! [vat] {categories: tax, security} {entities: TaxRate, Invoice} VAT is charged.");
  assert.equal(format(once.text, order).text, once.text, "idempotent");
  // Without a glossary the names keep their written order.
  assert.equal(format(source).text.split("\n")[0], "!! [vat] {categories: security, tax} {entities: invoice, TaxRate} VAT is charged.");
  // The meaning holds: the same names, in any order, entities without regard to case.
  assert.deepEqual(meaning(parse(once.text)), meaning(parse(source)));
  // A long head keeps its slots on the `!!` line and moves the text below.
  const long = format(`!! [vat] {categories: tax, accounting} {entities: Invoice} ${"VAT is charged after discounts. ".repeat(4).trim()}\nroutine f()\n`, order).text;
  assert.match(long.split("\n")[0]!, /^!! \[vat\] \{categories: tax, accounting\} \{entities: Invoice\}$/);
  assert.equal(format(long, order).text, long);
  // A slot written on the text line below stays an error; fmt does not move it.
  assert.equal(parse("!! [vat]\n   {categories: tax} VAT.\nroutine f()\n").diagnostics[0]!.code, "E110");
});

test("a slot change changes the meaning; a re-ordering does not", () => {
  const base = meaning(parse("!! [vat] {categories: tax, accounting} VAT.\nroutine f()\n"));
  assert.deepEqual(meaning(parse("!! [vat] {categories: accounting, tax} VAT.\nroutine f()\n")), base);
  assert.notDeepEqual(meaning(parse("!! [vat] {categories: tax} VAT.\nroutine f()\n")), base);
});
