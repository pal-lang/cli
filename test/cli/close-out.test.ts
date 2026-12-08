import assert from "node:assert/strict";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// The short close-out: the agent's own items close on one verify; what changes a rule's meaning stays the human's;
// agreement has one form, approve <scope> and approve <scope> --record.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const runner = '\n[test_runners.web]\ncommand = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]\n';
const code = (condition: string, message: string, limit = "200") =>
  `export function check(value) {\n  // pal-intent: title @module a title is 1 to 200 characters\n  const title = value.trim();\n` +
  `  if (${condition.replace("LIMIT", limit)}) throw new Error("${message}");\n  return title;\n}\n`;
const files = (config: string) => ({
  "pal.toml": config,
  "pal/web/title.js.pal": "!! [title] a title is 1 to 200 characters\n   ?? [long] 201 characters are refused\n\nroutine check(value)\n",
  "src/title.js": code("!title || title.length > LIMIT", "bad"),
  "src/title.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { check } from "./title.js";\n' +
    '// pal-proof: title/long 201 characters are refused\ntest("201 characters are refused", () => assert.throws(() => check("x".repeat(201))));\n',
});
const agreed = (t: Parameters<typeof repository>[0], config: string) => {
  const root = repository(t, files(config));
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  run(root, "status");
  return root;
};

test("a message fix under an agreed rule closes on one verify with no test runner, naming the tests not run", (t) => {
  const root = agreed(t, toml);
  write(root, { "src/title.js": code("!title || title.length > LIMIT", "a title is 1 to 200 characters") });
  assert.match(run(root, "status", ".").stdout, /Summary\n *Open items: none for the human; 1 for you; no map problems\n *[\s\S]*Next step\n *For you: 1 open item of yours, which the check closes once the map agrees\n *Then: pal-cli verify \.\n/);
  const verify = run(root, "verify", ".");
  assert.equal(verify.code, 0, verify.stdout);
  assert.match(verify.stdout, /Closed 1 open item of yours: the map agrees with the code\.\n *Proof tests not run here: name them in your report\.\n *Open items: none\n *Report to the human/);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
});

test("with a runner, plain verify leaves an item under a tagged rule open; a passing --run closes it", (t) => {
  const root = agreed(t, toml + runner);
  write(root, { "src/title.js": code("!title || title.length > LIMIT", "a title is 1 to 200 characters") });
  const plain = run(root, "verify", ".");
  assert.match(plain.stdout, /still open: their proof tests have no current pass: pal-cli verify '!title\/long' --run/);
  // The summary says what the open item needs, never that none was open: the tests of which intents, and the run.
  assert.match(plain.stdout, /\n {2}Nothing of yours was closed: 1 item of yours stays open until the proof tests of \[title\] pass \(plain verify runs none\)\.\n {4}Run \(them; a pass closes it\): pal-cli verify \. --run\n/);
  assert.doesNotMatch(plain.stdout, /none was open and ready to close/);
  assert.deepEqual((run(root, "verify", ".", "--json").json as { closed: { waitingOn: string[] } }).closed.waitingOn, ["title"]);
  assert.match(plain.stdout, /Open items: none for the human; 1 for you\n *Run \(their proof tests; a pass closes it\): pal-cli verify \. --run/);
  const ran = run(root, "verify", ".", "--run");
  assert.equal(ran.code, 0, ran.stdout);
  assert.match(ran.stdout, /Closed 1 open item of yours: the map agrees with the code and the proof tests passed\.\n *Open items: none/);
});

test("a changed condition under an agreed rule stays the human's after verify; a repair in the same shape does not", (t) => {
  const root = agreed(t, toml);
  write(root, { "src/title.js": code("!title || title.length > LIMIT || title.startsWith(\"#\")", "bad") });
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Needs human decision[\s\S]*condition changed since its last review, now `!title \|\| title\.length > 200 \|\| title\.startsWith\("#"\)`/);
  const verify = run(root, "verify", ".").stdout;
  assert.doesNotMatch(verify, /Closed/);
  assert.match(verify, /Open items: 1 for the human, on [^;]*; none for you\n *See \(the code items? to ask the human about, in business terms\): pal-cli review/);
  // Same comparison, a value cleaned before it: the agent's, closed by verify.
  const other = agreed(t, toml);
  write(other, { "src/title.js": code("!title || String(title).length > LIMIT", "bad") });
  assert.match(run(other, "verify", ".").stdout, /Closed 1 open item of yours/);
});

test("a comparison that changes (> to >=) is the human's; a stated value that changes is the human's", (t) => {
  const root = agreed(t, toml);
  write(root, { "src/title.js": code("!title || title.length >= LIMIT", "bad") });
  assert.match(run(root, "verify", ".").stdout, /Open items: 1 for the human[^\n]*; none for you/);
  const value = agreed(t, toml);
  write(value, { "src/title.js": code("!title || title.length > LIMIT", "bad", "300") });
  const verify = run(value, "verify", ".").stdout;
  assert.doesNotMatch(verify, /Closed/);
  assert.match(verify, /Open items: 1 for the human, on [^;]*; none for you/);
});

test("approve <scope> shows the wording and --record records it; a wording changed since the last preview is shown again first", (t) => {
  const root = repository(t, files(toml));
  const shown = run(root, "approve", ".");
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /Intent \((?:new|changed): not agreed yet\) “a title is 1 to 200 characters/);
  assert.match(shown.stdout, /Run \(after their yes, or now if the human's own request asked for this intent; if unsure, ask\): pal-cli approve \. --record\n/);
  write(root, {
    "pal/web/title.js.pal": files(toml)["pal/web/title.js.pal"].replace("1 to 200", "1 to 150"),
    "src/title.js": code("!title || title.length > LIMIT", "bad").replace("1 to 200", "1 to 150"),
  });
  const refused = run(root, "approve", ".", "--record");
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /The wording changed since the last preview of this scope \(review-[0-9a-f]+\)\. Nothing was recorded\./);
  assert.match(run(root, "approve", ".").stdout, /Intent \((?:new|changed): not agreed yet\) “a title is 1 to 150 characters/);
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.match(recorded.stdout, /Recorded agreement for 1 intent\(s\): \[title\]\./);
  // The named forms keep working for the editor and older sessions.
  assert.equal(run(root, "approve", "preview", ".").code, 0);
  const bad = run(root, "approve", ".", "--recrd");
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /unknown option --recrd: approve takes --record or --wording\./);
});

test("a malformed marker in another file holds verify . but names the files of the agent's items, and their own verify closes them", (t) => {
  const root = agreed(t, toml);
  write(root, {
    "src/title.js": code("!title || title.length > LIMIT", "a title is 1 to 200 characters"),
    // Someone else's line elsewhere that PAL cannot read: the agent's item is not in that file.
    "src/other.test.js": 'import test from "node:test";\n// pal-proof: title/too-long a long title is refused\ntest("other", () => {});\n',
  });
  const wide = run(root, "verify", ".");
  assert.equal(wide.code, 1, wide.stdout);
  assert.match(wide.stdout, /E603/);
  assert.doesNotMatch(wide.stdout, /Closed/);
  assert.match(wide.stdout, /\n *1 open item of yours is in src\/title\.js, which the findings above do not touch\.\n *See \(to check it on its own\): pal-cli verify src\/title\.js\n *For you: fix the proof tag in src\/other\.test\.js/);
  const own = run(root, "verify", "src/title.js");
  assert.equal(own.code, 0, own.stdout);
  assert.match(own.stdout, /Closed 1 open item of yours: the map agrees with the code\./);
  // A finding in the item's own file names nothing: that verify would not close it either.
  write(root, { "src/title.js": code("!title || title.length > LIMIT", "a title is 1 to 200 characters!") + "// pal-proof: title/bad-name x\n" });
  assert.doesNotMatch(run(root, "verify", ".").stdout, /which the findings above do not touch/);
});
