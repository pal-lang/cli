import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// What review, approve and decisions say next to an item fits that item: the next step per block, the causes named,
// the counts, a partial --match, and a change for the human waiting under a rule whose wording is to be recorded.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const runner = '\n[test_runners.web]\ncommand = ["node", "--test", "--test-name-pattern={test_pattern}", "--test-reporter=junit", "{file}"]\n';
const helpers = "export function isPrivileged(user) {\n  return user.admin;\n}\n\n" +
  "export function sameOwner(item, user) {\n  return item.owner === user.id;\n}\n\n" +
  "export function owns(user, item) {\n  return sameOwner(item, user);\n}\n\n" +
  "export function refuse() {\n  throw new Error(\"403 refused\");\n}\n";
const items = 'import { isPrivileged, owns, refuse } from "./access.js";\n\n' +
  "export function readItem(user, item) {\n  // pal-intent: owner_reads only the owner or an admin reads an item; anyone else gets 403\n" +
  "  if (!isPrivileged(user) && !owns(user, item)) refuse();\n  // /pal-intent: owner_reads\n  return item;\n}\n\n" +
  "export function deleteItem(user, item) {\n  // pal-intent: owner_deletes only the owner or an admin deletes an item; anyone else gets 403\n" +
  "  if (!isPrivileged(user) && item.owner !== user.id) refuse();\n  // /pal-intent: owner_deletes\n  return null;\n}\n";
const pal = "routine readItem(user, item)\n  !! [owner_reads] only the owner or an admin reads an item; anyone else gets 403\n" +
  "     ?? [stranger] a stranger gets 403\n\nroutine deleteItem(user, item)\n" +
  "  !! [owner_deletes] only the owner or an admin deletes an item; anyone else gets 403\n     ?? [stranger] a stranger gets 403\n";
const tests = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readItem, deleteItem } from "./items.js";\n' +
  '// pal-proof: owner_reads/stranger a stranger gets 403\ntest("a stranger reads nothing", () => assert.throws(() => readItem({ id: 1 }, { owner: 2 })));\n' +
  '// pal-proof: owner_deletes/stranger a stranger gets 403\ntest("a stranger deletes nothing", () => assert.throws(() => deleteItem({ id: 1 }, { owner: 2 })));\n';

const agreed = (t: Parameters<typeof repository>[0], config = toml) => {
  const root = repository(t, { "pal.toml": config, "pal/web/items.js.pal": pal, "src/access.js": helpers, "src/items.js": items, "src/items.test.js": tests });
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr);
  run(root, "status");
  const clean = run(root, "status", ".").stdout;
  assert.match(clean, /no open items in this scope/, clean);
  return root;
};
const edit = (root: string, from: string, to: string) => {
  const text = readFileSync(join(root, "src/access.js"), "utf8");
  assert.ok(text.includes(from), from);
  write(root, { "src/access.js": text.replace(from, to) });
};

const pending = (text: string, from: string) => text.slice(text.indexOf(from), text.indexOf("\n  Intent [", text.indexOf(from) + 1) >= 0 ? text.indexOf("\n  Intent [", text.indexOf(from) + 1) : text.indexOf("\n\n", text.indexOf(from)));

test("a block with only the human's items names the resolve line that records their answer, not verify; the closing line names only the causes present", (t) => {
  const root = agreed(t);
  edit(root, "  return user.admin;", "  return user.admin || user.email.endsWith(\"@example.com\");");
  edit(root, "  return sameOwner(item, user);", "  console.log(\"owner check\");\n  return sameOwner(item, user);");
  const review = run(root, "review", ".").stdout;
  const block = pending(review, "  Intent [owner_reads]");
  assert.doesNotMatch(block, /pal-cli verify/, block);
  assert.match(block, /Then \(once the human answers\): pal-cli review resolve '!owner_reads' --select c-[0-9a-f]{12} --disposition preserved\n {4}Then \(if you put the code back instead\): pal-cli review resolve '!owner_reads' --select c-[0-9a-f]{12} --disposition fixed/, block);
  // The agent's row of that rule (owns) is still under Closes on verify, and the scope's verify step stays.
  assert.match(review, /Closes on verify\n[\s\S]*\[owner_reads\][^\n]*owns/, review);
  assert.match(review, /Next step\n *Run \(yours close once the map agrees[^\n]*\): pal-cli verify \./, review);
  assert.match(review, /2 code items are the human's to judge \(a changed condition\)\.\n *Ask the human once; after their answer, the resolve line under each intent closes it/, review);
  assert.doesNotMatch(review, /a dropped intent|weakened test|then refer/, review);
});

test("a changed stated value in a helper: the closing line names a changed value only", (t) => {
  const root = agreed(t);
  edit(root, "403 refused", "401 refused");
  const review = run(root, "review", ".").stdout;
  assert.match(review, /code items? (is|are) the human's to judge \(a changed value\)\./, review);
});

test("more of the human's items than rules: the count names the rules; a rule to reword with a change waiting under it says the order", (t) => {
  const root = agreed(t);
  edit(root, "  return user.admin;", "  return user.admin || user.email.endsWith(\"@example.com\");");
  const reword = (text: string) => text.replace("only the owner or an admin reads an item; anyone else gets 403", "only the owner or an admin reads an item; anyone else gets 403; a missing item gets 404");
  write(root, { "src/items.js": reword(items), "pal/web/items.js.pal": reword(pal) });
  const status = run(root, "status", ".").stdout;
  assert.match(status, /For the human: 3 items on intents \[owner_reads\][^;\n]* and \[owner_deletes\]/, status);
  const review = run(root, "review", ".").stdout;
  const then = review.slice(review.indexOf("Then, for the human"));
  assert.match(then, /^ *Then, for the human\n *2 code items are the human's to judge \(a changed condition\): recording the wording of \[owner_reads\] would also agree the change under it, so the human answers that first/, then);
  const preview = run(root, "approve", "!owner_reads").stdout;
  assert.match(preview, /Wait: recording this wording would also agree a change the human has not answered: Dependency impact · isPrivileged under \[owner_reads\] at src\/access\.js:\d+ \(c-[0-9a-f]{12}\)\. Order: the human answers it first, then the wording is recorded\. Their answer, recorded:\n {4}Then \(if they keep it as it is\): pal-cli review resolve '!owner_reads' --select c-[0-9a-f]{12} --disposition preserved/, preview);
  assert.match(preview, /Then \(after the human answers about the change above\): pal-cli approve '!owner_reads' --record/, preview);
  assert.match(run(root, "approve", "!owner_reads", "--wording").stdout, /Wait: recording this wording[\s\S]*Then \(after the human agrees and answers the change above\): pal-cli approve '!owner_reads' --record/);
  // A rule with no such change: no Wait line.
  const clean = agreed(t);
  write(clean, { "src/items.js": reword(items), "pal/web/items.js.pal": reword(pal) });
  assert.doesNotMatch(run(clean, "approve", "!owner_reads").stdout, /Wait:/);
});

test("--match with no rule holding every word lists the rules holding the most, half or more, and says so", (t) => {
  const root = agreed(t);
  const partial = run(root, "decisions", "--match", "admin deletes twice").stdout;
  assert.match(partial, /No intent holds every word of "admin deletes twice"; these hold 2 of its 3 words:\n {2}1 intent in 1 file/, partial);
  assert.match(partial, /only the owner or an admin deletes an item/, partial);
  assert.doesNotMatch(partial, /reads an item/, partial);
  // Every word held: as before, no such line.
  const full = run(root, "decisions", "--match", "admin deletes").stdout;
  assert.doesNotMatch(full, /No intent holds every word/, full);
  assert.match(full, /deletes an item/, full);
  // Fewer than half: nothing listed.
  assert.match(run(root, "decisions", "--match", "admin refund twice later").stdout, /No intent holds "admin" and "refund" and "twice" and "later"/);
  assert.match(run(root, "decisions", ".", "--details", "--match", "admin deletes twice").stdout, /Intents\n {2}No intent holds every word of "admin deletes twice"; these hold 2 of its 3 words:\n {2}\[owner_deletes\]/);
});
