import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { impactFixture } from "../impact-fixture.js";
import { git, recordOnDisk, recordPaths, repository, write } from "../repository.js";
import { runPublic, runRaw as cli } from "./run.js";

test("a PAL-only rename pairs with the marker it left behind, with no local mapping state", (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  assert.equal(cli(root, "status").code, 0);
  assert.ok(!existsSync(join(root, "pal-record.json")));
  assert.deepEqual(recordPaths(root), []);
  for (const command of ["status", "review"]) {
    const details = cli(root, command, "--details", "--json");
    assert.equal(details.code, 0, details.stderr);
    const report = details.json as { changeGroups: unknown[]; counts: { review: number; proposed: number } };
    assert.deepEqual(report.changeGroups, []);
    assert.ok(report.counts.review && report.counts.proposed);
    // No source body; the rule's words once, as its root's `text` (the editor names a rule by them).
    assert.doesNotMatch(details.stdout, /shareTask\(todo\)/);
    assert.equal(details.stdout.split("sharing opens a native sheet").length - 1, 1);
    assert.match(details.stdout, /"slug":"share_todo","text":"sharing opens a native sheet"/);
  }
  write(root, { "pal/web/App.vue.pal": fixture["pal/web/App.vue.pal"]!.replace("share_todo", "share_task") });
  const summary = cli(root, "status");
  assert.match(summary.stdout, /PAL found the existing enforcement marker under a different slug/);
  assert.match(summary.stdout, /marker_slug_mismatch · Update the existing enforcement marker/);
  assert.match(summary.stdout, /E402/);
  const review = cli(root, "review", "!share_todo", "--details");
  assert.equal(review.code, 0, review.stderr);
  assert.match(review.stdout, /Intent slug mismatch · PAL \[share_task\] → code marker \[share_todo\]/);
  assert.match(review.stdout, /still uses share_todo/);
  assert.ok(!existsSync(join(root, ".pal/bindings.json")));
});

test("an open fill accepts edits and a lost anchored boundary is a current finding", (t) => {
  const file = "src/calc.py";
  const original = "def calc(x):\n    # pal-anchor: first\n    x = x + 1\n    # pal-anchor: last\n    return x * 2\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\n',
    "pal/app/calc.pal": "routine calc(x)\n  return x|&first|...|&last\n",
    [file]: original,
  });
  const read = () => {
    const result = cli(root, "status", "--json");
    assert.equal(result.code, 0, result.stderr);
    return result.json as { changeGroups: unknown[]; counts: { implement: number } };
  };
  assert.deepEqual(read().changeGroups, []);
  assert.equal(read().counts.implement, 0);
  write(root, { [file]: original.replace("    # pal-anchor: last", "    x = x - 1\n    # pal-anchor: last") });
  assert.equal(read().counts.implement, 0);
  write(root, { [file]: original.replace("    # pal-anchor: last\n", "") });
  assert.ok(read().counts.implement > 0);
  write(root, { [file]: original });
  assert.equal(read().counts.implement, 0);
  assert.equal(cli(root, "audit", "--base", "HEAD").code, 2);
  git(root, "init", "-q");
  git(root, "add", "pal.toml", "pal", "src");
  git(root, "commit", "-qm", "Original locations");
  assert.equal(cli(root, "audit", "--base", "HEAD").code, 0);
});

test("assessed enforcement that changes under an unchanged contract starts at its intent", (t) => {
  const file = "src/calc.py";
  const source = "def calc(x):\n    # pal-intent: add increase the value\n    return x + 1\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\n',
    "pal/app/calc.pal": "routine calc(x)\n  !! [add] increase the value\n",
    [file]: source,
  });
  const baseline = cli(root, "review", "!add", "--json");
  const selections = (baseline.json as { codeEvidence: { id: string }[] }).codeEvidence;
  assert.ok(selections.length);
  const resolve = (ids: { id: string }[]) => cli(root, "review", "resolve", "!add",
    ...ids.flatMap(({ id }) => ["--select", id]), "--disposition", "preserved", "--rationale", "Inspected the behavior.");
  assert.equal(resolve(selections).code, 0);
  write(root, { [file]: source.replace("x + 1", "1 + x") });
  const status = cli(root, "review");
  assert.match(status.stdout, /Code edited · markers still match PAL \(behavior unchecked\)/);
  assert.match(status.stdout, /Intent \[add\][^\n]*edited, markers aligned/);
  // The record keeps no code: details name where the code is now and that Git holds the earlier text.
  const review = cli(root, "review", "!add", "--details", "--json");
  assert.doesNotMatch(review.stdout, /return x \+ 1/);
  assert.match(cli(root, "review", "!add", "--details").stdout, /changed since its last review, now src\/calc\.py:\d+[\s\S]*The record keeps fingerprints, not code\./);
  type Evidence = { id: string; select: string };
  const originalEvidence = (review.json as { codeEvidence: Evidence[] }).codeEvidence;
  assert.ok(originalEvidence.length);
  write(root, { [file]: "\n" + source.replace("x + 1", "1 + x") });
  const shifted = cli(root, "review", "!add", "--details", "--json").json as { codeEvidence: Evidence[] };
  assert.deepEqual(shifted.codeEvidence.map(({ select }) => select), originalEvidence.map(({ select }) => select));
  assert.doesNotMatch(recordOnDisk(root), /locations|x \+ 1/);
  write(root, { [file]: source.replace("x + 1", "x + 2") });
  assert.equal(resolve(originalEvidence.map(({ select }) => ({ id: select }))).code, 2);
  write(root, { [file]: "\n" + source.replace("x + 1", "1 + x") });
  assert.equal(resolve(originalEvidence.map(({ select }) => ({ id: select }))).code, 0);
  assert.doesNotMatch(cli(root, "status").stdout, /starting point/);
});

test("agent wording escalation is exact, survives restart and never changes agreement", (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  const read = () => {
    const result = cli(root, "review", "!share_todo", "--json");
    assert.equal(result.code, 0, result.stderr);
    return (result.json as { wordingAssessments: { id: string; wording: string }[] }).wordingAssessments[0]!;
  };
  const proposal = read();
  const args = ["review", "resolve", "!share_todo", "--select", proposal.id, "--disposition", "needs-human-review", "--rationale", "The wording describes a new behavior."];
  assert.equal(cli(root, ...args).code, 0);
  assert.equal(read().wording, "needs-human-review");
  const escalated = runPublic(root, "status", "!share_todo");
  assert.match(escalated.stdout, /Open items[^:\n]*: 1 for the human/);
  const human = runPublic(root, "review", "!share_todo");
  assert.match(human.stdout, /Open items[^:\n]*: 1 for the human/);
  assert.match(human.stdout, /referred to the human: The wording describes a new behavior\./);
  assert.match(human.stdout, /pal-cli approve '!share_todo'/);
  // Nothing agreed: no rule line.
  assert.doesNotMatch(recordOnDisk(root), /^rule /m);
  assert.equal(cli(root, "approve", "preview", "!share_todo", "--name", "review-wording").code, 0);
  assert.equal(cli(root, "approve", "record", "review-wording").code, 0);
  const result = cli(root, "review", "!share_todo", "--json");
  assert.deepEqual((result.json as { proposedDecisions: unknown[] }).proposedDecisions, []);
  assert.equal(cli(root, ...args).code, 2);
});

test("stale local mapping state is neither read nor rewritten", (t) => {
  const root = repository(t, impactFixture());
  const fresh = cli(root, "status", "--json");
  assert.equal((fresh.json as { history?: unknown }).history, undefined);
  const path = ".pal/bindings.json";
  for (const raw of ["{broken", '{"version":2}']) {
    write(root, { [path]: raw });
    const report = cli(root, "status", "--json");
    assert.equal(report.code, 0, report.stderr);
    assert.deepEqual(report.json, fresh.json);
    assert.equal(readFileSync(join(root, path), "utf8"), raw);
  }
});

test("an agent cannot close a wording: assessed is refused and the wording stays with the human until approved", (t) => {
  const root = repository(t, impactFixture());
  const scope = "!share_todo";
  const review = () => cli(root, "review", scope, "--json");
  const first = review().json as { wordingAssessments: { id: string; select: string }[]; proposedDecisions: unknown[] };
  const resolve = cli(root, "review", "resolve", scope, ...first.wordingAssessments.flatMap(({ id }) => ["--select", id]),
    "--disposition", "assessed", "--rationale", "The current wording matches the observed behavior.");
  assert.notEqual(resolve.code, 0);
  assert.match(resolve.stderr + resolve.stdout, /assessed is retired: an agent never closes a wording/);
  assert.equal((review().json as { proposedDecisions: unknown[] }).proposedDecisions.length, first.proposedDecisions.length);
  // Code dispositions on a wording say what the item is.
  const preserved = cli(root, "review", "resolve", scope, "--select", first.wordingAssessments[0]!.select, "--disposition", "preserved", "--rationale", "x");
  assert.match(preserved.stderr + preserved.stdout, /is a wording: the human agrees to it/);
  assert.equal(cli(root, "approve", "preview", scope, "--name", "human-wording").code, 0);
  assert.equal(cli(root, "approve", "record", "human-wording").code, 0);
});

test("a coordinated rename after approval reopens as one rename proposal and closes to clean status", (t) => {
  const pal = "pal/app/calc.pal";
  const file = "src/calc.py";
  const decision = "routine calc(x)\n  !! [add] increase the value\n";
  const source = "def calc(x):\n    # pal-intent: add increase the value\n    return x + 1\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\n',
    [pal]: decision,
    [file]: source,
  });
  assert.equal(cli(root, "approve", "preview", "!add", "--name", "original").code, 0);
  assert.equal(cli(root, "approve", "record", "original").code, 0);
  // Approving mapped wording also closes its current code as the agreed baseline.
  assert.deepEqual((cli(root, "review", "!add", "--json").json as { codeEvidence: unknown[] }).codeEvidence, []);
  const renamed = { [pal]: decision.replace("[add]", "[increment]"), [file]: source.replace(": add ", ": increment ") };
  write(root, renamed);
  assert.match(cli(root, "review", file).stdout, /Intent \[increment\]/);
  write(root, { [pal]: decision, [file]: source });
  assert.deepEqual((cli(root, "status", "--json").json as { counts: unknown }).counts, { implement: 0, review: 0, proposed: 0 });
  write(root, renamed);
  type Review = { codeEvidence: { id: string }[]; proposedDecisions: { key: string; label: string }[] };
  const open = cli(root, "review", "--details", "--json").json as Review;
  // The record pairs the removal and the addition into one rename proposal.
  assert.deepEqual(open.proposedDecisions.map(({ key, label }) => [JSON.parse(key)[3], label]),
    [["increment", "[add] renamed to [increment], wording unchanged"]]);
  assert.equal(open.codeEvidence.length, 2);
  // A copy without local state agrees on what is open.
  const copied = repository(t, Object.fromEntries(["pal.toml", pal, file, ...recordPaths(root)].map((path) => [path, readFileSync(join(root, path), "utf8")])));
  assert.deepEqual(cli(copied, "review", "--details", "--json").json, cli(root, "review", "--details", "--json").json);
  assert.equal(cli(root, "review", "resolve", ".", ...open.codeEvidence.flatMap(({ id }) => ["--select", id]),
    "--disposition", "preserved", "--rationale", "The renamed declaration and marker describe the same behavior.").code, 0);
  assert.equal(cli(root, "approve", "preview", ".", "--name", "rename").code, 0);
  assert.equal(cli(root, "approve", "record", "rename").code, 0);
  const result = cli(root, "status", "--json").json as { changeGroups: unknown[]; counts: unknown };
  assert.deepEqual(result.changeGroups, []);
  assert.deepEqual(result.counts, { implement: 0, review: 0, proposed: 0 });
});

test("deliberate removal of an agreed intent and its marker is closable review", (t) => {
  const pal = "pal/app/calc.pal";
  const code = "src/calc.py";
  const source = "def calc(x):\n    return x + 1\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\n',
    [pal]: "routine calc(x)\n  !! [add] increase the value\n",
    [code]: source.replace("    return", "    # pal-intent: add increase the value\n    return"),
  });
  assert.equal(cli(root, "approve", "preview", ".", "--name", "original").code, 0);
  assert.equal(cli(root, "approve", "record", "original").code, 0);
  assert.deepEqual((cli(root, "review", "--json").json as { codeEvidence: unknown[] }).codeEvidence, []);
  write(root, { [pal]: "routine calc(x)\n", [code]: source });
  const review = cli(root, "review", "--details", "--json");
  assert.equal(review.code, 0, review.stderr);
  const removed = review.json as { codeEvidence: { id: string }[]; proposedDecisions: { key: string }[] };
  assert.deepEqual(removed.proposedDecisions.map(({ key }) => JSON.parse(key)[3]), ["add"]);
  assert.equal(cli(root, "review", "resolve", ".", ...removed.codeEvidence.flatMap(({ id }) => ["--select", id]),
    "--disposition", "fixed", "--rationale", "The obsolete requirement and its marker were deliberately removed.").code, 0);
  assert.equal(cli(root, "approve", "preview", ".", "--name", "removal").code, 0);
  assert.equal(cli(root, "approve", "record", "removal").code, 0);
  assert.deepEqual((cli(root, "status", "--json").json as { counts: unknown }).counts, { implement: 0, review: 0, proposed: 0 });
});

test("focused review groups shared dependency evidence and retains each intent obligation", (t) => {
  const root = repository(t, impactFixture());
  const result = cli(root, "review", "src/share.js", "--details", "--json");
  assert.equal(result.code, 0, result.stderr);
  const { evidence } = result.json as { evidence: {
    category: string; primitive: string;
    related: { primitive: string; select: string; path: unknown[]; verify: string[][]; proof: { tests: { outcome: string }[] } }[];
  }[] };
  // The scope holds shareTask, and payload's call path runs through it: both helpers are listed once each.
  const helper = evidence.filter(({ category, primitive }) => category === "Dependency impact" && /shareTask/.test(primitive));
  assert.equal(helper.length, 1);
  assert.ok(evidence.some(({ category, primitive }) => category === "Dependency impact" && /payload/.test(primitive)));
  const obligations = helper[0]!.related;
  assert.deepEqual(obligations.map(({ primitive }) => primitive).sort(), ["retry_share", "share_todo"]);
  assert.equal(new Set(obligations.map(({ select }) => select)).size, 2);
  assert.ok(obligations.every(({ path }) => path.length));
  const share = obligations.find(({ primitive }) => primitive === "share_todo");
  assert.deepEqual(share?.verify, [["verify", "!share_todo/native"]]);
  assert.equal(share?.proof.tests[0]?.outcome, "unverified");
});

test("a line or symbol review excludes a sibling routine and its wording", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\n',
    "pal/app/calc.pal": "routine add(x)\n  !! [increment] increase the value\nroutine subtract(x)\n  !! [decrement] decrease the value\n",
    "src/calc.py": "def add(x):\n    # pal-intent: increment increase the value\n    return x + 1\n\ndef subtract(x):\n    # pal-intent: decrement decrease the value\n    return x - 1\n",
  });
  for (const scope of ["src/calc.py:3", "src/calc.py::add"]) {
    const result = cli(root, "review", scope, "--details", "--json");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /increment/);
    assert.doesNotMatch(result.stdout, /decrement/);
    const { report } = result.json as { report: { activeCounts: { review: number; humanReview: number }; roots: unknown[] } };
    assert.equal(report.activeCounts.review, 1);
    assert.equal(report.activeCounts.humanReview, 1);
    assert.equal(report.roots.length, 1);
  }
});

test("scoped status and review share findings and emit runnable actions", (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  assert.equal(cli(root, "status").code, 0);
  const scope = "src/App.vue";
  type Report = {
    activeCounts: unknown; nextActions: { argv: string[] }[];
    roots: { id: string; primary: string[]; nextActions: { argv: string[] }[] }[];
    items: { id: string; evidence?: unknown }[];
  };
  const states = [];
  for (const command of ["status", "review"]) for (const options of [[], ["--details"]]) {
    const result = cli(root, command, scope, ...options, "--json");
    assert.equal(result.code, 0, result.stderr);
    const { report } = result.json as { report: Report };
    assert.ok(report.roots.length);
    const itemIds = new Set(report.items.map(({ id }) => id));
    assert.ok(report.roots.every(({ primary }) => primary.every((id) => itemIds.has(id))));
    states.push({ counts: report.activeCounts, roots: report.roots.map(({ id }) => id), items: [...itemIds] });
    for (const { argv } of report.nextActions) assert.equal(cli(root, ...argv).code, 0);
    const text = cli(root, command, scope, ...options);
    assert.equal(text.code, 0);
    if (command === "review") assert.match(text.stdout, /^(Needs human decision|Closes on verify)$/m);
    else {
      assert.doesNotMatch(text.stdout, /^(Needs human decision|Closes on verify)$/m);
      assert.match(text.stdout, /pal-cli verify src\/App.vue --run|See: pal-cli review src\/App.vue/);
    }
    // Rows only the human's agreement closes leave the agent no closing step: the next command is the human's preview.
    assert.match(text.stdout, /pal-cli (?:review|verify|approve)/);
  }
  for (const state of states.slice(1)) assert.deepEqual(state, states[0]);
});

test("class intent roots keep their own marker spans while dependency children keep helper spans", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias="app"\npath="src"\npal="pal/app"\nlanguages=["python"]\n',
    "pal/app/store.pal": "class Store\n  !! [private] protect storage\n  !! [session] protect sessions\n  routine save()\n  routine session()\n  ...\n",
    "src/store.py": [
      "class Store:",
      "    def _connect(self):", "        value = 1", "        return value",
      "    def save(self):", "        # pal-intent: private @Store protect storage", "        return self._connect()",
      "    def session(self):", "        # pal-intent: session @Store protect sessions", "        value = self._connect()", "        return value", "",
    ].join("\n"),
  });
  // The navigation range is the marker through its governed span: the next statement here.
  for (const [slug, line, endLine] of [["private", 6, 7], ["session", 9, 10]] as const) {
    const result = cli(root, "review", `!${slug}`, "--json");
    assert.equal(result.code, 0, result.stderr);
    const report = (result.json as any).report;
    assert.equal(report.roots[0].navigation.code.line, line);
    assert.equal(report.roots[0].navigation.code.endLine, endLine);
    {
      const text = cli(root, "review", `!${slug}`);
      assert.equal(text.code, 0, text.stderr);
      // A wording-only human item is one line: the intent, its PAL line and its marker.
      assert.ok(text.stdout.includes(`Intent [${slug}] · pal/app/store.pal:`));
      // The text prints the marked code, as decisions does: the line after the marker through the span.
      assert.ok(text.stdout.includes(`→ Marker src/store.py:${line + 1}${endLine > line + 1 ? `-${endLine}` : ""}`), text.stdout);
    }
    const helper = report.items.find((item: any) => item.category === "Dependency impact" && item.label.includes("_connect"));
    assert.ok(helper);
    assert.equal(helper.current.code.line, 2);
    assert.equal(helper.current.code.endLine, 4);
    const governed = report.items.find((item: any) => item.category === "Governed code");
    assert.ok(governed.current.code.endLine > governed.current.code.line);
  }
});


test("a rule's PAL place spans its block; a proof row opens its case and the test its tag names", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\ntests = ["tests/*.py"]\n',
    "pal/app/calc.pal": "routine calc(x)\n  !! [add]\n     increase the value\n     ?? [one] one more\n        than before\n  return ...\n",
    "src/calc.py": "def calc(x):\n    # pal-intent: add increase the value\n    return x + 1\n",
    "tests/test_calc.py": "from calc import calc\n\n\n# pal-proof: add/one one more than before\ndef test_one():\n    assert calc(1) == 2\n",
  });
  const block = { path: "pal/app/calc.pal", line: 2, endLine: 5 };
  const before = (cli(root, "review", "!add", "--json").json as any).report;
  assert.deepEqual(pick(before.roots[0].navigation.pal), block, "the head line through the case's last line");
  assert.deepEqual(pick(before.roots[0].location), block);
  // The rule's slug and its words as data: a reader need not parse the label or the PAL file.
  assert.deepEqual([before.roots[0].slug, before.roots[0].text], ["add", "increase the value"]);
  assert.deepEqual(pick(before.items.find((item: any) => item.kind === "wording").current.pal), block);
  assert.equal(cli(root, "approve", "preview", ".", "--name", "places").code, 0);
  assert.equal(cli(root, "approve", "record", "places").code, 0);
  write(root, { "src/calc.py": "def calc(x):\n    # pal-intent: add increase the value\n    return 1 + x\n" });
  const after = (cli(root, "review", "!add", "--json").json as any).report;
  const proof = after.items.find((item: any) => item.kind === "proof");
  assert.deepEqual(pick(proof.current.pal), { path: "pal/app/calc.pal", line: 4, endLine: 5 }, "the case, not the intent's head");
  assert.deepEqual(pick(proof.current.code), { path: "tests/test_calc.py", line: 4, endLine: 5 }, "the tag through the test's first line");
  assert.deepEqual(pick(after.items.find((item: any) => item.kind === "marker").current.pal), block);
  // The text names lines only: unchanged.
  assert.match(cli(root, "review", "!add").stdout, /pal\/app\/calc\.pal:2\b/);
});

const pick = (place: { path: string; line: number; endLine: number }) => ({ path: place.path, line: place.line, endLine: place.endLine });

test("stage evidence retains the complete multi-line helper range", (t) => {
  const fixture = impactFixture(true);
  fixture["src/share.js"] = 'import { payload } from "./payload.js";\nexport function shareTask(todo) {\n  const text = payload(todo);\n  return text;\n}\n';
  const root = repository(t, fixture);
  const result = cli(root, "review", "src/share.js", "--json");
  assert.equal(result.code, 0, result.stderr);
  const stage = (result.json as any).report.items.find((item: any) => item.category === "Stage evidence");
  assert.ok(stage);
  assert.equal(stage.current.code.path, "src/share.js");
  assert.equal(stage.current.code.line, 2);
  assert.equal(stage.current.code.endLine, 5);
});


test("marker navigation stops before the next intent in the same callable", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias="app"\npath="src"\npal="pal/app"\nlanguages=["python"]\n',
    "pal/app/calc.pal": "routine calc(x)\n  !! [first] increase x\n  !! [second] return x\n",
    "src/calc.py": "def calc(x):\n    # pal-intent: first increase x\n    x = x + 1\n    # pal-intent: second return x\n    return x\n",
  });
  const first = cli(root, "status", "!first", "--json");
  const second = cli(root, "status", "!second", "--json");
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  assert.equal((first.json as any).report.roots[0].navigation.code.endLine, 3);
  assert.equal((second.json as any).report.roots[0].navigation.code.line, 4);
  assert.equal((second.json as any).report.roots[0].navigation.code.endLine, 5);
});

test("a surviving proof is not presented as an enforcement marker when the marker is removed", (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  assert.equal(cli(root, "status").code, 0);
  write(root, { "src/App.vue": fixture["src/App.vue"]!.replace("  // pal-intent: share_todo sharing opens a native sheet\n", "") });
  const result = cli(root, "status", "!share_todo", "--json");
  assert.equal(result.code, 0, result.stderr);
  const report = (result.json as any).report;
  assert.ok(report.activeCounts.implementation > 0);
  assert.ok(report.roots.filter((row: any) => row.primitive.kind === "intent").every((row: any) => !row.navigation));
  assert.doesNotMatch(cli(root, "status", "!share_todo").stdout, /→ Marker .*test/);
});


test("workflow JSON is the structured report, with no text lines inside", (t) => {
  const root = repository(t, impactFixture());
  runPublic(root, "status");
  for (const command of ["status", "review", "decisions"]) {
    const terminal = runPublic(root, command, "!share_todo", "--details");
    const json = runPublic(root, command, "!share_todo", "--details", "--json");
    assert.equal(terminal.code, 0, terminal.stderr);
    assert.equal(json.code, 0, json.stderr);
    const output = json.json as { command: string; sections?: unknown; report: { items: { closableBy: string | null }[] } };
    assert.equal(output.command, command);
    assert.equal(output.sections, undefined);
    assert.doesNotMatch(json.stdout, /"sections"/);
    assert.ok(output.report.items.length);
    if (command === "review") assert.ok(output.report.items.some(({ closableBy }) => closableBy === "human"));
    if (command === "decisions") {
      assert.match(terminal.stdout, /\[share_todo\]  proposed/);
      assert.doesNotMatch(terminal.stdout, /"attachment"|Worklist/);
    }
  }
});



test("status explains stale wording with PAL first and counts review for after the cycle", (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  assert.equal(cli(root, "status").code, 0);
  write(root, { "pal/web/App.vue.pal": fixture["pal/web/App.vue.pal"]!.replace("sharing opens a native sheet", "sharing opens a preview") });
  const status = runPublic(root, "status", "!share_todo");
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /For the human: \d+ item/, status.stdout);
  assert.doesNotMatch(status.stdout, /human review requests|explicitly referred/);
  assert.match(status.stdout, /PAL requires: pal-intent: share_todo sharing opens a preview[\s\S]*Code contains at src\/App.vue:4: pal-intent: share_todo sharing opens a native sheet/);
});
