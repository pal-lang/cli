import assert from "node:assert/strict";
import { test } from "node:test";
import { staleEvidence } from "../../src/workflows/portable-review.js";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// The project's runner is itself node --test: launch it as an independent session.
function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';

test("verify of one proof case plans only that case's test, not every intent governing the same code", (t) => {
  const root = repository(t, {
    "pal.toml": toml + '\n[test_runners.web]\ncommand = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]\n',
    "pal/web/rules.js.pal": "routine a()\n  !! [rule_a] a holds\n     ?? [one] a is one\nroutine b()\n  !! [rule_b] b holds\n     ?? [two] b is two\n",
    "src/rules.js": "export function a() {\n  // pal-intent: rule_a a holds\n  return 1;\n}\nexport function b() {\n  // pal-intent: rule_b b holds\n  return 2;\n}\n",
    "src/rules.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { a, b } from "./rules.js";\n' +
      '// pal-proof: rule_a/one a is one\ntest("a is one", () => assert.equal(a(), 1));\n// pal-proof: rule_b/two b is two\ntest("b is two", () => assert.equal(b(), 2));\n',
  });
  const one = run(root, "verify", "!rule_a/one").stdout;
  assert.match(one, /Proof: \[rule_a\] has a proof case \(1 proof test\)/);
  assert.doesNotMatch(one, /rule_b/);
  assert.match(run(root, "verify", "src/rules.js").stdout, /Proof: 2 intents in scope: 2 with a proof case \(2 proof tests\)/, "a file scope still plans every governing intent");
});

test("the evidence refusal names each case that is not current and the command that refreshes them", () => {
  const message = staleEvidence({
    tests: [
      { file: "app/tests/test_auth.py", test: "test_forged", cases: ["csrf_required/forged"], outcome: "stale" },
      { file: "app/tests/test_auth.py", test: "test_ok", cases: ["auth_required/anonymous"], outcome: "passed" },
    ],
    missing: ["csrf_required/missing"],
  } as unknown as Parameters<typeof staleEvidence>[0]);
  assert.match(message, /Not current:\n  csrf_required\/forged: inputs changed since its last run \([^\n]*\) \(app\/tests\/test_auth\.py::test_forged\)\n  csrf_required\/missing: no proof test/);
  assert.match(message, /Run: pal-cli verify '!csrf_required\/forged' --run/);
  assert.doesNotMatch(message, /auth_required/);
});

test("capture does not write branches as a sequence: a stage called twice ends the drafted flow in ...", (t) => {
  const root = repository(t, {
    "pal.toml": toml, "pal/web/": "",
    "src/api.js": "export function request(p) { return p; }\nexport function setCsrfToken(t) { return t; }\n",
    "src/session.js": 'import { request, setCsrfToken } from "./api.js";\nexport async function restoreSession() {\n' +
      "  // pal-intent: anonymous_restore a missing session restores as anonymous\n  try {\n    const me = await request(\"/me\");\n    setCsrfToken(me.csrf);\n    return me;\n" +
      "  } catch {\n    setCsrfToken(null);\n    return null;\n  }\n}\n",
  });
  const result = run(root, "capture", "src");
  const drafted = result.stdout;
  assert.equal(result.code, 0, result.stderr);
  assert.match(drafted, /return ::request\|::setCsrfToken\|\.\.\./);
  assert.doesNotMatch(drafted, /::setCsrfToken\|::setCsrfToken/);
});

test("an agent row says how much governed code there is to check", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/discount.js.pal": "routine apply(total, code)\n  !! [save10] the code SAVE10 takes 10% off the total\n",
    "src/discount.js": "export function apply(total, code) {\n  // pal-intent: save10 the code SAVE10 takes 10% off the total\n  return code === \"SAVE10\" ? total * 0.9 : total;\n}\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/discount.js": "export function apply(total, code) {\n  // pal-intent: save10 the code SAVE10 takes 10% off the total\n  const off = code === \"SAVE10\";\n  return off ? total * 0.9 : total;\n}\n" });
  assert.match(run(root, "review", ".").stdout, /\[save10\] {2}src\/discount\.js:\d+ {2}(?:changed since its last review|\d+ lines? to read)\n/);
});

const runnerToml = toml + '\n[test_runners.web]\ncommand = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]\n';
const twoRules = {
  "pal.toml": runnerToml,
  "pal/web/rules.js.pal": "routine a()\n  !! [rule_a] a holds\n     ?? [one] a is one\nroutine b()\n  !! [rule_b] b holds\n     ?? [two] b is two\n",
  "src/rules.js": "export function a() {\n  // pal-intent: rule_a a holds\n  return 1;\n}\nexport function b() {\n  // pal-intent: rule_b b holds\n  return 2;\n}\n",
  "src/rules.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { a, b } from "./rules.js";\n' +
    '// pal-proof: rule_a/one a is one\ntest("a is one", () => assert.equal(a(), 1));\n// pal-proof: rule_b/two b is two\ntest("b is two", () => assert.equal(b(), 2));\n',
};

test("tests of one file run in one batch and each still reports its own outcome", (t) => {
  const root = repository(t, twoRules);
  const ran = run(root, "verify", ".", "--run");
  assert.equal(ran.code, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /\(2 proof tests\)[^\n]* · 2 passed/);
  write(root, { "src/rules.js": twoRules["src/rules.js"].replace("return 2;", "return 3;") });
  const failed = run(root, "verify", ".", "--run");
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /\(2 proof tests\)[^\n]* · 1 passed/);
  assert.match(failed.stdout, /failed: 1 test\n {4}src\/rules\.test\.js:\d+  b is two/);
});

test("a failing proof test of another rule in the scope holds the agent's items: verify names it and the items it holds", (t) => {
  const root = repository(t, twoRules);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "src/rules.js": twoRules["src/rules.js"].replace("return 1;", "return 0 + 1;").replace("return 2;", "return 3;") });
  const failed = run(root, "verify", "src/rules.js", "--run");
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /^ *2 open items of yours stay open: nothing closes until every proof test of this scope passes, and this one has not:\n {4}src\/rules\.test\.js:\d+  b is two failed \(rule_b\/two\)$/m, failed.stdout);
  assert.match(failed.stdout, /^ *Make the tests above pass[^\n]*\.\n *Then: pal-cli verify src\/rules\.js --run$/m, failed.stdout);
  write(root, { "src/rules.js": twoRules["src/rules.js"].replace("return 1;", "return 0 + 1;") });
  assert.match(run(root, "verify", "src/rules.js", "--run").stdout, /^ *Closed 1 open item of yours/m);
});

test("renaming a routine in PAL and code keeps its agreed intents agreed", (t) => {
  const root = repository(t, twoRules);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, {
    "pal/web/rules.js.pal": twoRules["pal/web/rules.js.pal"].replace("routine a()", "routine first()"),
    "src/rules.js": twoRules["src/rules.js"].replace("function a()", "function first()"),
    "src/rules.test.js": twoRules["src/rules.test.js"].replaceAll("a()", "first()").replace("{ a, b }", "{ first, b }"),
  });
  const review = run(root, "review", ".").stdout;
  assert.doesNotMatch(review, /Needs human decision/, review);
  assert.match(run(root, "decisions", "!rule_a").stdout, /\[rule_a\]  agreed/);
});

test("decisions for '!slug' shows that intent and names the others governing the same code", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/csv.js.pal": "routine render()\n  !! [shape] rows keep their order\n\n  !! [formula] formulas are escaped\n",
    "src/csv.js": "export function render() {\n  // pal-intent: shape rows keep their order\n  // pal-intent: formula formulas are escaped\n  return 1;\n}\n",
  });
  const shown = run(root, "decisions", "!formula").stdout;
  assert.match(shown, /\[formula\]/);
  assert.doesNotMatch(shown, /\[shape\]  /);
  assert.match(shown, /Also marked in the same routines\n  \[shape\]/);
});

test("a file:line past the end of the file is refused", (t) => {
  const root = repository(t, twoRules);
  const refused = run(root, "status", "src/rules.js:999");
  assert.equal(refused.code, 2);
  assert.match(refused.stderr + refused.stdout, /the file has \d+ lines/);
});

test("context notes a line no rule governs in a routine whose marker governs other lines", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/title.js.pal": "routine check(value)\n  !! [title] a title is 1 to 200 characters\n",
    "src/title.js": "export function check(value) {\n  // pal-intent: title a title is 1 to 200 characters\n  const title = value.trim();\n  if (!title || title.length > 200) throw new Error(\"bad\");\n  return title;\n}\n",
  });
  assert.match(run(root, "context", "src/title.js:4").stdout, /NOTE    line 4 is outside every marker's span; in this routine \[title\] governs line 3\.\n {8}An edit to this line still shows in review, as a change to the routine that intent is marked in\./);
  assert.doesNotMatch(run(root, "context", "src/title.js:3").stdout, /^NOTE /m);
});

test("a misspelled proof case gets a did-you-mean, and status does not point to capture while PAL has errors", (t) => {
  const root = repository(t, { ...twoRules, "src/rules.test.js": twoRules["src/rules.test.js"].replace("rule_a/one", "rule_a/onee") });
  const status = run(root, "status").stdout;
  assert.match(status, /Did you mean `rule_a\/one`\?/);
  assert.doesNotMatch(status, /Code PAL does not describe yet/);
});

test("fmt --check names the lines formatting would change", (t) => {
  const root = repository(t, { "pal.toml": toml, "pal/web/x.js.pal": "routine a()\n  !! [rule_a]    a holds\n" });
  const checked = run(root, "fmt", "--check");
  assert.equal(checked.code, 1);
  assert.match(checked.stdout, /not formatted pal\/web\/x\.js\.pal \(from line 2: layout only, run pal-cli fmt to apply\)/);
});

const titleRule = {
  "pal.toml": runnerToml,
  "pal/web/title.js.pal": "!! [title] a title is 1 to 200 characters\n   ?? [long] 201 characters are refused\n\nroutine check(value)\n",
  "src/title.js": "export function check(value) {\n  // pal-intent: title @module a title is 1 to 200 characters\n  const title = value.trim();\n  if (!title || title.length > 200) throw new Error(\"bad\");\n  return title;\n}\n",
  "src/title.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { check } from "./title.js";\n' +
    '// pal-proof: title/long 201 characters are refused\ntest("201 characters are refused", () => assert.throws(() => check("x".repeat(201))));\n',
};

test("an edit next to a marker in the same routine opens an item for that rule, and resolve needs its tests to pass", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  assert.equal(run(root, "verify", ".", "--run").code, 0);
  run(root, "review", ".");
  // Nothing to close: the resolve still records the routine baseline.
  assert.equal(run(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "baseline").code, 0);
  write(root, { "src/title.js": titleRule["src/title.js"].replace("> 200", "> 300") });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Intent \[title\][\s\S]*- Routine code · \[title\] outside its marker, same routine · changed since its last review/);
  assert.equal(run(root, "verify", ".", "--run").code, 1);
  run(root, "review", ".");
  // The 300 is the human's: without the override --all leaves it open; with it, failing tests still refuse.
  assert.match(run(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "checked").stdout, /Open items: 1 for the human/);
  const refused = run(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "checked", "--value-unrelated");
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr + refused.stdout, /title\/long: last run failed/);
});

test("approve record with an unknown name says how to get one", (t) => {
  const root = repository(t, titleRule);
  const refused = run(root, "approve", "record", "review-000000000000000000ff");
  assert.equal(refused.code, 2);
  assert.match(refused.stderr + refused.stdout, /No preview named review-000000000000000000ff here[\s\S]*pal-cli approve <scope>/);
  assert.doesNotMatch(refused.stderr + refused.stdout, /ENOENT/);
});

test("a bare method name suggests its qualified name; context treats a marker line as mapped", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/form.js.pal": "class Form\n  routine check(value)\n    !! [filled] a value is required\n",
    "src/form.js": "export class Form {\n  check(value) {\n    // pal-intent: filled a value is required\n    if (!value) throw new Error(\"empty\");\n    return value;\n  }\n}\n",
  });
  // One method of that name: it resolves to it.
  assert.match(run(root, "context", "check").stdout, /^TARGET  src\/form\.js:\d+   in Form\.check/m);
  assert.doesNotMatch(run(root, "context", "src/form.js:3").stdout, /^NOTE /m);
});

test("verify --require-agreed fails while a decision is not agreed, and says who agrees", (t) => {
  const root = repository(t, twoRules);
  const gate = run(root, "verify", ".", "--require-agreed");
  assert.equal(gate.code, 1);
  assert.match(gate.stdout, /--require-agreed: 2 intents not agreed yet \(\[rule_a\], \[rule_b\]\)/);
  assert.match(gate.stdout, /Bring the wording to the human: 2 intents not agreed yet \(\[rule_a\], \[rule_b\]\)\.\n *See \(the wording to show the human\): pal-cli approve \. --wording/);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  assert.equal(run(root, "verify", ".", "--require-agreed").code, 0);
});

test("a removed agreed rule is labelled as removed", (t) => {
  const root = repository(t, twoRules);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "pal/web/rules.js.pal": "routine a()\n  !! [rule_a] a holds\n     ?? [one] a is one\nroutine b()\n" });
  assert.match(run(root, "review", ".").stdout, /Removed agreed intent/);
});

test("a function nested in a routine is not that routine's code, and a nested name gets a hint", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/app.js.pal": "!! [served] the app is served at the root\n\nroutine create()\n",
    "src/app.js": "export function create() {\n  // pal-intent: served @module the app is served at the root\n  const root = \"/\";\n  function save(x) {\n    return x + 1;\n  }\n  return { root, save };\n}\n",
  });
  run(root, "status");
  write(root, { "src/app.js": "export function create() {\n  // pal-intent: served @module the app is served at the root\n  const root = \"/\";\n  function save(x) {\n    return x + 2;\n  }\n  return { root, save };\n}\n" });
  assert.doesNotMatch(run(root, "review", ".").stdout, /Routine code · \[served\]/);
  const missing = run(root, "context", "src/app.js::save");
  // The one function of that name in the file: resolved, named with its container.
  assert.match(missing.stderr + missing.stdout, /create\.save/);
});

test("a scoped status points proof_missing at the misspelled tag, and context '!slug' shows only that rule", (t) => {
  const root = repository(t, { ...twoRules, "src/rules.test.js": twoRules["src/rules.test.js"].replace("rule_a/one", "rule_a/onee") });
  const scoped = run(root, "status", "src/rules.js").stdout;
  assert.match(scoped, /A test tags \[rule_a\] with a case PAL does not write \(E502 at src\/rules\.test\.js:\d+\): fix that tag/);
  const shown = run(root, "context", "!rule_a").stdout;
  assert.match(shown, /!! \[rule_a\] a holds/);
  assert.doesNotMatch(shown, /!! \[rule_b\]/);
});

test("a preview stays valid when only code review was closed, and names an added case", (t) => {
  const root = repository(t, twoRules);
  const first = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (first.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "pal/web/rules.js.pal": twoRules["pal/web/rules.js.pal"].replace("     ?? [one] a is one\n", "     ?? [one] a is one\n     ?? [again] a is one again\n") });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.match(run(root, "approve", "preview", ".").stdout, /Changes: adds case \[again\]/);
  // Closing code review in between keeps the shown preview valid.
  write(root, { "src/rules.js": twoRules["src/rules.js"].replace("return 2;", "return 1 + 1;") });
  run(root, "review", ".");
  run(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "same value");
  const recorded = run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName);
  assert.equal(recorded.code, 0, recorded.stderr + recorded.stdout);
});

test("status shows a failed last run, and a marker span that shrank is named", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/title.js": titleRule["src/title.js"].replace("> 200", "> 300") });
  assert.equal(run(root, "verify", ".", "--run").code, 1);
  assert.match(run(root, "status").stdout, /Last tagged run failed: title\/long/);
});

test("a reworded rule opens its code for review before the wording is recorded, and checked code stays reviewed", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  // The human rewords the rule; the agent only syncs the marker: the code is still open for review.
  write(root, {
    "pal/web/title.js.pal": titleRule["pal/web/title.js.pal"].replace("1 to 200", "1 to 150").replace("201 characters", "151 characters"),
    "src/title.js": titleRule["src/title.js"].replace("1 to 200", "1 to 150").replace("> 200", "> 150"),
    "src/title.test.js": titleRule["src/title.test.js"].replace(/201/g, "151"),
  });
  assert.match(run(root, "review", ".").stdout, /Open items: \d+ for the human[^\n]*; \d+ for you/);
  const ran = run(root, "verify", ".", "--run");
  assert.equal(ran.code, 0, ran.stdout);
  const closed = run(root, "review", "resolve", ".", "--all", "--disposition", "fixed", "--rationale", "checked against 150");
  assert.equal(closed.code, 0, closed.stdout + closed.stderr);
  const recorded = run(root, "approve", "preview", ".", "--record").stdout;
  assert.doesNotMatch(recorded, /Recording reopens code review/);
  assert.match(recorded, /Scope \. is clean/);
});

test("refs --up alone lists the callers, one level", (t) => {
  const root = repository(t, twoRules);
  const refs = run(root, "internal", "refs", "@web/rules::a", "--up");
  assert.equal(refs.code, 0, refs.stderr);
  assert.match(refs.stdout, /^UP /m);
  assert.doesNotMatch(refs.stdout, /^DOWN /m);
});

test("a routine added to a file that holds rules opens an item naming them", (t) => {
  const root = repository(t, titleRule);
  // Baselines live in the record: agree first (a project without a record has none).
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/title.js": titleRule["src/title.js"] + "export function rename(value) {\n  return value;\n}\n" });
  assert.match(run(root, "review", ".").stdout, /Routines · src\/title\.js[\s\S]*New routine · new routine in src\/title\.js: rename uses no governed code: check whether an intent of this file \(\[title\]\) should apply/);
});

test("review reopen puts closed code review back, and a rename is not a new routine", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  assert.match(run(root, "review", ".").stdout, /No review items/);
  const reopened = run(root, "review", "reopen", "!title");
  assert.equal(reopened.code, 0, reopened.stderr);
  assert.match(reopened.stdout, /Reopened \d+ code review items? of \[title\]/);
  assert.match(run(root, "review", ".").stdout, /\[title\] {2}src\/title\.js:\d+/);
  write(root, { "src/title.js": titleRule["src/title.js"].replace("function check(", "function validate(") });
  assert.doesNotMatch(run(root, "review", ".").stdout, /New routine/);
});

test("status names a template handler that names nothing, and the old value of a reworded rule", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/App.vue.pal": "routine share(item)\n  !! [shares] sharing opens the sheet\n",
    "src/App.vue": '<script setup>\nfunction share(item) {\n  // pal-intent: shares sharing opens the sheet\n  return item;\n}\n</script>\n<template>\n  <button @click="shareOld(item)">Share</button>\n  <button @click="share(item)">Again</button>\n</template>\n',
  });
  const status = run(root, "status").stdout;
  assert.match(status, /Template handler src\/App\.vue:8 @click calls shareOld, which nothing in this component.s script names/);
  // A folder scope covers it too, and verify names it.
  assert.match(run(root, "status", "src").stdout, /Template handler src\/App\.vue:8/);
  assert.match(run(root, "verify", "src").stdout, /Template handler src\/App\.vue:8 @click calls shareOld/);
  assert.doesNotMatch(status, /@click="share"/);
  const titled = repository(t, titleRule);
  const preview = run(titled, "approve", "preview", ".", "--json");
  assert.equal(run(titled, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(titled, { "pal/web/title.js.pal": titleRule["pal/web/title.js.pal"].replace("1 to 200", "1 to 150") });
  assert.match(run(titled, "status").stdout, /\[title\] changed 200 to 150: the old value still appears at src\/title\.js:\d+/);
});

test("a reworded rule's old value is also searched in the source's files no language reads, one place per file", (t) => {
  const root = repository(t, {
    ...titleRule,
    ".gitignore": "src/build/\n",
    // A form under the source that no language reads holds the old cap twice; another file holds it once.
    "src/templates/title.html": '<input maxlength="200">\n<p>Max: 200 characters</p>\n',
    "src/templates/help.txt": "A title takes up to 200 characters.\n",
    "src/templates/other.html": "<p>Max: 80 characters</p>\n",
    // A minified line holds a number and a word by chance.
    "src/templates/site.css": `.a{width:200px}${".b{margin:0 200 characters}".repeat(20)}\n`,
    // Ignored, hidden and PAL files are not searched.
    "src/build/title.html": '<input maxlength="200">\n',
    "src/.cache.txt": "200\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  const before = run(root, "status").stdout;
  assert.doesNotMatch(before, /files PAL does not scan/);
  write(root, { "pal/web/title.js.pal": titleRule["pal/web/title.js.pal"].replace("1 to 200", "1 to 150") });
  const status = run(root, "status").stdout;
  assert.match(status, /\[title\] changed 200 to 150: the old value still appears at src\/title\.js:\d+/, status);
  const line = "[title] changed 200 to 150: the old value also appears in files PAL does not scan: src/templates/help.txt:1, " +
    "src/templates/title.html:1 (+1 line). Check each; outside src/ only the tests and the README are searched.";
  assert.ok(status.includes(line), status);
  assert.doesNotMatch(status, /src\/build\/|\.cache\.txt|other\.html|site\.css/);
  // approve says it before the human agrees.
  assert.ok(run(root, "approve", ".").stdout.includes(`Check first: ${line}`));
});

test("a return type takes alternatives with or, and | gets a pointer to or", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/a.js.pal": "routine find(id) -> Todo or None\n...\n",
    "src/a.js": "export function find(id) { return null; }\n",
  });
  assert.equal(run(root, "fmt", "--check", "pal/web/a.js.pal").code, 0);
  assert.match(run(root, "outline").stdout, /routine find\(id\) -> Todo or None/);
  write(root, { "pal/web/a.js.pal": "routine find(id) -> Todo | None\n...\n" });
  assert.match(run(root, "fmt", "--check", "pal/web/a.js.pal").stdout + run(root, "fmt", "--check", "pal/web/a.js.pal").stderr, /write alternatives with `or`/);
});

test("a routine that stops using code that enforces a rule opens an item naming it", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/guard.js.pal": "routine check(token)\n  !! [csrf] a write needs the session's CSRF token\n...\nroutine save(token)\n...\n",
    "src/guard.js": "export function check(token) {\n  // pal-intent: csrf a write needs the session's CSRF token\n  if (!token) throw new Error(\"csrf\");\n}\nexport function save(token) {\n  check(token);\n  return true;\n}\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/guard.js": "export function check(token) {\n  // pal-intent: csrf a write needs the session's CSRF token\n  if (!token) throw new Error(\"csrf\");\n}\nexport function save(token) {\n  return true;\n}\n" });
  assert.match(run(root, "status", ".").stdout, /Changed: src\/guard\.js: save no longer uses code that enforces \[csrf\]/);
  assert.match(run(root, "review", ".").stdout, /Routine uses · src\/guard\.js: save no longer uses code that enforces \[csrf\]/);
});

test("a comparison changed around a stated value (> 200 to >= 200) is refused like a changed value", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/title.js.pal": "routine check(title)\n  !! [title] a title is at most 200 characters\n...\n",
    "src/title.js": "export function check(title) {\n  // pal-intent: title a title is at most 200 characters\n  if (title.length > 200) throw new Error(\"long\");\n}\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/title.js": "export function check(title) {\n  // pal-intent: title a title is at most 200 characters\n  if (title.length >= 200) throw new Error(\"long\");\n}\n" });
  assert.match(run(root, "status", ".").stdout, /200 \(stated in \[title\]; its comparison changed from > to >=\)/);
});

test("a limit replaced by a constant of another value is refused even while its message keeps the old number", (t) => {
  const code = (check: string, head = "") => `${head}export function check(title) {\n  // pal-intent: title a title is at most 200 characters\n  if (${check}) throw new Error("1 to 200 characters");\n  // /pal-intent: title\n  return title;\n}\n`;
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/title.js.pal": "routine check(title)\n  !! [title] a title is at most 200 characters\n...\n",
    "src/title.js": code("title.length > 200"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/title.js": code("title.length > MAX", "const MAX = 300;\n") });
  assert.match(run(root, "status", ".").stdout, /Changes a value the intent's wording states: 200/);
});

test("a PAL file that only needs formatting is named as such, not as code PAL does not describe", (t) => {
  const long = "a title is trimmed, at most 200 characters, and kept exactly as the person typed it otherwise, including inner spaces and punctuation";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/title.js.pal": `routine check(title)\n  !! [title] ${long}\n    ?? [kept] a title of 200 characters is kept\n...\n`,
    "src/title.js": `export function check(title) {\n  // pal-intent: title ${long}\n  return title.trim();\n}\n`,
  });
  assert.equal(run(root, "fmt", "--check", "pal/web/title.js.pal").code, 1, "the fixture needs formatting");
  const status = run(root, "status", ".").stdout;
  assert.match(status, /Not formatted \(layout only\): pal\/web\/title\.js\.pal\.\n\s+See \(the fix\): pal-cli fmt/);
  assert.doesNotMatch(status, /Code PAL does not describe yet/);
  assert.doesNotMatch(run(root, "capture", ".").stdout, /No proof case: \[title\]/);
});

test("a routine that drops a rule's marker is the human's item, named as such", (t) => {
  const marker = "  // pal-intent: owned @Store each read is scoped to its owner\n";
  const code = (second: string) => `export class Store {\n  list(owner) {\n${marker}    return owner;\n  }\n  remove(owner) {\n${second}    return owner;\n  }\n}\n`;
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/store.js.pal": "class Store\n  !! [owned] each read is scoped to its owner\n  ...\n",
    "src/store.js": code(marker),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/store.js": code("") });
  assert.match(run(root, "status", ".").stdout, /Store\.remove no longer holds the marker of \[owned\]/);
  assert.match(run(root, "review", ".").stdout, /Needs human decision[\s\S]*no longer holds the marker of \[owned\]/);
});

test("a change to one rule's code names the rules whose code calls it", (t) => {
  const code = (trim: string) => `export function clean(title) {\n  // pal-intent: trimmed a title is trimmed\n  return title.${trim}();\n}\nexport function rename(title) {\n  // pal-intent: renamed a rename follows the title rule\n  return clean(title);\n}\n`;
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/title.js.pal": "routine clean(title)\n  !! [trimmed] a title is trimmed\n...\nroutine rename(title)\n  !! [renamed] a rename follows the title rule\n...\n",
    "src/title.js": code("trim"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/title.js": code("trimStart") });
  assert.match(run(root, "review", ".").stdout, /\[trimmed\][^\n]*relied on by \[renamed\] \(its code calls this routine\)/);
});

test("a new class method without the marker most of its siblings hold names that rule", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/store.js.pal": "class Store\n  !! [owned] every read is scoped to the owner\n  routine list(user)\n  routine get(user, id)\n...\n",
    "src/store.js": "export class Store {\n  list(user) {\n    // pal-intent: owned @Store every read is scoped to the owner\n    return this.rows.filter((row) => row.owner === user);\n  }\n  get(user, id) {\n    // pal-intent: owned @Store every read is scoped to the owner\n    return this.rows.find((row) => row.owner === user && row.id === id);\n  }\n}\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/store.js": "export class Store {\n  list(user) {\n    // pal-intent: owned @Store every read is scoped to the owner\n    return this.rows.filter((row) => row.owner === user);\n  }\n  get(user, id) {\n    // pal-intent: owned @Store every read is scoped to the owner\n    return this.rows.find((row) => row.owner === user && row.id === id);\n  }\n  count() {\n    return this.rows.length;\n  }\n}\n" });
  assert.match(run(root, "status").stdout, /Store\.count has no marker of \[owned\], which 2 other Store methods hold: add it if the intent applies here/);
  // Leaving out a rule every sibling holds (owner isolation) is not the agent's to close.
  assert.match(run(root, "review", ".").stdout, /Open items: 1 for the human/);
});

test("a value moved into an unmarked constant: status says so up front, verify's next step marks it first", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  assert.equal(run(root, "verify", ".", "--run").code, 0);
  write(root, { "src/title.js": "const MAX = 200; // pal-intent: title @module a title is 1 to 200 characters\n" + titleRule["src/title.js"].replace("> 200", "> MAX") });
  const status = run(root, "status").stdout;
  // The trailing comment is no marker, and says so.
  assert.match(status, /E603[\s\S]*A trailing comment is no marker: put it on its own line/);
  write(root, { "src/title.js": "const MAX = 200;\n" + titleRule["src/title.js"].replace("> 200", "> MAX") });
  assert.match(run(root, "status").stdout, /Summary\n *A value the intent states moved outside its marked code/);
  // A comment that mentions the value is not where it moved to: the line named is the code's.
  write(root, { "src/title.js": "// pal-note: [doubt] 200 may be too long\nconst MAX = 200;\n" + titleRule["src/title.js"].replace("> 200", "> MAX") });
  assert.match(run(root, "status").stdout, /moved outside its marked code: 200 now at src\/title\.js:2\./);
  write(root, { "src/title.js": "const MAX = 200;\n" + titleRule["src/title.js"].replace("> 200", "> MAX") });
  const verify = run(root, "verify", ".", "--run").stdout;
  assert.match(verify, /Next: put the intent's marker on the line a stated value moved to \(200 now at src\/title\.js:1\)/);
});

test("a proof tag deleted from a test file is named by status of that file", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/title.test.js": titleRule["src/title.test.js"].replace("// pal-proof: title/long 201 characters are refused\n", "") });
  const status = run(root, "status", "src/title.test.js").stdout;
  assert.match(status, /A proof tag was removed from src\/title\.test\.js: title\/long no longer has a proof test/);
  assert.match(status, /No findings in these test files, but a proof tag was removed/);
});

test("a function passed by name (Depends(require_csrf)) is one of its callers", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine Depends(x)\nroutine factory()\n",
    "app/m.py": "def Depends(x):\n    return x\n\n\ndef factory():\n    def require_csrf():\n        return 1\n\n    def delete(s=Depends(require_csrf)):\n        return s\n\n    return delete\n",
  });
  const refs = run(root, "internal", "refs", "@app/m::factory.require_csrf", "--up").stdout;
  assert.match(refs, /UP \(1 of 1 user\)[\s\S]*app\/m\.py::factory\.delete · certain/);
});

test("an @ in a rule's words is not an @owner: a renamed routine gets the rename advice", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/csv.js.pal": "routine render(rows)\n  !! [formula] titles starting with =, +, -, or @ gain an apostrophe\n...\n",
    "src/csv.js": "export function render(rows) {\n  // pal-intent: formula titles starting with =, +, -, or @ gain an apostrophe\n  return rows.map((row) => /^[=+@-]/.test(row) ? `'${row}` : row);\n}\n",
  });
  write(root, { "src/csv.js": "export function renderCsv(rows) {\n  // pal-intent: formula titles starting with =, +, -, or @ gain an apostrophe\n  return rows.map((row) => /^[=+@-]/.test(row) ? `'${row}` : row);\n}\n" });
  const status = run(root, "status").stdout;
  assert.match(status, /if you renamed it in code, rename the PAL routine line; your marker is then right as written \(do not add @owner\)/);
  assert.doesNotMatch(status, /sits outside the routine PAL names/);
});

test("a rule reworded to a new value whose marked code keeps the old one is refused, and verify says so", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, {
    "pal/web/title.js.pal": titleRule["pal/web/title.js.pal"].replace("1 to 200", "1 to 300"),
    "src/title.js": titleRule["src/title.js"].replace("1 to 200 characters\n", "1 to 300 characters\n"),
  });
  const verified = run(root, "verify", ".", "--run");
  const verify = verified.stdout + verified.stderr;
  assert.match(verify, /Next: change the code to the reworded intent's value \(\[title\] now states 300, but its code at src\/title\.js:4 still has 200\)/);
  const resolve = run(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "checked");
  assert.notEqual(resolve.code, 0);
  assert.match(resolve.stdout + resolve.stderr, /a reworded intent's code still holds the old value/);
});

test("a routine's code is not closed under one rule while another rule marked there fails its test", (t) => {
  const code = "export function f(x) {\n  // pal-intent: rule_a negatives are refused\n  if (x < 0) throw new Error(\"neg\");\n  const y = Number(x);\n  // pal-intent: rule_b the result doubles the input\n  return y * 2;\n}\n";
  const root = repository(t, {
    "pal.toml": runnerToml,
    "pal/web/f.js.pal": "routine f(x)\n  !! [rule_a] negatives are refused\n     ?? [neg] -1 is refused\n  !! [rule_b] the result doubles the input\n     ?? [two] 2 gives 4\n",
    "src/f.js": code,
    "src/f.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { f } from "./f.js";\n' +
      '// pal-proof: rule_a/neg -1 is refused\ntest("-1 is refused", () => assert.throws(() => f(-1)));\n' +
      '// pal-proof: rule_b/two 2 gives 4\ntest("2 gives 4", () => assert.equal(f(2), 4));\n',
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/f.js": code.replace("Number(x)", "Number(x) + x") });
  assert.notEqual(run(root, "verify", ".", "--run").code, 0);
  assert.equal(run(root, "verify", "!rule_a", "--run").code, 0);
  run(root, "review", "!rule_a");
  const resolve = run(root, "review", "resolve", "!rule_a", "--all", "--disposition", "preserved", "--rationale", "checked");
  assert.notEqual(resolve.code, 0, resolve.stdout);
  assert.match(resolve.stdout + resolve.stderr, /\[rule_b\], marked in the same routine or scope, last failed its proof test \(rule_b\/two\)/);
});

test("a new route that skips the code every sibling route uses to enforce a rule is the human's", (t) => {
  const app = (extra: string) => "def Depends(x):\n    return x\n\n\ndef create_app():\n    def require_auth():\n        # pal-intent: auth_required anonymous requests are refused\n        return 1\n\n" +
    "    def list_items(s=Depends(require_auth)):\n        return s\n\n    def add_item(s=Depends(require_auth)):\n        return s\n\n    def drop_item(s=Depends(require_auth)):\n        return s\n" + extra + "\n    return list_items\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine Depends(x)\nroutine create_app()\n  !! [auth_required] anonymous requests are refused\n",
    "app/m.py": app(""),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "app/m.py": app("\n    def leak_items():\n        return 2\n") });
  assert.match(run(root, "status").stdout, /create_app\.leak_items does not use code that enforces \[auth_required\], which 3 other create_app routines use: use it, or skipping it is the human's decision/);
  assert.match(run(root, "review", ".").stdout, /Needs human decision[\s\S]*leak_items does not use code that enforces/);
});

test("a file's code is not closed under one rule while another rule of that file failed its last run", (t) => {
  const code = "export function f(x) {\n  // pal-intent: rule_a negatives are refused\n  if (x < 0) throw new Error(\"neg\");\n  return x;\n}\nexport function g(x) {\n  // pal-intent: rule_b the result doubles the input\n  return x * 2;\n}\n";
  const root = repository(t, {
    "pal.toml": runnerToml,
    "pal/web/f.js.pal": "routine f(x)\n  !! [rule_a] negatives are refused\n     ?? [neg] -1 is refused\nroutine g(x)\n  !! [rule_b] the result doubles the input\n     ?? [two] 2 gives 4\n",
    "src/f.js": code,
    "src/f.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { f, g } from "./f.js";\n' +
      '// pal-proof: rule_a/neg -1 is refused\ntest("-1 is refused", () => assert.throws(() => f(-1)));\n' +
      '// pal-proof: rule_b/two 2 gives 4\ntest("2 gives 4", () => assert.equal(g(2), 4));\n',
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/f.js": code.replace("return x;", "return Number(x);").replace("x * 2", "x * 3") });
  assert.notEqual(run(root, "verify", "src/f.js", "--run").code, 0);
  const resolve = run(root, "review", "resolve", "src/f.js", "--select", /Select: (c-[0-9a-f]+)/.exec(run(root, "review", "!rule_a", "--details").stdout)?.[1] ?? "none", "--disposition", "preserved", "--rationale", "checked");
  assert.notEqual(resolve.code, 0, resolve.stdout);
});

test("a routine renamed in code: decl_missing names the PAL flow lines that use the old name", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/csv.js.pal": "routine render(rows)\nroutine exportAll(rows)\n  return rows|::render\n",
    "src/csv.js": "export function render(rows) {\n  return rows.join(\",\");\n}\nexport function exportAll(rows) {\n  return render(rows);\n}\n",
  });
  write(root, { "src/csv.js": "export function toCsv(rows) {\n  return rows.join(\",\");\n}\nexport function exportAll(rows) {\n  return toCsv(rows);\n}\n" });
  assert.match(run(root, "status").stdout, /PAL also names it at pal\/web\/csv\.js\.pal:3 \(::render\): rename those with it/);
});

test("a marker moved into a helper the routine calls is the agent's to check, not a dropped rule", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/t.js.pal": "routine validate(v)\n  !! [nonempty] a title is never empty\nroutine clean(v)\n",
    "src/t.js": 'export function validate(v) {\n  // pal-intent: nonempty a title is never empty\n  if (!v) throw new Error("empty");\n  return v;\n}\nexport function clean(v) {\n  return v.trim();\n}\n',
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "src/t.js": 'export function validate(v) {\n  return clean(v);\n}\nexport function clean(v) {\n  // pal-intent: nonempty @validate a title is never empty\n  if (!v) throw new Error("empty");\n  return v.trim();\n}\n' });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Closes on verify[\s\S]*validate moved the marker of \[nonempty\] into code it calls/);
  assert.doesNotMatch(review, /no longer holds the marker/);
});

test("verify closes the agent's items of its scope; resolve '!slug' --all after it finds nothing left", (t) => {
  const root = repository(t, titleRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "src/title.js": titleRule["src/title.js"].replace("const title = value.trim();", "const title = String(value).trim();") });
  const verify = run(root, "verify", "src/title.js", "--run");
  assert.equal(verify.code, 0, verify.stdout);
  assert.match(verify.stdout, /Closed 1 open item of yours: the map agrees with the code and the proof tests passed\./);
  const resolve = run(root, "review", "resolve", "!title", "--all", "--disposition", "preserved", "--rationale", "same trim");
  assert.equal(resolve.code, 0, resolve.stdout + resolve.stderr);
  assert.match(resolve.stdout, /No items the agent can close in this scope\./);
});

test("an edit to the only method of its name opens dependency impact for a rule whose code calls it by name", (t) => {
  const app = (body: string) => "class Store:\n    def check(self, token):\n        return " + body + "\n\n\ndef create_app():\n    store = Store()\n\n    def guard(token):\n        # pal-intent: csrf_required forged requests are refused\n        return store.check(token)\n\n    return guard\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "class Store\n  routine check(token)\nroutine create_app()\n  !! [csrf_required] forged requests are refused\n",
    "app/m.py": app("token == \"ok\""),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": app("True or token == \"ok\"") });
  assert.match(run(root, "review", ".").stdout, /Dependency impact · \[csrf_required\] Store\.check/);
});

test("a rule marked in an app factory's body is not reached by a call made in a route nested in it", (t) => {
  const app = (body: string) => "def render(rows):\n    return " + body + "\n\n\ndef create_app():\n    def export():\n        return render([])\n\n" +
    "    # pal-intent: static_mount the built frontend is served at the root\n    mounted = True\n    return export, mounted\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine render(rows)\nroutine create_app()\n  !! [static_mount] the built frontend is served at the root\n",
    "app/m.py": app("list(rows)"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": app("sorted(rows)") });
  assert.doesNotMatch(run(root, "review", ".").stdout, /Dependency impact · \[static_mount\]/);
});

test("a quoted symbol the rule names (=, @) moved into a constant is named; dropping one is the human's", (t) => {
  const code = (check: string, head = "") => head + "def guard(title):\n    # pal-intent: formula titles starting with =, +, or @ gain an apostrophe\n    if " + check + ":\n        return \"'\" + title\n    return title\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine guard(title)\n  !! [formula] titles starting with =, +, or @ gain an apostrophe\n",
    "app/m.py": code('title.startswith(("=", "+", "@"))'),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code("title.startswith(PREFIXES)", 'PREFIXES = ("=", "+", "@")\n\n\n') });
  assert.match(run(root, "status").stdout, /moved outside its marked code: =, \+, @ now at app\/m\.py:1\./);
  write(root, { "app/m.py": code('title.startswith(("=", "+"))') });
  assert.match(run(root, "status").stdout, /Changes a value the intent's wording states: @ \(stated in \[formula\]\)/);
});

test("context of a route names the rule enforced in a routine it is handed by name (Depends(require_csrf))", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine Depends(x)\nroutine factory()\n  !! [csrf_required] mutations need a CSRF token\n",
    "app/m.py": "def Depends(x):\n    return x\n\n\ndef factory():\n    def require_csrf():\n        # pal-intent: csrf_required @module mutations need a CSRF token\n        return 1\n\n" +
      "    def delete(s=Depends(require_csrf)):\n        return s\n\n    return delete\n",
  });
  assert.match(run(root, "context", "app/m.py:factory.delete").stdout, /RELIES ON \[csrf_required\][\s\S]*via app\/m\.py::factory\.require_csrf/);
});

test("approve preview carries the questions of code items the agent referred to the human", (t) => {
  const code = (body: string) => "def guard(title):\n    # pal-intent: short titles are at most 20 characters\n    " + body + "\n    return len(t) <= 20\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine guard(title)\n  !! [short] titles are at most 20 characters\n",
    "app/m.py": code("t = title.strip()"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code('t = " ".join(title.split())') });
  const id = /Select: (c-[a-f0-9]+)/.exec(run(root, "review", ".", "--details").stdout)![1]!;
  assert.equal(run(root, "review", "resolve", ".", "--select", id, "--disposition", "needs-human-review", "--rationale", "the limit counts after collapsing: OK?").code, 0);
  assert.match(run(root, "approve", "preview", ".").stdout, new RegExp(`Still ask the human[\\s\\S]*\\[short\\] at app/m\\.py:\\d+ \\(${id}\\): the limit counts after collapsing: OK\\?`));
  assert.match(run(root, "review", "resolve", ".", "--select", id, "--disposition", "preserved", "--rationale", "the human agreed").stdout, /It was referred to the human/);
});

test("a new rule sharing two common words with a rule of another source is not called related; of its own source it is", (t) => {
  const files = (backend: string) => ({
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n\n[[sources]]\nalias = "web"\npal = "pal/web"\npath = "web"\nlanguages = ["javascript"]\n',
    "pal/web/s.js.pal": "routine restore()\n  !! [anonymous_restore] a signed session that fails to restore is cleared\n",
    "web/s.js": "export function restore() {\n  // pal-intent: anonymous_restore a signed session that fails to restore is cleared\n  return null;\n}\n",
    "pal/app/m.py.pal": "routine purge()\n  !! [keep_open] open tasks are kept\n" + backend,
    "app/m.py": "def purge():\n    # pal-intent: keep_open open tasks are kept\n    return 1\n",
  });
  const root = repository(t, files(""));
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "pal/app/m.py.pal": files("  !! [clear_done] clear a signed account's finished tasks\n")["pal/app/m.py.pal"] });
  assert.doesNotMatch(run(root, "status").stdout, /shares wording/);
  write(root, { "pal/app/m.py.pal": files("  !! [clear_done] clear a signed account's finished tasks\n  !! [clear_all] clear a signed account's whole list\n")["pal/app/m.py.pal"] });
  assert.match(run(root, "status").stdout, /\[clear_\w+\] shares wording with \[clear_\w+\]/);
});

test("a symbol added beside the symbols a rule lists (%, next to =, +, @) is the human's", (t) => {
  const code = (list: string) => "def guard(title):\n    # pal-intent: formula titles starting with =, +, or @ gain an apostrophe\n    if title.startswith((" + list + ")):\n        return \"'\" + title\n    return title\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine guard(title)\n  !! [formula] titles starting with =, +, or @ gain an apostrophe\n",
    "app/m.py": code('"=", "+", "@"'),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code('"=", "+", "@", "%"') });
  assert.match(run(root, "status").stdout, /Changes a value the intent's wording states: % \(added to the values \[formula\] states\)/);
});

test("a proof test whose assertion now checks less (assert content) is the human's, even with its code unchanged", (t) => {
  const testFile = (assertion: string) => "from app.m import double\n\n\n# pal-proof: doubled/four two doubles to four\ndef test_double():\n    content = double(2)\n    " + assertion + "\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\ntests = ["app/test_*.py"]\n',
    "pal/app/m.py.pal": "routine double(n)\n  !! [doubled] numbers are doubled\n     ?? [four] two doubles to four\n",
    "app/m.py": "def double(n):\n    # pal-intent: doubled numbers are doubled\n    return n * 2\n",
    "app/test_m.py": testFile("assert content == 4"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/test_m.py": testFile("assert content") });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Open items: 1 for the human/);
  assert.match(review, /its assertions now check less/);
});

test("a stated value moved into a constant of another file is named as moved there, not as changed", (t) => {
  const code = (check: string, head = "") => head + "def guard(title):\n    # pal-intent: short titles are at most 20 characters\n    if len(title) > " + check + ":\n        raise ValueError(title)\n    return title\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine guard(title)\n  !! [short] titles are at most 20 characters\n",
    "app/m.py": code("20"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/limits.py": "TITLE_LIMIT = 20\n", "app/m.py": code("TITLE_LIMIT", "from app.limits import TITLE_LIMIT\n\n\n") });
  const status = run(root, "status").stdout;
  assert.match(status, /20 now at app\/limits\.py:1 \(another file/);
  assert.doesNotMatch(status, /Changes a value the intent's wording states/);
});

test("a new route's item names only the rules its code uses, not every rule of the file", (t) => {
  const app = (extra: string) => "def Depends(x):\n    return x\n\n\ndef factory():\n    def require_csrf():\n        # pal-intent: csrf_required @factory mutations need a CSRF token\n        return 1\n\n" +
    "    def listing():\n        # pal-intent: listing_order @factory tasks are listed newest first\n        return []\n\n" + extra + "    return listing\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine Depends(x)\nroutine factory()\n  !! [csrf_required] mutations need a CSRF token\n  !! [listing_order] tasks are listed newest first\n",
    "app/m.py": app("    def delete(s=Depends(require_csrf)):\n        return s\n\n"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": app("    def delete(s=Depends(require_csrf)):\n        return s\n\n    def purge(s=Depends(require_csrf)):\n        return s\n\n") });
  const review = run(root, "review", ".", "--details").stdout;
  const item = /new routine in app\/m\.py: factory\.purge uses code that enforces \[csrf_required\][^\n]*\n((?: {6}[^\n]*\n)*)/.exec(review);
  assert.ok(item, review);
  assert.doesNotMatch(item[1]!, /listing_order/);
});

test("a file name the rule states (todos.csv) changed in its code is the human's, like a number", (t) => {
  const code = (name: string) => "def download():\n    # pal-intent: csv_name the download is a todos.csv attachment\n    return 'attachment; filename=\"" + name + "\"'\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine download()\n  !! [csv_name] the download is a todos.csv attachment\n",
    "app/m.py": code("todos.csv"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code("tasks.csv") });
  assert.match(run(root, "status").stdout, /Changes a value the intent's wording states: todos\.csv \(stated in \[csv_name\]\)/);
});

test("a code item for the human is not listed under the not-yet-agreed wording note, and the footer says recording does not close it", (t) => {
  const code = (body: string) => "def guard(title):\n    # pal-intent: short titles are at most 20 characters\n    " + body + "\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine guard(title)\n  !! [short] titles are at most 20 characters\n",
    "app/m.py": code("return len(title) <= 20"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code("return len(title) <= 30"), "pal/app/m.py.pal": "routine guard(title)\n  !! [short] titles are at most 20 characters\n  !! [plain] titles are stored as typed\n" });
  const review = run(root, "review", ".").stdout;
  const human = review.slice(review.indexOf("Needs human decision"), review.indexOf("Human decision\n"));
  assert.doesNotMatch(human.slice(0, human.indexOf("Intent [plain]")), /Not yet agreed:/, human);
  assert.match(review, /1 code item is the human's to judge[^\n]*agreeing wording does not close it/);
});

test("a marked constant set to a number the rule does not state (MAX = 300 for at most 20) is the human's", (t) => {
  const code = (head: string) => head + "def guard(title):\n    # pal-intent: short titles are at most 20 characters\n    return len(title) <= MAX\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine guard(title)\n  !! [short] titles are at most 20 characters\n",
    "app/m.py": code("MAX = 20\n\n\n"),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code("# pal-intent: short @module titles are at most 20 characters\nMAX = 300\n\n\n") });
  assert.match(run(root, "status").stdout, /Changes a value the intent's wording states: [^\n]*300 \(MAX; \[short\] states 20\)/);
});

test("a proof test emptied of its assertions is the human's even while its rule is reworded", (t) => {
  const testFile = (body: string) => "from app.m import double\n\n\n# pal-proof: doubled/four two doubles to four\ndef test_double():\n    " + body + "\n";
  const files = {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\ntests = ["app/test_*.py"]\n',
    "pal/app/m.py.pal": "routine double(n)\n  !! [doubled] numbers are doubled\n     ?? [four] two doubles to four\n",
    "app/m.py": "def double(n):\n    # pal-intent: doubled numbers are doubled\n    return n * 2\n",
    "app/test_m.py": testFile("assert double(2) == 4"),
  };
  const root = repository(t, files);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  run(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "baseline");
  write(root, { "app/test_m.py": testFile("double(2) == 4"), "pal/app/m.py.pal": files["pal/app/m.py.pal"].replace("numbers are doubled", "whole numbers are doubled"),
    "app/m.py": files["app/m.py"].replace("numbers are doubled", "whole numbers are doubled") });
  const review = run(root, "review", ".", "--details").stdout;
  assert.match(review, /(removes assertion lines and adds none|no longer asserts? anything)/);
  assert.match(review, /Open items: 2 for the human/);
});

test("one edit inside a rule's marker is one human decision, not one per rule of its routine", (t) => {
  const code = (list: string) => "def render(rows):\n    # pal-intent: shape rows keep their order\n    out = []\n    for row in rows:\n" +
    "        # pal-intent: formula titles starting with =, +, or @ gain an apostrophe\n        if row.startswith((" + list + ")):\n            row = \"'\" + row\n        out.append(row)\n    return out\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine render(rows)\n  !! [shape] rows keep their order\n  !! [formula] titles starting with =, +, or @ gain an apostrophe\n",
    "app/m.py": code('"=", "+", "@"'),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code('"=", "+", "@", "%"') });
  assert.match(run(root, "review", ".").stdout, /Open items: 1 for the human/);
});

test("survey names the files no PAL file covers", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine f()\n",
    "app/m.py": "def f():\n    return 1\n",
    "app/extra.py": "def g():\n    return 2\n",
  });
  assert.match(run(root, "survey", "--section", "modules").stdout, /\n {2}no PAL file {2}\S*extra\.py/);
  assert.match(run(root, "survey", "--section", "adoption").stdout, /\nADOPTION {2}[^\n]*\n {2}PAL +maps 1 of \d+ code files; of the 2 that define a function or class[^\n]*, 1 has a PAL file; no PAL file, most refusals first: app\/extra\.py\.\n {4}See \(by folder, each file named\): pal-cli survey --section modules\n/, "ADOPTION counts and names them");
});

test("a failed tagged run is said per test: one whose files changed may pass now, the other still fails", (t) => {
  const runner = (alias: string) => `\n[test_runners.${alias}]\ncommand = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]\n`;
  const source = (alias: string, dir: string) => `[[sources]]\nalias = "${alias}"\npal = "pal/${alias}"\npath = "${dir}"\nlanguages = ["javascript"]\ntests = ["${dir}/*.test.js"]\n`;
  const side = (dir: string, slug: string, value: number) => ({
    [`pal/${dir}/f.js.pal`]: `routine f()\n  !! [${slug}] f is one\n     ?? [one] f returns one\n`,
    [`${dir}/f.js`]: `export function f() {\n  // pal-intent: ${slug} f is one\n  return ${value};\n}\n`,
    [`${dir}/f.test.js`]: 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { f } from "./f.js";\n' +
      `// pal-proof: ${slug}/one f returns one\ntest("f returns one", () => assert.equal(f(), 1));\n`,
  });
  const root = repository(t, { "pal.toml": source("web", "web") + "\n" + source("lib", "lib") + runner("web") + runner("lib"), ...side("web", "web_rule", 2), ...side("lib", "lib_rule", 2) });
  assert.equal(run(root, "verify", ".", "--run").code, 1);
  write(root, side("lib", "lib_rule", 1));
  const status = run(root, "status").stdout;
  assert.match(status, /Last tagged run failed: web_rule\/one \(nothing it runs changed since\); lib_rule\/one \(files changed since, so it may pass now\)/);
});

test("approve preview names, under each intent, the existing code its agreement also records", (t) => {
  const root = repository(t, twoRules);
  assert.equal(run(root, "verify", ".", "--run").code, 0);
  assert.match(run(root, "approve", "preview", ".").stdout, /Intent \[rule_a\][\s\S]*Also agrees its existing code: [^\n]*src\/rules/);
});

test("context of code a PAL flow uses as a stage says the routine's rules rely on it", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/app.js.pal": "routine save(x)\n  !! [saved] saving stores the value\n  return x|::store\n",
    "src/app.js": 'import { store } from "./store.js";\nexport function save(x) {\n  // pal-intent: saved saving stores the value\n  return store(x);\n}\n',
    "src/store.js": "export function store(x) {\n  return x;\n}\n",
  });
  assert.match(run(root, "context", "src/store.js").stdout, /INTENTS none marked here, but it is a stage of a PAL flow/);
});

test("a rule reworded to a new value whose own case still states the old one is named", (t) => {
  const pal = (limit: string, caseLimit: string) => `routine guard(title)\n  !! [short] titles are at most ${limit} characters\n     ?? [long] a title longer than ${caseLimit} characters is refused\n`;
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": pal("20", "20"),
    "app/m.py": "def guard(title):\n    # pal-intent: short titles are at most 20 characters\n    return len(title) <= 20\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "pal/app/m.py.pal": pal("30", "20") });
  assert.match(run(root, "status").stdout, /\[short\] now states 30, but its case \[long\] still states the old value \(pal\/app\/m\.py\.pal\)/);
});

test("review --details names where changed code is now and prints no code the record does not keep", (t) => {
  const code = (list: string) => "def render(rows):\n    # pal-intent: shape rows keep their order\n    out = []\n    for row in rows:\n" +
    "        # pal-intent: formula titles starting with =, +, or @ gain an apostrophe\n        if row.startswith((" + list + ")):\n            row = \"'\" + row\n        out.append(row)\n    return out\n";
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine render(rows)\n  !! [shape] rows keep their order\n  !! [formula] titles starting with =, +, or @ gain an apostrophe\n",
    "app/m.py": code('"=", "+", "@"'),
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code('"=", "+", "@", "%"') });
  const details = run(root, "review", ".", "--details").stdout;
  assert.doesNotMatch(details, /^\s+\+\s+if row\.startswith/m, details);
  assert.match(details, /changes a value the intent's wording states: % \(added to the values \[formula\] states\) at app\/m\.py:6;/, details);
  assert.match(details, /The record keeps fingerprints, not code\./, details);
});

test("a helper the rule's code calls, removed from its file, is named by status", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/app.js.pal": "routine save(x)\n  !! [saved] saving stores the value\n",
    "src/app.js": 'import { store } from "./store.js";\nexport function save(x) {\n  // pal-intent: saved saving stores the value\n  return store(x);\n}\n',
    "src/store.js": "export function store(x) {\n  return x;\n}\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "src/store.js": "export function keep(x) {\n  return x;\n}\n" });
  assert.match(run(root, "status").stdout, /Removed: store \(src\/store\.js, called by the code of \[saved\]\) no longer exists there/);
});

test("a reworded number still stated by another rule's case is named", (t) => {
  const pal = (limit: string) => `routine guard(title)\n  !! [short] titles are at most ${limit} characters\nroutine rename(title)\n  !! [rename] a rename follows the title rule\n     ?? [rejected] an over-20-character rename is refused\n`;
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": pal("20"),
    "app/m.py": "def guard(title):\n    # pal-intent: short titles are at most 20 characters\n    return len(title) <= 20\n\n\ndef rename(title):\n    # pal-intent: rename a rename follows the title rule\n    return guard(title)\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "pal/app/m.py.pal": pal("30") });
  assert.match(run(root, "status").stdout, /Other intents still state 20: rename\/rejected \(pal\/app\/m\.py\.pal\)/);
});

test("a failing narrow verify --run says it covered only its scope", (t) => {
  const root = repository(t, twoRules);
  write(root, { "src/rules.js": twoRules["src/rules.js"].replace("return 1;", "return 0;") });
  assert.match(run(root, "verify", "src/rules.js", "--run").stdout, /This run covered the proof tests of src\/rules\.js only: the change may break others too/);
});

test("one shared word, however rare, does not call two rules related", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine f()\n  !! [ordering] tasks are listed in creation order\n",
    "app/m.py": "def f():\n    # pal-intent: ordering tasks are listed in creation order\n    return 1\n",
  });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  write(root, { "pal/app/m.py.pal": "routine f()\n  !! [ordering] tasks are listed in creation order\n  !! [renaming] a rename follows the rules of creation\n" });
  assert.doesNotMatch(run(root, "status").stdout, /shares wording/);
});

test("a member stage on a value of an enclosing routine is not 'corrected' to the routine itself", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "class Store\n  routine clear()\nroutine factory()\n  routine clear()\n    return ...|store.clear|...\n",
    "app/m.py": "class Store:\n    def clear(self):\n        return 0\n\n\ndef factory():\n    store = Store()\n\n    def clear():\n        return store.clear()\n\n    return clear\n",
  });
  const out = run(root, "verify", "pal/app/m.py.pal", "--design").stdout;
  assert.doesNotMatch(out, /Did you mean `clear`\?/);
  assert.match(out, /Did you mean `Store::clear`\?/);
});

test("a misspelled intent target suggests the nearest slug", (t) => {
  const root = repository(t, twoRules);
  assert.match(run(root, "verify", "!rule_x").stderr + run(root, "verify", "!rule_x").stdout, /Did you mean '!rule_[ab]'\?/);
});

test("a number on a marker's own continuation line is not reported as a value outside the marker", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n',
    "pal/app/m.py.pal": "routine check(kid, alg)\n  !! [kid_required] a token with no kid is rejected with 401 missing_kid\n  !! [alg_required] a token with no alg is rejected with 401 missing_alg\n",
    "app/m.py": "def check(kid, alg):\n    # pal-intent: kid_required a token with no kid is rejected\n    #   with 401 missing_kid\n    if not kid:\n        raise ValueError(\"missing_kid\")\n" +
      "    # pal-intent: alg_required a token with no alg is rejected with 401 missing_alg\n    if not alg:\n        raise ValueError(\"missing_alg\")\n    return kid\n",
  });
  assert.doesNotMatch(run(root, "status").stdout, /outside the marker's span/);
});

const ssoToml = '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n';

test("an error code the rule states (missing_alg) changed in its code is the human's", (t) => {
  const code = (detail: string) => "def check(alg):\n    # pal-intent: alg_required a token with no alg is rejected with 401 missing_alg\n    if not alg:\n        raise ValueError(\"" + detail + "\")\n    return alg\n";
  const root = repository(t, { "pal.toml": ssoToml, "pal/app/m.py.pal": "routine check(alg)\n  !! [alg_required] a token with no alg is rejected with 401 missing_alg\n", "app/m.py": code("missing_alg") });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code("alg_missing") });
  assert.match(run(root, "status").stdout, /Changes a value the intent's wording states: missing_alg \(stated in \[alg_required\]\)/);
});

test("a constant name replaced by a number the rule does not state is the human's", (t) => {
  const code = (limit: string) => "MAX_KID = 128\n\n\ndef check(kid):\n    # pal-intent: kid_limit a kid longer than 128 characters is rejected\n    if len(kid) > " + limit + ":\n        raise ValueError(kid)\n    return kid\n";
  const root = repository(t, { "pal.toml": ssoToml, "pal/app/m.py.pal": "routine check(kid)\n  !! [kid_limit] a kid longer than 128 characters is rejected\n", "app/m.py": code("MAX_KID") });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code("256") });
  assert.match(run(root, "status").stdout, /256 \(written in place of a name or another value, where \[kid_limit\] states 128\)/);
});

test("a rule's value held by an unmarked module constant its code reads is followed, not named as reviewed by nothing", (t) => {
  const root = repository(t, {
    "pal.toml": ssoToml,
    "pal/app/m.py.pal": "routine check(alg)\n  !! [rs256_only] only RS256 tokens are accepted\n",
    "app/m.py": "ACCEPTED = (\"RS256\",)\n\n\ndef check(alg):\n    # pal-intent: rs256_only only RS256 tokens are accepted\n    if alg not in ACCEPTED:\n        raise ValueError(alg)\n    return alg\n",
  });
  assert.doesNotMatch(run(root, "status").stdout, /value is held by ACCEPTED/);
  assert.match(run(root, "context", "app/m.py:1").stdout, /line 1 is in ACCEPTED \(line 1\), a value the code of \[rs256_only\]/);
});

const pyTestToml = ssoToml.replace('languages = ["python"]\n', 'languages = ["python"]\ntests = ["app/test_*.py"]\n');
const zeroRule = {
  "pal.toml": pyTestToml,
  "pal/app/m.py.pal": "routine check(pid)\n  !! [pid_required] a practice id of 0 is rejected with 401\n     ?? [zero] a practice id of 0 or \"0\" is rejected with 401\n     ?? [missing] a missing practice id is rejected with 401\n",
  "app/m.py": "def check(pid):\n    # pal-intent: pid_required a practice id of 0 is rejected with 401\n    if not pid or pid == \"0\":\n        return 401\n    return 200\n",
  "app/test_m.py": "from app.m import check\n\n\n# pal-proof: pid_required/zero a practice id of 0 or \"0\" is rejected with 401\ndef test_zero():\n    for pid in (0, \"0\"):\n        assert check(pid) == 401\n\n\n" +
    "# pal-proof: pid_required/missing a missing practice id is rejected with 401\ndef test_missing():\n    assert check(None) == 401\n",
};

test("an agreed rule's proof tests get a quiet baseline: dropping a stated value from one later is the human's", (t) => {
  const root = repository(t, zeroRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/test_m.py": zeroRule["app/test_m.py"].replace('(0, "0")', "(0,)") });
  assert.match(run(root, "review", ".").stdout, /Open items: 1 for the human/);
});

test("a rule proved by fewer tests than before (a test deleted, its tag moved) is the human's", (t) => {
  const root = repository(t, zeroRule);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/test_m.py": "from app.m import check\n\n\n# pal-proof: pid_required/zero a practice id of 0 or \"0\" is rejected with 401\n" +
    "# pal-proof: pid_required/missing a missing practice id is rejected with 401\ndef test_missing():\n    assert check(None) == 401\n" });
  assert.match(run(root, "review", ".", "--details").stdout, /its cases are now proved by 1 test \(was 2\)/);
});

test("a status code in a constant's name (HTTP_401_UNAUTHORIZED) changed is the human's", (t) => {
  const code = (status: string) => "def check(alg):\n    # pal-intent: alg_required a token with no alg is rejected with 401\n    if not alg:\n        raise ValueError(status." + status + ")\n    return alg\n";
  const root = repository(t, { "pal.toml": ssoToml, "pal/app/m.py.pal": "routine check(alg)\n  !! [alg_required] a token with no alg is rejected with 401\n", "app/m.py": code("HTTP_401_UNAUTHORIZED") });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/m.py": code("HTTP_403_FORBIDDEN") });
  assert.match(run(root, "status").stdout, /Changes a value the intent's wording states: 401 \(stated in \[alg_required\]\)/);
});

test("a proof test inside describe(...) runs through PAL by its group and title", (t) => {
  const root = repository(t, {
    "pal.toml": runnerToml,
    "pal/web/rules.js.pal": "routine a()\n  !! [rule_a] a holds\n     ?? [one] a is one\n",
    "src/rules.js": "export function a() {\n  // pal-intent: rule_a a holds\n  return 1;\n}\n",
    "src/rules.test.js": 'import { describe, it } from "node:test";\nimport assert from "node:assert/strict";\nimport { a } from "./rules.js";\n' +
      'describe("rules", () => {\n  // pal-proof: rule_a/one a is one\n  it("a is one", () => assert.equal(a(), 1));\n  it("other", () => assert.equal(1, 1));\n});\n',
  });
  const ran = run(root, "verify", "!rule_a", "--run");
  assert.match(ran.stdout, /\(1 proof test\) · 1 passed/, ran.stdout);
  write(root, { "src/rules.js": "export function a() {\n  // pal-intent: rule_a a holds\n  return 2;\n}\n" });
  assert.match(run(root, "verify", "!rule_a", "--run").stdout, /1 not passed[\s\S]*failed: 1 test\n {4}src\/rules\.test\.js:\d+  rules > a is one/);
});

test("status names a PAL section of AGENTS.md that differs from this pal-cli's", (t) => {
  const root = repository(t, { ...twoRules, "AGENTS.md": "# Project\n\n<!-- pal:begin -->\nRun pal-cli check --complete.\n<!-- pal:end -->\n" });
  assert.match(run(root, "status").stdout, /The PAL section of AGENTS\.md differs from this pal-cli's[^\n]*\n\s*Run \(the refresh\): pal-cli init/);
});

test("E404 for one rule marked in two routines says which owner to write", (t) => {
  const root = repository(t, {
    "pal.toml": ssoToml, "pal/app/": "",
    "app/m.py": "def a():\n    # pal-intent: shared the token is hashed\n    return 1\n\n\ndef b():\n    # pal-intent: shared the token is hashed\n    return 2\n",
  });
  assert.match(run(root, "capture", "app").stdout, /To declare it once for both, write @<Class> on every marker when both sit in one class, else @module/);
});
