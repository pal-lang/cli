import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { repository, write } from "../repository.js";
import { runPublic as cli } from "./run.js";

const pal = "routine apply(total, code)\n  !! [save10] the code SAVE10 takes 10% off the total\n    ?? [applies] SAVE10 reduces 100 to 90\n...\n";
const code = 'export function helper(x) { return x * 0.9; }\nexport function apply(total, code) {\n  // pal-intent: save10 the code SAVE10 takes 10% off the total\n  return code === "SAVE10" ? helper(total) : total;\n}\n';
const tests = 'import { apply } from "./discount.js";\n// pal-proof: save10/applies SAVE10 reduces 100 to 90\ntest("applies", () => { expect(apply(100, "SAVE10")).toBe(90); });\n';
const runner = "const [file, test] = process.argv.slice(2);\nconsole.log(`<testsuite><testcase file=\"${file}\" name=\"${test}\"/></testsuite>`);\n";

/** An agreed intent with a marker and a proof test; the human's approval is the baseline. */
function agreed(t: Parameters<typeof repository>[0]): string {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n' +
      '\n[test_runners.web]\ncommand = ["node", "runner.mjs", "{file}", "{test}"]\n',
    "runner.mjs": runner,
    "pal/web/discount.js.pal": pal,
    "src/discount.js": code,
    "src/discount.test.js": tests,
  });
  assert.equal(cli(root, "approve", "preview", ".", "--name", "base").code, 0);
  assert.match(cli(root, "approve", "record", "base").stdout, /Recorded \d+ code places? as (it is|they are) now: a later edit there is reviewed\./);
  assert.match(cli(root, "review").stdout, /No review items in this scope/);
  return root;
}

test("mid-rename the old slug is still a target, and proof_missing names the old-slug tags", (t) => {
  const root = agreed(t);
  write(root, {
    "pal/web/discount.js.pal": pal.replace("[save10]", "[save_ten]"),
    "src/discount.js": code.replace("pal-intent: save10", "pal-intent: save_ten"),
  });
  const old = cli(root, "review", "!save10", "--details");
  assert.equal(old.code, 0, old.stdout + old.stderr);
  assert.doesNotMatch(old.stdout, /PAL has no intent/);
  assert.match(old.stdout, /!save10 \(renamed to !save_ten in PAL, not agreed yet/);
  assert.match(old.stdout, /\[save10\] renamed to \[save_ten\], wording unchanged/);
  assert.match(cli(root, "approve", "preview", "!save10").stdout, /Intent \[save10\] renamed to \[save_ten\]/);
  // The test exists under the old slug: fix the tag, do not write another test.
  const status = cli(root, "status").stdout;
  assert.match(status, /proof_missing · src\/discount\.test\.js:2 tags pal-proof: save10\/applies, a slug PAL does not have \(E502: renamed or misspelled\)/);
  assert.match(status, /Change the tag to pal-proof: save_ten\/applies SAVE10 reduces 100 to 90[\s\S]*Do not write a new test/);
  assert.doesNotMatch(status, /Write a test in/);
  assert.match(status, /If the intent was renamed, write `pal-proof: save_ten\/applies`/);
  // A plain removal keeps the old slug a target too.
  write(root, { "pal/web/discount.js.pal": "routine apply(total, code)\n...\n" });
  const removed = cli(root, "review", "!save10", "--details");
  assert.equal(removed.code, 0, removed.stdout + removed.stderr);
  assert.match(removed.raw, /The intent as it stands\n {8}Intent \(removed: not agreed yet\)\n {8}Agreed before: not kept as text; see it with\n {10}git log -p -- pal\/web\/discount\.js\.pal\n/);
});

test("a test-only change reopens no dependency impact; a changed helper says why it reopened", (t) => {
  const root = agreed(t);
  write(root, { "src/discount.test.js": tests.replace('test("applies"', 'test("applies the discount"') });
  assert.doesNotMatch(cli(root, "review").stdout, /Dependency impact/);
  write(root, { "src/discount.test.js": tests, "src/discount.js": code.replace("x * 0.9", "x * 0.8") });
  const review = cli(root, "review", "!save10", "--details").stdout;
  assert.match(review, /Dependency impact · \[save10\] helper/);
  assert.match(review, /Helper code changed since its last assessment/);
  assert.doesNotMatch(review, /Previous source text is unavailable/);
});

test("a changed proof test body is an agent item, closed like the others", (t) => {
  const root = agreed(t);
  write(root, { "src/discount.test.js": tests.replace("toBe(90)", "toEqual(90)") });
  const review = cli(root, "review", "!save10", "--details").stdout;
  assert.match(review, /Closes on verify\n  Intent \[save10\][\s\S]*- Proof test changed · \[save10\] proof tests/);
  assert.match(review, /The record keeps fingerprints, not code\./);
  assert.doesNotMatch(review, /Needs human decision\n/);
  const verified = cli(root, "verify", "!save10", "--run");
  assert.equal(verified.code, 0, verified.stdout + verified.stderr);
  const closed = cli(root, "review", "resolve", "!save10", "--all", "--disposition", "preserved", "--rationale", "The test still asserts 90 off 100.");
  assert.equal(closed.code, 0, closed.stdout + closed.stderr);
  assert.match(cli(root, "review").stdout, /No review items in this scope/);
});

test("a proof test that drops a value its case states is not the agent's to close", (t) => {
  const root = agreed(t);
  write(root, { "src/discount.test.js": tests.replace("toBe(90)", "toBeLessThan(100)") });
  const review = cli(root, "review", "!save10").stdout;
  assert.match(review, /changes a value the intent's wording states: 90 \(stated in save10\/applies\) is now 100 at src\/discount\.test\.js:3; the human's/);
  assert.equal(cli(root, "verify", "!save10", "--run").code, 0);
  // The human's from the start: --all leaves it open, and --select is refused.
  const closed = cli(root, "review", "resolve", "!save10", "--all", "--disposition", "preserved", "--rationale", "looser");
  assert.match(closed.stdout, /No items the agent can close[\s\S]*Open items[^:\n]*: 1 for the human/);
  assert.match(cli(root, "review", "!save10").stdout, /Needs human decision[\s\S]*states: 90/);
  const unrelated = cli(root, "review", "resolve", "!save10", "--all", "--disposition", "preserved", "--rationale", "not the rule's number", "--value-unrelated");
  assert.equal(unrelated.code, 0, unrelated.stdout + unrelated.stderr);
});

test("a stated value moved into a constant is named, not refused", (t) => {
  const root = agreed(t);
  write(root, { "src/discount.test.js": tests.replace("import { apply }", "const EXPECTED = 90;\nimport { apply }").replace("toBe(90)", "toBe(EXPECTED)") });
  assert.match(cli(root, "review", "!save10").stdout, /moves 90 to src\/discount\.test\.js:1, outside the governed code/);
  assert.equal(cli(root, "verify", "!save10", "--run").code, 0);
  const closed = cli(root, "review", "resolve", "!save10", "--all", "--disposition", "preserved", "--rationale", "90 now in EXPECTED");
  assert.equal(closed.code, 0, closed.stdout + closed.stderr);
});

test("a stated value replaced by another is refused even where the old value still appears", (t) => {
  const root = agreed(t);
  write(root, { "src/discount.test.js": tests.replace("toBe(90)", "toBe(95)") + "// 90 off 100\n" });
  assert.match(cli(root, "review", "!save10").stdout, /changes a value the intent's wording states: 90 \(stated in save10\/applies\) is now 95 at src\/discount\.test\.js:3/);
  cli(root, "verify", "!save10", "--run");
  assert.match(cli(root, "review", "resolve", "!save10", "--all", "--disposition", "preserved", "--rationale", "x").stdout, /Open items[^:\n]*: 1 for the human/);
  const id = /Select: (c-[0-9a-f]+)/.exec(cli(root, "review", "!save10", "--details").stdout)?.[1];
  assert.ok(id);
  assert.equal(cli(root, "review", "resolve", "!save10", "--select", id, "--disposition", "preserved", "--rationale", "x").code, 2);
});

test("recording an agreement removes previews no record can take any more", (t) => {
  const root = agreed(t);
  write(root, { "pal/web/discount.js.pal": pal.replace("10% off", "10 percent off") });
  assert.equal(cli(root, "approve", "preview", "!save10", "--name", "first").code, 0);
  assert.equal(cli(root, "approve", "preview", ".", "--name", "second").code, 0);
  assert.equal(cli(root, "approve", "record", "first").code, 0);
  const left = readdirSync(join(root, ".pal", "agreement-preparations")).filter((name) => name.endsWith(".json"));
  assert.deepEqual(left, [], left.join(", "));
  assert.match(cli(root, "approve", "record", "second").stdout + cli(root, "approve", "record", "second").stderr, /No preview named second/);
});

test("a referral's rationale prints once", (t) => {
  const root = agreed(t);
  write(root, { "pal/web/discount.js.pal": pal.replace("10% off", "10 percent off") });
  const id = /Select: (w-[0-9a-f]+)/.exec(cli(root, "review", "!save10", "--details").stdout)?.[1];
  assert.ok(id);
  assert.equal(cli(root, "review", "resolve", "!save10", "--select", id, "--disposition", "needs-human-review", "--rationale", "Is 10 percent the same as 10%?").code, 0);
  for (const args of [["!save10", "--details"], ["!save10"], ["."], [".", "--details"]]) {
    const out = cli(root, "review", ...args).stdout;
    assert.equal(out.match(/Is 10 percent the same as 10%\?/g)?.length, 1, `review ${args.join(" ")}:\n${out}`);
  }
});

test("decisions --details names governed impact and summarises uses no decision covers", (t) => {
  const root = agreed(t);
  write(root, { "src/use.js": 'import { helper, apply } from "./discount.js";\nexport function a() { return helper(1); }\nexport function b() { return apply(1, "x"); }\n' });
  const out = cli(root, "decisions", "src/discount.js", "--details").stdout;
  assert.doesNotMatch(out, /\[unknown\]|certain-reference/);
  assert.match(out, /\[save10\]  its governed code src\/discount\.js::apply \(src\/discount\.js:4\) calls src\/discount\.js::helper/);
  assert.match(out, /Uses no intent covers[\s\S]*src\/discount\.js::helper  used by 1 caller no intent governs: src\/use\.js::a \(src\/use\.js:2\)/);
  assert.match(out, /src\/discount\.js::apply  used by 1 caller no intent governs: src\/use\.js::b \(src\/use\.js:3\); 1 test/);
});

test("a code item referred to the human waits under Needs human decision until its code changes", (t) => {
  const root = agreed(t);
  write(root, { "src/discount.js": code.replace("helper(total)", "helper(total) /* reordered */") });
  const id = /Select: (c-[0-9a-f]+)/.exec(cli(root, "review", "!save10", "--details").stdout)?.[1];
  assert.ok(id);
  const referred = cli(root, "review", "resolve", "!save10", "--select", id, "--disposition", "needs-human-review", "--rationale", "may change what SAVE10 applies to");
  assert.equal(referred.code, 0, referred.stdout + referred.stderr);
  const review = cli(root, "review", "!save10").stdout;
  assert.match(review, /Needs human decision[\s\S]*referred to the human: may change what SAVE10 applies to/);
  assert.match(review, /none for you/);
});

test("a routine renamed while its rule is reworded previews the real previous wording", (t) => {
  const root = agreed(t);
  write(root, {
    "pal/web/discount.js.pal": pal.replace("routine apply(", "routine applyCode(").replace("10% off the total", "10% off the total, once"),
    "src/discount.js": code.replace("function apply(", "function applyCode(").replace("10% off the total", "10% off the total, once"),
    "src/discount.test.js": tests.replace(/apply\(/g, "applyCode(").replace("{ apply }", "{ applyCode }"),
  });
  const preview = cli(root, "approve", "preview", ".").stdout;
  assert.match(preview, /its routine was renamed/);
  // The record keeps no earlier words: Previous says the words were agreed before, not "the same wording".
  assert.match(preview, /Previous: the words agreed earlier \(the record keeps their fingerprint/);
  assert.match(preview, /Proposed: “the code SAVE10 takes 10% off the total, once/);
});

test("a proof test that lost every assertion is named as no longer asserting", (t) => {
  const root = agreed(t);
  write(root, { "src/discount.test.js": tests.replace('expect(apply(100, "SAVE10")).toBe(90);', "apply(100, \"SAVE10\");") });
  assert.match(cli(root, "review", "!save10").stdout, /its test no longer asserts anything \(1 assertion line removed, none left\)/);
});

test("a proof test that lost some assertions with its rule's code is the human's", (t) => {
  const twoAsserts = tests.replace('expect(apply(100, "SAVE10")).toBe(90);', 'expect(apply(100, "SAVE10")).toBe(90);\n  expect(apply(100, "NOPE")).toBe(100);');
  const root = agreed(t);
  write(root, { "src/discount.test.js": twoAsserts });
  assert.equal(cli(root, "verify", ".", "--run").code, 0);
  const resolved = cli(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "adds a no-code case");
  assert.equal(resolved.code, 0, resolved.stdout + resolved.stderr);
  write(root, { "src/discount.test.js": tests, "src/discount.js": code.replace('code === "SAVE10"', 'code !== ""') });
  const review = cli(root, "review", "!save10").stdout;
  assert.match(review, /its tests lost 1 of 2 assertion lines \(1 left across them\)/);
  // The code edit drops "SAVE10", a value the rule states: it is the human's too.
  assert.match(review, /Needs human decision[\s\S]*lost 1 of 2 assertion lines/);
  assert.match(review, /Open items[^:\n]*: 2 for the human/);
});

test("a new rule whose marker governs only the top of its routine says so before the first close", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n',
    "pal/web/clear.js.pal": "routine clear(done)\n  !! [clear_done] clearing removes completed tasks and returns how many\n...\n",
    "src/clear.js": 'export function clear(done) {\n  // pal-intent: clear_done clearing removes completed tasks and returns how many\n  if (!done) throw new Error("only done");\n  const removed = done.length;\n  return removed;\n}\n',
  });
  // Before the first agreement the row folds, and its warning is listed once with the rows that agreement closes.
  assert.match(cli(root, "review", "!clear_done").stdout, /Span to check: \[clear_done\] governs 1 of the 5 code lines of clear/);
  assert.match(cli(root, "review", "!clear_done", "--details").stdout, /its marker governs 1 of the 5 code lines of clear \(\[clear_done\]; covers more\? close a region/);
  write(root, { "src/clear.js": 'export function clear(done) {\n  // pal-intent: clear_done clearing removes completed tasks and returns how many\n  if (!done) throw new Error("only done");\n  const removed = done.length;\n  return removed;\n  // /pal-intent: clear_done\n}\n' });
  assert.doesNotMatch(cli(root, "review", "!clear_done").stdout, /its marker governs|Spans to check/);
});
