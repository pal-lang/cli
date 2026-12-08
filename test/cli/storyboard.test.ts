import { test } from "node:test";
import assert from "node:assert/strict";
import { STORYBOARD } from "../storyboard-fixture.js";
import { BACKEND, repository, toml, write } from "../repository.js";
import { run } from "./run.js";
import { sharedWords, storyFactLines } from "../../src/views/text.js";
import { nameDigits, wordNumbers } from "../../src/workflows/wording-values.js";
import { valueHash } from "../../src/workflows/project-record.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Json = Record<string, any>;
type Files = Record<string, string>;

const json = (root: string, ...args: string[]): Json => run(root, ...args, "--json").json as Json;
const view = (root: string, ...args: string[]): Json => json(root, "survey", "--view", "storyboard", ...args).view;
const without = (files: Files, ...paths: string[]): Files => Object.fromEntries(Object.entries(files).filter(([path]) => !paths.includes(path)));

test("storyboard: the whole board by domain, a story told in two domains under each, the features in no story, the counts", (t) => {
  const root = repository(t, STORYBOARD);
  const out = run(root, "survey", "--view", "storyboard");
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /2 stories, 3 features, 4 decisions; 1 feature in no story, 1 decision stands alone\./);
  // Domains in the glossary's order; the story told in shop and money is under each, with how much of it is there.
  assert.match(out.stdout, /\nDOMAINS {2}3 domains[^\n]*\n {2}\[shop\] Shop\n {4}pal\/_map\.pal:1 {2}\[buy_what_i_need\][^\n]*\n[^\n]*\n {6}open · 2 decisions: 2 proposed[^\n]*\n {6}2 of 2 decisions in this domain \(by their categories or an intent they serve\)\n {2}\[money\] Money\n {4}pal\/_map\.pal:1 {2}\[buy_what_i_need\][^\n]*\n[^\n]*\n[^\n]*\n {6}1 of 2 decisions in this domain \(by their categories or an intent they serve\)\n {2}\[people\] People\n/);
  // A story nothing serves yet says so, and no count of decisions in its domain.
  assert.match(out.stdout, /\[keep_my_account\][^\n]*\n[^\n]*\n {6}not broken down · no decision serves it yet\n\n/);
  assert.match(out.stdout, /\nFEATURES IN NO STORY {2}1 feature[^\n]*\n {2}pal\/backend\/billing\/_map\.pal:1 {2}\[refunds_handled\]\n[^\n]*\n {4}open · 1 decision[^\n]*\n {2}It serves no story yet: add \^\^ \[<story>\] under it when it belongs to one\.\n/);
  assert.match(out.stdout, /\nSTAND ALONE {2}1 decision serves nothing and nothing serves it/);
  // The board holds stories and features, never decisions: only those that stand alone are named, under STAND ALONE.
  assert.doesNotMatch(out.stdout, /cart_item_once|paid_once|refund_logged/);
  assert.match(out.stdout, /How \(to name this project's stories and hang features on them\): pal-cli docs workflow\/storyboard/);
  const model = view(root);
  assert.deepEqual(model.counts, { stories: 2, features: 3, decisions: 4, featuresInNoStory: 1, standAlone: 1 });
  const node = (slug: string) => model.nodes.find((one: Json) => one.id === `intent:${slug}`);
  // Features in written order across files: the source's map before a package map.
  assert.deepEqual([node("checkout").order, node("cart_kept").order], [1, 2]);
  // The diamond: paid_once serves both features and is counted once in the story.
  assert.equal(node("buy_what_i_need").rollup.decisions, 2);
  assert.deepEqual(node("buy_what_i_need").inDomains, [{ domain: "shop", decisions: 2 }, { domain: "money", decisions: 1 }]);
  assert.deepEqual(model.outline, { nest: "serves", groupsOf: { "intent:buy_what_i_need": ["domain:shop", "domain:money"] } });
  assert.deepEqual(model.groups.filter((one: Json) => one.kind === "domain" || one.kind === "section").map((one: Json) => one.id), ["domain:shop", "domain:money", "domain:people", "section:no-story"]);
  assert.equal(node("keep_my_account").states[0], "not broken down");
  // Each story's and each feature in no story's own level is on the page.
  const page = run(root, "survey", "--view", "storyboard", "--format", "html");
  assert.equal(page.code, 0, page.stderr);
  for (const slug of ["buy_what_i_need", "keep_my_account", "refunds_handled"]) assert.match(page.stdout, new RegExp(`survey --view storyboard '!${slug}'`));
});

test("storyboard: one story in full, a decision in its stories, a feature in no story with the way out", (t) => {
  const root = repository(t, STORYBOARD);
  const story = run(root, "survey", "--view", "storyboard", "!buy_what_i_need").stdout;
  assert.match(story, /\[buy_what_i_need\] is a story in shop \(2 of 2 decisions\), money \(1 of 2 decisions\): 2 features and 2 decisions beneath it\./);
  assert.match(story, /\nFEATURES {2}2 features serve it, in the order the story happens\n {2}1 pal\/backend\/_map\.pal:1 {2}\[checkout\]\n/);
  assert.match(story, /\n {4}1\.1 \[paid_once\][^\n]*\n[^\n]*\n[^\n]*\n {10}marked at backend\/app\/shop\/orders\.py:10\n {10}also part of \[cart_kept\]\n {2}2 pal\/backend\/shop\/_map\.pal:1 {2}\[cart_kept\]\n/);
  // The diamond's second meeting points to the first.
  assert.match(story, /\n {4}2\.2 \[paid_once\][^\n]* {2}shown at 1\.1\n/);
  const decision = run(root, "survey", "--view", "storyboard", "!paid_once").stdout;
  assert.match(decision, /\[paid_once\] is a decision of 1 story: \[buy_what_i_need\]\./);
  assert.match(decision, /\nIN STORIES {2}2 paths up to 1 story, the story first\n {2}\[buy_what_i_need\] > \[cart_kept\] > \[paid_once\]\n {2}\[buy_what_i_need\] > \[checkout\] > \[paid_once\]\n/);
  const loose = run(root, "survey", "--view", "storyboard", "!refunds_handled").stdout;
  assert.match(loose, /\[refunds_handled\] is a feature in no story: others serve it, it serves nothing, and it is written in pal\/backend\/billing\/_map\.pal, not in the workspace map\./);
  assert.match(loose, /To hang it on one: name the story in pal\/_map\.pal, then add \^\^ \[<story>\] under \[refunds_handled\]\./);
  assert.match(loose, /How \(to name the story it belongs to and hang it there\): pal-cli docs workflow\/storyboard/);
  // A decision of one story keeps its marked place and has no test here: the page's details say so from the model.
  assert.deepEqual(view(root, "!paid_once").nodes.find((one: Json) => one.id === "intent:paid_once").enforced, { marked: ["backend/app/shop/orders.py:10"], tests: [] });
  const unknown = run(root, "survey", "--view", "storyboard", "!nope");
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /no intent is named \[nope\]/);
});

test("storyboard: a filter lists the stories filed so, each with its first level of features", (t) => {
  const root = repository(t, STORYBOARD);
  const money = run(root, "survey", "--view", "storyboard", "--domain", "money").stdout;
  assert.match(money, /1 story in domain money\./);
  assert.match(money, /\nSTORIES {2}1 story, each with its first level of features[^\n]*\n {2}pal\/_map\.pal:1 {2}\[buy_what_i_need\]/);
  assert.match(money, / {4}1 of 2 decisions in domain money\n {4}1 pal\/backend\/_map\.pal:1 {2}\[checkout\]\n/);
  assert.doesNotMatch(money, /keep_my_account|refunds_handled|paid_once/);
});

test("storyboard: no glossary puts every story under NOT FILED; with no ^^ line at all, one sentence and the two topics", (t) => {
  const unfiled = repository(t, without(STORYBOARD, "pal/_categories.pal", "pal/_domains.pal", "pal/_entities.pal"));
  const board = run(unfiled, "survey", "--view", "storyboard").stdout;
  assert.match(board, /\nNOT FILED {2}2 stories in no domain\n {2}pal\/_map\.pal:1 {2}\[buy_what_i_need\]/);
  assert.doesNotMatch(board, /DOMAINS/);
  const bare = repository(t, {
    "pal.toml": toml(BACKEND), "pal/backend/": "",
    "backend/app/shop.py": "def pay(order):\n    # pal-intent: paid_once an order is paid at most once\n    order[\"paid\"] = True\n",
  });
  assert.equal(run(bare, "capture", "backend/app/shop.py").code, 0);
  const snapshot = /--snapshot (\S+)/.exec(run(bare, "capture", "backend/app/shop.py").stdout)![1]!;
  const applied = run(bare, "capture", "backend/app/shop.py", "--apply", "--snapshot", snapshot);
  // The new decision serves nothing: capture says so once, after what to run.
  assert.match(applied.stdout, /\n {2}\[paid_once\] serves nothing yet: add \^\^ \[parent\] under it when it belongs to a feature or a story \(pal-cli survey --view storyboard\)\.\n$/);
  const empty = run(bare, "survey", "--view", "storyboard");
  assert.equal(empty.code, 0, empty.stderr);
  assert.match(empty.stdout, /No intent serves another yet \(no \^\^ line\) and none is a story yet: there is nothing to show; every intent is a decision\./);
  assert.match(empty.stdout, /How \(to name this project's stories\): pal-cli docs workflow\/storyboard\n {2}How \(what a story, a feature and a decision are, and where each is written\): pal-cli docs writing\/storyboard\n/);
  // With no serves link, decisions --json carries no level fields.
  const rule = json(bare, "decisions").rules.find((one: Json) => one.slug === "paid_once");
  assert.ok(!("storyLevel" in rule) && !("inStory" in rule) && !("stories" in rule));
});

test("storyboard: decisions --json gives each intent's level; a feature in no story raises nothing in status", (t) => {
  const root = repository(t, STORYBOARD);
  const rules = json(root, "decisions").rules as Json[];
  const rule = (slug: string) => rules.find((one) => one.slug === slug)!;
  assert.deepEqual([rule("paid_once").storyLevel, rule("paid_once").inStory, rule("paid_once").stories], ["decision", true, ["buy_what_i_need"]]);
  assert.deepEqual([rule("refunds_handled").storyLevel, rule("refunds_handled").inStory, rule("refunds_handled").stories], ["feature", false, []]);
  assert.deepEqual([rule("buy_what_i_need").storyLevel, rule("buy_what_i_need").inStory, rule("buy_what_i_need").stories], ["story", true, []]);
  // No diagnostic, no work item and no status line for a feature in no story: only the human's agreement of a new intent.
  const status = json(root, "status");
  assert.equal(run(root, "status").code, 0);
  assert.deepEqual((status.diagnostics ?? []).filter((one: Json) => JSON.stringify(one).includes("refunds_handled")), []);
  assert.doesNotMatch(run(root, "status").stdout, /in no story|--view storyboard/);
  // A story nothing serves is broken down, never marked; the map intent with a marker is not asked for anything.
  assert.match(run(root, "status").stdout, /intent_unplaced · Break it down: write the intents that serve it, each with \^\^ \[keep_my_account\] under it \(pal-cli docs workflow\/storyboard\)\./);
  assert.doesNotMatch(run(root, "status").stdout, /intent_unplaced · [^\n]*keep_my_account[^\n]*pal-intent:/);
});

test("storyboard: the same bytes twice in every format, and no line of code in its model", (t) => {
  const root = repository(t, STORYBOARD);
  for (const args of [[], ["!buy_what_i_need"], ["!refunds_handled"], ["--domain", "money"]]) {
    for (const format of [[], ["--format", "mermaid"], ["--format", "html"], ["--json"]]) {
      const once = run(root, "survey", "--view", "storyboard", ...args, ...format);
      assert.equal(once.code, 0, once.stderr);
      assert.equal(run(root, "survey", "--view", "storyboard", ...args, ...format).raw, once.raw, [...args, ...format].join(" "));
    }
  }
  const code = Object.entries(STORYBOARD).filter(([path]) => path.endsWith(".py")).flatMap(([, text]) => text.split("\n").map((line) => line.trim()).filter((line) => line.length > 6));
  for (const args of [[], ["!buy_what_i_need"], ["!paid_once"]]) {
    const model = run(root, "survey", "--view", "storyboard", ...args, "--json").raw;
    for (const line of code) assert.ok(!model.includes(JSON.stringify(line).slice(1, -1)), `${args.join(" ")}: ${line}`);
  }
});

test("storyboard: a decision beneath two stories is said on each roll-up, and counted once in the board's total", (t) => {
  // refund_logged serves a feature of each story.
  const root = repository(t, {
    ...STORYBOARD,
    "pal/backend/billing/_map.pal": "!! [refunds_handled]\n   A refund is given back and recorded.\n   ^^ [keep_my_account]\n",
    "pal/backend/billing/service.pal": STORYBOARD["pal/backend/billing/service.pal"].replace("^^ [refunds_handled]", "^^ [refunds_handled, checkout]"),
  });
  const board = run(root, "survey", "--view", "storyboard").stdout;
  assert.match(board, /2 stories, 3 features, 4 decisions; 0 features in no story, 1 decision stands alone\./);
  assert.match(board, /\[buy_what_i_need\][^\n]*\n[^\n]*\n {6}open · 3 decisions \(1 also in \[keep_my_account\]\): 3 proposed/);
  assert.match(board, /\[keep_my_account\][^\n]*\n[^\n]*\n {6}open · 1 decision \(1 also in \[buy_what_i_need\]\): 1 proposed/);
  const story = run(root, "survey", "--view", "storyboard", "!buy_what_i_need").stdout;
  // A feature's shared decisions name the other story too; a feature sharing nothing says nothing.
  assert.match(story, /\[checkout\]\n[^\n]*\n {6}open · 2 decisions \(1 also in \[keep_my_account\]\): /);
  assert.match(story, /\[cart_kept\]\n[^\n]*\n {6}open · 2 decisions: /);
  const node = (slug: string) => view(root).nodes.find((one: Json) => one.id === `intent:${slug}`);
  assert.deepEqual(node("buy_what_i_need").rollup.shared, { decisions: 1, stories: ["keep_my_account"] });
  assert.equal(node("cart_kept").rollup.shared, undefined);
  // The page carries the field (its model writes a repeated object once and refers to it).
  const page = run(root, "survey", "--view", "storyboard", "--format", "html").stdout;
  assert.match(page, /"shared":/);
  assert.match(page, /\{"decisions":1,"stories":\["keep_my_account"\]\}/);
  // At most two other stories by name, then a count.
  const base = { decisions: 6, tested: 0, agreed: 0, proposed: 6, openHuman: 0, openAgent: 0, needsReview: 0, unmarked: 0, doubts: 0, alarms: 0 };
  assert.equal(sharedWords({ ...base, shared: { decisions: 2, stories: ["a", "b"] } }), " (2 also in [a] and [b])");
  assert.equal(sharedWords({ ...base, shared: { decisions: 4, stories: ["a", "b", "c", "d"] } }), " (4 also in [a], [b] and 2 more)");
  assert.equal(sharedWords(base), "");
});

test("workflow/storyboard says a story's slots and place, a story under two domains, and what to run and expect after hanging", (t) => {
  const root = repository(t, STORYBOARD);
  const topic = run(root, "docs", "workflow/storyboard").stdout.replace(/\s+/g, " ");
  assert.match(topic, /Write each anywhere in pal\/_map\.pal, like any intent: !! \[slug\] \{categories: \.\.\.\} \{entities: \.\.\.\}, its sentence indented below/);
  assert.match(topic, /they need not repeat its features' slots: what serves it is filed through it/);
  assert.match(topic, /Nor is a story under two domains: decisions beneath it are filed in both\./);
  assert.match(topic, /After naming stories and hanging features, run pal-cli survey --view storyboard \(no feature left in no story\) and pal-cli verify pal --design/);
  assert.match(topic, /The decisions beneath stay agreed and read "needs review" until then; a \^\^ line added to a decision reopens that decision\./);
});

test("hanging an agreed feature under a new story asks the human about the two of them; its decisions stay agreed and need review", (t) => {
  // Everything agreed, no story yet.
  const root = repository(t, without(STORYBOARD, "pal/_map.pal"));
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr + recorded.stdout);
  write(root, {
    "pal/_map.pal": "!! [pay_for_returns]\n   A customer gets their money back for what they return.\n",
    "pal/backend/billing/_map.pal": "!! [refunds_handled]\n   A refund is given back and recorded.\n   ^^ [pay_for_returns]\n",
  });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Open items: 2 for the human, on intents \[pay_for_returns\] \(new intent\) and \[refunds_handled\] \(what it serves changed\)/);
  const node = view(root, "!refund_logged").nodes.find((one: Json) => one.id === "intent:refund_logged");
  assert.ok(node.states.includes("agreed") && node.states.includes("needs review"), node.states.join(", "));
  assert.match(run(root, "verify", "pal", "--design").stdout, /Agreement: 2 intents not agreed yet/);
});

test("storyboard: a story only decisions serve, all beneath another story, says both facts; one story says what rewording it asks", (t) => {
  // [pay_once_rule] is a mechanism written as a story: one decision serves it directly, and that decision is beneath
  // [buy_what_i_need] too.
  const files = {
    ...STORYBOARD,
    "pal/_map.pal": `${STORYBOARD["pal/_map.pal"]}\n!! [pay_once_rule]\n   Payment code enforces paid_once.\n`,
    "pal/backend/shop/orders.pal": STORYBOARD["pal/backend/shop/orders.pal"].replace("^^ [checkout, cart_kept]", "^^ [checkout, cart_kept, pay_once_rule]"),
  };
  const root = repository(t, files);
  const board = run(root, "survey", "--view", "storyboard").stdout;
  assert.match(board, /\[pay_once_rule\]\n[^\n]*\n {6}open · 1 decision \(1 also in \[buy_what_i_need\]\): [^\n]*\n {6}no feature serves it: 1 decision serves it directly\n {6}every decision beneath it is also beneath \[buy_what_i_need\]\n/);
  // A story its features serve says neither; the whole board's title gains nothing.
  assert.doesNotMatch(board, /\[buy_what_i_need\][^\n]*\n[^\n]*\n[^\n]*\n {6}(no feature serves it|every decision beneath it)/);
  assert.match(board, /\n {8}3 stories, 3 features, 4 decisions; 1 feature in no story, 1 decision stands alone\.\n/);
  const node = (model: Json, slug: string) => model.nodes.find((one: Json) => one.id === `intent:${slug}`);
  const model = view(root);
  assert.equal(node(model, "pay_once_rule").onlyDecisions, 1);
  assert.deepEqual(node(model, "pay_once_rule").alsoBeneath, ["buy_what_i_need"]);
  assert.ok(!("onlyDecisions" in node(model, "buy_what_i_need")) && !("alsoBeneath" in node(model, "buy_what_i_need")));
  // The page carries both fields and its details say them in the same words.
  const page = run(root, "survey", "--view", "storyboard", "--format", "html").stdout;
  assert.match(page, /"onlyDecisions":1/);
  assert.match(page, /"alsoBeneath":\["buy_what_i_need"\]/);
  assert.match(page, /no feature serves it: /);
  assert.match(page, /every decision beneath it is also beneath /);
  // One story: the facts, the count rewording it asks, and where the what-if lists each intent.
  const one = run(root, "survey", "--view", "storyboard", "!pay_once_rule").stdout;
  assert.match(one, /no feature serves it: 1 decision serves it directly\n/);
  assert.match(one.replace(/\n\s+/g, " "), /If its words are changed, the human must agree again to 2 intents: \[pay_once_rule\] itself and the 1 that serves it directly, whose agreed words rest on its words\./);
  assert.match(one, /See \(what rewording it reopens, intent by intent\):\s+pal-cli survey --view intents '!pay_once_rule'\n/);
  assert.match(run(root, "survey", "--view", "storyboard", "!checkout").stdout.replace(/\n\s+/g, " "), /If its words are changed, the human must agree again to 2 intents: \[checkout\] itself and the 1 that serves it directly, whose agreed words rest on its words\./);
  assert.match(run(root, "survey", "--view", "storyboard", "!keep_my_account").stdout.replace(/\n\s+/g, " "), /If its words are changed, the human must agree again to 1 intent: \[keep_my_account\] itself\./);
  // A decision's own view says nothing of rewording a story.
  assert.doesNotMatch(run(root, "survey", "--view", "storyboard", "!paid_once").stdout, /must agree again/);
  // The count is what review then asks: everything agreed, the story reworded.
  const map = files["pal/_map.pal"].replace("!! [keep_my_account] {categories: accounts}\n   A customer keeps one account that only they can use.\n\n", "");
  const agreed = repository(t, { ...files, "pal/_map.pal": map });
  const recorded = run(agreed, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr + recorded.stdout);
  assert.match(run(agreed, "survey", "--view", "storyboard", "!pay_once_rule").stdout.replace(/\n\s+/g, " "), /must agree again to 2 intents/);
  write(agreed, { "pal/_map.pal": map.replace("Payment code enforces paid_once.", "A customer is never charged twice for one order.") });
  assert.match(run(agreed, "review", ".").stdout, /Open items: 2 for the human, on intents \[pay_once_rule\] \(wording changed\) and \[paid_once\] \(what it serves changed\)/);
  // At most two other stories by name, then a count.
  assert.deepEqual(storyFactLines({ onlyDecisions: 3, alsoBeneath: ["a", "b", "c"] }), ["no feature serves it: 3 decisions serve it directly", "every decision beneath it is also beneath [a], [b] and 1 more"]);
  assert.deepEqual(storyFactLines({ alsoBeneath: ["a", "b"] }), ["every decision beneath it is also beneath [a] and [b]"]);
  assert.deepEqual(storyFactLines({}), []);
});

test("storyboard: STAND ALONE names the decisions with their places, five at most, and says which command lists them all", (t) => {
  const few = run(repository(t, STORYBOARD), "survey", "--view", "storyboard").stdout;
  // Each with its state words (why it is open) and its sentence, as a decision row of a story has them.
  assert.match(few, /\nSTAND ALONE {2}1 decision serves nothing and nothing serves it\n {2}pal\/_map\.pal:7 {2}\[site_up\]\n {4}proposed, no proof case, open for you: its code not assessed yet, open for the human: new intent\n {4}“the site answers a health check”\n/);
  assert.match(few, /List \(every decision, one line each\): pal-cli decisions\n/);
  const extra = Array.from({ length: 6 }, (_, index) => `!! [rule_${index + 1}] rule ${index + 1} holds\n`).join("\n");
  const root = repository(t, { ...STORYBOARD, "pal/backend/extra/_map.pal": extra });
  const many = run(root, "survey", "--view", "storyboard").stdout;
  assert.match(many, /\nSTAND ALONE {2}7 decisions serve nothing and nothing serves them\n {2}pal\/_map\.pal:7 {2}\[site_up\]\n(?: {4}[^\n]*\n)+ {2}pal\/backend\/extra\/_map\.pal:1 {2}\[rule_1\]\n(?: {4}[^\n]*\n)+(?: {2}pal\/backend\/extra\/_map\.pal:\d {2}\[rule_\d\]\n(?: {4}[^\n]*\n)+){3} {2}and 2 more\n/);
  assert.match(many, /\[rule_4\]\n {4}proposed, no proof case, open for you: break it down, open for the human: new intent\n {4}“rule 4 holds”\n/);
  assert.match(many, /List \(every decision that stands alone, with its place: the alone list of its JSON\):\s+pal-cli survey --view storyboard --json\n/);
  const model = view(root);
  assert.equal(model.alone.length, 7);
  assert.deepEqual(model.alone.at(-1), { slug: "rule_6", place: "pal/backend/extra/_map.pal:11", words: "rule 6 holds", states: ["proposed", "no proof case", "open: for you", "open: for the human"],
    openFor: { human: ["new intent"], you: ["break it down"] } });
  assert.equal(model.counts.standAlone, 7);
  // A filtered board lists no decision that stands alone.
  assert.ok(!("alone" in view(root, "--domain", "money")));
});

test("workflow/storyboard teaches stories that already exist: test each first, hang a failing one, say the cost, ask first", (t) => {
  const root = repository(t, STORYBOARD);
  const topic = run(root, "docs", "workflow/storyboard").stdout.replace(/\s+/g, " ");
  assert.match(topic, /READ THE WHOLE PROJECT FIRST: run all five before writing or changing any story\./);
  assert.match(topic, /STORIES THAT ALREADY EXIST: TEST EACH ONE BEFORE ANYTHING ELSE\. One that fails is not reworded in place/);
  assert.match(topic, /hang the old one under it with one \^\^ line, its words and file unchanged: it becomes a feature of that story/);
  assert.match(topic, /a rule that cuts across stories: hang it under each story it belongs to \(\^\^ \[a, b\]\), as a feature of each, never at the top\./);
  assert.match(topic, /"the human must agree again to N intents" \(it and each intent serving it directly\)/);
  assert.match(topic, /Keeping a wrong top to save the human a question is the wrong trade: propose the new top first, in business words/);
  assert.match(topic, /no feature serves it: 3 decisions serve it directly every decision beneath it is also beneath \[member_borrows_books\]/);
  const shape = run(root, "docs", "writing/storyboard").stdout.replace(/\s+/g, " ");
  assert.match(shape, /"no feature serves it: N decisions serve it directly" and "every decision beneath it is also beneath \[other\]"\. Neither is a fault/);
});

test("a reworded story whose old words held a name with digits (Auth0) reads no value from it: no changed-value notice", (t) => {
  assert.deepEqual(wordNumbers("the Auth0 state, RS256, flow_key2, 200ms, 7 days, 2fa, 1.5 hours").map(({ value }) => value), ["200", "7", "2", "1.5"]);
  const files = {
    ...STORYBOARD,
    "pal/_map.pal": STORYBOARD["pal/_map.pal"].replace("A customer buys what they need and pays for it once.", "A customer moves on only through one-time references (the Auth0 state, each flow_key); a reused one is refused."),
    "pal/backend/billing/_map.pal": "!! [refunds_handled]\n   A refund of 0 is never recorded.\n",
    "backend/app/shop/orders.py": `${STORYBOARD["backend/app/shop/orders.py"]}\n\ndef first_state(states):\n    state = states[0]\n    return state\n`,
  };
  const root = repository(t, files);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  write(root, { "pal/_map.pal": files["pal/_map.pal"].replace("A customer moves on only through one-time references (the Auth0 state, each flow_key); a reused one is refused.", "A customer's purchase cannot be replayed: each step works once; a reused step is refused.") });
  const status = run(root, "status").stdout;
  assert.match(status, /\[buy_what_i_need\] \(wording changed\)/);
  assert.doesNotMatch(status, /changed 0 to|still state 0/);
  // A value the words did state is still followed: the same story stating 3 steps, then 4.
  write(root, { "pal/_map.pal": files["pal/_map.pal"].replace("A customer moves on only through one-time references (the Auth0 state, each flow_key); a reused one is refused.", "A customer pays in at most 300 steps.") });
  write(root, { "backend/app/shop/orders.py": `${files["backend/app/shop/orders.py"]}\nMAX_STEPS = 300\n` });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  write(root, { "pal/_map.pal": files["pal/_map.pal"].replace("A customer moves on only through one-time references (the Auth0 state, each flow_key); a reused one is refused.", "A customer pays in at most 400 steps.") });
  assert.match(run(root, "status").stdout, /\[buy_what_i_need\] changed 300 to 400: the old value still appears at backend\/app\/shop\/orders\.py:\d+/);
});

test("storyboard: one story read in full prints every sentence whole; the whole board's rows stay as they are", (t) => {
  const long = "an order is paid at most once, however many times the customer presses the pay button";
  const files = {
    ...STORYBOARD,
    "backend/app/shop/orders.py": STORYBOARD["backend/app/shop/orders.py"].replace("an order is paid at most once", long),
    "pal/backend/shop/orders.pal": STORYBOARD["pal/backend/shop/orders.pal"].replace("an order is paid at most once", long),
  };
  const root = repository(t, files);
  const story = run(root, "survey", "--view", "storyboard", "!buy_what_i_need");
  assert.equal(story.code, 0, story.stderr);
  // The sentence whole, wrapped by the shared renderer under its row; no sentence cut anywhere in the story.
  assert.match(story.stdout.replace(/\n\s+/g, " "), new RegExp(`“${long.replace(/,/g, ",")}”`));
  assert.doesNotMatch(story.stdout, /…”/);
  // A decision's own view and the board (which draws no decision) are as before.
  assert.match(run(root, "survey", "--view", "storyboard", "!paid_once").stdout.replace(/\n\s+/g, " "), new RegExp(`“${long}”`));
});

test("storyboard: an open item on a row says why, in review's words; JSON gains openFor; the story's own wait is said in full", (t) => {
  const root = repository(t, STORYBOARD);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  write(root, {
    "pal/_map.pal": STORYBOARD["pal/_map.pal"].replace("pays for it once.", "pays for it once, by card or by transfer."),
    "pal/backend/_map.pal": "!! [checkout]\n   Paying for the cart takes the money once, by card.\n   ^^ [buy_what_i_need]\n",
  });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /\[buy_what_i_need\] \(wording changed\), \[checkout\] \(wording changed\)/);
  const story = run(root, "survey", "--view", "storyboard", "!buy_what_i_need").stdout;
  // The story's own and the feature's own wait, under their roll-up; the decision's reason on its row.
  assert.match(story, /\n {4}itself open for the human: wording changed\n/);
  assert.match(story, /\[checkout\]\n[^\n]*\n[^\n]*\n {6}itself open for the human: wording changed\n/);
  assert.match(story.replace(/\n\s+/g, " "), /1\.1 \[paid_once\][^“]*open for the human: an intent it serves was reworded/);
  assert.doesNotMatch(story, /open: for the human/);
  const nodes = view(root, "!buy_what_i_need").nodes as Json[];
  const node = (slug: string) => nodes.find((one) => one.id === `intent:${slug}`)!;
  // The states keep their words; the reasons are an addition.
  assert.ok(node("paid_once").states.includes("open: for the human"));
  assert.deepEqual(node("paid_once").openFor, { human: ["an intent it serves was reworded"] });
  assert.deepEqual(node("checkout").openFor, { human: ["wording changed"] });
  assert.deepEqual(node("buy_what_i_need").openFor, { human: ["wording changed"] });
  // The whole board says nothing more on a story's row.
  assert.doesNotMatch(run(root, "survey", "--view", "storyboard").stdout, /itself open/);
});

test("storyboard: its state words are explained once, those it printed only; none when it shows nothing", (t) => {
  const board = run(repository(t, STORYBOARD), "survey", "--view", "storyboard").stdout;
  const states = /\nSTATES {2}([\s\S]*?)\n\nLIMITS/.exec(board)?.[1] ?? "";
  assert.deepEqual(states.split("\n").map((line) => line.trim().split(":")[0]), ["proposed", "no proof case", "needs review", "open", "not broken down", "counts"]);
  assert.equal(board.match(/\nSTATES /g)?.length, 1);
  // Everything agreed and tested: those words, and not the ones it does not print.
  const root = repository(t, without(STORYBOARD, "pal/_map.pal"));
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  const agreed = run(root, "survey", "--view", "storyboard", "!refunds_handled").stdout;
  assert.match(agreed, /\nSTATES {2}agreed: the human agreed to its words[^\n]*\n {8}no proof case: [^\n]*\n {8}counts: [^\n]*\n\nLIMITS/);
  const bare = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "!! [site_up] the site answers\n", "backend/app/__init__.py": "" });
  const empty = run(bare, "survey", "--view", "storyboard");
  assert.match(empty.stdout, /there is nothing to show/, empty.stderr);
  assert.doesNotMatch(empty.stdout, /STATES/);
});

test("decisions: with serves links, its count line says what the intents are, as the storyboard counts them; none without", (t) => {
  // paid_once serves two features (a diamond): still one intent at one level, so the parts add up to the total.
  const root = repository(t, STORYBOARD);
  const list = run(root, "decisions").stdout;
  assert.match(list, /\n {2}9 intents in \d+ files \(2 stories, 3 features, 4 decisions\): /);
  assert.match(run(root, "survey", "--view", "storyboard").stdout, /2 stories, 3 features, 4 decisions;/);
  // A filter counts what it lists.
  assert.match(run(root, "decisions", "--domain", "money").stdout, /\n {2}1 intent in 1 file \(0 stories, 0 features, 1 decision\): /);
  const bare = repository(t, { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "!! [site_up] the site answers\n\n!! [site_down] the site says so\n", "backend/app/__init__.py": "" });
  const plain = run(bare, "decisions");
  assert.match(plain.stdout, /\n {2}2 intents in 1 file: /, plain.stderr);
});

test("a record an earlier reader wrote, with a value read from a name (0 of Auth0): set aside while the words hold the name; the files PAL does not scan are counted past three", (t) => {
  assert.deepEqual(nameDigits("the Auth0 state, RS256, 200ms, 7 days, flow_key2"), ["0", "256", "2"]);
  const words = "Paying for the cart takes the money once, through the Auth0 state of the session.";
  const files = {
    ...STORYBOARD,
    "pal/backend/_map.pal": `!! [checkout]\n   ${words}\n   ^^ [buy_what_i_need]\n`,
    "backend/app/shop/orders.py": `${STORYBOARD["backend/app/shop/orders.py"]}\n\ndef first_state(states):\n    state = states[0]\n    return state\n`,
    // Files no language reads under the source, each holding a 0 beside the word "state".
    ...Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`backend/app/templates/page_${index + 1}.html`, `<p data-state="0">state ${index}</p>\n`])),
  };
  const root = repository(t, files);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  // The record as an earlier reader wrote it: the 0 of "Auth0" (followed by the word "state") kept as a stated value.
  const record = join(root, "pal/backend/.pal-record");
  const stray = [valueHash("0"), valueHash("0 state"), valueHash("0 ")].sort().join(",");
  writeFileSync(record, readFileSync(record, "utf8").replace(/(\|checkout [^\n]*values=)\[\]/, `$1[${stray}]`));
  assert.ok(readFileSync(record, "utf8").includes(stray));
  // Its own words unchanged, what it serves reworded: the name is still there, so nothing is said of a 0.
  write(root, { "pal/_map.pal": STORYBOARD["pal/_map.pal"].replace("pays for it once.", "pays for it once, by card.") });
  const status = run(root, "status").stdout;
  assert.match(status, /\[checkout\] \(what it serves changed\)|\[checkout\]/);
  assert.doesNotMatch(status, /changed 0 to|still state 0/);
  // Reworded, still naming Auth0: nothing either.
  write(root, { "pal/backend/_map.pal": `!! [checkout]\n   Paying for the cart takes the money once, through the Auth0 session.\n   ^^ [buy_what_i_need]\n` });
  assert.doesNotMatch(run(root, "status").stdout, /changed 0 to|still state 0/);
  // Reworded without the name: the record holds no words to tell its 0 from a stated one, so the notice stays; the files
  // PAL does not scan are named three at most, the rest counted.
  write(root, { "pal/backend/_map.pal": "!! [checkout]\n   Paying for the cart takes the money once.\n   ^^ [buy_what_i_need]\n" });
  const dropped = run(root, "status").stdout;
  assert.match(dropped, /\[checkout\] changed 0 to other words: the old value also appears in files PAL does not scan: backend\/app\/templates\/page_1\.html:1, backend\/app\/templates\/page_2\.html:1, backend\/app\/templates\/page_3\.html:1 and 2 more files\. /);
});

test("a question about one business area or one story has a front door: workflow/start, workflow/reporting and status's last step", (t) => {
  const root = repository(t, STORYBOARD);
  for (const topic of ["workflow/start", "workflow/reporting"]) {
    const text = run(root, "docs", topic).stdout.replace(/\s+/g, " ");
    assert.match(text, /A question about one business area or one story[^.]*pal-cli glossary[^.]*pal-cli decisions --domain <name>[^.]*pal-cli survey --view storyboard/, topic);
  }
  // With a glossary, status ends its Next step with one business area's intents; without one, nothing.
  const status = run(root, "status").stdout;
  assert.match(status, /\n {2}List \(one business area's intents; the areas: pal-cli glossary\): pal-cli decisions --domain shop\n$/);
  const unfiled = run(repository(t, without(STORYBOARD, "pal/_categories.pal", "pal/_domains.pal", "pal/_entities.pal")), "status").stdout;
  assert.doesNotMatch(unfiled, /--domain/);
});

test("workflow/storyboard: a feature whose words name routes, vendors or tokens keeps them while it is hung", (t) => {
  const topic = run(repository(t, STORYBOARD), "docs", "workflow/storyboard").stdout.replace(/\s+/g, " ");
  assert.match(topic, /A feature whose words name routes, vendors or tokens keeps its words while you hang it: rewording it is a later, separate question for the human, costed the same way \('!<feature>'\)\./);
});

test("storyboard: a story read in full explains its row words and the notes it prints, says who you is, and uses no word of PAL's own", (t) => {
  const pay = STORYBOARD["backend/app/shop/orders.py"].replace("    # pal-intent: paid_once", "    # pal-note: [doubt] A second payment is refused, not refunded.\n    # pal-intent: paid_once")
    .replace("        raise ValueError(\"paid\")", "        # pal-note: [missing-test] No test pays an order twice.\n        # pal-note: [retries] A retried payment comes back here.\n        raise ValueError(\"paid\")");
  const root = repository(t, { ...STORYBOARD, "backend/app/shop/orders.py": pay });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  write(root, { "backend/app/shop/orders.py": pay.replace("raise ValueError(\"paid\")", "raise ValueError(\"already paid\")") });
  // As printed: each STATES line is one line of the page.
  const story = run(root, "survey", "--view", "storyboard", "!buy_what_i_need").raw;
  assert.match(story, /code changed/);
  const states = (/\nSTATES {2}([\s\S]*?)\n\nLIMITS/.exec(story)?.[1] ?? "").split("\n");
  const words = states.map((line) => line.trim().split(": ")[0]);
  for (const word of ["agreed", "code changed", "no proof case", "open", "[doubt]", "[missing-test]"]) assert.ok(words.includes(word), `${word}: ${words.join(" | ")}`);
  assert.match(story, /\n {8}code changed: its marked code changed since the human agreed to it\n/);
  assert.match(story, /\n {8}no proof case: none of its cases \(the examples it lists\) has a test tagged with it\n/);
  assert.match(story, /\n {8}open: an item waits for the human or for you, the agent working here; why follows the colon\n/);
  assert.match(story, /\n {8}\[doubt\]: an agent's note in the code beside it: behavior that may be unintended\n/);
  assert.match(story, /\n {8}\[missing-test\]: an agent's note in the code beside it: what no test proves yet\n/);
  assert.match(story, /\nSTATES {2}agreed: the human agreed to its words; on a story or feature: all agreed, not all tested\n/);
  // Any other kind of note, once, in general words; the counts: which split the decisions, which overlap.
  assert.match(story, /\n {8}\[<kind>\]: any other note an agent left in the code beside it, of that kind\n/);
  assert.match(story, /\n {8}counts: tested, agreed \(not all tested\) and proposed sum to its decisions; others overlap\n/);
  // The story's line totals the decisions with no proof case, the rows' own word; the JSON says it by addition.
  assert.match(story, /\n {4}open · 2 decisions: 2 agreed, 1 open for you, 2 with no proof case · 1 doubt\n/);
  assert.equal(view(root, "!buy_what_i_need").nodes.find((node: Json) => node.id === "intent:buy_what_i_need").rollup.noProof, 2);
  // One line each, and no word of PAL's own.
  assert.ok(states.every((line) => /^(?:STATES {2}| {8})\S/.test(line) || line === states[0]), states.join("\n"));
  assert.doesNotMatch(story, /roll-up/);
  // A word in the project's own sentences or note text is no state: the doubt's words say "refunded", not a state.
  const board = run(repository(t, STORYBOARD), "survey", "--view", "storyboard").stdout;
  assert.doesNotMatch(board, /\[doubt\]:|\[missing-test\]:|code changed:/);
});
