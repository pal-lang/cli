import assert from "node:assert/strict";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// The shape of command output an agent reads: no padding a long cell makes, nothing said twice.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const many = Array.from({ length: 30 }, (_, index) => `parameter_number_${index}`).join(", ");

test("outline: a routine with a very long signature does not set the column for every other row, and no line ends in spaces", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/shop.js.pal": `routine short()\n  !! [short_rule] short holds\n\nroutine wide(${many})\n`,
    "src/shop.js": `export function short() {\n  // pal-intent: short_rule short holds\n  return 1;\n}\n\nexport function wide(${many}) {\n  return 2;\n}\n`,
  });
  for (const args of [["outline", "."], ["outline", "--code", "."]]) {
    const out = run(root, ...args).stdout;
    const lines = out.split("\n");
    assert.ok(lines.every((line) => !/ $/.test(line)), `${args.join(" ")}: a line ends in spaces\n${out}`);
    const row = lines.find((line) => /short\(\)/.test(line))!;
    assert.ok(row.length < 120, `${args.join(" ")}: the short routine's row is padded to the long one\n${out}`);
  }
});

test("verify --run: a runner that stops before its tests and writes no report shows its exit code and its last lines, and nothing passes", (t) => {
  const script = "for (let i = 1; i <= 20; i++) console.error('  frame ' + i); console.error('Error: DATABASE_URL is not set'); process.exit(4)";
  const root = repository(t, {
    "pal.toml": `${toml}\n[test_runners.web]\ncommand = ["node", "-e", ${JSON.stringify(script)}, "{file}", "{test_pattern}", "{report}"]\n`,
    "pal/web/rules.js.pal": "routine a()\n  !! [rule_a] a holds\n     ?? [one] a is one\n",
    "src/rules.js": "export function a() {\n  // pal-intent: rule_a a holds\n  return 1;\n}\n",
    "src/rules.test.js": 'import test from "node:test";\nimport { a } from "./rules.js";\n// pal-proof: rule_a/one a is one\ntest("a is one", () => { if (a() !== 1) throw new Error("no"); });\n',
  });
  const out = run(root, "verify", ".", "--run").stdout;
  assert.match(out, /\(1 proof test\) · 0 passed · 1 not passed/, out);
  assert.match(out, /unverified: 1 test\n {4}src\/rules\.test\.js:\d+  a is one\n {6}rule_a\/one\n {6}The runner exited 4 and wrote no report\. The last 15 lines it printed \(of 21\):\n(?: {8} *frame \d+\n){14} {8}Error: DATABASE_URL is not set\n/, out);
  assert.doesNotMatch(out, /ENOENT/);
});

test("context --brief folds the decisions marked nowhere that rules name as their reason, as the full form does", (t) => {
  const reasons = ["fair_prices", "honest_totals", "open_books", "kept_promises", "plain_words"];
  const root = repository(t, {
    "pal.toml": toml,
    "pal/_map.pal": reasons.map((slug) => `!! [${slug}] ${slug.replace("_", " ")} hold.\n`).join("\n"),
    "pal/web/shop.js.pal": `routine total()\n  !! [total_rule] the total holds\n     ^^ [${reasons.join(", ")}]\n`,
    "src/shop.js": "export function total() {\n  // pal-intent: total_rule the total holds\n  return 1;\n}\n",
  });
  for (const args of [["context", "src/shop.js:3", "--brief"], ["context", "src/shop.js:3"]]) {
    const out = run(root, ...args).stdout;
    assert.match(out, /^ {8}workspace {5}5 intents served by others, no marker needed; those the intents here serve\s+are under SERVES/m, `${args.join(" ")}\n${out}`);
    assert.doesNotMatch(out.split("\nSERVES")[0]!, /\[plain_words\]/, `${args.join(" ")}\n${out}`);
  }
});

test("context REASONS: two rules at the spot under the same decision print it once, naming both", (t) => {
  const root = repository(t, {
    "pal.toml": toml,
    "pal/_map.pal": "!! [fair_prices] Prices are fair.\n\n!! [open_books] The books are open.\n",
    "pal/web/shop.js.pal": "routine total()\n  !! [total_rule] the total holds\n     ^^ [fair_prices]\n  !! [tax_rule] the tax holds\n     ^^ [fair_prices]\n  !! [ledger_rule] the ledger holds\n     ^^ [open_books]\n",
    "src/shop.js": "export function total() {\n  // pal-intent: total_rule the total holds\n  // pal-intent: tax_rule the tax holds\n  // pal-intent: ledger_rule the ledger holds\n  return 1;\n}\n",
  });
  const out = run(root, "context", "src/shop.js:5").stdout;
  const block = out.slice(out.indexOf("SERVES"), out.indexOf("\nFLOW"));
  assert.match(block, /^SERVES  \[(tax_rule|total_rule)\] and \[(tax_rule|total_rule)\] serve, nearest first:\n {10}\[fair_prices\] “Prices are fair\./m, out);
  assert.equal(block.match(/\[fair_prices\] “Prices are fair/g)?.length, 1, block);
  assert.match(block, /\n {8}\[ledger_rule\] serves, nearest first:\n {10}\[open_books\] “The books are open\./, block);
});

test("status: on a source that refuses in more than one way, the stated value's hint says the kind of the line that refuses", (t) => {
  const code = "export function exchange(claims, run) {\n  // pal-intent: caller_email an exchange is refused (422) when the token carries no email\n" +
    "  if (!claims.email) throw new HttpError(422, \"no email\");\n  // /pal-intent: caller_email\n  try { return run(); } catch (reason) {\n    return error(422, reason);\n  }\n}\n" +
    "function error(code, message) { return { code, message }; }\nclass HttpError extends Error { constructor(code, message) { super(message); this.code = code; } }\n";
  const root = repository(t, {
    "pal.toml": `${toml}\n[survey]\nrefusals = ["error"]\n`,
    "pal/web/swap.js.pal": "...\n\nroutine exchange(claims, run)\n  !! [caller_email] an exchange is refused (422) when the token carries no email\n",
    "src/swap.js": code,
  });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  const status = run(root, "status", ".").stdout;
  assert.match(status, /\[caller_email\]'s words name 422; the code also has it at src\/swap\.js:6, on a line that refuses \(returns an error value\), outside that intent's marked lines \(line 3\)/, status);
});

test("status: a stated value outside an agreed rule's span is backlog while its file is untouched, and back in the summary after an edit there", (t) => {
  const code = "export function exchange(claims, run) {\n  // pal-intent: caller_email an exchange is refused (422) when the token carries no email\n" +
    "  if (!claims.email) throw new HttpError(422, \"no email\");\n  // /pal-intent: caller_email\n  try { return run(); } catch (reason) {\n    throw new HttpError(422, reason);\n  }\n}\n" +
    "class HttpError extends Error { constructor(code, message) { super(message); this.code = code; } }\n";
  const root = repository(t, {
    "pal.toml": toml,
    "pal/web/swap.js.pal": "...\n\nroutine exchange(claims, run)\n  !! [caller_email] an exchange is refused (422) when the token carries no email\n",
    "src/swap.js": code,
  });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  const hint = /\[caller_email\]'s words name 422; the code also has it at src\/swap\.js:6, on a line that refuses, outside that intent's marked lines \(line 3\)/;
  const quiet = run(root, "status", ".").stdout;
  assert.match(quiet.slice(quiet.indexOf("Mapping backlog")), hint, quiet);
  assert.doesNotMatch(quiet.slice(0, quiet.indexOf("Mapping backlog")), hint, quiet);
  write(root, { "src/swap.js": code.replace("try { return run(); }", "try { return run() ?? null; }") });
  const edited = run(root, "status", ".").stdout;
  assert.match(edited.slice(0, edited.indexOf("Mapping backlog")), hint, edited);
});
