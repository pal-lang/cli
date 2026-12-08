import { test } from "node:test";
import assert from "node:assert/strict";
import { SHOP } from "../areas-fixture.js";
import { repository } from "../repository.js";
import { run as runCli } from "./run.js";

// Areas and slices (plan 057/003): an area's hubs are what most of its entries reach, wherever defined; what it shares
// with other areas is counted whole; its files go by how many of its entries reach them; one area opens alone; the
// slices say what their order is for, nest a slice inside another, and count the shared files and the core apart.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const json = (root: string, ...args: string[]): Json => {
  const result = run(root, ...args, "--json");
  assert.equal(result.code, 0, result.stderr);
  return result.json as Json;
};

/** The commands an output prints as steps: `pal-cli …` to the end of a line, after a label or alone under one. */
function printedSteps(text: string): string[] {
  return [...new Set(text.split("\n").flatMap((line) => {
    const found = /(?:^|: |^\s+)(pal-cli(?: \S+)+)\s*$/.exec(line);
    return found ? [found[1]!] : [];
  }))];
}

/** A shell-like split of a printed command: words, and a single-quoted word as one. */
function words(command: string): string[] {
  return [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]!).slice(1);
}

test("an area's hubs are what most of its entries reach, a shared helper and the core included, each with its place", (t) => {
  const root = repository(t, SHOP);
  const { areas } = json(root, "survey").sources[0];
  const orders = areas.areas.find((area: Json) => area.name === "orders");
  // list, create and cancel: record and price are reached by create and cancel; post, in the core, too (one call in).
  assert.deepEqual(orders.hubs, [
    { symbol: "@app/ledger::post", certain: 1, entries: 2, file: "@app/ledger.py", line: 4 },
    { symbol: "@app/pricing::price", certain: 2, entries: 2, file: "@app/pricing.py", line: 4 },
    { symbol: "@app/audit::record", certain: 4, entries: 2, file: "@app/audit.py", line: 1 },
  ], "ties: fewer certain callers first, the more particular to the area; refund, reached by cancel only, is no hub; journal.write is past the core's door");
  // A shared file's area has no entries: its own most called code.
  assert.deepEqual(areas.areas.find((area: Json) => area.name === "audit").hubs, [{ symbol: "@app/audit::record", certain: 4, file: "@app/audit.py", line: 1 }]);
  assert.equal(areas.areas.find((area: Json) => area.name === "audit").foundation, "shared");
  assert.equal(areas.areas.find((area: Json) => area.name === "import cycle: journal, ledger").foundation, "core");
});

test("an area that shares files says how many, counted over every area; its files go by how many of its entries reach them", (t) => {
  const root = repository(t, SHOP);
  const { areas } = json(root, "survey").sources[0];
  const area = (name: string) => areas.areas.find((one: Json) => one.name === name);
  assert.deepEqual(areas.shared, [{ file: "@app/orders_service.py", areas: 3 }, { file: "@app/pricing.py", areas: 2 }, { file: "@app/refunds.py", areas: 2 }, { file: "@app/routes_orders.py", areas: 2 }],
    "the files of the areas as listed, not of the walks before they merged");
  assert.deepEqual(["orders", "orders/stats", "admin/purge", "audit"].map((name) => [name, area(name).shared_files]), [["orders", 4], ["orders/stats", 2], ["admin/purge", 3], ["audit", 0]]);
  assert.deepEqual(area("orders").file_reach, [{ file: "@app/orders_service.py", entries: 3 }, { file: "@app/routes_orders.py", entries: 3 }, { file: "@app/pricing.py", entries: 2 }, { file: "@app/refunds.py", entries: 1 }]);
  assert.equal(area("orders").called_from, 1, "routes_admin.py calls into orders_service.py");

  // The lens: a row each, the files another area holds counted, the first two hubs, and the step for one area.
  const lens = run(root, "survey", "--section", "areas").stdout;
  // The areas grown from entries are listed; the core's and a shared file's are counted, --shared lists them (plan
  // 057/008 N7).
  assert.match(lens, /\n {2}AREA +ENTRIES +FILES +TESTS +PAL +FIRST DECIDER +FIRST HUB\n {2}orders +3 routes +4 \(4 shared\) +1 +0\/4 +refund +post\n {2}orders\/stats +2 routes +2 \(2 shared\) +0 +0\/2 +- +list_orders\n {2}admin\/purge +1 route +4 \(3 shared\) +1 +0\/4 +refund +cancel_order\n {2}also the core cycle's area and 1 shared file, an area each: no entry grows them; the areas above use them\n {4}List \(them too\): pal-cli survey --section areas --shared\n/);
  // The first decider (code its walk reaches that refuses or holds intents) beside the first hub (plan 057/006).
  assert.match(run(root, "survey", "--section", "areas", "--shared").stdout, /\n {2}AREA +ENTRIES +FILES +TESTS +PAL\n {6}first decider · first hub, under each row\n {2}orders +3 routes +4 \(4 shared\) +1 +0\/4\n {6}refund · post\n {2}orders\/stats +2 routes +2 \(2 shared\) +0 +0\/2\n {6}- · list_orders\n {2}admin\/purge +1 route +4 \(3 shared\) +1 +0\/4\n {6}refund · cancel_order\n {2}import cycle: journal, ledger +the core cycle +2 +1 +0\/2\n {6}- · -\n {2}audit +a shared file +1 +1 +0\/1\n {6}- · record\n/);
  assert.match(lens, /\n {2}in two or more areas {2}4 files, the most areas first: app\/orders_service\.py \(3\), app\/pricing\.py \(2\), app\/refunds\.py \(2\), app\/routes_orders\.py \(2\)\n/);
  assert.match(lens, /\n {2}Open \(one area whole: its entries, hubs, files by the entries that reach them, tests; orders for example\): pal-cli survey --section areas orders\n/);

  // One area whole: its entries in place, its hubs with theirs, its files from the spine out, what it uses, its tests.
  const one = run(root, "survey", "--section", "areas", "orders").stdout;
  assert.match(one, /^survey: the whole workspace --section areas orders\n\nsource app\/ · python · fastapi\n\nAREA {2}orders {2}3 routes · 4 files, 4 also in other areas · called from 1 other file · uses 2 shared or core files · 1 test file · PAL 0\/4\n/);
  assert.match(one, /\n {2}entries {2}3\n {4}GET \/orders\/list +app\/routes_orders\.py:7\n {4}POST \/orders\/create +app\/routes_orders\.py:12\n {4}POST \/orders\/cancel +app\/routes_orders\.py:17\n/);
  assert.match(one, /\n {2}hubs {2}3 {2}\(N of 3 · certain callers · its name · where it is defined\)\n {4}2 of 3 +1 +post +app\/ledger\.py:4\n {4}2 of 3 +2 +price +app\/pricing\.py:4\n {4}2 of 3 +4 +record +app\/audit\.py:1\n/);
  assert.match(one, /\n {2}files {2}4, 4 also in other areas, by how many of its 3 entries reach them \(its own files first in a row\)\n {4}reached by 3 of 3 +app\/orders_service\.py \(3 areas\), app\/routes_orders\.py \(2 areas\)\n {4}reached by 2 +app\/pricing\.py \(2 areas\)\n {4}reached by 1 +app\/refunds\.py \(2 areas\)\n/);
  assert.match(one, /\n {2}uses {3}1 shared file: app\/audit\.py; 1 of the core's 2 files\n {4}Open \(the core\): pal-cli survey app --part core\n {2}tests {2}1 test file: tests\/test_orders\.py \(2\)\n/);
  // Every sentence of the key names something the area prints, and nothing it does not.
  assert.match(one, /\n {2}key {2}deciders: [^\n]*\n {7}hubs: the functions, methods and classes two or more of its entries reach, the most first; ties: fewer certain callers first\n/);
  assert.doesNotMatch(one, /\n {2}sensitive /, "no name of it holds a sensitive word");
  // An area's own files come first in a row: admin/purge's handler file is its own, the rest shared.
  assert.match(run(root, "survey", "--section", "areas", "admin/purge").stdout, /\n {4}app\/routes_admin\.py, app\/orders_service\.py \(3 areas\), app\/pricing\.py \(2 areas\), app\/refunds\.py \(2 areas\)\n/);
  // The sensitive row prints where the key promises it.
  // A word match, not a place (plan 057/007): a count and the List step; the names with --limit.
  assert.match(run(root, "survey", "--section", "areas", "admin/purge").stdout, /\n {2}sensitive {2}1 name with a sensitive word \(default words: token, secret, cookie, password\); the List step below names them\n/);
  assert.match(run(root, "survey", "--section", "areas", "admin/purge", "--limit", "5").stdout, /\n {2}sensitive {2}1 name with a sensitive word \(default words: token, secret, cookie, password\): purge\(api_token\)\n/);
});

test("one area is named on the command line as listed, quoted when it holds spaces, or by its id; a wrong name lists the near ones", (t) => {
  const root = repository(t, SHOP);
  const { areas } = json(root, "survey").sources[0];
  const core = areas.areas.find((area: Json) => area.foundation === "core");
  const byName = run(root, "survey", "--section", "areas", "import cycle: journal, ledger");
  assert.equal(byName.code, 0, byName.stderr);
  assert.match(byName.stdout, /^survey: the whole workspace --section areas 'import cycle: journal, ledger'\n[\s\S]*\nAREA {2}import cycle: journal, ledger {2}the core cycle · 2 files · /);
  assert.equal(run(root, "survey", "--section", "areas", core.id).stdout.replace(core.id, "'import cycle: journal, ledger'"), byName.stdout, "its id opens the same area");
  // A scope with the name: the area within it.
  assert.match(run(root, "survey", "app", "--section", "areas", "orders").stdout, /^survey: app --section areas orders\n[\s\S]*\nAREA {2}orders {2}/);
  // JSON narrows to the area asked for, with the shared files among its own.
  const narrowed = json(root, "survey", "--section", "areas", "orders").sources[0].areas;
  assert.deepEqual(narrowed.areas.map((area: Json) => area.name), ["orders"]);
  assert.deepEqual(narrowed.shared.map((one: Json) => one.file), ["@app/orders_service.py", "@app/pricing.py", "@app/refunds.py", "@app/routes_orders.py"]);

  const wrong = run(root, "survey", "--section", "areas", "order");
  assert.equal(wrong.code, 2);
  assert.match(wrong.stderr, /^error: order: no area is named so, and no file or folder is at that path\. Near names: orders, orders\/stats\.\n {2}Run \(orders\): pal-cli survey --section areas orders\n {2}Run \(orders\/stats\): pal-cli survey --section areas orders\/stats\n$/);
  const none = run(root, "survey", "--section", "areas", "zzzz");
  assert.match(none.stderr, /\n {2}List \(every area\): pal-cli survey --section areas --limit 5\n$/);
  for (const step of [...printedSteps(wrong.rawErr), ...printedSteps(none.rawErr)]) assert.equal(run(root, ...words(step)).code, 0, step);
});

test("slices say what their order is for, nest a slice inside another, place sign-in's names, and count the shared files and the core apart", (t) => {
  const root = repository(t, SHOP);
  const { slices } = json(root, "survey").sources[0];
  const id = (name: string) => json(root, "survey").sources[0].areas.areas.find((area: Json) => area.name === name).id;
  assert.deepEqual(slices.map((slice: Json) => [slice.name, slice.inside ?? null, slice.foundation ?? null]), [
    ["admin/purge", null, null], ["orders", null, null], ["orders/stats", id("orders"), null],
    ["audit", null, "shared"], ["import cycle: journal, ledger", null, "core"],
  ], "a slice inside another follows it; the shared file and the core last, in the same order among themselves");
  assert.deepEqual(slices.map((slice: Json) => slice.called_from), [1, 1, 1, 3, 1]);
  const text = run(root, "survey", "--section", "slices").stdout;
  assert.match(text, /\nSUGGESTED FIRST SLICES \(a suggestion: you choose\)\n {2}This lens is for adopting PAL, choosing what to map first; to find where something is, read the areas, the entries or a view\.\n {2}It is not a statement of what matters most to the business\.\n/);
  // The order is the adopt guide's (plan 057/007): the most names with a sensitive word first, then the risk signals.
  assert.match(text, /\n {2}Order: as the adopt guide maps first, the most names with a sensitive word \(sign-in, roles, secrets\); then[^\n]*\n[\s\S]*\n {2}1\. admin\/purge \(4 files\): 1 name with a sensitive word\n/);
  assert.match(text, /\n {2}2\. orders \(4 files\): as above\n {7}files: app\/orders_service\.py, app\/pricing\.py, app\/refunds\.py, app\/routes_orders\.py\n {7}inside it: orders\/stats \(2 files\): called from 1 file outside it, no test reaches it\n {9}files: app\/orders_service\.py, app\/routes_orders\.py\n/);
  assert.match(text, /\n {2}Not ranked: 2 slices of one shared file or of the core cycle, which the ranked ones call into\.\n {4}List \(each as an area\): pal-cli survey --section areas --limit 5\n/);
  assert.match(text, /are each called from 1 file outside it and are each reached by 1 test file\.\n/);
  // The counts add up on the map: ranked, inside them, apart.
  const map = run(root, "survey").stdout;
  assert.match(map, /\n {2}slices +5 {2}suggested slices to adopt: 2 ranked, 1 inside them, 2 of one shared file or the core cycle, not ranked\n/);
  assert.match(map, /\n {2}areas +5 {2}entry points with the code they reach, each with its hubs and tests: 3 from entries, then the core and 1 shared file, an area each\n/);
  // The order itself is the slices lens's (plan 057/006): the adoption lens names it, with the counts (plan 057/007).
  assert.doesNotMatch(map, /\nSUGGESTED FIRST SLICES/);
  assert.match(run(root, "survey", "--section", "adoption").stdout, /\n {2}slices +5 suggested slices to map first \(2 ranked, from the bottom up\):\n {4}pal-cli survey --section slices\n/);
  assert.match(text, /\n {2}All 2 ranked slices have 1 refusal[^\n]*\n {2}1\. admin\/purge \(4 files\): 1 name with a sensitive word\n/);
});

test("not scanned leaves out the folders a language's tools write as caches, which its plugin names", (t) => {
  const root = repository(t, SHOP);
  const text = run(root, "survey", "--section", "not-scanned").stdout;
  assert.match(text, /NOT SCANNED \(1 file under app that no language of this source reads[^\n]*\n {2}\.css +1 file +static\/ 1\n {2}gitignored {2}app\/build\/\n/);
  assert.doesNotMatch(text, /__pycache__|\.pyc/);
  assert.equal(json(root, "survey", "--section", "not-scanned").sources[0].not_scanned.ignored.some((path: string) => path.includes("__pycache__")), false);
});

test("G27: every step survey prints around areas and slices (the lens, one area, the slices, the overview) runs as printed", (t) => {
  const root = repository(t, SHOP);
  const steps = new Set<string>();
  for (const args of [["survey"], ["survey", "--section", "areas"], ["survey", "--section", "areas", "--limit", "2"], ["survey", "--section", "areas", "orders"],
    ["survey", "--section", "areas", "orders", "--limit", "1"], ["survey", "--section", "areas", "import cycle: journal, ledger"], ["survey", "--section", "areas", "audit"],
    ["survey", "--section", "slices"], ["survey", "--section", "slices", "--limit", "1"]]) {
    const output = run(root, ...args);
    assert.equal(output.code, 0, `${args.join(" ")}\n${output.raw}${output.rawErr}`);
    for (const step of printedSteps(output.raw)) steps.add(step);
  }
  for (const wanted of ["pal-cli survey --section areas orders", "pal-cli survey --section areas --limit 5", "pal-cli survey app --part core"]) assert.ok(steps.has(wanted), `${wanted}\n${[...steps].join("\n")}`);
  for (const step of steps) {
    const ran = run(root, ...words(step));
    assert.equal(ran.code, 0, `${step}\n${ran.raw}${ran.rawErr}`);
  }
});
