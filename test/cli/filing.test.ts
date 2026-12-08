import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { commandSpans } from "../../src/cli/render.js";
import { FILING } from "../filing-fixture.js";
import { repository } from "../repository.js";
import { run, unwrap } from "./run.js";

type Json = Record<string, any>;

// Reading by category, domain and entity: decisions, note, context, glossary and the intents view, on one small
// billing service (test/filing-fixture.ts) whose intents are filed by their own slots, through what they serve, and by
// the entities their marked code names.

const slugs = (out: string) => [...out.matchAll(/^ +\S+:\d+ +\[(\w+)\]/gm)].map((match) => match[1]);

test("decisions --category, --domain and --entity: alone, several of one flag, combined, why under the row, JSON fields", (t) => {
  const root = repository(t, FILING);
  const category = run(root, "decisions", "--category", "audit_trail");
  assert.equal(category.code, 0, category.stderr);
  assert.match(category.stdout, /^decisions: 3 intents in category audit_trail\n/);
  assert.deepEqual(slugs(category.stdout).sort(), ["audit", "charge_once", "refund_logged"]);
  // Through what it serves: the intent that carries the category, under the row.
  assert.match(category.stdout, /\[charge_once\] \{categories: payments\}\n[^\n]*proposed\n +through \[audit\] \{categories: audit_trail\}\n/);
  const domain = run(root, "decisions", "--domain", "money");
  assert.match(domain.stdout, /^decisions: 3 intents in domain money\n/);
  assert.deepEqual(slugs(domain.stdout).sort(), ["charge_once", "money_safe", "refund_logged"]);
  const entity = run(root, "decisions", "--entity", "bill");
  assert.deepEqual(slugs(entity.stdout).sort(), ["charge_once", "refund_logged"]);
  assert.match(entity.stdout, /\n +\{entities: Bill\} named in its marked code at backend\/app\/billing\/service\.py:11\n/);
  // Several names of one flag: any of them; different flags: all of them.
  assert.match(run(root, "decisions", "--category", "unused", "--category", "audit_trail").stdout, /^decisions: 3 intents in categories unused or audit_trail\n/);
  const both = run(root, "decisions", "--domain", "money", "--entity", "Ledger");
  assert.match(both.stdout, /^decisions: 1 intent in domain money and with entity Ledger\n/);
  assert.deepEqual(slugs(both.stdout), ["refund_logged"]);
  // With a target.
  const full = run(root, "decisions", "backend/app/billing/service.py", "--entity", "Bill").stdout;
  assert.match(full, /^decisions: backend\/app\/billing\/service\.py, 2 intents with entity Bill\n/);
  assert.deepEqual([...full.matchAll(/^ {2}\[(\w+)\]/gm)].map((match) => match[1]), ["charge_once", "refund_logged"]);
  // JSON: each filed intent's filing, beside its fields.
  const json = run(root, "decisions", "--json").json as Json;
  const refund = json.decisions.find((one: Json) => one.slug === "refund_logged" || one.name === "refund_logged") ?? json.rules?.find((one: Json) => one.slug === "refund_logged");
  assert.ok(refund, JSON.stringify(Object.keys(json)));
  assert.deepEqual(refund.categories, []);
  assert.deepEqual(refund.through, [{ category: "payments", via: "charge_once" }, { category: "audit_trail", via: "audit" }]);
  assert.deepEqual(refund.domains, [{ domain: "money", how: "through" }, { domain: "compliance", how: "through" }]);
  assert.deepEqual(refund.entities, [{ name: "Ledger", how: "stated" }, { name: "Bill", how: "code", at: { file: "backend/app/billing/service.py", line: 17 } }]);
});

test("decisions: an unknown name stops with the nearest; none filed so is one sentence and exit 0", (t) => {
  const root = repository(t, FILING);
  const cases: [string[], RegExp][] = [
    [["--category", "audit_trial"], /^error: --category audit_trial: no category of this project has this name\. Did you mean `audit_trail`\?\n {2}List \(every one\): pal-cli glossary\n/],
    [["--domain", "mony"], /^error: --domain mony: no domain of this project has this name\. Did you mean `money`\?\n/],
    [["--entity", "Bil"], /^error: --entity Bil: no entity of this project has this name\. Did you mean `Bill`\?\n/],
  ];
  for (const [flags, error] of cases) {
    const result = run(root, "decisions", ...flags);
    assert.equal(result.code, 2, flags.join(" "));
    assert.match(result.stderr, error);
  }
  const none = run(root, "decisions", "--category", "unused");
  assert.equal(none.code, 0, none.stderr);
  assert.match(none.stdout, /\n {2}No intent is in category unused\.\n {4}List \(every intent, one line each\): pal-cli decisions\n/);
  // A project with no glossary says how to write one.
  const bare = repository(t, Object.fromEntries(Object.entries(FILING).filter(([path]) => !path.startsWith("pal/_"))));
  assert.match(run(bare, "decisions", "--domain", "money").stderr, /This project writes no glossary yet\. How \(to write one\): pal-cli docs writing\/glossary/);
});

test("note --category takes a project category; --domain and --entity list a note by what it writes", (t) => {
  const root = repository(t, FILING);
  const category = run(root, "note", "--category", "payments");
  assert.equal(category.code, 0, category.stderr);
  assert.match(category.stdout, /^note: category payments in the whole workspace · 1 note\n\nNotes in category payments\n {2}\[ledger\] \{categories: payments\} \{entities: Ledger\}/);
  assert.match(run(root, "note", "--domain", "money").stdout, /\[ledger\]/);
  assert.match(run(root, "note", "--entity", "ledger").stdout, /\[ledger\]/);
  // A note inherits nothing: compliance files no note.
  assert.doesNotMatch(run(root, "note", "--domain", "compliance").stdout, /\[ledger\]/);
  const json = run(root, "note", "--domain", "money", "--entity", "Ledger", "--json").json as Json;
  assert.deepEqual(json.filter, { categories: [], domains: ["money"], entities: ["Ledger"] });
  assert.equal(json.notes.length, 1);
  const unknown = run(root, "note", "--category", "paymnts");
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /--category paymnts: no category of this project has this name\. Did you mean `payments`\?/);
});

test("context: slots on each intent's row, FILED UNDER its domains (not with --brief), and the ENTITY a target holds", (t) => {
  const root = repository(t, FILING);
  const at = run(root, "context", "backend/app/billing/service.py:11");
  assert.equal(at.code, 0, at.stderr);
  assert.match(at.stdout, /INTENTS at this line {2}\[charge_once\] \{categories: payments\} marked/);
  assert.match(unwrap(at.stdout), /\nFILED UNDER \[money\] Money: \[money_safe\], \[charge_once\]\n {12}\[compliance\] Compliance: \[audit\], \[charge_once\] \(via an intent it serves\)\n/);
  const brief = run(root, "context", "backend/app/billing/service.py:11", "--brief").stdout;
  assert.match(brief, /\[charge_once\] \{categories: payments\}/);
  assert.doesNotMatch(brief, /FILED UNDER/);
  const json = run(root, "context", "backend/app/billing/service.py:11", "--json").json as Json;
  const intent = JSON.stringify(json);
  assert.match(intent, /"domains":\[\{"domain":"money","how":"own"\},\{"domain":"compliance","how":"through"\}\]/);
  const entity = run(root, "context", "backend/app/billing/service.py:5");
  assert.match(entity.stdout, /\nENTITY {2}\[Bill\] “What a customer is asked to pay\.” · in 2 intents\n {8}List \(its intents\): pal-cli decisions --entity Bill\n/);
});

test("glossary: each entry's usage, own and through, notes, and an entity's intents by domain", (t) => {
  const root = repository(t, FILING);
  const out = run(root, "glossary").stdout;
  assert.match(out, /\n {4}in all: 2 intents, 1 more via an intent they serve, 1 note\n {4}\[payments\] Payments +2 intents, 1 more via an intent they serve, 1 note\n {4}\[unused\] Unused +not used yet\n/);
  assert.match(out, /\n {4}\[audit_trail\] Audit trail +1 intent, 2 more via an intent they serve\n/);
  // What the counts count, said once before the closing pointer.
  assert.match(out, /\nCOUNTED {2}An intent is in a category by its own \{categories:\}, or via an intent it serves \(\^\^, at any depth\) that is in it; a domain counts the intents of its categories, each once\.\n\nNext: pal-cli docs writing\/glossary\n/);
  assert.match(out, /\n {4}in 2 intents \(2 from code\): money 2, compliance 2\n {4}Next: pal-cli decisions --entity Bill\n/);
  assert.match(out, /\n {4}in 1 intent \(1 stated\): money 1, compliance 1; 1 note\n {4}Next: pal-cli decisions --entity Ledger\n/);
  const json = run(root, "glossary", "--json").json as Json;
  assert.deepEqual(json.glossary.categories.find((one: Json) => one.name === "payments").usage, { intents: ["money_safe", "charge_once"], through: ["refund_logged"], notes: 1 });
});

test("the intents view filtered: the filed intents and what they serve up to the top, outside this filter, the same each time", (t) => {
  const root = repository(t, FILING);
  const text = run(root, "survey", "--view", "intents", "--category", "payments");
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /^survey: the whole workspace --category payments --view intents\n/);
  assert.match(text.stdout, /3 intents in category payments; 1 intent they serve is shown too, outside this filter, to\s+keep the path to the top\./);
  assert.match(text.stdout, /\[audit\] \{categories: audit_trail\}\n +proposed, served by 2, served by others, no marker needed,\n? *open: for the human, outside this filter/);
  assert.equal(run(root, "survey", "--view", "intents", "--category", "payments").stdout, text.stdout);
  const view = (run(root, "survey", "--view", "intents", "--category", "payments", "--json").json as Json).view;
  assert.equal(view.schema, "pal-view/1");
  assert.equal(view.command, "pal-cli survey --view intents --category payments");
  const node = (id: string) => view.nodes.find((one: Json) => one.id === id);
  assert.deepEqual(view.nodes.filter((one: Json) => one.kind === "intent").map((one: Json) => one.id).sort(), ["intent:audit", "intent:charge_once", "intent:money_safe", "intent:refund_logged"]);
  assert.ok(node("intent:audit").states.includes("outside this filter"));
  assert.ok(!node("intent:charge_once").states.includes("outside this filter"));
  assert.deepEqual(node("intent:charge_once").filing.through, [{ category: "audit_trail", via: "audit" }]);
  assert.deepEqual(view.groups.filter((one: Json) => one.kind !== "file").map((one: Json) => [one.id, one.kind, one.label]),
    [["domain:money", "domain", "[money] Money"], ["domain:compliance", "domain", "[compliance] Compliance"], ["category:payments", "category", "[payments] Payments"],
      ["category:audit_trail", "category", "[audit_trail] Audit trail"], ["entity:Bill", "entity", "[Bill]"], ["entity:Ledger", "entity", "[Ledger]"]]);
  // Mermaid: the slots follow the label.
  assert.match(run(root, "survey", "--view", "intents", "--category", "payments", "--format", "mermaid").stdout, /\["\[charge_once\] \{categories: payments\}<br\/>/);
  // A filter none matches: one sentence, exit 0.
  const none = run(root, "survey", "--view", "intents", "--category", "unused");
  assert.equal(none.code, 0, none.stderr);
  assert.match(none.stdout, /No intent is in category unused\.\n\nLIMITS/);
  // An unknown name, another view, one intent: each stops.
  assert.match(run(root, "survey", "--view", "intents", "--domain", "mony").stderr, /Did you mean `money`\?/);
  assert.match(run(root, "survey", "--view", "codebase", "--domain", "money").stderr, /--domain: the intents view's filter/);
  assert.equal(run(root, "survey", "--view", "intents", "!audit", "--domain", "money").code, 2);
});

test("the page outlines a filed level by domain: domain, category, intents, an intent under each, NOT FILED last", (t) => {
  const root = repository(t, FILING);
  const level = (run(root, "survey", "--view", "intents", "--json").json as Json).view;
  const sandbox: Json = {};
  runInNewContext(readFileSync(new URL("../../../templates/view/view.js", import.meta.url), "utf8"), sandbox);
  const P = sandbox.PalView;
  assert.equal(P.filedLevel(level), true);
  // The page's script runs in its own context: its values are compared by their JSON.
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const rows = plain(P.outlineByDomain(level, new Map(), null).map((row: Json) => `${"  ".repeat(row.depth)}${row.type === "section" ? row.label : row.id}`));
  assert.deepEqual(rows, [
    "domain:money", "  category:payments", "    intent:money_safe", "    intent:charge_once", "    intent:refund_logged",
    "domain:compliance", "  category:audit_trail", "    intent:audit", "    intent:charge_once", "    intent:refund_logged",
  ]);
  // A search keeps the rows that hold it.
  assert.deepEqual(plain(P.outlineByDomain(level, new Map(), new Set(["intent:audit"])).filter((row: Json) => row.type === "node").map((row: Json) => row.id)), ["intent:audit"]);
  // An unfiled intent is listed under NOT FILED; a level with no filing has no outline by domain.
  const unfiled = { ...level, nodes: [...level.nodes, { id: "intent:loose", kind: "intent", label: "[loose]", states: [], notes: [], group: null }] };
  assert.equal(P.outlineByDomain(unfiled, new Map(), null).at(-2).label, "NOT FILED: no category of its own or through what it serves");
  assert.equal(P.filedLevel({ ...level, groups: level.groups.filter((one: Json) => one.kind === "file") }), false);
});

test("the renderer paints a filter command whole", () => {
  const line = "  List: pal-cli decisions --domain finance --entity Invoice";
  assert.deepEqual(commandSpans(line).map(([start, end]) => line.slice(start, end)), ["pal-cli decisions --domain finance --entity Invoice"]);
});
