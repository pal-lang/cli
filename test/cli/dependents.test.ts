import assert from "node:assert/strict";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run } from "./run.js";

type Json = Record<string, any>;

const pal = (rule: string) => [
  "routine apply(total, code)",
  `  !! [save10] the code SAVE10 takes ${rule} off the total`,
  "",
].join("\n");

function fixture(): Record<string, string> {
  return {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n',
    "pal/web/discount.js.pal": pal("10%"),
    "src/discount.js": [
      "export function apply(total, code) {",
      "  // pal-intent: save10 the code SAVE10 takes 10% off the total",
      '  return code === "SAVE10" ? total * 0.9 : total;',
      "}",
    ].join("\n") + "\n",
    "src/cart.js": 'import { apply } from "./discount.js";\nexport function checkout(total, code) { return `Pay ${apply(total, code)}`; }\n',
    "src/page.js": 'import { checkout } from "./cart.js";\nexport function render(total) { return checkout(total, "SAVE10"); }\n',
    "src/other.js": "export function other() { return 1; }\n",
  };
}

test("context shows the rules a caller relies on through the code it calls", (t) => {
  const root = repository(t, fixture());
  const result = run(root, "context", "render", "--json");
  assert.equal(result.code, 0, result.stderr);
  const bundle = result.json as Json;
  assert.deepEqual(bundle.intents, []);
  assert.deepEqual(bundle.relies_on.map(({ slug, via }: Json) => [slug, via]), [["save10", ["@web/cart::checkout", "@web/discount::apply"]]]);
  assert.match(run(root, "context", "checkout").stdout,
    // Where the code it relies on is defined (line 1) and where the intent is marked in it (line 3): both, as they differ.
    /RELIES ON \[save10\] “the code SAVE10 takes 10% off the total”\n +via src\/discount\.js::apply\n +defined src\/discount\.js:1 · marked src\/discount\.js:3\n/);
  const unrelated = run(root, "context", "other", "--json").json as Json;
  assert.equal(unrelated.relies_on, undefined);
  assert.equal((run(root, "context", "apply", "--json").json as Json).relies_on, undefined, "its own intent is not inherited");
});

test("a changed rule names the callers that rely on it, in status and review", (t) => {
  const root = repository(t, fixture());
  // The rule is agreed first: only a change to an agreed rule can break what relies on it.
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as Json).reviewName).code, 0);
  write(root, { "pal/web/discount.js.pal": pal("20%") });
  const status = run(root, "status").stdout;
  assert.match(status, /Callers that rely on it \(found by reference; read each and test its behavior\): src\/cart\.js::checkout \(src\/cart\.js:2\)  export function checkout\(total, code\) \{ return `Pay \$\{apply\(total, code\)\}`; \}\n +src\/page\.js::render \(src\/page\.js:2\)  export function render/);
  assert.match(status, /check that the implementation and its callers still satisfy PAL/);
  const review = run(root, "review").stdout;
  assert.equal(review.match(/Callers that rely on it/g)?.length, 1, "named once per intent");
  // With the marker updated, the changed wording still names the callers to check.
  write(root, { "src/discount.js": fixture()["src/discount.js"]!.replace("10% off", "20% off") });
  const after = run(root, "review").stdout;
  assert.match(after, /Callers that rely on it \(found by reference; read each and test its behavior\): src\/cart\.js::checkout \(src\/cart\.js:2\)[\s\S]*Check each still holds under the changed intent/);
  assert.doesNotMatch(run(root, "status").stdout, /Callers that rely on it/);
});

test("a changed flow names the callers of its routine", (t) => {
  const files = fixture();
  files["pal/web/discount.js.pal"] = "routine apply(total, code)\n  return code|rate|cap\n";
  files["src/discount.js"] = [
    'function rate(code) { return code === "SAVE10" ? 0.9 : 1; }',
    "function cap(t) { return Math.min(t, 1000); }",
    "export function apply(total, code) {",
    "  const r = rate(code);",
    "  return cap(total * r);",
    "}",
  ].join("\n") + "\n";
  const root = repository(t, files);
  write(root, { "pal/web/discount.js.pal": "routine apply(total, code)\n  return code|cap|rate\n" });
  const status = run(root, "status").stdout;
  assert.match(status, /Move the call to rate in apply to after cap\.[\s\S]*Callers that rely on it \(found by reference; read each and test its behavior\): src\/cart\.js::checkout \(src\/cart\.js:2\)/);
  assert.match(status, /Check each still holds with the changed flow/);
  assert.doesNotMatch(run(root, "review").stdout, /stage:src\//, "a stage is named, not keyed");
});

test("a symbol in a file can be named with one colon, as agents first write it", (t) => {
  const root = repository(t, fixture());
  const one = run(root, "context", "src/cart.js:checkout", "--json");
  assert.equal(one.code, 0, one.stderr);
  assert.equal((one.json as Json).target.id, (run(root, "context", "src/cart.js::checkout", "--json").json as Json).target.id);
});

test("status shows an anchor no stage names (W601), so a clean plate is not claimed", (t) => {
  const files = fixture();
  files["src/discount.js"] = files["src/discount.js"]!.replace('  return code', '  // pal-anchor: pick_rate\n  return code').replace("total;\n}", "total;\n  // /pal-anchor: pick_rate\n}");
  const root = repository(t, files);
  const status = run(root, "status").stdout;
  assert.match(status, /Warnings\n  .*W601[\s\S]*name the anchor as a stage/, status);
});

test("record and verify end with what is left in the scope; verify closes the agent's items with no runner", (t) => {
  const root = repository(t, { ...fixture(), "pal/web/discount.js.pal": pal("10%"), "pal/web/other.js.pal": "routine other()\n  !! [one] other returns one\n",
    "src/other.js": "export function other() {\n  // pal-intent: one other returns one\n  return 1;\n}\n" });
  const first = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (first.json as Json).reviewName).code, 0);
  // The human edits the rule; the agent makes the code follow and touches other code too.
  write(root, { "pal/web/discount.js.pal": pal("20%"),
    "src/discount.js": fixture()["src/discount.js"]!.replace("10% off", "20% off").replace("0.9", "0.8"),
    "src/other.js": "export function other() {\n  // pal-intent: one other returns one\n  return 2 - 1;\n}\n" });
  assert.equal(run(root, "review", ".").code, 0);
  const preview = run(root, "approve", "preview", ".", "--json");
  const record = run(root, "approve", "record", (preview.json as Json).reviewName).stdout;
  // The reworded rule's code is reviewed again: agreeing new words does not show the code does them.
  assert.match(record, /Open items: none for the human; 2 for you\nRun \(yours close once the map agrees\): pal-cli verify \./);
  const verify = run(root, "verify", ".");
  assert.equal(verify.code, 0, verify.stdout + verify.stderr);
  assert.match(verify.stdout, /Closed 2 open items of yours: the map agrees with the code\.\n *Open items: none\n */);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
});

test("context shows how to add a rule at the spot, in the project's comment syntax", (t) => {
  const root = repository(t, fixture());
  // A spot that already has a rule: the ADD lines with --details.
  assert.doesNotMatch(run(root, "context", "apply").stdout, /^ADD /m);
  const text = run(root, "context", "apply", "--details").stdout;
  assert.match(text, /^ADD     an intent to routine apply\(total, code\) in pal\/web\/discount\.js\.pal, indented under it:\n {10}!! \[slug\] the intent in plain words\n {13}\?\? \[case\]/m);
  assert.match(text, /code: \/\/ pal-intent: slug the intent's words   test: \/\/ pal-proof: slug\/case the case's words\n {8}How: pal-cli docs workflow\/feature/);
  assert.doesNotMatch(run(root, "context", "apply", "--brief").stdout, /^ADD /m);
});

test("approve preview --record previews and records the human's own wording in one step", (t) => {
  const root = repository(t, fixture());
  const first = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (first.json as Json).reviewName).code, 0);
  write(root, { "pal/web/discount.js.pal": pal("20%"),
    "src/discount.js": fixture()["src/discount.js"]!.replace("10% off", "20% off").replace("0.9", "0.8") });
  const result = run(root, "approve", "preview", ".", "--record");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Intent \((?:new|changed): not agreed yet\) “the code SAVE10 takes 20% off the total[\s\S]*Recorded the wording above as agreed\.\n *Recorded agreement for 1 intent\(s\): \[save10\]\./);
  // PAL cannot know who ran it (an agent recording a rule the request states, or someone for a trial): no claim of whose words.
  assert.doesNotMatch(result.stdout, /human's own wording/);
  assert.equal((run(root, "decisions", "--json").json as Json).counts.proposed, 0);
});

test("status counts code PAL does not describe yet, without making it a finding", (t) => {
  const root = repository(t, fixture());
  assert.doesNotMatch(run(root, "status").stdout, /Code PAL does not describe yet/, "nothing to capture, no line");
  write(root, { "src/refund.js": "export function refund(total) {\n  // pal-intent: full_refund a refund returns the whole total\n  return total;\n}\n" });
  const status = run(root, "status").stdout;
  assert.match(status, /Summary\n(?:[^\n]*\n)+? *Code PAL does not describe yet: 1 PAL file would change \(pal\/web\/refund\.pal\); describe what matters, leave the rest\.\n\s+See \(the preview\): pal-cli capture \./);
  assert.doesNotMatch(run(root, "status", "!save10").stdout, /Code PAL does not describe yet/, "an intent target is not a path");
});

test("review lists every human decision, one line each when only its wording waits, and never pages them", (t) => {
  const many = Array.from({ length: 14 }, (_, i) => i);
  const files: Record<string, string> = {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n',
    "pal/web/rules.js.pal": many.map((i) => `routine r${i}()\n  !! [rule_${i}] rule ${i} holds\n`).join(""),
    "src/rules.js": many.map((i) => `export function r${i}() {\n  // pal-intent: rule_${i} rule ${i} holds\n  return ${i};\n}\n`).join(""),
  };
  const root = repository(t, files);
  const review = run(root, "review", ".").stdout;
  const human = review.slice(review.indexOf("Needs human decision\n"), review.indexOf("Closes on verify\n") >= 0 ? review.indexOf("Closes on verify\n") : undefined);
  for (const i of many) assert.match(human, new RegExp(`\\n  Intent \\[rule_${i}\\] · pal/web/rules\\.js\\.pal:\\d+ → Marker src/rules\\.js:\\d+(?:-\\d+)? · not agreed yet\\n`));
  assert.doesNotMatch(human, /Showing \d+ of/);
});
