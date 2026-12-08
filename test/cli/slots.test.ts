import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { resultJson } from "../../src/cli/output.js";
import { buildMapping, draftPal, loadWorkspace, type Mapping } from "../../src/index.js";
import { hashLines } from "../../src/language/hash.js";
import { alarmOf, hasAlarm, inNoteCategory, readNote } from "../../src/language/notes.js";
import { capture } from "../../src/workflows/capture.js";
import { offline, recordOnDisk, repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// The slots `{categories: a, b}` and `{entities: X, Y}` on an intent, its marker and a note: read, checked against
// the glossary, kept equal between PAL and the code, written by capture and fmt, and outside every fingerprint.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const TOML = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const GLOSSARY = {
  "pal/_categories.pal": "[tax] Tax\n   How tax is calculated.\n\n[accounting] Accounting\n   The books.\n",
  "pal/_entities.pal": "[Invoice]\n   A bill.\n\n[TaxRate]\n   A rate of tax.\n",
};
const code = (slots = "", text = "a title is 1 to 200 characters") =>
  `export function check(value) {\n  // pal-intent: title @module ${slots ? `${slots} ` : ""}${text}\n  const title = value.trim();\n` +
  `  if (!title || title.length > 200) throw new Error("bad");\n  return title;\n}\n`;
const pal = (slots = "") => `!! [title] ${slots ? `${slots} ` : ""}a title is 1 to 200 characters\n   ?? [long] 201 characters are refused\n\nroutine check(value)\n`;
const TEST = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { check } from "./title.js";\n' +
  '// pal-proof: title/long 201 characters are refused\ntest("201 characters are refused", () => assert.throws(() => check("x".repeat(201))));\n';

function project(t: TestContext, files: Record<string, string> = {}): string {
  return repository(t, { "pal.toml": TOML, ...GLOSSARY, "pal/web/title.js.pal": pal(), "src/title.js": code(), "src/title.test.js": TEST, ...files });
}

async function mapped(root: string): Promise<Mapping> {
  return buildMapping(await loadWorkspace(root, { install: offline }));
}

const codesOf = (mapping: Mapping, pattern = /^(E110|E404|E406|E407|E603|E605|W602)$/) =>
  mapping.diagnostics.filter(({ code }) => pattern.test(code)).map(({ code, file, line, col, message }) => `${code} ${file}:${line}:${col} ${message}`);

test("D6: adding, changing and removing a slot moves no record fingerprint and opens nothing for the human", (t) => {
  const root = project(t);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  const record = recordOnDisk(root);
  assert.ok(record.length > 0);
  const quiet = (stage: string) => {
    const status = run(root, "status", ".");
    assert.match(status.stdout, /Map and code agree; no open items in this scope[\s\S]*All 1 intent agreed\./, `${stage}\n${status.stdout}`);
    assert.equal(recordOnDisk(root), record, `${stage}: the record is unchanged`);
  };
  quiet("agreed");
  write(root, { "pal/web/title.js.pal": pal("{categories: security, tax} {entities: Invoice}"), "src/title.js": code("{categories: tax, security} {entities: invoice}") });
  quiet("added");
  write(root, { "pal/web/title.js.pal": pal("{categories: accounting}"), "src/title.js": code("{categories: accounting}") });
  quiet("changed");
  write(root, { "pal/web/title.js.pal": pal(), "src/title.js": code() });
  quiet("removed");
  // Recording again with slots written writes the same record.
  write(root, { "pal/web/title.js.pal": pal("{categories: tax}"), "src/title.js": code("{categories: tax}") });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  assert.equal(recordOnDisk(root), record);
});

test("E404: a marker's slot differs from PAL's, or no marker states one; markers that do not write a slot need not", async (t) => {
  const root = project(t, { "pal/web/title.js.pal": pal("{categories: tax, accounting} {entities: Invoice}"), "src/title.js": code("{entities: invoice} {categories: accounting}") });
  const differs = codesOf(await mapped(root));
  assert.deepEqual(differs.map((line) => line.split(" ").slice(0, 2).join(" ")), ["E404 src/title.js:2:1"]);
  assert.match(differs[0]!, /its categories differ from PAL's\. Write `pal-intent: title @module \{categories: tax, accounting\} \{entities: Invoice\} a title is 1 to 200 characters` \(marker_stale\)\./);
  // Equal in any order and case: no problem.
  write(root, { "src/title.js": code("{entities: invoice} {categories: accounting, tax}") });
  assert.deepEqual(codesOf(await mapped(root)), []);
  // No marker states the entities: one E404, at the first marker.
  write(root, { "src/title.js": code("{categories: tax, accounting}") });
  const unstated = codesOf(await mapped(root));
  assert.equal(unstated.length, 1);
  assert.match(unstated[0]!, /^E404 src\/title\.js:2:\d+ .*no marker states its entities/);
  // Three markers of one intent, one with the slots: no problem.
  const three = "export function check(value) {\n  // pal-intent: title @module {categories: tax, accounting} {entities: Invoice} a title is 1 to 200 characters\n" +
    "  const title = value.trim();\n  // pal-intent: title @module a title is 1 to 200 characters\n  if (!title) throw new Error(\"bad\");\n" +
    "  // pal-intent: title @module a title is 1 to 200 characters\n  if (title.length > 200) throw new Error(\"bad\");\n  return title;\n}\n";
  write(root, { "src/title.js": three });
  assert.deepEqual(codesOf(await mapped(root)), []);
  // A malformed slot on a marker is E603, and the marker is not read.
  write(root, { "src/title.js": code("{categories: tax, tax}") });
  assert.match(codesOf(await mapped(root), /^E603$/)[0] ?? "", /`tax` is named twice/);
});

test("E406 and E407: a slot names a category or an entity the glossary does not hold, with the nearest declared name", async (t) => {
  const root = project(t, { "pal/web/title.js.pal": pal("{categories: taxes} {entities: Invoce}"), "src/title.js": code("{categories: taxes} {entities: Invoce}") });
  const found = codesOf(await mapped(root));
  assert.equal(found.length, 2, found.join("\n"));
  assert.match(found[0]!, /^E406 pal\/web\/title\.js\.pal:1:25 .*names the category `taxes`, which the glossary does not hold\. Declare `\[taxes\]` in pal\/_categories\.pal, or name a category it declares\. Did you mean `tax`\?/);
  assert.match(found[1]!, /^E407 pal\/web\/title\.js\.pal:1:43 .*`Invoce`.*Did you mean `Invoice`\?/);
  // The built-in categories need no declaration; without the categories file a project category asks for it.
  write(root, { "pal/web/title.js.pal": pal("{categories: security}"), "src/title.js": code("{categories: security}") });
  assert.deepEqual(codesOf(await mapped(root)), []);
  const bare = repository(t, { "pal.toml": TOML, "pal/web/title.js.pal": pal("{categories: tax}"), "src/title.js": code("{categories: tax}"), "src/title.test.js": TEST });
  assert.match(codesOf(await mapped(bare))[0]!, /^E406 .*The project has no pal\/_categories\.pal: declare `\[tax\]` there first \(pal-cli docs writing\/glossary\)\./);
  // Status shows each with its fix line and the glossary topic.
  const status = run(root, "status").stdout;
  assert.doesNotMatch(status, /E406|E407/);
  write(root, { "pal/web/title.js.pal": pal("{categories: taxes}"), "src/title.js": code("{categories: taxes}") });
  const shown = run(root, "status").stdout;
  assert.match(shown, /E406/);
  assert.match(shown, /More: pal-cli docs writing\/glossary/);
});

test("capture writes a marker's slots into PAL in glossary order and spelling; a slot a marker adds updates PAL; disagreeing markers refuse", async (t) => {
  const root = repository(t, {
    "pal.toml": TOML, ...GLOSSARY, "pal/web/": "",
    "src/vat.js": "export function vat(invoice) {\n  // pal-intent: vat_after_discount {entities: invoice} {categories: accounting, tax} VAT is charged after discounts.\n  return invoice.net * 0.2;\n}\n",
  });
  const first = draftPal(await mapped(root), ["."]);
  const written = first.files.find((file) => file.pal === "pal/web/vat.pal")!.after;
  // The head would pass the width with its text: the slots stay on the `!!` line, the text goes below.
  assert.equal(written, "routine vat(invoice)\n  !! [vat_after_discount] {categories: tax, accounting} {entities: Invoice}\n     VAT is charged after discounts.\n");
  // Preview, then apply with its snapshot.
  const preview = JSON.parse(resultJson(await capture(["src/vat.js"], { root, cwd: root })));
  const applied = await capture(["src/vat.js"], { root, cwd: root, apply: true, snapshot: preview.snapshot });
  assert.equal(applied.exitCode, 0, applied.text);
  assert.equal(readFileSync(join(root, "pal/web/vat.pal"), "utf8"), written);
  assert.deepEqual(codesOf(await mapped(root)), []);
  // A category the marker adds: capture updates PAL's slot.
  write(root, { "src/vat.js": "export function vat(invoice) {\n  // pal-intent: vat_after_discount {categories: tax, accounting, security} {entities: Invoice} VAT is charged after discounts.\n  return invoice.net * 0.2;\n}\n" });
  const added = draftPal(await mapped(root), ["."]).files.find((file) => file.pal === "pal/web/vat.pal")!.after;
  assert.match(added, /^ {2}!! \[vat_after_discount\] \{categories: tax, accounting, security\} \{entities: Invoice\}\n {5}VAT is charged after discounts\.$/m);
  // The preview shows the slot in the PAL diff, and does not call an intent that only gains a slot new.
  const shown = JSON.parse(resultJson(await capture(["src/vat.js"], { root, cwd: root }))) as { text?: string } & Record<string, unknown>;
  const text = (await capture(["src/vat.js"], { root, cwd: root })).text;
  assert.match(text, /\+ {2}!! \[vat_after_discount\] \{categories: tax, accounting, security\} \{entities: Invoice\}/, text);
  assert.doesNotMatch(text, /New intents' markers cover/, text);
  assert.deepEqual(shown["marked"], []);
  // Two markers of one intent that write different slots: capture refuses, naming both.
  write(root, { "src/vat.js": "export function vat(invoice) {\n  // pal-intent: vat_after_discount {categories: tax} VAT is charged after discounts.\n  const net = invoice.net;\n" +
    "  // pal-intent: vat_after_discount {categories: accounting} VAT is charged after discounts.\n  return net * 0.2;\n}\n" });
  const refused = draftPal(await mapped(root), ["."]);
  assert.equal(refused.files.find((file) => file.pal === "pal/web/vat.pal"), undefined);
  assert.ok(refused.skipped.some((one) => one.slug === "vat_after_discount"), JSON.stringify(refused.skipped));
});

test("fmt writes slots in the glossary's order and spelling", (t) => {
  const root = project(t, { "pal/web/title.js.pal": pal("{entities:taxrate,Invoice}  {categories: accounting,tax}"), "src/title.js": code("{categories: tax, accounting} {entities: TaxRate, Invoice}") });
  assert.equal(run(root, "fmt", "pal/web/title.js.pal").code, 0);
  assert.equal(readFileSync(join(root, "pal/web/title.js.pal"), "utf8"), pal("{categories: tax, accounting} {entities: Invoice, TaxRate}"));
});

test("notes: slots read, the older {category:x} warned (W602), a bad slot is E605, an unknown name E406; JSON keeps category", (t) => {
  const root = project(t, {
    "src/notes.js": [
      "// pal-note: [share] {categories: tax, security} {entities: Invoice} Tax ids leave with the invoice.",
      "// pal-note: [share] {category:security} The older form.",
      "// pal-note: [share] {categories: tax,, accounting} A malformed slot.",
      "// pal-note: [share] {categories: taxes} An undeclared category.",
      "// pal-note: [share] {categories: tax} A plain note in a project category.",
      "export function example() {}",
    ].join("\n"),
  });
  const notes = run(root, "note", "share", "--json").json as { notes: { line: number; category?: string; categories?: string[]; entities?: string[] }[] };
  const byLine = new Map(notes.notes.map((note) => [note.line, note]));
  assert.deepEqual(byLine.get(1), { ...byLine.get(1), category: "security", categories: ["tax", "security"], entities: ["Invoice"] });
  assert.deepEqual([byLine.get(2)?.category, byLine.get(2)?.categories], ["security", ["security"]]);
  assert.deepEqual(byLine.get(3)?.categories, ["tax", "accounting"]);
  assert.deepEqual([byLine.get(4)?.category, byLine.get(4)?.categories], ["note", ["taxes"]]);
  assert.deepEqual([byLine.get(5)?.category, byLine.get(5)?.categories], ["note", ["tax"]]);
  assert.equal((run(root, "note", "--category", "security", "--json").json as { total: number }).total, 2);
  const text = run(root, "note", "share").stdout;
  assert.match(text, /\{categories: tax, security\} \{entities: Invoice\}/);
  const status = run(root, "status").stdout;
  assert.match(status, /W602[\s\S]*`\{category:security\}` reads as `\{categories: security\}`: write that\./);
  assert.match(status, /E605[\s\S]*has an empty name/);
  assert.match(status, /E406[\s\S]*`taxes`/);
  // The alarm notes count for the human; a note in a project category alone stays a doubt.
  assert.match(status, /For the human/);
});

test("readNote: slots in either order, the older form, and the alarm read by one helper", () => {
  const note = readNote("// pal-note: [share] {entities: Invoice} {categories: tax, security} Tax ids leave.", "//")!;
  assert.deepEqual(note, { tags: ["share"], text: "Tax ids leave.", category: "security", categories: ["tax", "security"], entities: ["Invoice"] });
  assert.deepEqual(readNote("// pal-note: [share] Plain words {with braces}.", "//"), { tags: ["share"], text: "Plain words {with braces}." });
  const old = readNote("# pal-note: [doubt] {category:vulnerability} An issue.", "#")!;
  assert.deepEqual([old.category, old.categories, old.oldForm, old.text], ["vulnerability", ["vulnerability"], "{category:vulnerability}", "An issue."]);
  assert.deepEqual(readNote("# pal-note: [doubt] {category:note} Plain.", "#")!.categories, []);
  assert.match(readNote("# pal-note: [doubt] {categories: tax,} Text.", "#")!.problem!, /empty name/);
  assert.equal(hasAlarm(["tax"]), false);
  assert.equal(hasAlarm(["tax", "vulnerability"]), true);
  assert.equal(alarmOf(["tax", "vulnerability", "security"]), "vulnerability");
  assert.equal(inNoteCategory({ categories: ["tax"] }, "note"), true, "a note in a project category alone is a plain note, a doubt in status and views");
  assert.equal(inNoteCategory({ category: "security" }, "security"), true, "a note read before slots existed");
});

test("a marker's slots are comment text: the code's line hashes do not move", () => {
  const code = ["  const title = value.trim();", "  return title;"];
  assert.equal(hashLines(["  // pal-intent: title {categories: tax} {entities: Invoice} a title", ...code], "//"), hashLines(["  // pal-intent: title a title", ...code], "//"));
});
