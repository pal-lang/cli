import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commits, repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// The output rules of docs workflow/reading, checked on one small project: an instruction label ends in a
// command, every printed location is a target, one name per section, a range is shown whole, and `status
// changed` says what it resolved to.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const items = "export function readItem(user, item) {\n  // pal-intent: owner_reads only the owner reads an item; anyone else gets 403\n" +
  "  if (item.owner !== user.id) throw new Error(\"403\");\n  // /pal-intent: owner_reads\n  return item;\n}\n\n" +
  "export function deleteItem(user, item) {\n  // pal-intent: owner_deletes only the owner deletes an item; anyone else gets 403\n" +
  "  if (item.owner !== user.id) throw new Error(\"403\");\n  // /pal-intent: owner_deletes\n  return null;\n}\n";
const pal = "routine readItem(user, item)\n  !! [owner_reads] only the owner reads an item; anyone else gets 403\n     ?? [stranger] a stranger gets 403\n\n" +
  "routine deleteItem(user, item)\n  !! [owner_deletes] only the owner deletes an item; anyone else gets 403\n";
const tests = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readItem } from "./items.js";\n' +
  '// pal-proof: owner_reads/stranger a stranger gets 403\ntest("a stranger reads nothing", () => assert.throws(() => readItem({ id: 1 }, { owner: 2 })));\n';

const agreed = (t: Parameters<typeof repository>[0]) => {
  const root = repository(t, { "pal.toml": toml, "pal/web/items.js.pal": pal, "src/items.js": items, "src/items.test.js": tests });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  run(root, "status");
  return root;
};

/** The instruction lines of an output whose label is not followed by a command (docs workflow/reading, G17). */
function labelsWithoutCommand(text: string): string[] {
  const lines = text.split("\n");
  return lines.filter((line, index) => {
    const label = /^\s*(?:[A-Z]{2,}(?: [A-Z]{2,})*\s+)?(?:Next|Then|Run|Wait|List|See|Open|How|More)(?: \([^)]*\))?: ?(.*)$/.exec(line);
    if (!label) return false;
    const rest = label[1]!;
    return !rest.startsWith("pal-cli ") && !(rest === "" && (lines[index + 1] ?? "").trim().startsWith("pal-cli "));
  });
}

test("G17: every labelled instruction line ends in a command, across the daily commands", (t) => {
  const root = agreed(t);
  write(root, { "src/items.js": readFileSync(join(root, "src/items.js"), "utf8").replace("return null;", "return undefined;") });
  for (const args of [["status", "."], ["status", "src/items.js"], ["verify", "."], ["verify", ".", "--details"], ["verify", "!owner_reads"], ["review", "."],
    ["review", ".", "--details"], ["decisions"], ["decisions", "src/items.js"], ["decisions", "!owner_reads"], ["context", "src/items.js:3"],
    ["context", "src/items.js:3", "--brief"], ["outline"], ["survey"], ["note", "--scope", "src/items.js"], ["approve", ".", "--wording"]]) {
    const result = run(root, ...args);
    assert.deepEqual(labelsWithoutCommand(result.raw), [], `${args.join(" ")}:\n${result.raw}`);
  }
});

test("G20: context takes the path:line:col form refs prints, read as its line", (t) => {
  const root = agreed(t);
  const withColumn = run(root, "context", "src/items.js:3:7");
  assert.equal(withColumn.code, 0, withColumn.stderr);
  assert.match(withColumn.stdout, /^TARGET {2}src\/items\.js:3 {3}in readItem$/m);
  assert.equal(withColumn.stdout.replace(/^context: .*\n/, ""), run(root, "context", "src/items.js:3").stdout.replace(/^context: .*\n/, ""));
});

test("G21: one name per section: Summary in a scoped verify, proof tests, For the human, workflow/start", (t) => {
  const root = agreed(t);
  write(root, { "src/other.js": "export function f() {\n  // pal-intent: unknown_slug a marker PAL lacks\n  return 1;\n}\n" });
  const scoped = run(root, "verify", "!owner_reads").stdout;
  assert.match(scoped, /\nSummary\n/);
  assert.doesNotMatch(scoped, /^(?:In|Outside) this scope$/m);
  assert.match(scoped, /^ {2}Proof: \[owner_reads\] has a proof case \(1 proof test\)/m);
  assert.doesNotMatch(scoped, /tagged test/i);
  const help = run(root).stdout;
  assert.match(help, /How \(the guide\): pal-cli docs workflow\/start/);
  assert.match(run(root, "docs").stdout, /^Daily topics +pal-cli docs workflow\/start /m);
});

test("C2: a range target shows the whole range, past its first routine, and every intent marked in it", (t) => {
  const root = agreed(t);
  const range = run(root, "context", "src/items.js:3-10");
  assert.equal(range.code, 0, range.stderr);
  assert.match(range.stdout, /^TARGET {2}src\/items\.js:3-10 {3}the range; it starts in readItem/m);
  assert.match(range.stdout, /^CODE {4}src\/items\.js:3-10 \(starts in readItem, lines 1-6\)$/m);
  for (const line of [3, 6, 8, 10]) assert.match(range.stdout, new RegExp(`^ +> ${line}  `, "m"), `line ${line} shown`);
  assert.match(range.stdout, /^INTENTS at these lines/m);
  assert.match(range.stdout, /\[owner_reads\] marked/);
  assert.match(range.stdout, /\[owner_deletes\] marked, no proof case/);
});

test("C4: status changed says in its title what changed resolved to", (t) => {
  const root = agreed(t);
  assert.match(run(root, "status", "changed").stdout, /^status: changed \(nothing differs from the record; showing the whole workspace\)$/m);
  write(root, { "src/items.js": readFileSync(join(root, "src/items.js"), "utf8").replace("return null;", "return undefined;") });
  assert.match(run(root, "status", "changed").stdout, /^status: changed \(1 file differs from the record: src\/items\.js\)$/m);
});

test("G26: an error says error: first, and a close target comes with the command as typed", (t) => {
  const root = agreed(t);
  const typo = run(root, "decisions", "!owner_read");
  assert.equal(typo.code, 2);
  assert.match(typo.stderr, /^error: !owner_read: PAL has no intent \[owner_read\]\. Did you mean '!owner_reads'\?\n {2}Run: pal-cli decisions '!owner_reads'\n/);
  assert.match(run(root, "context", "src/nope.js:3").stderr, /^error: src\/nope\.js:3: no such file `src\/nope\.js`\./);
});

test("M2: audit names each item by the same subject in its default, --files and --details views", (t) => {
  const root = agreed(t);
  commits(root, [{}]);
  write(root, { "src/items.js": readFileSync(join(root, "src/items.js"), "utf8").replace('throw new Error("403");\n  // /pal-intent: owner_reads', 'throw new Error("forbidden");\n  // /pal-intent: owner_reads') });
  const subjects = (text: string) => [...text.matchAll(/(src\/items\.js:\d+(?:-\d+)?) +(?:A marked line changed · )?((?:governed span|enforcement point|stage|intent)[^\n]*)/g)].map(([, place, subject]) => `${place} ${subject!.trim()}`).sort();
  const plain = subjects(run(root, "audit", "--base", "HEAD").stdout);
  assert.ok(plain.length > 0, run(root, "audit", "--base", "HEAD").stdout);
  assert.deepEqual(subjects(run(root, "audit", "--base", "HEAD", "--files").stdout), plain);
  assert.deepEqual(subjects(run(root, "audit", "--base", "HEAD", "--details").stdout), plain);
});

test("M4: verify --require-agreed always says whether the agreement gate passed, and what the flag does once", (t) => {
  const root = agreed(t);
  const passed = run(root, "verify", ".", "--require-agreed");
  assert.match(passed.stdout, /^ {2}Agreement \(--require-agreed\): all 2 intents in scope are agreed, with every case: this check passes\.$/m);
  assert.equal(passed.stdout.match(/With --require-agreed, verify fails while any intent or case in scope is not agreed/g)?.length, 1);
  assert.match(passed.stdout, /Nothing of yours was closed: with --require-agreed verify reads only and closes no item\./);
  write(root, { "pal/web/items.js.pal": pal.replace("only the owner deletes an item", "only the owner or an admin deletes an item") });
  const failed = run(root, "verify", ".", "--require-agreed");
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /^ {2}Agreement \(--require-agreed\): 1 of 2 intents' words are agreed \(\[\w+\] not yet\): this check fails\.$/m);
  assert.equal(failed.stdout.match(/With --require-agreed, verify fails while any intent or case in scope is not agreed/g)?.length, 1);
});

test("M5: context says where an intent is marked in the same words in its full and --brief views", (t) => {
  const root = agreed(t);
  for (const args of [["context", "src/items.js:3"], ["context", "src/items.js:3", "--brief"]]) {
    const out = run(root, ...args).stdout;
    assert.match(out, /^ +marked at src\/items\.js:3$/m, `${args.join(" ")}:\n${out}`);
    assert.doesNotMatch(out, /^ +at src\/items\.js:\d/m);
    assert.doesNotMatch(out, /… the rest:/);
  }
});

test("M8: note --scope lists one tag's notes alone only when several tags are listed", (t) => {
  const root = agreed(t);
  write(root, { "src/items.js": `// pal-note: [doubt] is a deleted item still readable?\n${readFileSync(join(root, "src/items.js"), "utf8")}` });
  const one = run(root, "note", "--scope", "src/items.js").stdout;
  assert.match(one, /\[doubt\] ‘is a deleted item still readable\?’/);
  assert.doesNotMatch(one, /List/);
  write(root, { "src/items.js": `// pal-note: [missing-test] no test reads a deleted item\n${readFileSync(join(root, "src/items.js"), "utf8")}` });
  assert.match(run(root, "note", "--scope", "src/items.js").stdout, /List \(this tag's notes alone\): pal-cli note doubt --scope src\/items\.js/);
});

test("W1, W2: a step under CODE and an audit row too wide for one line keep to 100 columns", (t) => {
  const dir = "src/a_rather_long_folder_name_for_width_checks/and_a_second_long_folder_name";
  const body = Array.from({ length: 24 }, (_, n) => `  const step${n} = ${n};`).join("\n");
  const code = `export function readItem(user, item) {\n${body}\n  // pal-intent: owner_reads only the owner reads an item; anyone else gets 403\n  if (item.owner !== user.id) throw new Error("403");\n  // /pal-intent: owner_reads\n  return item;\n}\n`;
  const root = repository(t, { "pal.toml": toml, [`pal/web/${dir.slice(4)}/items.js.pal`]: "routine readItem(user, item)\n  !! [owner_reads] only the owner reads an item; anyone else gets 403\n", [`${dir}/items.js`]: code });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  run(root, "status");
  commits(root, [{}]);
  write(root, { [`${dir}/items.js`]: code.replace('new Error("403")', 'new Error("forbidden")') });
  // A line past 100 columns is a command alone on its line, a line of the project's code, or one unbreakable token
  // (after its label) alone at its place.
  const over = (text: string) => text.split("\n").filter((line) => line.length > 100 && !line.trim().startsWith("pal-cli ") && !/^ *>? *\d+  /.test(line)
    && !/^\s*(?:[A-Z]{2,}\s+)?\S+$/.test(line));
  const context = run(root, "context", `${dir}/items.js:27`).raw;
  assert.match(context, /^ +See \(the whole routine, lines 1-(\d+)\):\n +pal-cli context src\/\S+\/items\.js:1-\1$/m, context);
  assert.deepEqual(over(context), []);
  for (const view of [[], ["--files"], ["--details"]]) {
    const audit = run(root, "audit", "--base", "HEAD", ...view).raw;
    assert.deepEqual(over(audit), [], audit);
    assert.doesNotMatch(audit, /^ {20,}\[owner_reads\]$/m, "no slug alone far to the right");
    // The plain and --files rows: the place alone, what it is about two columns in.
    if (view[0] !== "--details") assert.match(audit, /^ {4}src\/\S+\/items\.js:\d+(?:-\d+)?\n {6}\S/m, audit);
  }
});
