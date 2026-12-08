import { test } from "node:test";
import assert from "node:assert/strict";
import { CODES } from "../../src/model/codes.js";
import { BUILTIN_CATEGORIES, formatGlossary, glossaryMeaning, type GlossaryKind, parseGlossary, shownName } from "../../src/parser/glossary.js";

const CATEGORIES = "[tax] Tax\n   How tax is calculated, rounded and reported.\n\n[sign_in]\n   How a person or an app proves who it is.\n";
const DOMAINS = "[finance] Finance\n   Money the business earns, owes and reports.\n   - tax\n   - accounting\n\n" +
  "[access] Who may do what\n   Signing in, roles and what each role may reach.\n   - sign_in\n   - security\n";
const ENTITIES = "[Invoice] = @backend/billing/models::Invoice\n   A bill issued to a customer for one order.\n\n" +
  "[Organization] = @sso/models/organization::Organization, @sso/schemas/organization::OrganizationOut\n   A customer company whose users sign in together.\n\n" +
  "[FiscalYear]\n   The twelve months the accounts are closed over.\n";

const entries = (source: string, kind: GlossaryKind) => {
  const { file, diagnostics } = parseGlossary(source, kind);
  assert.deepEqual(diagnostics, []);
  return file.entries.map(({ name, title, refs, description, items, pos }) => ({ name, title, refs: refs.map((ref) => ref.text), description, items: items.map((item) => item.name), line: pos.line }));
};

test("the three files of the topic's example read to their entries, in written order", () => {
  assert.deepEqual(entries(CATEGORIES, "categories"), [
    { name: "tax", title: "Tax", refs: [], description: "How tax is calculated, rounded and reported.", items: [], line: 1 },
    { name: "sign_in", title: null, refs: [], description: "How a person or an app proves who it is.", items: [], line: 4 },
  ]);
  assert.deepEqual(entries(DOMAINS, "domains"), [
    { name: "finance", title: "Finance", refs: [], description: "Money the business earns, owes and reports.", items: ["tax", "accounting"], line: 1 },
    { name: "access", title: "Who may do what", refs: [], description: "Signing in, roles and what each role may reach.", items: ["sign_in", "security"], line: 6 },
  ]);
  assert.deepEqual(entries(ENTITIES, "entities"), [
    { name: "Invoice", title: null, refs: ["@backend/billing/models::Invoice"], description: "A bill issued to a customer for one order.", items: [], line: 1 },
    { name: "Organization", title: null, refs: ["@sso/models/organization::Organization", "@sso/schemas/organization::OrganizationOut"], description: "A customer company whose users sign in together.", items: [], line: 4 },
    { name: "FiscalYear", title: null, refs: [], description: "The twelve months the accounts are closed over.", items: [], line: 7 },
  ]);
});

test("a description over several lines is joined; comments split off as in intent text and kept; a head's comment too", () => {
  const source = "# the business areas\n[tax] Tax  # money\n   How tax is calculated,\n   # an aside\n   rounded and reported.  # why\n";
  const { file, diagnostics } = parseGlossary(source, "categories");
  assert.deepEqual(diagnostics, []);
  assert.equal(file.entries[0]!.title, "Tax");
  assert.equal(file.entries[0]!.description, "How tax is calculated, rounded and reported.");
  assert.deepEqual(file.comments.map(({ text }) => text), ["the business areas", "an aside"]);
});

test("the shown name is the title, or the name in words; the built-in categories are security and vulnerability", () => {
  assert.equal(shownName("sign_in", null), "Sign in");
  assert.equal(shownName("tax", "Tax and duty"), "Tax and duty");
  assert.deepEqual(BUILTIN_CATEGORIES, ["security", "vulnerability"]);
});

test("fmt lays a glossary file out: head at column 1, body three in, refilled past 100 columns, one blank between entries; stable", () => {
  const source = "# Domains\n[finance]   Finance   # money\n      Money the business earns, owes and reports, and a very long sentence that goes on and on past the width.\n" +
    "  - tax   # main\n  - accounting\n\n\n# next\n[access] Who may do what\n Signing in.\n    - sign_in\n[other]\n Other things.\n";
  const result = formatGlossary(source, "domains");
  assert.ok(result.ok);
  assert.equal(result.text, "# Domains\n[finance] Finance  # money\n   Money the business earns, owes and reports, and a very long sentence that goes on and on past the\n" +
    "   width.\n   - tax  # main\n   - accounting\n\n# next\n[access] Who may do what\n   Signing in.\n   - sign_in\n\n[other]\n   Other things.\n");
  assert.equal(glossaryMeaning(parseGlossary(result.text, "domains").file), glossaryMeaning(parseGlossary(source, "domains").file));
  const again = formatGlossary(result.text, "domains");
  assert.ok(again.ok && !again.changed);
  for (const [text, kind] of [[CATEGORIES, "categories"], [DOMAINS, "domains"], [ENTITIES, "entities"]] as const) {
    const formatted = formatGlossary(text, kind);
    assert.ok(formatted.ok && !formatted.changed, `${kind} is already formatted`);
  }
});

test("fmt refuses a glossary file with diagnostics and writes nothing", () => {
  const result = formatGlossary("[Tax]\n   x\n", "categories");
  assert.ok(!result.ok && result.reason === "diagnostics");
  assert.deepEqual(result.diagnostics.map(({ code, line }) => [code, line]), [["E210", 1]]);
});

// One case per row of E210 and E211: the code, line, column and the fix the message gives.
const CASES: [code: string, what: string, kind: GlossaryKind, source: string, line: number, col: number, fix: RegExp][] = [
  ["E210", "a line that is no entry", "categories", "tax\n", 1, 1, /start an entry with its `\[name\]` at column 1/],
  ["E210", "a body line under no entry", "categories", "   How tax works.\n", 1, 4, /write its entry's `\[name\]` at column 1 above it/],
  ["E210", "a head with no closing bracket", "categories", "[tax Tax\n   x\n", 1, 1, /write the entry's head as `\[name\]`/],
  ["E210", "a category name not in lower snake_case", "categories", "[Tax]\n   x\n", 1, 2, /lower snake_case, starting with a letter/],
  ["E210", "a bad entity name", "entities", "[2fa]\n   x\n", 1, 2, /a letter, then letters, digits or `_`/],
  ["E210", "a title on an entity", "entities", "[Invoice] The bill\n   x\n", 1, 11, /an entity's name is its title/],
  ["E210", "a code symbol not written from its alias", "entities", "[Invoice] = models::Invoice\n   x\n", 1, 13, /write each as `@alias\/path::Name`/],
  ["E210", "= none for an entity with no home in code", "entities", "[FiscalYear] = none\n   x\n", 1, 16, /an entity with no home in code has no `=`; write `\[FiscalYear\]` alone/],
  ["E210", "= ref on a category", "categories", "[tax] = @backend/tax::Tax\n   x\n", 1, 7, /only an entity in _entities.pal does/],
  ["E210", "= ref on a domain", "domains", "[finance] = @backend/x::Y\n   x\n", 1, 11, /only an entity in _entities.pal does/],
  ["E210", "an item outside the domains file", "categories", "[tax]\n   x\n   - vat\n", 3, 4, /only a domain in _domains.pal does/],
  ["E210", "an item that names no category", "domains", "[finance]\n   x\n   - Tax\n", 3, 6, /write `- name`, the name in lower snake_case/],
  ["E210", "a description after an item", "domains", "[finance]\n   x\n   - tax\n   more words\n", 4, 4, /move it above its first `- name` line/],
  ["E210", "an entry with no description", "categories", "[tax] Tax\n", 1, 1, /write what it means on an indented line below it/],
  ["E210", "[note] as a category", "categories", "[note]\n   x\n", 1, 2, /`note` is what a note without a category is/],
  ["E211", "a name twice in one file", "categories", "[tax]\n   x\n[tax]\n   y\n", 3, 1, /written twice: at lines 1 and 3. Rename or remove one/],
  ["E211", "an entity twice without regard to case", "entities", "[Invoice]\n   x\n[invoice]\n   y\n", 3, 1, /are one name without regard to case: at lines 1 and 3/],
  ["E211", "a category twice under one domain", "domains", "[finance]\n   x\n   - tax\n   - tax\n", 4, 6, /listed twice under `\[finance\]`: at lines 3 and 4. Remove one/],
];

for (const [code, what, kind, source, line, col, fix] of CASES) {
  test(`${code}: ${what}`, () => {
    const { diagnostics } = parseGlossary(source, kind);
    assert.deepEqual(diagnostics.map((item) => [item.code, item.line, item.col]), [[code, line, col]], JSON.stringify(diagnostics));
    assert.ok(diagnostics[0]!.message.startsWith(CODES[code as keyof typeof CODES]));
    assert.match(diagnostics[0]!.message, fix);
  });
}

test("a built-in category may be declared to give it a title and words", () => {
  assert.deepEqual(entries("[security] Security and safety\n   Who can get in.\n", "categories").map(({ name, title }) => [name, title]), [["security", "Security and safety"]]);
});
