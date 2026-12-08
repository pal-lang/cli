import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// A changed value a rule states is named with what the code holds now: "5 is now 15 at file:line" when one new value
// of the same kind and comparison took its place; otherwise the new values with their lines, or that it no longer
// appears. In a helper the record keeps only stated values, so its current line is quoted, never paired.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\n';
const pal = "routine checkTitle(title, user)\n  !! [title_limit] a title longer than 5 characters is refused\n\n" +
  "routine sign(token)\n  !! [alg_named] a token is signed with RS256\n\n" +
  "routine readItem(user, item)\n  !! [owner_reads] a stranger gets 403\n";
const code = "import { refuse } from \"./access.js\";\n\n" +
  "export function checkTitle(title, user) {\n  // pal-intent: title_limit a title longer than 5 characters is refused\n  if (title.length > 5) throw new Error(\"long\");\n  // /pal-intent: title_limit\n  return title;\n}\n\n" +
  "export function sign(token) {\n  // pal-intent: alg_named a token is signed with RS256\n  const alg = \"RS256\";\n  return { token, alg };\n  // /pal-intent: alg_named\n}\n\n" +
  "export function readItem(user, item) {\n  // pal-intent: owner_reads a stranger gets 403\n  if (item.owner !== user.id) refuse();\n  // /pal-intent: owner_reads\n  return item;\n}\n";
const access = "export function refuse() {\n  throw new Error(\"403 refused\");\n}\n";

const agreed = (t: Parameters<typeof repository>[0], source = code) => {
  const root = repository(t, { "pal.toml": toml, "pal/web/app.js.pal": pal, "src/app.js": source, "src/access.js": access });
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr);
  run(root, "status");
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  return root;
};
const edit = (root: string, file: string, from: string, to: string) => {
  const text = readFileSync(join(root, file), "utf8");
  assert.ok(text.includes(from), from);
  write(root, { [file]: text.replace(from, to) });
};
const states = "changes a value the intent's wording states: ";

test("a stated number changed in place is named with its new value and line, in review and status alike", (t) => {
  const root = agreed(t);
  edit(root, "src/app.js", "title.length > 5", "title.length > 15");
  const review = run(root, "review", "!title_limit").stdout;
  assert.ok(review.includes(`${states}5 (stated in [title_limit]) is now 15 at src/app.js:5; the human's`), review);
  const status = run(root, "status", ".").stdout;
  assert.ok(status.includes("Changes a value the intent's wording states: 5 (stated in [title_limit]) is now 15 at src/app.js:5."), status);
});

test("a stated string changed in place is named with its new value", (t) => {
  const root = agreed(t);
  edit(root, "src/app.js", "\"RS256\"", "\"HS256\"");
  const review = run(root, "review", "!alg_named").stdout;
  assert.ok(review.includes(`${states}RS256 (stated in [alg_named]) is now HS256 at src/app.js:12`), review);
});

test("two new values where one stated value was: both named with their lines, no pairing", (t) => {
  const root = agreed(t);
  edit(root, "src/app.js", "if (title.length > 5)", "if (title.length > 15 || user.level > 3)");
  const review = run(root, "review", "!title_limit").stdout;
  assert.ok(review.includes(`${states}5 (stated in [title_limit]) no longer appears there; new values: 15 at src/app.js:5, 3 at src/app.js:5`), review);
  assert.doesNotMatch(review, /is now/, review);
});

test("the stated value's line removed: it no longer appears, with the changed code's place", (t) => {
  const root = agreed(t);
  edit(root, "src/app.js", "  if (title.length > 5) throw new Error(\"long\");\n", "  title = title.trim();\n");
  const review = run(root, "review", "!title_limit").stdout;
  assert.ok(review.includes(`${states}5 (stated in [title_limit]) no longer appears in its code (now src/app.js:3-8, src/app.js:5)`), review);
});

test("a stated value changed in a helper quotes the helper's line that holds a number now", (t) => {
  const root = agreed(t);
  edit(root, "src/access.js", "403 refused", "401 refused");
  const review = run(root, "review", "!owner_reads").stdout;
  assert.ok(review.includes("refuse · changes 403, a value [owner_reads] states (refuse no longer holds 403; its one line with a number now: " +
    "`throw new Error(\"401 refused\");` at src/access.js:2): what [owner_reads] allows may have changed"), review);
  assert.doesNotMatch(review, /403 is now/, review);
});

test("the same new value already written elsewhere in the routine: the line that holds the new one is named", (t) => {
  const root = agreed(t, code.replace("export function checkTitle(title, user) {\n", "export function checkTitle(title, user) {\n  if (title.length > 15) console.log(\"long\");\n"));
  edit(root, "src/app.js", "title.length > 5", "title.length > 15");
  const review = run(root, "review", "!title_limit").stdout;
  assert.ok(review.includes(`${states}5 (stated in [title_limit]) is now 15 at src/app.js:6;`), review);
});

test("status names a stated value changed in a helper as review does", (t) => {
  const root = agreed(t);
  edit(root, "src/access.js", "403 refused", "401 refused");
  const status = run(root, "status", ".").stdout;
  assert.ok(status.includes("A function the intent's code calls changes a value the intent's wording states: refuse changes 403, a value [owner_reads] states " +
    "(refuse no longer holds 403; its one line with a number now: `throw new Error(\"401 refused\");` at src/access.js:2)."), status);
});
