import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readProjectRecord } from "../../src/workflows/project-record.js";
import { join } from "node:path";
import { test } from "node:test";
import { impactFixture, sharePath, shareText } from "../impact-fixture.js";
import { recordPaths, repository, write } from "../repository.js";
import { runRaw as cli } from "./run.js";

interface Proposal { key: string; before: { wording: string } | null; after: { wording: string } | null }
interface Review { codeEvidence: { id: string; key: string }[]; proposedDecisions: Proposal[] }

function review(root: string, ...scope: string[]): Review {
  const result = cli(root, "review", ...scope, "--json");
  assert.equal(result.code, 0, result.stderr);
  return result.json as Review;
}

test("named approval keeps the exact subset and refuses stale or already recorded wording", (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  const path = "pal/web/App.vue.pal";
  const before = review(root, path);
  assert.ok(before.proposedDecisions.length > 1);
  const choice = before.proposedDecisions[0]!;
  const shown = cli(root, "approve", "preview", path, "--select", choice.key, "--json");
  assert.equal(shown.code, 0, shown.stderr);
  const { reviewName, changes } = shown.json as { reviewName: string; changes: (Proposal & { display: string })[] };
  assert.deepEqual(changes.map(({ display, ...change }) => change), [choice]);
  assert.match(changes[0]!.display, /^Intent \[retry_share\] in shareAgain/);
  assert.equal(cli(root, "approve", "record", reviewName).code, 0);
  assert.equal(cli(root, "approve", "record", reviewName).code, 2);
  const after = review(root, path);
  assert.equal(after.proposedDecisions.length, before.proposedDecisions.length - 1);
  // The approved intent's current code closes as the agreed baseline; the other intent's own code stays open. A helper
  // is recorded once, whichever rules reach it: recorded with this agreement, unchanged, it is settled for the other too.
  const slug = JSON.parse(choice.key)[3] as string;
  const approved = (key: string) => key === `intent:${slug}` || key.startsWith("[\"impact\"");
  assert.ok(before.codeEvidence.some(({ key }) => key.startsWith("[\"impact\"") && !key.endsWith(`,"${slug}"]`)));
  assert.deepEqual(after.codeEvidence, before.codeEvidence.filter(({ key }) => !approved(key)));
  assert.ok(after.codeEvidence.length > 0);

  assert.equal(cli(root, "approve", "preview", path, "--name", "stale").code, 0);
  write(root, { [path]: "" });
  assert.equal(cli(root, "approve", "record", "stale").code, 2);
  const removed = cli(root, "approve", "preview", path);
  assert.equal(removed.code, 0, removed.stderr);
  assert.match(removed.stdout, /removed: not agreed yet/);
  assert.equal(cli(root, "approve", "preview", "changed").code, 2);
});

test("resolution binds a group to saved code and requires current tagged results", (t) => {
  const fixture = impactFixture();
  const root = repository(t, {
    ...fixture,
    "pal.toml": fixture["pal.toml"] + '\n[test_runners.web]\ncommand = ["node", "runner.mjs", "{file}", "{test}"]\n',
    "runner.mjs": 'const [file, name] = process.argv.slice(2); console.log(`<testsuite><testcase file="${file}" name="${name}"/></testsuite>`);',
  });
  const initial = review(root, sharePath);
  const resolve = (ids: readonly { id: string }[]) => cli(root, "review", "resolve", sharePath,
    ...ids.flatMap(({ id }) => ["--select", id]), "--disposition", "preserved", "--rationale", "Compared the saved call paths and behavior.");
  assert.ok(initial.codeEvidence.length > 1);
  assert.equal(resolve(initial.codeEvidence).code, 2);
  assert.equal(cli(root, "verify", "!share_todo/native", "--run").code, 0);
  const current = review(root, sharePath);
  assert.equal(resolve(current.codeEvidence).code, 0);
  assert.deepEqual(review(root, sharePath).codeEvidence, []);
  const plan = cli(root, "verify", sharePath, "--json");
  assert.equal((plan.json as { tests: unknown[] }).tests.length, 1);
  write(root, { [sharePath]: shareText.replace("payload(todo)", "payload(todo).trim()") });
  assert.equal(resolve(current.codeEvidence).code, 2);
  assert.equal(resolve(review(root, sharePath).codeEvidence).code, 2);
});

test("a helper is recorded once: a change to it opens one item per rule that reaches it, and one line of the record changes", (t) => {
  const root = repository(t, impactFixture());
  assert.equal(cli(root, "approve", "preview", ".", "--name", "all").code, 0);
  assert.equal(cli(root, "approve", "record", "all").code, 0);
  // A helper line is `fn <file> <name> <fingerprint>`, its file written from the folder's code (`./`, the header's).
  const helperLines = () => recordPaths(root).flatMap((path) => {
    const text = readFileSync(join(root, path), "utf8");
    const dir = /^# \.\/ = (.+)$/m.exec(text)?.[1];
    return text.split("\n").filter((line) => line.startsWith("fn ")).map((line) => {
      const [, file, id, print] = line.split(" ");
      return { line, file: dir && file!.startsWith("./") ? `${dir === "." ? "" : `${dir}/`}${file!.slice(2)}` : file!, id: id!, print: print! };
    });
  }).sort((a, b) => a.file < b.file ? -1 : 1);
  const agreed = helperLines();
  // shareTask and payload, each once, though both rules reach them: no rule, no call path, one code fingerprint.
  assert.deepEqual(agreed.map(({ file, id }) => ["impact", file, id]), [["impact", "src/payload.js", "payload"], ["impact", sharePath, "shareTask"]]);
  assert.ok(agreed.every(({ print }) => /^[0-9a-f]{16}$/.test(print)), agreed.map(({ line }) => line).join("\n"));
  write(root, { "src/payload.js": "export function payload(todo) { return todo.title.trim(); }\n" });
  const items = review(root, ".").codeEvidence.filter(({ key }) => key.startsWith('["impact","src/payload.js"'));
  assert.deepEqual(items.map(({ key }) => JSON.parse(key)[3]).sort(), ["retry_share", "share_todo"]);
  assert.match(cli(root, "review", ".").stdout, /Dependency impact · \[retry_share\] payload[\s\S]*Dependency impact · \[share_todo\] payload|Dependency impact · \[share_todo\] payload[\s\S]*Dependency impact · \[retry_share\] payload/);
  assert.equal(cli(root, "verify", ".").code, 0);
  assert.deepEqual(review(root, ".").codeEvidence, []);
  const after = helperLines();
  assert.equal(after.length, 2);
  assert.deepEqual(after.filter(({ line }) => !agreed.some((was) => was.line === line)).map(({ file, id }) => ["impact", file, id]), [["impact", "src/payload.js", "payload"]]);
});

test("an older pal-record.json moves into the line files on the first status, with the same open items", (t) => {
  const root = repository(t, impactFixture());
  assert.equal(cli(root, "approve", "preview", ".", "--name", "all").code, 0);
  assert.equal(cli(root, "approve", "record", "all").code, 0);
  // Open items of each kind: a helper, a rule's own code, a reworded rule.
  write(root, { "src/payload.js": "export function payload(todo) { return todo.title.trim(); }\n" });
  write(root, { [sharePath]: shareText.replace("payload(todo)", "payload(todo) ") });
  const { record } = readProjectRecord(root);
  const entries = (list: typeof record.evidence) => list.map(({ key, wording, digest, against }) => ({ key, wording, digest, ...(against ? { against } : {}) }));
  const legacy = { version: 4, agreements: entries(record.agreements), evidence: entries(record.evidence) };
  for (const path of recordPaths(root)) rmSync(join(root, path));
  writeFileSync(join(root, "pal-record.json"), JSON.stringify(legacy, null, 2));
  const before = { review: cli(root, "review", ".").stdout, details: cli(root, "review", ".", "--details", "--json").json };
  assert.ok(review(root, ".").codeEvidence.length, "items are open");
  const status = cli(root, "status", ".");
  assert.match(status.stdout, /^Moved pal-record\.json into \d+ record files? \(\.pal-record, beside the PAL files; written by pal-cli\): commit them with the removal\.$/m);
  assert.ok(!existsSync(join(root, "pal-record.json")));
  assert.ok(recordPaths(root).length);
  assert.equal(cli(root, "review", ".").stdout, before.review);
  assert.deepEqual(cli(root, "review", ".", "--details", "--json").json, before.details);
  assert.deepEqual(entries(readProjectRecord(root).record.evidence), legacy.evidence);
  // Said once: the next status has nothing to move.
  assert.doesNotMatch(cli(root, "status", ".").stdout, /Moved pal-record/);
});
