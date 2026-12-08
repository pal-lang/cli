import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STORYBOARD } from "../storyboard-fixture.js";
import { FILING } from "../filing-fixture.js";
import { repository, write } from "../repository.js";
import { run } from "./run.js";
import { format } from "../../src/parser/format.js";
import { parse } from "../../src/parser/parser.js";
import { startServer } from "../lsp/client.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Notes written in PAL files: a `# pal-note:` line in an intent's block is pinned to that intent (a story and a feature
 * included); one anywhere else in a PAL file to none. The storyboard fixture, with the notes of each case added.
 */
const STORY_NOTE = [
  "   # pal-note: [doubt] {categories: payments} Guest checkout is not in this story yet.",
  "   #   The business has not said whether a guest may pay.",
].join("\n");
const NOTED = {
  ...STORYBOARD,
  "pal/_map.pal": STORYBOARD["pal/_map.pal"].replace("pays for it once.\n", `pays for it once.\n${STORY_NOTE}\n`),
  "pal/backend/_map.pal": `${STORYBOARD["pal/backend/_map.pal"]}   # pal-note: [open-question] Partial payments are not decided.\n`,
  "pal/backend/shop/orders.pal": [
    "# pal-note: [shop-wide] {entities: Cart} The shop keeps no stock count.",
    "routine add_to_cart(cart, item)",
    "  !! [cart_item_once] an item is in the cart at most once",
    "     ^^ [cart_kept]",
    "routine pay(order)",
    "  !! [paid_once] {categories: payments} an order is paid at most once",
    "     ^^ [checkout, cart_kept]",
    "     ?? [second_pay] a second payment is refused",
    "        # pal-note: [missing-test] No test pays twice.",
    "     # pal-note: [Bad Tag!] not a note: its tag breaks the rule",
    "     # pal-note: [open-question] A first note.",
    "     # one space after the hash: an ordinary comment, not the note's words",
    "     # pal-note: [open-question] A second note.",
    "",
  ].join("\n"),
};

const notes = (root: string, ...args: string[]): Json[] => (run(root, "note", ...args, "--json").json as Json).notes;

test("PAL-file notes: each pinned by the block that holds it, a story, a feature, a decision (under a case) and none", (t) => {
  const root = repository(t, NOTED);
  const doubt = notes(root, "doubt");
  assert.equal(doubt.length, 1);
  assert.deepEqual({ ...doubt[0], matched_tag: undefined, match: undefined }, {
    categories: ["payments"], category: "note", tags: ["doubt"], file: "pal/_map.pal", line: 3, col: 4, symbol: null, matched_tag: undefined, match: undefined,
    text: "Guest checkout is not in this story yet. The business has not said whether a guest may pay.", on: { slug: "buy_what_i_need", level: "story" },
  });
  assert.deepEqual(notes(root, "missing-test").map(({ line, on }) => [line, on]), [[9, { slug: "paid_once", level: "decision" }]]);
  assert.deepEqual(notes(root, "shop-wide").map(({ line, on, entities }) => [line, on, entities]), [[1, null, ["Cart"]]]);
  // Two notes in one block, an ordinary comment between: the comment is not the first note's words.
  assert.deepEqual(notes(root, "open-question").map(({ file, line, text, on }) => [file, line, text, on.slug, on.level]), [
    ["pal/backend/_map.pal", 4, "Partial payments are not decided.", "checkout", "feature"],
    ["pal/backend/shop/orders.pal", 11, "A first note.", "paid_once", "decision"],
    ["pal/backend/shop/orders.pal", 13, "A second note.", "paid_once", "decision"],
  ]);
  // A broken tag is no note; nor is a trailing comment on an !! line, nor a note in a glossary file.
  const more = repository(t, {
    ...NOTED,
    "pal/_map.pal": NOTED["pal/_map.pal"].replace("!! [keep_my_account] {categories: accounts}", "!! [keep_my_account] {categories: accounts}  # pal-note: [trailing] not a note"),
    "pal/_categories.pal": `${STORYBOARD["pal/_categories.pal"]}\n# pal-note: [glossary] not read here\n`,
  });
  assert.equal(run(more, "note", "trailing").stdout.includes("No [trailing] note"), true);
  assert.equal(run(more, "note", "glossary").stdout.includes("No [glossary] note"), true);
  assert.equal(notes(more, "bad-tag").length, 0);
});

test("PAL-file notes: note names the pin by level, the next step opens the storyboard; a note in code reads as before", (t) => {
  const root = repository(t, NOTED);
  const story = run(root, "note", "doubt").stdout;
  assert.match(story, /‘Guest checkout is not in this story yet\. The business has not said whether a guest may pay\.’ at pal\/_map\.pal:3 on the story \[buy_what_i_need\]\n/);
  assert.match(story, /\nNext step\n {2}See \(the first note's story\): pal-cli survey --view storyboard '!buy_what_i_need'\n$/);
  const feature = run(root, "note", "open-question").stdout;
  assert.match(feature, /at pal\/backend\/_map\.pal:4 on the feature \[checkout\]\n/);
  assert.match(feature, /at pal\/backend\/shop\/orders\.pal:11 on the decision \[paid_once\]\n/);
  assert.match(feature, /See \(the first note's feature\): pal-cli survey --view storyboard '!checkout'/);
  assert.match(run(root, "note", "missing-test").stdout, /See \(the first note's decision\): pal-cli decisions '!paid_once'\n/);
  const none = run(root, "note", "shop-wide").stdout;
  assert.match(none, /at pal\/backend\/shop\/orders\.pal:1 \(in a PAL file, on no intent\)\n/);
  assert.match(none, /Open \(the first note's place\): pal-cli context pal\/backend\/shop\/orders\.pal:1\n/);
  // Paging counts both kinds: four notes in PAL files, one in code.
  write(root, { "backend/app/health.py": `${STORYBOARD["backend/app/health.py"]}\n# pal-note: [open-question] A note in code.\n` });
  const paged = run(root, "note", "open-question", "--limit", "2", "--json").json as Json;
  assert.equal(paged.total, 4);
  assert.equal(paged.next_offset, 2);
  const code = notes(root, "open-question").find((one) => one.file === "@backend/health.py")!;
  assert.equal("on" in code, false, "a note in code has no on");
  // A project with notes in code only: rows and JSON as before (no on, no pin words).
  const filing = repository(t, FILING);
  assert.doesNotMatch(run(filing, "note", "ledger").stdout, /on the |on no intent/);
  assert.equal("on" in notes(filing, "ledger")[0]!, false);
});

test("PAL-file notes: listed by the slots they write, never by their intent's; --scope by the code the PAL file covers", (t) => {
  const root = repository(t, NOTED);
  // The story is filed under orders and the shop domain; its note writes payments only.
  assert.deepEqual(notes(root, "--category", "payments").map(({ line }) => line), [3]);
  assert.deepEqual(notes(root, "--domain", "money").map(({ file }) => file), ["pal/_map.pal"]);
  assert.deepEqual(notes(root, "--category", "orders"), []);
  assert.deepEqual(notes(root, "--domain", "shop"), []);
  assert.deepEqual(notes(root, "--entity", "Cart").map(({ file, line }) => `${file}:${line}`), ["pal/backend/shop/orders.pal:1"]);
  // A module file's notes are in its code file's scope; a source map's in its source; the workspace map's in none.
  assert.deepEqual(notes(root, "open-question", "--scope", "backend/app/shop/orders.py").map(({ line }) => line), [11, 13]);
  assert.deepEqual(notes(root, "open-question", "--scope", "backend/app").map(({ file }) => file), ["pal/backend/_map.pal", "pal/backend/shop/orders.pal", "pal/backend/shop/orders.pal"]);
  assert.deepEqual(notes(root, "doubt", "--scope", "."), []);
  assert.deepEqual(notes(root, "doubt", "--scope", "@backend"), []);
  assert.equal(notes(root, "doubt").length, 1);
  // No tag: the tags of both kinds, and where they are written.
  const tags = run(root, "note");
  assert.match(tags.stderr, /The tags in the code and PAL files:/);
  // No note at all: one sentence, the same for both kinds.
  assert.match(run(repository(t, STORYBOARD), "note").stderr, /No note is written yet\./);
});

test("PAL-file notes: slots checked against the glossary at the note's line (E406, E407, E605, W602), the note still read", (t) => {
  const root = repository(t, {
    ...STORYBOARD,
    "pal/_map.pal": [
      "# pal-note: [a] {categories: taxes} An undeclared category.",
      "# pal-note: [b] {entities: Basket} An undeclared entity.",
      "# pal-note: [c] {categories: orders,, payments} A broken slot.",
      "# pal-note: [d] {category:payments} The older form.",
      STORYBOARD["pal/_map.pal"],
    ].join("\n"),
  });
  const status = run(root, "status").stdout + run(root, "status").stderr;
  assert.match(status, /E406 [^\n]*\n {8}at pal\/_map\.pal:1 {2}The note `\[a\]` names the category `taxes`/);
  assert.match(status, /E407 [^\n]*\n {8}at pal\/_map\.pal:2 {2}The note `\[b\]` names the entity `Basket`/);
  assert.match(status, /E605 [^\n]*\n {8}at pal\/_map\.pal:3 {2}`\{categories: …\}` has an empty name/);
  assert.match(status, /pal\/_map\.pal:4:1: W602 [^\n]*`\{category:payments\}` reads as `\{categories: payments\}`: write that\./);
  assert.deepEqual(notes(root, "c").map(({ categories }) => categories), [["orders", "payments"]]);
});

test("PAL-file notes: the storyboard prints a story's note and counts its doubt; the legend says where a note is written", (t) => {
  const root = repository(t, NOTED);
  const board = run(root, "survey", "--view", "storyboard").stdout;
  assert.match(board, /\[buy_what_i_need\][^\n]*\n[^\n]*\n {6}open · 2 decisions: [^\n]* · 1 doubt\n/);
  assert.match(board, /\n {6}\[doubt\] \{categories: payments\} ‘Guest checkout is not in this story yet\. The business has not said whether a guest may pay\.’ at pal\/_map\.pal:3\n/);
  assert.match(board, /\[doubt\]: a note on it, written in its PAL block or in the code beside it: behavior that may be unintended/);
  const json = run(root, "survey", "--view", "storyboard", "--json").json as Json;
  const story = json.view.nodes.find((node: Json) => node.id === "intent:buy_what_i_need");
  assert.equal(story.rollup.doubts, 1);
  assert.deepEqual(story.notes[0], { tag: "doubt", category: null, categories: ["payments"], words: "Guest checkout is not in this story yet. The business has not said whether a guest may pay.", place: "pal/_map.pal:3", written: "pal" });
  const feature = run(root, "survey", "--view", "storyboard", "!checkout").stdout;
  assert.match(feature, /\n {4}\[open-question\] ‘Partial payments are not decided\.’ at pal\/backend\/_map\.pal:4\n/);
  assert.match(feature, /\[<kind>\]: any other note on it, written in its PAL block or in the code beside it, of that kind/);
  const intents = run(root, "survey", "--view", "intents", "!buy_what_i_need", "--json").json as Json;
  assert.equal(intents.view.nodes.find((node: Json) => node.id === "intent:buy_what_i_need").notes[0].written, "pal");
  // Without a note in a PAL file: today's legend words.
  const plain = repository(t, { ...STORYBOARD, "backend/app/shop/orders.py": STORYBOARD["backend/app/shop/orders.py"].replace("    if order.get", "    # pal-note: [doubt] A second payment may slip through.\n    if order.get") });
  assert.match(run(plain, "survey", "--view", "storyboard", "!checkout").stdout, /\[doubt\]: an agent's note in the code beside it: behavior that may be unintended/);
});

test("PAL-file notes: decisions --details, approve and context show the story's note; agreement and items do not change", (t) => {
  const root = repository(t, STORYBOARD);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  const before = run(root, "status").stdout;
  write(root, { "pal/_map.pal": NOTED["pal/_map.pal"] });
  // The note enters no fingerprint and opens no item: what status says waits is the same.
  const after = run(root, "status").stdout;
  assert.match(before, /none for the human to agree/);
  assert.match(after, /none for the human to agree; 1 doubt for the human/);
  assert.match(after, /Doubt \(1\): questions noted in the code or in a PAL file;/);
  const details = run(root, "decisions", "!buy_what_i_need", "--details").stdout;
  assert.match(details, /\n {4}Notes:\n {6}\[doubt\] ‘Guest checkout is not in this story yet\. The business has not said whether a guest may pay\.’ at pal\/_map\.pal:3\n/);
  // A new story's doubt is shown with it where the human agrees it.
  const fresh = repository(t, NOTED);
  assert.match(run(fresh, "approve", "!buy_what_i_need").stdout, /Doubt noted: ‘Guest checkout is not in this story yet\. The business has not said whether a guest may pay\.’ at pal\/_map\.pal:3/);
  assert.match(run(fresh, "decisions").stdout, /1 with a doubt beside it \(1 doubt note in all\)/);
  // context on the story, its line and its PAL file lists the note with its pin.
  for (const target of ["!buy_what_i_need", "pal/_map.pal:1", "pal/_map.pal:3", "pal/_map.pal"]) {
    assert.match(run(fresh, "context", target).stdout, /NOTES {3}\[doubt\] \{categories: payments\} ‘Guest checkout[^’]*’ at pal\/_map\.pal:3 on the story \[buy_what_i_need\]/, target);
  }
  const bundle = run(fresh, "context", "!buy_what_i_need", "--json").json as Json;
  assert.deepEqual(bundle.notes.items.map(({ file, line, on }: Json) => [file, line, on]), [["pal/_map.pal", 3, { slug: "buy_what_i_need", level: "story" }]]);
});

test("PAL-file notes: fmt keeps a note's continuation as # and three spaces, and is stable; other comments as before", (t) => {
  const canonical = "!! [x] a rule\n   # pal-note: [doubt] A first line.\n   #   and its continuation.\n";
  const kept = format(canonical);
  assert.ok(kept.ok && !kept.changed, JSON.stringify(kept));
  const two = format("!! [x] a rule\n   # pal-note: [doubt] A first line.\n   #  and its continuation.\n");
  assert.ok(two.ok);
  assert.equal(two.ok && two.text, canonical);
  assert.equal(format(canonical).ok && (format(canonical) as { text: string }).text, canonical);
  // A comment with two spaces that follows no note is written with one, as before.
  const plain = format("!! [x] a rule\n   # a comment\n   #  not a continuation\n");
  assert.equal(plain.ok && plain.text, "!! [x] a rule\n   # a comment\n   # not a continuation\n");
  // The parser: the block's slug on a whole-line comment inside it, none on one outside or at the end of a line.
  const parsed = parse("# top\n!! [x] a rule  # trailing\n   # pal-note: [a] inside\n# after\n");
  assert.deepEqual(parsed.comments.map(({ text, intent }) => [text, intent]), [["top", undefined], ["trailing", undefined], ["pal-note: [a] inside", "x"], ["after", undefined]]);
  // On a project: fmt --check passes the canonical notes, rewrites two spaces to three.
  const root = repository(t, { ...NOTED, "pal/backend/shop/orders.pal": STORYBOARD["pal/backend/shop/orders.pal"] });
  assert.equal(run(root, "fmt", "--check").code, 0);
  write(root, { "pal/_map.pal": NOTED["pal/_map.pal"].replace("#   The business", "#  The business") });
  assert.equal(run(root, "fmt", "--check").code, 1);
  assert.equal(run(root, "fmt").code, 0);
  assert.equal(readFileSync(join(root, "pal/_map.pal"), "utf8"), NOTED["pal/_map.pal"]);
});

test("PAL-file notes: the language server's pal/notes returns them, with their pin", async (t) => {
  const root = repository(t, NOTED);
  const client = await startServer(t, root);
  const answer = await client.request<{ notes: Json[]; total: number }>("pal/notes", { uri: client.uri("pal.toml") });
  const story = answer.notes.find(({ file, line }) => file === "pal/_map.pal" && line === 3)!;
  assert.deepEqual(story.on, { slug: "buy_what_i_need", level: "story" });
  assert.ok(answer.notes.some(({ file, on }) => file === "pal/backend/shop/orders.pal" && on === null));
});
