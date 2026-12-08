import assert from "node:assert/strict";
import { test } from "node:test";
import { impactFixture, sharePath, shareText } from "../impact-fixture.js";
import { commits, repository, write } from "../repository.js";
import { run } from "./run.js";

type Report = Record<string, any>;
function report(root: string, ...args: string[]): Report {
  const result = run(root, ...args, "--json");
  assert.equal(result.code, 0, result.stderr);
  return result.json as Report;
}

test("batches keep per-target order, merge overlapping paths, and reject invalid operands", (t) => {
  const root = repository(t, impactFixture());
  const { results: contexts } = report(root, "context", "@web/App.vue", "src/App.vue", "shareTask", "--brief");
  assert.deepEqual(contexts.map(({ target }: Report) => target.file), ["@web/App.vue", "@web/share.js"]);
  const single = report(root, "context", "shareTask", "--brief");
  assert.deepEqual(contexts[1].target, single.target);
  assert.deepEqual(contexts[1].work, single.work);
  assert.equal(run(root, "context", "shareTask", "no_such_symbol").code, 2);
  write(root, { "src/a.js": "export function duplicate() {}\n", "src/b.js": "export function duplicate() {}\n" });
  const ambiguous = run(root, "calls", "shareTask", "duplicate");
  assert.equal(ambiguous.code, 2);
  assert.match(ambiguous.stderr, /duplicate:.*symbol of several files/i);
  assert.equal(run(root, "status", "@web", "").code, 2);

  const { results: calls } = report(root, "calls", "shareTask", "shareTodo");
  assert.deepEqual(calls.map(({ sites }: Report) => sites.length), [1, 2]);
  const { results: refs } = report(root, "refs", "h", "shareTask", "--up", "--symbol", "payload");
  assert.equal(refs.length, 2);
  assert.ok(refs.every(({ mode }: Report) => mode === "h"));
  assert.deepEqual(report(root, "survey", "@web", "src/share.js").sources, report(root, "survey", "@web").sources);
  assert.deepEqual(report(root, "outline", "@web", "src/share.js", "--code").files, report(root, "outline", "@web", "--code").files);
  assert.deepEqual(report(root, "docs", "context", "refs", "context").topics.map(({ id }: Report) => id), ["context", "refs"]);
  assert.equal(run(root, "docs", "all", "context").code, 2);
});

test("combined verification counts overlapping diagnostics once", (t) => {
  const root = repository(t, impactFixture());
  const single = run(root, "verify", ".", "--json");
  const mixed = run(root, "verify", ".", "pal/web", "--json");
  assert.equal(mixed.code, single.code);
  assert.deepEqual((mixed.json as Report).errors, (single.json as Report).errors);
});
