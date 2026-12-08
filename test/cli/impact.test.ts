import assert from "node:assert/strict";
import { test } from "node:test";
import { impactFixture, sharePath, shareText } from "../impact-fixture.js";
import { commits, git, repository, toml, write } from "../repository.js";
import { run } from "./run.js";

type Json = Record<string, any>;
function json(root: string, ...args: string[]): Json {
  const result = run(root, ...args, "--json");
  assert.equal(result.code, 0, result.stderr);
  return result.json as Json;
}

test("dependency review groups an uncaptured helper with scoped intent evidence", (t) => {
  const root = repository(t, {});
  commits(root, [impactFixture()]);
  const check = run(root, "verify", "--details", "--json").stdout;
  write(root, { [sharePath]: shareText.replace("payload(todo);", "payload(todo).trim();") });
  const review = json(root, "audit", "--base", "HEAD", "--details");
  assert.equal(review.review.length, 1);
  const context = json(root, "context", "shareTask", "--brief");
  assert.deepEqual(context.intents, []);
  assert.deepEqual(context.indirect_impacts.items.map(({ slug }: Json) => slug), ["retry_share", "share_todo"]);
  assert.match(run(root, "context", "shareTask", "--brief").stdout, /INTENTS +none[\s\S]*INDIRECTLY AFFECTED INTENTS/);
  const byIntent = json(root, "audit", "--base", "HEAD", "--by-intent", "--details");
  assert.deepEqual(byIntent.review, review.review);
  assert.deepEqual(byIntent.impact_by_intent.items.map(({ slug }: Json) => slug), ["retry_share", "share_todo"]);
  assert.equal(json(root, "audit", "--base", "HEAD", "--by-intent", "--impact-offset", "2").impact_by_intent.items.length, 0);
  assert.equal(run(root, "audit", "--base", "HEAD", "--impact-offset", "2").code, 2);
  const [item] = review.review;
  assert.equal(item.kind, "dependency_impact");
  assert.equal(item.accept_id, undefined, "the group is not one approval record");
  assert.equal(item.code.symbol, "@web/share::shareTask");
  assert.deepEqual(item.impacts.map(({ slug }: Json) => slug), ["share_todo", "retry_share"]);
  assert.deepEqual(item.impacts[0].path, [{ caller: "@web/App.vue::shareTodo", file: "@web/App.vue", line: 5, col: 3 }]);
  assert.deepEqual(item.impacts[0].proof_tests, [{ file: "src/share.test.js", test: "sends title" }]);
  const text = run(root, "audit", "--base", "HEAD", "--details").stdout;
  assert.match(text, /potentially affected intents \(2\)/);
  assert.match(text, /src\/App.vue:5\) -> src\/share\.js::shareTask/);
  assert.match(item.action, /Run the listed proof tests/);
  const noProof = json(root, "audit", "--base", "HEAD", "!retry_share", "--details").review[0];
  assert.match(noProof.action, /Inspect the call path/);
  assert.doesNotMatch(noProof.action, /Run the listed proof tests/);
  const summary = json(root, "audit", "--base", "HEAD");
  assert.equal(summary.review[0].items, 1);
  assert.match(summary.review[0].message, /2 potentially affected intents/);
  assert.equal(run(root, "verify", "--details", "--json").stdout, check);
  assert.deepEqual(json(root, "audit", "--base", "HEAD", "pal/web/App.vue.pal", "--details").review[0].impacts.map(({ slug }: Json) => slug), ["share_todo", "retry_share"]);

  const scoped = json(root, "audit", "--base", "HEAD", "!share_todo", "--details");
  assert.equal(scoped.review[0].impacts.length, 1);
  assert.equal("checkpoint" in (scoped as object), false);
});

test("dependency review attaches to a stage and follows a deeper helper", (t) => {
  const root = repository(t, {});
  const fixture = impactFixture(true);
  commits(root, [fixture]);
  write(root, { [sharePath]: shareText.replace("payload(todo);", "payload(todo).trim();") });
  const direct = json(root, "audit", "--base", "HEAD", "--details").review;
  assert.equal(direct.length, 1);
  assert.equal(direct[0].kind, "span_changed");
  assert.equal(direct[0].impacts.length, 2);
  const text = run(root, "audit", "--base", "HEAD", "--details").stdout;
  // The step is a sentence, then the one command that runs the affected intents' proof tests.
  assert.match(text, /Read each call path above and confirm each affected intent still holds by running its proof tests\.\n *For you \(before the human looks\): pal-cli verify '!share_todo'[^\n]* --run/);
  assert.match(text, /confirm.*shareTask/i);
  write(root, { [sharePath]: shareText, "src/payload.js": "export function payload(todo) { return todo.title.trim(); }\n" });
  const deep = json(root, "audit", "--base", "HEAD", "--details").review;
  assert.equal(deep.length, 1);
  write(root, { [sharePath]: shareText.replace("payload(todo);", "payload(todo).trim();") });
  const grouped = json(root, "audit", "--base", "HEAD", "!share_todo", "--by-intent").impact_by_intent.items[0];
  assert.deepEqual(grouped.helpers.map(({ path }: Json) => path.length), [1, 2]);
  assert.equal(new Set(grouped.helpers.map(({ accept_id }: Json) => accept_id)).size, 2);
  assert.equal(grouped.proof_tests.length, 1);
  assert.equal(deep[0].code.symbol, "@web/payload::payload");
  assert.deepEqual(deep[0].impacts[0].path.map(({ caller }: Json) => caller), ["@web/App.vue::shareTodo", "@web/share::shareTask"]);
  write(root, { "src/payload.js": fixture["src/payload.js"]!, [sharePath]: shareText + "// commentary\n", "src/unrelated.js": "export function unrelated() { return 2; }\n" });
  assert.deepEqual(json(root, "audit", "--base", "HEAD", "--details").review, []);
  const noBase = repository(t, fixture);
  assert.equal(run(noBase, "audit", "--base", "HEAD").code, 2);
});

test("dependency review reports a bounded search even when no affected intent was reached", (t) => {
  const root = repository(t, {});
  const calls = [
    "export function leaf() { return 1; }",
    "export function three() { cycle(); return leaf(); }",
    "export function two() { return three(); }",
    "export function one() { return two(); }",
    "export function start() {",
    "  // pal-intent: entry keep the result",
    "  return one();",
    "}",
    "export function cycle() { return three(); }",
  ].join("\n");
  commits(root, [{
    "pal.toml": '[[sources]]\nalias="app"\npal="pal/app"\npath="src"\nlanguages=["javascript"]\n',
    "pal/app/m.pal": "routine start()\n  !! [entry] keep the result\n...\n",
    "src/m.js": calls,
  }]);
  write(root, { "src/m.js": calls.replace("return 1;", "return 2;") });
  const deep = json(root, "audit", "--base", "HEAD", "--details");
  assert.equal(deep.impact_limited, 1);
  assert.deepEqual(deep.impact_limited_at, ["@app/m::leaf"]);
  assert.deepEqual(deep.review, []);
  // The changed symbol whose search stopped is named, with the command that lists its callers.
  assert.match(run(root, "audit", "--base", "HEAD").stdout, /Dependency impact search reached a limit for 1 changed symbol in the workspace: src\/m\.js::leaf \(more callers than it follows\)\.\n {2}List \(every caller of one\): pal-cli refs src\/m\.js::leaf --up 30/);
  write(root, { "src/m.js": calls.replace("return leaf();", "return leaf() + 1;") });
  const near = json(root, "audit", "--base", "HEAD", "--details");
  assert.equal(near.review.length, 1);
  assert.equal(near.review[0].impacts[0].path.length, 3);
});

test("dependency review caps fanout and excludes uncertain and cross-source calls", (t) => {
  const root = repository(t, {});
  const config = toml(
    { alias: "app", pal: "pal/app", path: "src", language: "javascript" },
    { alias: "other", pal: "pal/other", path: "other", language: "javascript" },
  );
  const helper = "export function helper() { return 1; }";
  // Two methods named helper: receiver.helper() could be either, so it stays uncertain.
  const method = "export class Service { helper() { return 1; } }\nexport class Other { helper() { return 3; } }";
  const calls = [
    'import { helper } from "./helper.js";',
    ...Array.from({ length: 65 }, (_, i) => `function caller${i}() { return helper(); }`),
    "export function start(receiver) {",
    "  // pal-intent: entry keep the result",
    "  return receiver.helper();",
    "}",
  ].join("\n");
  commits(root, [{
    "pal.toml": config,
    "pal/app/m.pal": "routine start(receiver)\n  !! [entry] keep the result\n...\n",
    "pal/other/m.pal": "routine run()\n  !! [cross] use the result\n...\n",
    "src/helper.js": helper,
    "src/service.js": method,
    "src/m.js": calls,
    "other/m.js": 'import { helper } from "../src/helper.js";\nexport function run() {\n  // pal-intent: cross use the result\n  return helper();\n}\n',
  }]);
  write(root, { "src/helper.js": helper.replace("1", "2"), "src/service.js": method.replace("1", "2") });
  const review = json(root, "audit", "--base", "HEAD", "--details");
  assert.equal(review.impact_limited, 1);
  assert.deepEqual(review.impact_limited_at, ["@app/helper::helper"]);
  assert.deepEqual(review.review, []);
});
