import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKEND, repository, toml, write } from "../repository.js";
import { diagnosticBlock } from "../../src/cli/diagnostic-block.js";
import { layout } from "../../src/cli/render.js";
import { run } from "./run.js";

type Json = Record<string, any>;

// The topic's example, widened: three files, a built-in category under a domain, a category in no domain, an entity with no code.
const GLOSSARY = {
  "pal/_categories.pal": "[tax] Tax\n   How tax is calculated, rounded and reported.\n\n[sign_in]\n   How a person or an app proves who it is.\n\n" +
    "[accounting] Accounting\n   The books the business keeps.\n\n[stack] Stack\n   The software the product runs on.\n",
  "pal/_domains.pal": "[finance] Finance\n   Money the business earns, owes and reports.\n   - tax\n   - accounting\n\n" +
    "[access] Who may do what\n   Signing in, roles and what each role may reach.\n   - sign_in\n   - security\n",
  "pal/_entities.pal": "[Invoice] = @backend/billing/models::Invoice\n   A bill issued to a customer for one order.\n\n" +
    "[FiscalYear]\n   The twelve months the accounts are closed over.\n",
};
const CODE = {
  "pal.toml": toml(BACKEND),
  "pal/backend/billing/models.pal": "!! [invoice_total] an invoice's total is the sum of its lines\nclass Invoice\n",
  "backend/app/billing/models.py": "class Invoice:\n    # pal-intent: invoice_total an invoice's total is the sum of its lines\n    def total(self):\n        return sum(self.lines)\n",
};

test("glossary lists the domains with their categories, the categories in no domain and the entities, each at its place", (t) => {
  const root = repository(t, { ...CODE, ...GLOSSARY });
  const result = run(root, "glossary");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, [
    "glossary: 2 domains, 5 categories, 2 entities",
    "",
    "DOMAINS",
    "  [finance] Finance          pal/_domains.pal:1",
    "    “Money the business earns, owes and reports.”",
    "    in all: not used yet",
    "    [tax] Tax                 not used yet",
    "    [accounting] Accounting   not used yet",
    "  [access] Who may do what   pal/_domains.pal:6",
    "    “Signing in, roles and what each role may reach.”",
    "    in all: not used yet",
    "    [sign_in] Sign in                not used yet",
    "    [security] Security (built in)   not used yet",
    "",
    "CATEGORIES in no domain",
    "  [stack] Stack   pal/_categories.pal:10",
    "    not used yet",
    "",
    "ENTITIES",
    "  [Invoice]      pal/_entities.pal:1",
    "    “A bill issued to a customer for one order.”",
    "    is backend/app/billing/models.py:1  Invoice",
    "    not used yet",
    "  [FiscalYear]   pal/_entities.pal:4",
    "    “The twelve months the accounts are closed over.”",
    "    no code symbol",
    "    not used yet",
    "",
    "The glossary files have 1 warning; each is listed with its place and fix.",
    "  Run: pal-cli status",
    "",
    "Next: pal-cli docs writing/glossary",
    "",
  ].join("\n"));
  const json = run(root, "glossary", "--json").json as Json;
  assert.equal(json.schema, "pal/1");
  assert.equal(json.command, "glossary");
  assert.deepEqual(json.glossary.domains.map((one: Json) => [one.name, one.shown, one.categories, one.declaredAt]),
    [["finance", "Finance", ["tax", "accounting"], { path: "pal/_domains.pal", line: 1 }], ["access", "Who may do what", ["sign_in", "security"], { path: "pal/_domains.pal", line: 6 }]]);
  assert.deepEqual(json.glossary.categories.map((one: Json) => [one.name, one.shown, one.builtin, one.declaredAt?.line ?? null]),
    [["tax", "Tax", false, 1], ["sign_in", "Sign in", false, 4], ["accounting", "Accounting", false, 7], ["stack", "Stack", false, 10], ["security", "Security", true, null], ["vulnerability", "Vulnerability", true, null]]);
  assert.deepEqual(json.glossary.entities[0], { name: "Invoice", description: "A bill issued to a customer for one order.",
    symbols: [{ ref: "@backend/billing/models::Invoice", file: "backend/app/billing/models.py", line: 1, symbol: "Invoice" }], unresolved: [], declaredAt: { path: "pal/_entities.pal", line: 1 },
    usage: { stated: [], code: [], notes: 0, domains: {} } });
  assert.deepEqual(json.warnings.map((one: Json) => [one.code, one.file, one.line]), [["W202", "pal/_categories.pal", 10]]);
});

test("glossary with names prints only those entries, each in full; an unknown name is an error naming the nearest", (t) => {
  const root = repository(t, { ...CODE, ...GLOSSARY });
  const result = run(root, "glossary", "tax", "invoice");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^glossary: tax invoice\n\nCATEGORIES\n  \[tax\] Tax   pal\/_categories.pal:1\n    “How tax is calculated, rounded and reported.”\n    in \[finance\] Finance\n    not used yet\n\nENTITIES\n  \[Invoice\]   pal\/_entities.pal:1\n/);
  const unknown = run(root, "glossary", "taxx");
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /error: taxx: no domain, category or entity of this project has this name. Did you mean `tax`\?\n  Run: pal-cli glossary tax\n/);
});

test("glossary with no glossary file says so in one sentence, gives a start of one entry per file and names the topic, exit 0", (t) => {
  const root = repository(t, CODE);
  const result = run(root, "glossary");
  assert.equal(result.code, 0, result.stderr);
  // As printed: the start's rows are a list under their line, not its wrapping.
  assert.equal(result.raw, [
    "glossary: the whole workspace", "",
    "This project writes no glossary yet: pal/_categories.pal, pal/_domains.pal and pal/_entities.pal are",
    "  each optional.", "",
    "A start, one entry per file: each head at column 1, the lines under it indented three spaces",
    "  pal/_categories.pal   [tax] Tax           under it: how tax is calculated",
    "  pal/_domains.pal      [finance] Finance   under it: what the domain covers, then - tax",
    "  pal/_entities.pal     [Invoice] = @<alias>/<module path>::Invoice   under it: what it is", "",
    "How (to write them): pal-cli docs writing/glossary", ""].join("\n"));
  // The topic says what an entity's code symbol is made of, with an example.
  assert.match(run(root, "docs", "writing/glossary").stdout.replace(/\s+/g, " "), /@alias\/path::Name: a source's alias in pal\.toml, the module's path under that source's path with no extension, the symbol \(alias "backend", path "app": Invoice in app\/billing\/models\.py\)\./);
});

test("glossary files that no intent uses change nothing status and decisions print (text and JSON, byte for byte)", (t) => {
  const root = repository(t, CODE);
  const before = ["status", "decisions"].flatMap((command) => [run(root, command).raw, run(root, command, "--json").raw]);
  write(root, GLOSSARY);
  // The one warning (stack is in no domain) is the glossary's own: the same project with it fixed.
  write(root, { "pal/_domains.pal": `${GLOSSARY["pal/_domains.pal"]}\n[platform]\n   What the product runs on.\n   - stack\n` });
  const after = ["status", "decisions"].flatMap((command) => [run(root, command).raw, run(root, command, "--json").raw]);
  assert.deepEqual(after, before);
});

test("fmt formats a glossary file by its own layout and leaves a module PAL file of the same name to PAL's", (t) => {
  const root = repository(t, { ...CODE, "pal/_domains.pal": "[finance]   Finance\n  Money.\n      - tax\n", "pal/_categories.pal": "[tax]\n   Tax.\n" });
  const result = run(root, "fmt");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(readFileSync(join(root, "pal/_domains.pal"), "utf8"), "[finance] Finance\n   Money.\n   - tax\n");
  assert.equal(run(root, "fmt", "--check").code, 0);
});

test("a glossary error prints its reference as the file writes it, points at writing/glossary, and an entry with no words has no quote line", (t) => {
  const root = repository(t, { ...CODE, ...GLOSSARY,
    "pal/_categories.pal": `${GLOSSARY["pal/_categories.pal"]}\n[plain]\n`,
    "pal/_entities.pal": `${GLOSSARY["pal/_entities.pal"]}\n[Ghost] = @backend/billing/models::Nope\n   Not in the code.\n\n[invoice]\n   Twice.\n\n[Blank]\n` });
  const listed = run(root, "glossary").stdout;
  assert.match(listed, /\n {2}\[Ghost\] +pal\/_entities.pal:7\n {4}“Not in the code.”\n {4}not resolved: @backend\/billing\/models::Nope \(E213\)\n/);
  assert.match(listed, /\n {2}\[Blank\] +pal\/_entities.pal:13\n {4}no code symbol\n/);
  assert.doesNotMatch(listed, /“”/);
  assert.match(listed, /\n {2}\[plain\] Plain +pal\/_categories.pal:13\n {4}not used yet\n\n/);
  const status = run(root, "status").stdout;
  assert.match(status, /`\[Ghost\]` = `@backend\/billing\/models::Nope`: it resolves to nothing/);
  assert.doesNotMatch(status, /models\.py::Nope/);
  // The entities file's block (E211, then E213) ends with the glossary topic; so does the warnings section.
  assert.match(status, /\n {6}E211 [^\n]*\n[\s\S]*?\n {6}E213 [\s\S]*?\n {8}More: pal-cli docs writing\/glossary\n/);
  assert.match(status, /\nWarnings\n(?: {2}\S[^\n]*\n(?: {4}[^\n]*\n)*)+ {2}More: pal-cli docs writing\/glossary\n/);
  assert.doesNotMatch(status, /More: pal-cli docs workflow\/errors/);
});

test("a diagnostic block names the topic each of its codes is explained in: workflow/errors as before, writing/glossary for the glossary's", () => {
  const e209 = { code: "E209", message: "A `^^` line names no intent of the workspace, names its own intent, or closes a cycle. `nope` is the slug of no intent", file: "pal/_map.pal", line: 2 };
  const e211 = { code: "E211", message: "A name written twice in one glossary file, or a category listed twice under one domain. `[tax]` is written twice", file: "pal/_categories.pal", line: 4 };
  assert.deepEqual(diagnosticBlock([e209]).at(-1), "  More: pal-cli docs workflow/errors");
  assert.deepEqual(diagnosticBlock([e211]).at(-1), "  More: pal-cli docs writing/glossary");
  assert.deepEqual(diagnosticBlock([e209, e211]).slice(-2), ["  More: pal-cli docs workflow/errors", "  More: pal-cli docs writing/glossary"]);
  // The mark that keeps a reference as written never reaches the text.
  const e213 = { code: "E213", message: "An entity's code symbol does not resolve to exactly one symbol. `[X]` = `@backend/x::Y`: it resolves to nothing", file: "pal/_entities.pal", line: 1 };
  assert.doesNotMatch(layout(diagnosticBlock([e213]).join("\n")), /[\u0000-\u0008]/);
});
