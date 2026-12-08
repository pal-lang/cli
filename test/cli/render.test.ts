import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { colourOn, commandSpans, layout, paint, unpaint, verbatim, WIDTH, wrapLine } from "../../src/cli/render.js";
import { commits, repository, toml } from "../repository.js";
import { run, unwrap } from "./run.js";
import { placeLines, placeSplits, type Split } from "../../src/workflows/test-place.js";

// The output grammar (cli/render.ts, docs workflow/reading): one text for a terminal and a pipe; colour only repeats it.

const MAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "main.js");
const WEB = { alias: "web", pal: "pal/web", path: "src", language: "javascript", tests: ["src/**/*.test.js"] };
const RUNNER = '\n[test_runners.web]\ncommand = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]\n';
const CART = [
  "export const MAX_ITEMS = 20;",
  "",
  "export function addItem(user, cart, item) {",
  "  // pal-intent: cart_signed_in only a signed-in user may add to a cart; anyone else is refused with \"Sign in first\"",
  "  if (!user) {",
  "    throw new Error(\"Sign in first\");",
  "  }",
  "  // pal-intent: cart_limit a cart holds at most 20 items; adding one more is refused with \"Cart is full\", so that one order stays small enough for the warehouse to pack it in a single box and ship it the same day",
  "  // pal-note: [doubt] should staff carts hold more than twenty items when they order for a whole team at once?",
  "  if (cart.length + 1 > MAX_ITEMS) {",
  "    throw new Error(\"Cart is full\");",
  "  }",
  "  // /pal-intent: cart_limit",
  "  return [...cart, item];",
  "}",
  "",
].join("\n");
const TESTS = [
  "import { test } from \"node:test\";",
  "import assert from \"node:assert/strict\";",
  "import { addItem } from \"./cart.js\";",
  "",
  "// pal-proof: cart_signed_in/anonymous an anonymous user is refused",
  "test(\"anonymous is refused\", () => { assert.throws(() => addItem(null, [], 1), /Sign in first/); });",
  "",
  "// pal-proof: cart_limit/twenty_first the twenty-first item is refused",
  "test(\"twenty first is refused\", () => { assert.throws(() => addItem(\"u\", new Array(20).fill(1), 1), /Cart is full/); });",
  "",
].join("\n");

/** A project with agreed rules, then an edit that opens items for the human and the agent, and a new rule. */
const project = (t: Parameters<typeof repository>[0]): string => {
  const root = repository(t, {});
  commits(root, [{ "pal.toml": toml(WEB) + RUNNER, "package.json": "{\"type\":\"module\"}\n", "pal/web/.keep": "", "src/cart.js": CART, "src/cart.test.js": TESTS }]);
  const preview = run(root, "capture", "src/cart.js", "src/cart.test.js", "--json").json as { snapshot: string };
  assert.equal(run(root, "capture", "src/cart.js", "src/cart.test.js", "--apply", "--snapshot", preview.snapshot).code, 0);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  commits(root, [{ "pal/web/.keep": null }]);
  const path = join(root, "src/cart.js");
  writeFileSync(path, readFileSync(path, "utf8").replace("MAX_ITEMS = 20", "MAX_ITEMS = 25").replace("return [...cart, item];", "return [...cart, item].slice();")
    + "\nexport function emptyCart(user) {\n  // pal-intent: empty_needs_owner only the cart's owner may empty it\n  if (!user) throw new Error(\"Not yours\");\n  return [];\n}\n");
  return root;
};

const COMMANDS: string[][] = [
  ["status"], ["status", "--details"], ["status", "src/cart.js"], ["review", "."], ["review", ".", "--details"], ["review", "!cart_limit"],
  ["context", "src/cart.js:10"], ["context", "src/cart.js:1"], ["context", "src/cart.js"], ["context", "src/cart.js:10", "--brief"], ["context", "!cart_limit"],
  ["decisions"], ["decisions", "--all"], ["decisions", "src/cart.js"], ["decisions", "!cart_limit", "--details"],
  ["verify", "src/cart.js"], ["verify", "src/cart.js", "--run"], ["approve", "."], ["approve", ".", "--wording"], ["capture", "src/cart.js"],
  ["note", "doubt"], ["note", "--category", "note"], ["survey"], ["survey", "src/cart.js"], ["outline", "."], ["outline", "--code", "src/cart.js"],
  ["audit", "--base", "HEAD"], ["refs", "@web/cart::addItem"], ["calls", "@web/cart::addItem"], ["internal", "refs", "@web/cart::addItem"], ["internal", "calls", "@web/cart::addItem"], ["plugin", "list"],
  ["docs"], ["docs", "workflow/reading"], ["sdp"], ["version"], ["fmt", "--check"], ["--help"], ["status", "--help"], ["context"],
];

const spawn = (root: string, args: string[], env: Record<string, string>) =>
  spawnSync(process.execPath, [MAIN, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, NO_COLOR: "", FORCE_COLOR: "", ...env } });

test("every command prints the same text to a terminal and a pipe: with the colour codes taken out, byte for byte", (t) => {
  const root = project(t);
  for (const args of COMMANDS) {
    const piped = spawn(root, args, {});
    const coloured = spawn(root, args, { FORCE_COLOR: "1" });
    const name = args.join(" ");
    assert.doesNotMatch(piped.stdout + piped.stderr, /\x1b\[/, `${name}: a pipe gets no escape codes`);
    assert.equal(unpaint(coloured.stdout), piped.stdout, `${name}: stdout`);
    assert.equal(unpaint(coloured.stderr), piped.stderr, `${name}: stderr`);
    assert.equal(coloured.status, piped.status, `${name}: exit code`);
    if (piped.stdout.trim() && args[0] !== "version") assert.match(coloured.stdout, /\x1b\[\d/, `${name}: a terminal (FORCE_COLOR) gets colour`);
    // NO_COLOR wins over FORCE_COLOR, and --no-color turns it off as well.
    assert.equal(spawn(root, args, { FORCE_COLOR: "1", NO_COLOR: "1" }).stdout, piped.stdout, `${name}: NO_COLOR`);
  }
  assert.equal(spawn(root, ["status", "--no-color"], { FORCE_COLOR: "1" }).stdout, spawn(root, ["status"], {}).stdout);
  // JSON never carries colour, whatever the stream.
  assert.equal(spawn(root, ["status", "--json"], { FORCE_COLOR: "1" }).stdout, spawn(root, ["status", "--json"], {}).stdout);
});

test("a prose line is never wider than the width; code, PAL source, diffs, table rows and commands are printed whole", (t) => {
  const root = project(t);
  for (const args of [["status"], ["review", ".", "--details"], ["context", "src/cart.js:10"], ["decisions"], ["decisions", "src/cart.js"], ["verify", "src/cart.js"], ["approve", "."], ["note", "doubt"]]) {
    const printed = spawn(root, args, {}).stdout;
    // context prints its PAL routine as written before INTENTS.
    const out = args[0] === "context" ? printed.slice(printed.indexOf("\nINTENTS")) : printed;
    const lines = out.split("\n");
    lines.forEach((line, index) => {
      if (line.length <= WIDTH) return;
      // What may run past it: a command (never split; a runner's own on the line under "--run executes"), a
      // location, a test id, or a line printed as it is.
      const runner = /--run executes \(in [^)]*\):$/.test(lines[index - 1] ?? "");
      assert.ok(runner || /pal-cli |::|[\w/.-]+\.\w+:\d+|^ {8,}\d+ {2}|^\s*[!|?^]/.test(line), `${args.join(" ")}: ${line.length} columns: ${line}`);
    });
  }
});

test("each element has one textual device: headings at column 0, rule words in “…”, notes in ‘…’, instructions after Next:", (t) => {
  const root = project(t);
  const status = spawn(root, ["status"], {}).stdout;
  // Column 0 holds the title and the headings only.
  for (const line of status.split("\n").slice(1).filter((one) => one && !one.startsWith(" "))) assert.match(line, /^[A-Z][^.]*$/, line);
  assert.match(status, /^status: the whole workspace\n\nSummary\n {2}\S/);
  assert.match(status, /\nNext step\n(?: {2}.*\n)* {2}(?:Next: |For you: )/);
  const decisions = spawn(root, ["decisions", "src/cart.js"], {}).stdout;
  // The PAL file once for the rules that share it, the rule's words quoted under its name.
  assert.match(decisions, /\[cart_signed_in\] {2}agreed[^\n]*\n {4}PAL at pal\/web\/cart\.pal:\d+\n {4}“only a signed-in user/);
  assert.match(decisions, /\[cart_limit\] {2}agreed[^\n]*\n(?: {4}PAL at [^\n]*\n)? {4}“a cart holds at most 20 items/);
  assert.match(decisions, /Case \[twenty_first\] “the twenty-first item is refused”/);
  assert.match(unwrap(decisions), /Notes:\n +\[doubt\] ‘should staff carts hold more than twenty items when they order for a whole team at once\?’ at src\/cart\.js:9/);
  const context = spawn(root, ["context", "src/cart.js:10"], {}).stdout;
  assert.match(context, /\[cart_limit\] marked, 1\/1 cases tested\n {24}“a cart holds/);
  assert.match(context, /^NOTES {3}\[doubt\] ‘should staff carts/m);
  // A wrapped line continues under its last column or two in, never at column 0; a command is never split.
  const review = spawn(root, ["review", "."], {}).stdout;
  for (const line of review.split("\n")) for (const [start, end] of commandSpans(line)) assert.ok(end <= line.length && start >= 0);
  assert.match(review, /Then \(once the human answers\):\s+pal-cli review resolve '!cart_\w+' --select c-[0-9a-f]{12} --disposition preserved/);
});

test("colour follows the devices: one meaning per colour", () => {
  const text = "status: .\n\nSummary\n  Open items: 1 for the human; 2 for you (pal-cli review . lists them)\n  [cart_limit] “a cart holds 20” at src/cart.js:9\n  [doubt] ‘staff?’ at src/cart.js:8\n  Next: pal-cli verify . --run\n  failed: 1 test · passed: 2\n";
  const painted = paint(text, true);
  assert.equal(unpaint(painted), text);
  assert.equal(paint(text, false), text);
  const role = (code: string, word: string) => assert.ok(painted.includes(`\x1b[${code}m${word}`), `${word} carries ${code}: ${JSON.stringify(painted)}`);
  role("1", "status: .");
  role("1", "Summary");
  role("35", "for the human");
  role("94", "for you");
  role("36", "[cart_limit]");
  role("3", "“a cart holds 20”");
  role("4", "src/cart.js:9");
  role("2;3", "[doubt] ‘staff?’");
  role("33", "Next");
  role("33", "pal-cli verify . --run");
  role("31", "failed");
  role("32", "passed");
});

test("colour follows the role of the text: a state where a state stands, a case is no rule, labels bold, a note dim on every line, a command whole", () => {
  const text = [
    "TARGET  src/cart.js:9   in addItem",
    "SERVES  [cart_limit] serves, nearest first:",
    "IN FLOW none (code callers: REFS)",
    "RELIES ON [cart_open] “a cart is open”",
    "PLACING a recipe for a change here (the project's own instructions come first): pal-cli sdp express",
    "",
    "Needs human decision",
    "  [cart_limit]  agreed",
    "  Changed agreed cases: the words agreed earlier; an edit may break an agreed intent",
    "  New case [over_limit]",
    "  [doubt] ‘staff carts may need more than twenty items when",
    "    they order for a whole team’ at src/cart.js:8",
    "  One file in full: pal-cli audit --base 2a7afb2 tests/test_cart.py --details",
    "",
  ].join("\n");
  const painted = paint(text, true);
  assert.equal(unpaint(painted), text);
  const lines = painted.split("\n");
  // Every context label is bold and none is underlined.
  for (const [index, label] of [[0, "TARGET"], [1, "SERVES"], [2, "IN FLOW"], [3, "RELIES ON"], [4, "PLACING"]] as const) {
    assert.ok(lines[index]!.startsWith(`\x1b[1m${label}\x1b[0m`), `${label}: ${JSON.stringify(lines[index])}`);
  }
  assert.doesNotMatch(painted, /\x1b\[4m(?:TARGET|SERVES|IN FLOW|RELIES ON|PLACING)/);
  // Green only on a state in a state position, never on the word inside a sentence.
  assert.ok(lines[7]!.includes("\x1b[32magreed"), lines[7]);
  assert.doesNotMatch(lines[8]!, /\x1b\[32m/, "agreed inside a sentence is not green");
  // A case's name is not painted as a rule's.
  assert.doesNotMatch(lines[9]!, /\x1b\[36m\[over_limit\]/);
  // A wrapped note keeps dim italic on its next line.
  assert.match(lines[11]!, /\x1b\[2;3mthey order for a whole team’/);
  // A command is yellow from pal-cli to its last argument.
  assert.ok(lines[12]!.includes("\x1b[33mpal-cli audit --base 2a7afb2 tests/test_cart.py --details\x1b[0m"), lines[12]);
});

test("one spelling per file: a location prints as its repository path, a symbol id keeps its source", async () => {
  const { useSourcePaths } = await import("../../src/cli/render.js");
  useSourcePaths([{ alias: "web", path: "src" }]);
  try {
    assert.equal(layout("  at @web/cart.js:9 · via @web/cart::addItem (@web/cart.js:3)\n"), "  at src/cart.js:9 · via @web/cart::addItem (src/cart.js:3)\n");
    assert.equal(layout("  pal-cli internal refs @web/App.vue::save\n"), "  pal-cli internal refs @web/App.vue::save\n");
    assert.equal(layout("  pal-cli refs @web/App.vue::save --up\n"), "  pal-cli refs @web/App.vue::save --up\n");
    assert.equal(layout("  pal-cli calls @web/App.vue::save\n"), "  pal-cli calls @web/App.vue::save\n");
  } finally { useSourcePaths([]); }
});

test("colour is on for a terminal or FORCE_COLOR, never with NO_COLOR, off for a pipe", () => {
  assert.equal(colourOn({ isTTY: true }, {}), true);
  assert.equal(colourOn({ isTTY: false }, {}), false);
  assert.equal(colourOn({}, { FORCE_COLOR: "1" }), true);
  assert.equal(colourOn({}, { FORCE_COLOR: "0" }), false);
  assert.equal(colourOn({ isTTY: true }, { NO_COLOR: "1" }), false);
  assert.equal(colourOn({ isTTY: true }, { NO_COLOR: "1", FORCE_COLOR: "1" }), false);
  assert.equal(colourOn({ isTTY: true }, { TERM: "dumb" }), false);
});

test("wrapping: at the width, at a space, never inside a command or a location, continuation under the label", () => {
  const long = "  Next: make the code and PAL agree; pal-cli verify . --run re-checks this list and runs the proof tests in app/services/refund_service.py:144.";
  const lines = wrapLine(long);
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(line.length <= WIDTH, line);
  assert.ok(lines.slice(1).every((line) => line.startsWith(" ".repeat(8)) && line[8] !== " "), lines.join("\n"));
  assert.ok(lines.some((line) => line.includes("pal-cli verify . --run")));
  assert.ok(lines.some((line) => line.includes("app/services/refund_service.py:144.")));
  assert.equal(unwrap(lines.join("\n")), long);
  // A label never stands alone above its value: the value stays on its line even past the width.
  const label = wrapLine("    Once the human answers: pal-cli review resolve '!owner_reads' --select c-4d7c7defac96 --disposition preserved (or fixed)");
  assert.match(label[0]!, /^ {4}Once the human answers: pal-cli review resolve .* --disposition preserved$/);
  // Verbatim lines (code, PAL source) are kept as they are.
  const code = `          routine create(${"argument, ".repeat(20)}last)`;
  assert.equal(layout(`${verbatim(code)}\n`), `${code}\n`);
  // A table row with its last cell starting late is printed whole.
  const row = `  control        90   37235       264      66      586   21/80   ${"services/user_identity_service.py, ".repeat(3)}`;
  assert.deepEqual(wrapLine(row), [row]);
  // A plugin command keeps its kind and id: `plugin trust framework zorblet` is one command.
  const trust = wrapLine("framework/zorblet: changed since it was trusted. Review it, then run pal-cli plugin trust framework zorblet.");
  assert.ok(trust.some((line) => line.includes("pal-cli plugin trust framework zorblet.")), trust.join("\n"));
});

test("G14 and R2-20: one set of instruction labels, yellow; For you blue and For the human magenta; a security note not dim, its category red", () => {
  // A label leading to a command at the line's end is one of the set, with what it said in brackets.
  assert.deepEqual(layout("  list them: pal-cli note --category security").split("\n"), ["  List: pal-cli note --category security"]);
  assert.deepEqual(layout("           see it: pal-cli review .").split("\n"), ["           See: pal-cli review ."]);
  assert.deepEqual(layout("  each intent's cases: pal-cli decisions . --all").split("\n"), ["  List (each intent's cases): pal-cli decisions . --all"]);
  // After a sentence, the instruction takes its own line.
  assert.deepEqual(layout("  PAL maps 3 of 4 code files; the files: pal-cli survey").split("\n"), ["  PAL maps 3 of 4 code files.", "    List (the files): pal-cli survey"]);
  const yellow = (text: string) => `\x1b[33m${text}\x1b[0m`;
  assert.ok(paint("  List: pal-cli survey", true).includes(yellow("List:")), "a label is yellow");
  assert.ok(paint("  For you: nothing", true).includes("\x1b[94mFor you\x1b[0m"), "For you is blue");
  assert.ok(paint("  For the human: 1 item", true).includes("\x1b[35mFor the human\x1b[0m"), "For the human is magenta");
  assert.ok(!paint("  PAL maps 3 of 4 code files: the rest is yours to read.", true).includes("\x1b[94m"), "the rest is yours to read is no item");
  const security = paint("  [doubt] {categories: security} ‘the cookie alone lifts the check’ at app/x.py:3", true);
  assert.ok(security.includes("\x1b[31m{categories: security}\x1b[0m"), "the category tag is red");
  // With a project category beside it, and entities after it, the note is still an alarm.
  const mixed = paint("  [doubt] {categories: tax, security} {entities: Invoice} ‘the cookie’ at app/x.py:3", true);
  assert.ok(mixed.includes("\x1b[31m{categories: tax, security}\x1b[0m") && !mixed.includes("\x1b[2;3m"), mixed);
  assert.ok(paint("  [doubt] {categories: tax} ‘a plain note’ at app/x.py:3", true).includes("\x1b[2;3m"), "a note in a project category is dimmed like any note");
  assert.ok(!security.includes("\x1b[2;3m"), "a security note is not dimmed");
  // A wrapped line that starts with an ellipsis inside code (the E603 form) is no aside.
  assert.ok(!paint("          …]` without text.", true).startsWith("\x1b[2m"));
});

test("the test rows of one block take one form: when one name must go under its place, every name does, two in from its place", () => {
  const long = `tests/test_roles.py:119  TestRoleService::${"x".repeat(90)}`;
  const short = "tests/test_roles.py:139  TestRoleService::test_short";
  const split = Math.max(placeSplits("    ", long), placeSplits("    ", short)) as Split;
  assert.equal(placeSplits("    ", short), 0, "alone, the short one fits its line");
  const rows = [long, short].map((place) => placeLines("    ", place, "", 0, split));
  assert.deepEqual(rows.map((lines) => lines.length), [2, 2]);
  // The name two in from its path:line, even when it then passes the width: never pulled back to the path's column.
  assert.deepEqual(rows.map((lines) => /^ */.exec(lines[1]!)![0].length), [6, 6], "each name two in from its place");
  assert.ok(rows.flat().every((line) => line.length <= 100 || !/\s/.test(line.trim())));
});
