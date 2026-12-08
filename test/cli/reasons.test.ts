import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { format } from "../../src/parser/format.js";
import { parse } from "../../src/parser/parser.js";
import { repository, write } from "../repository.js";
import { run } from "./run.js";

// The example agreed with the user (2026-11-27): a rule's reason sits in another folder, and that reason's reason
// at the source root. The folder says where a rule applies; the ^^ line says why it exists.
const witness = {
  "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\ntests = ["tests/**/*.py"]\n',
  "app/__init__.py": "",
  "app/witness/__init__.py": 'RELATIVES = {"parent", "sibling", "child", "first_cousin"}\n',
  "app/services/__init__.py": "",
  "app/services/user/__init__.py": "",
  "app/services/user/witness.py": "from app.witness import RELATIVES\n\n\n" +
    "def add_witness(statement, witness, relation):\n" +
    "    # pal-intent: blood_relative_witness A user cannot bring a witness who is a blood relative.\n" +
    "    if relation in RELATIVES:\n" +
    "        raise ValueError(\"A blood relative cannot witness this statement\")\n" +
    "    statement.witnesses.append(witness)\n" +
    "    return statement\n",
  "tests/test_witness.py": "import pytest\nfrom app.services.user.witness import add_witness\n\n\n" +
    "# pal-proof: blood_relative_witness/first_cousin a first cousin is refused\n" +
    "def test_first_cousin_refused():\n    with pytest.raises(ValueError):\n        add_witness(object(), \"w\", \"first_cousin\")\n",
  "pal/app/_map.pal": "!! [community_trust] People must trust the procedures of the system; it has legitimacy checks and boundaries.\n",
  "pal/app/witness/_map.pal": "!! [witness_legitimacy]\n" +
    "   For people to trust a statement, the user brings someone other than a close relative or sibling.\n" +
    "   ^^ [community_trust]\n",
  "pal/app/services/user/witness.pal": "routine add_witness(statement, witness, relation)\n" +
    "  !! [blood_relative_witness] A user cannot bring a witness who is a blood relative.\n" +
    "     ^^ [witness_legitimacy]\n" +
    "     ?? [first_cousin] a first cousin is refused\n",
};

test("a ^^ line: reasons in order, after the text and before the cases; fmt keeps a short list on one line and splits a long one", () => {
  const source = "!! [blood_relative_witness] A user cannot bring a witness who is a blood relative.\n" +
    "   ^^ [witness_legitimacy,another_one ,  third_one]\n   ?? [first_cousin] a first cousin is refused\n";
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const intent = parsed.file.items[0]!;
  assert.equal(intent.type, "intent");
  assert.deepEqual(intent.type === "intent" && intent.reasons?.map(({ slug, pos }) => [slug, pos.line, pos.col]), [["witness_legitimacy", 2, 8], ["another_one", 2, 27], ["third_one", 2, 42]]);
  const short = format(source);
  assert.ok(short.ok);
  assert.equal(short.text, "!! [blood_relative_witness] A user cannot bring a witness who is a blood relative.\n" +
    "   ^^ [witness_legitimacy, another_one, third_one]\n   ?? [first_cousin] a first cousin is refused\n");

  const long = format("!! [rule] text\n   ^^ [witness_legitimacy_of_every_statement, another_long_reason_for_the_rule, third_reason_for_it_here]\n");
  assert.ok(long.ok);
  assert.equal(long.text, "!! [rule] text\n   ^^ [witness_legitimacy_of_every_statement]\n   ^^ [another_long_reason_for_the_rule]\n   ^^ [third_reason_for_it_here]\n");
  // And back: several ^^ lines that fit join into one.
  const joined = format("!! [rule] text\n   ^^ [a]\n   ^^ [b]\n");
  assert.ok(joined.ok);
  assert.equal(joined.text, "!! [rule] text\n   ^^ [a, b]\n");

  // No ^^ line: no reasons in the tree, so a project without one parses and fingerprints as before.
  const plain = parse("!! [rule] text\n   ?? [a] one\n").file.items[0]!;
  assert.ok(plain.type === "intent" && !("reasons" in plain));
});

test("a ^^ line in the wrong place, malformed, or naming a slug twice is an error", () => {
  const code = (source: string) => parse(source).diagnostics.map(({ code }) => code);
  assert.deepEqual(code("!! [x] text\n   ?? [c] a case\n   ^^ [a]\n"), ["E119"]);
  assert.deepEqual(code("!! [x] text\n   ^^ [a, a]\n"), ["E119"]);
  assert.deepEqual(code("!! [x] text\n   ^^ [a] the reason's words\n"), ["E119"]);
  assert.deepEqual(code("!! [x] text\n   ^^ a\n"), ["E119"]);
  assert.deepEqual(code("!! [x] text\n   ^^ [Not_a_slug]\n"), ["E105"]);
  assert.deepEqual(code("!! [x] text\n   ^^ [a]\n   more text\n"), ["E119"]);
  assert.deepEqual(code("^^ [a]\n"), ["E106"]);
});

test("the witness chain: no unplaced item for the two upper decisions, the chain at the code, the rules under a decision", (t) => {
  const root = repository(t, witness);
  const status = run(root, "status");
  assert.equal(status.code, 0, status.stdout + status.stderr);
  assert.doesNotMatch(status.stdout, /intent_unplaced|E401|E501|E209/);
  assert.doesNotMatch(status.stdout, /no proof case/, "a decision rules exist because of needs no test of its own");

  const context = run(root, "context", "app/services/user/witness.py:6").stdout;
  // A decision marked nowhere is background at the code: one line names it; REASONS gives its words and its rules.
  assert.match(context, /1 intent served by others, no marker needed; those the intents here serve\s+are under SERVES\n/);
  assert.doesNotMatch(context, /\[community_trust\] served by 1 intent {3}People must trust/);
  assert.match(context, new RegExp([
    "SERVES  \\[blood_relative_witness\\] serves, nearest first:",
    " {10}\\[witness_legitimacy\\] “For people to trust a statement, the user brings someone other than a close relative or sibling\\.” at pal/app/witness/_map\\.pal:1 · served by 1 intent(?:\\n {12}| )List \\(the intents that serve it\\): pal-cli decisions '!witness_legitimacy' --details",
    " {10}\\[community_trust\\] “People must trust the procedures of the system; it has legitimacy checks and boundaries\\.” at pal/app/_map\\.pal:1 \\(what \\[witness_legitimacy\\] serves\\) · served by 2 intents",
    " {12}List \\(the intents that serve it\\): pal-cli decisions '!community_trust' --details",
  ].join("\n")));
  const bundle = run(root, "context", "app/services/user/witness.py:6", "--json").json as { reasons: { slug: string; chain: { slug: string; depth: number; under: number }[] }[] };
  assert.deepEqual(bundle.reasons.map(({ slug, chain }) => [slug, chain.map((link) => `${link.slug}:${link.depth}:${link.under}`)]), [["blood_relative_witness", ["witness_legitimacy:1:1", "community_trust:2:2"]]]);

  const glance = run(root, "decisions").stdout;
  assert.match(glance, /3 intents in 3 files \(0 stories, 2 features, 1 decision\): 3 proposed, 0 with no proof case, 0 with a doubt/);
  assert.match(glance, /:\d+ +\[community_trust\] +served by 1 intent, proposed\n +“People must trust/);
  assert.match(run(root, "decisions", "!blood_relative_witness").stdout,
    /Serves, nearest first:\n {6}\[witness_legitimacy\] “For people[^\n]* at pal\/app\/witness\/_map\.pal:1 · served by 1 intent\n {8}List \(the intents that serve it\): pal-cli decisions '!witness_legitimacy' --details\n {6}\[community_trust\] “People must[^\n]* at pal\/app\/_map\.pal:1 \(what \[witness_legitimacy\] serves\) · served by 2 intents\n {8}List \(the intents that serve it\): pal-cli decisions '!community_trust' --details\n/);
  assert.match(run(root, "decisions", "!community_trust").stdout, /Served by: 2: \[witness_legitimacy\], \[blood_relative_witness\]\.[\s\S]*pal-cli decisions '!community_trust' --details/);
  assert.match(run(root, "decisions", "!community_trust", "--details").stdout, new RegExp([
    "Served by:",
    " {6}\\[witness_legitimacy\\] “For people[^\\n]*” · not marked, held by the intents that serve it",
    " {6}\\[blood_relative_witness\\] “A user cannot[^\\n]*” · marked at app/services/user/witness\\.py:6-7 \\(serves \\[witness_legitimacy\\]\\)",
  ].join("\n")));

  // A rule with neither a marker nor a rule under it stays unplaced.
  write(root, { "pal/app/witness/_map.pal": `${witness["pal/app/witness/_map.pal"]}!! [statement_signed] Every statement is signed by its author.\n` });
  assert.match(run(root, "status").stdout, /intent_unplaced · Break it down: write the intents that serve it, each with \^\^ \[statement_signed\] under it; or place pal-intent: statement_signed/);
});

test("decisions --json: each rule names its reasons, its PAL block, every marked place, its cases with their tests, its source and its open items", (t) => {
  const root = repository(t, {
    ...witness,
    // A second place for the rule, so every place is listed, not only the first.
    "app/services/user/witness.py": `${witness["app/services/user/witness.py"]}\n\ndef check_witness(relation):\n` +
      "    # pal-intent: blood_relative_witness A user cannot bring a witness who is a blood relative.\n    return relation not in RELATIVES\n",
  });
  type Rule = { slug: string; under?: number; source: string | null; pal: unknown; reasons: string[]; places: unknown[]; cases: unknown[];
    open: { human: number; agent: number; implement: number }; more: number };
  type Item = { id: string; active: boolean; closableBy: string | null };
  const json = run(root, "decisions", "--json").json as { rules: Rule[]; report: { roots: { slug?: string; primary: string[] }[]; items: Item[] } };
  const rule = (slug: string) => json.rules.find((one) => one.slug === slug)!;
  const leaf = rule("blood_relative_witness");
  assert.deepEqual(leaf.reasons, ["witness_legitimacy"]);
  assert.deepEqual(leaf.pal, { path: "pal/app/services/user/witness.pal", line: 2, endLine: 4 }, "the head line through its ^^ and ?? lines");
  assert.deepEqual(leaf.places, [{ path: "app/services/user/witness.py", line: 5, endLine: 7 }, { path: "app/services/user/witness.py", line: 13, endLine: 14 }]);
  assert.equal(leaf.more, leaf.places.length - 1);
  assert.deepEqual(leaf.cases, [{ name: "first_cousin", text: "a first cousin is refused", pal: { path: "pal/app/services/user/witness.pal", line: 4, endLine: 4 },
    tests: [{ file: "tests/test_witness.py", test: "test_first_cousin_refused", line: 5, endLine: 6 }] }]);
  assert.equal(leaf.source, "app");
  const middle = rule("witness_legitimacy");
  assert.deepEqual([middle.reasons, middle.under, middle.places, middle.cases, middle.pal], [["community_trust"], 1, [], [], { path: "pal/app/witness/_map.pal", line: 1, endLine: 3 }]);
  const top = rule("community_trust");
  assert.deepEqual([top.reasons, top.under, top.source], [[], 1, "app"], "one rule names it directly");
  // Open items per rule, by who closes them: the active items of the report's roots of that rule.
  for (const one of json.rules) {
    const items = json.report.roots.filter(({ slug }) => slug === one.slug).flatMap(({ primary }) => primary)
      .map((id) => json.report.items.find((item) => item.id === id)!).filter(({ active }) => active);
    const by = (owner: string | null) => items.filter(({ closableBy }) => closableBy === owner).length;
    assert.deepEqual(one.open, { human: by("human"), agent: by("agent"), implement: by(null) }, one.slug);
  }
  assert.equal(leaf.open.human, 1, "its wording waits for the human");
  assert.ok(leaf.open.agent > 0, "and its code waits for the agent");
  // A rule written at the project's root and marked nowhere has no source.
  write(root, { "pal/_map.pal": "!! [root_rule] Something the whole project keeps.\n" });
  const rooted = (run(root, "decisions", "--json").json as { rules: Rule[] }).rules.find(({ slug }) => slug === "root_rule");
  assert.deepEqual([rooted?.source, rooted?.places, rooted?.pal], [null, [], { path: "pal/_map.pal", line: 1, endLine: 1 }]);
});

test("at a rule's code, each reason names how many rules sit under it and the command that lists them, the sibling rules a change of that reason asks about", (t) => {
  const root = repository(t, {
    ...witness,
    "app/services/user/author.py": "def add_author_witness(statement, witness):\n" +
      "    # pal-intent: author_not_witness The author of a statement cannot also witness it.\n" +
      "    if witness == statement.author:\n" +
      "        raise ValueError(\"The author cannot witness this statement\")\n" +
      "    return statement\n",
    "pal/app/services/user/author.pal": "routine add_author_witness(statement, witness)\n" +
      "  !! [author_not_witness] The author of a statement cannot also witness it.\n" +
      "     ^^ [witness_legitimacy]\n",
  });
  const context = run(root, "context", "app/services/user/witness.py:6").stdout;
  assert.match(context, /\[witness_legitimacy\] “For people[^\n]* at [^\n]* · served by 2 intents\s+List \(the intents that serve it\): pal-cli decisions '!witness_legitimacy' --details\n/);
  assert.match(context, /\[community_trust\] “People must[^\n]* at [^\n]*\(what \[witness_legitimacy\] serves\) · served by 3 intents\n\s+List \(the intents that serve it\): pal-cli decisions '!community_trust' --details\n/);
  // The command it names lists the sibling, with where it is enforced: the fact the line points to.
  const under = run(root, "decisions", "!witness_legitimacy", "--details").stdout;
  assert.match(under, /Served by:\n/);
  assert.match(under, /\n {6}\[blood_relative_witness\][^\n]*marked at app\/services\/user\/witness\.py:6/);
  assert.match(under, /\n {6}\[author_not_witness\][^\n]*marked at app\/services\/user\/author\.py:3/);
  // A rule with no reason prints no REASONS row.
  assert.doesNotMatch(run(root, "context", "app/services/user/author.py:3").stdout, /serve it\): pal-cli decisions '!author_not_witness'/);
});

test("a reworded reason opens one item on each rule that names it, and agreeing that rule closes it", (t) => {
  const root = repository(t, witness);
  assert.equal(run(root, "approve", ".").code, 0);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  assert.match(run(root, "status").stdout, /Map and code agree; no open items in this scope\n/);
  // The record keeps fingerprints only; the PAL file keeps only what a human reads.
  assert.equal(readFileSync(join(root, "pal/app/services/user/witness.pal"), "utf8"), witness["pal/app/services/user/witness.pal"]);

  write(root, { "pal/app/witness/_map.pal": witness["pal/app/witness/_map.pal"].replace("close relative or sibling", "close relative, a sibling or a cousin") });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Open items: 2 for the human, on intents \[blood_relative_witness\][^;\n]* and \[witness_legitimacy\]/);
  assert.doesNotMatch(review, /community_trust/, "a reason's own reason is untouched by the rewording");
  assert.match(review, /An intent this one serves was reworded: ask the human whether it still holds under the new words of \[witness_legitimacy\]; agreeing it \(approve '!blood_relative_witness' --record\) closes this\n {2}Intent \[blood_relative_witness\]/);
  assert.doesNotMatch(run(root, "status").stdout, /shares wording/, "a rule and its reason share words by design");
  const preview = run(root, "approve", "!blood_relative_witness").stdout;
  assert.match(preview, /Changes: \[witness_legitimacy\], which it serves, was reworded\n/);
  assert.match(preview, /Serves \[witness_legitimacy\] “For people to trust a statement, the user brings someone other than a close relative, a sibling or a cousin\./);

  assert.equal(run(root, "approve", "!blood_relative_witness", "--record").code, 0);
  assert.match(run(root, "review", ".").stdout, /Open items: 1 for the human, on intent \[witness_legitimacy\]/);
  assert.equal(run(root, "approve", "!witness_legitimacy", "--record").code, 0);
  assert.match(run(root, "status").stdout, /Map and code agree; no open items in this scope\n/);
});

test("reasons are checked: a slug no rule has, a rule's own slug, a cycle (E209)", (t) => {
  const root = repository(t, {
    ...witness,
    "pal/app/_map.pal": "!! [community_trust] People must trust the procedures.\n   ^^ [blood_relative_witness]\n",
    "pal/app/services/user/witness.pal": witness["pal/app/services/user/witness.pal"].replace("^^ [witness_legitimacy]", "^^ [witness_legitimacy, family_law, blood_relative_witness]"),
  });
  const out = run(root, "status").stdout;
  assert.match(out, /witness\.pal:3 {2}`family_law` is the slug of no intent\. Write that as its own intent `!! \[family_law\]`, or correct the slug/);
  assert.match(out, /witness\.pal:3 {2}`\[blood_relative_witness\]` serves itself/);
  // A cycle is one error, at its first rule.
  assert.match(out, /E209 [^\n]*\n[\s\S]*What it serves leads back to it: \[community_trust\] -> \[blood_relative_witness\] -> \[witness_legitimacy\] -> \[community_trust\]/);
  assert.equal(out.match(/leads back to it/g)?.length, 1);
});

test("capture keeps a rule's ^^ line when it rewrites the PAL file", (t) => {
  const root = repository(t, witness);
  write(root, { "app/services/user/witness.py": witness["app/services/user/witness.py"].replace("is a blood relative.", "is a blood relative or a spouse.") });
  const preview = run(root, "capture", "app/services/user/witness.py", "--json");
  const applied = run(root, "capture", "app/services/user/witness.py", "--apply", "--snapshot", (preview.json as { snapshot: string }).snapshot);
  assert.equal(applied.code, 0, applied.stdout + applied.stderr);
  assert.equal(readFileSync(join(root, "pal/app/services/user/witness.pal"), "utf8"), "routine add_witness(statement, witness, relation)\n" +
    "  !! [blood_relative_witness] A user cannot bring a witness who is a blood relative or a spouse.\n" +
    "     ^^ [witness_legitimacy]\n" +
    "     ?? [first_cousin] a first cousin is refused\n");
});

test("capture names a new rule written beside rules that name their reasons, and proposes no link", (t) => {
  const root = repository(t, witness);
  write(root, { "app/services/user/witness.py": `${witness["app/services/user/witness.py"]}\n\ndef remove_witness(statement, witness, author):\n` +
    "    # pal-intent: author_removes_witness Only the statement's author removes a witness.\n" +
    "    if author != statement.author:\n        raise ValueError(\"Only the author\")\n    statement.witnesses.remove(witness)\n" });
  const out = run(root, "capture", "app/services/user/witness.py");
  assert.match(out.stdout, /\[author_removes_witness\] is a new intent in pal\/app\/services\/user\/witness\.pal, where \[blood_relative_witness\] \^\^ \[witness_legitimacy\]: to say it serves an intent already in PAL, write \^\^ \[that_slug\] under its !! line after apply \(pal-cli docs writing\/intents\)\./);
  assert.doesNotMatch(out.stdout, /\+\s+\^\^/, "the draft itself carries no reason");
});
