import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openItemsLine, scopeLabel } from "../../src/workflows/worklist-report.js";
import { gitDiff } from "../../src/workflows/git-pointer.js";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// status and review say no more, and no less, than the facts: the open items head status while anything waits, a
// narrower scope names itself, one edited range is named alone, and the Git pointer is a command or nothing.

function run(root: string, ...args: string[]) {
  const context = process.env["NODE_TEST_CONTEXT"];
  delete process.env["NODE_TEST_CONTEXT"];
  try { return runCli(root, ...args); }
  finally { if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context; }
}

const toml = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n';
const helpers = "export function isPrivileged(user) {\n  return user.admin;\n}\n\nexport function refuse() {\n  throw new Error(\"403 refused\");\n}\n";
const items = 'import { isPrivileged, refuse } from "./access.js";\n\n' +
  "export function readItem(user, item) {\n  const owner = item.owner;\n  // pal-intent: owner_reads only the owner or an admin reads an item; anyone else gets 403\n" +
  "  if (!isPrivileged(user) && owner !== user.id) refuse();\n  // /pal-intent: owner_reads\n  return item;\n}\n\n" +
  "export function deleteItem(user, item) {\n  // pal-intent: owner_deletes only the owner or an admin deletes an item; anyone else gets 403\n" +
  "  if (!isPrivileged(user) && item.owner !== user.id) refuse();\n  // /pal-intent: owner_deletes\n  return null;\n}\n";
const pal = "routine readItem(user, item)\n  !! [owner_reads] only the owner or an admin reads an item; anyone else gets 403\n" +
  "     ?? [stranger] a stranger gets 403\n\nroutine deleteItem(user, item)\n" +
  "  !! [owner_deletes] only the owner or an admin deletes an item; anyone else gets 403\n     ?? [stranger] a stranger gets 403\n";
const tests = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readItem, deleteItem } from "./items.js";\n' +
  '// pal-proof: owner_reads/stranger a stranger gets 403\ntest("a stranger reads nothing", () => assert.throws(() => readItem({ id: 1 }, { owner: 2 })));\n' +
  '// pal-proof: owner_deletes/stranger a stranger gets 403\ntest("a stranger deletes nothing", () => assert.throws(() => deleteItem({ id: 1 }, { owner: 2 })));\n';

const agreed = (t: Parameters<typeof repository>[0]) => {
  const root = repository(t, { "pal.toml": toml, "pal/web/items.js.pal": pal, "src/access.js": helpers, "src/items.js": items, "src/items.test.js": tests });
  const recorded = run(root, "approve", ".", "--record");
  assert.equal(recorded.code, 0, recorded.stderr);
  run(root, "status");
  return root;
};
const edit = (root: string, file: string, from: string, to: string) => {
  const text = readFileSync(join(root, file), "utf8");
  assert.ok(text.includes(from), from);
  write(root, { [file]: text.replace(from, to) });
};
const summary = (text: string) => /Summary\n {2}([^\n]*)/.exec(text)?.[1] ?? "";

test("the open-items sentence names a narrower scope, and leaves out the rule the scope already names", () => {
  assert.equal(scopeLabel([]), "");
  assert.equal(scopeLabel(["."]), "");
  assert.equal(scopeLabel(["!owner_reads"]), " on [owner_reads]");
  assert.equal(scopeLabel(["src/items.js"]), " in src/items.js");
  assert.equal(openItemsLine({ human: 2, yours: 5, humanRules: ["[a]", "[b]"] }), "Open items: 2 for the human, on intents [a] and [b]; 5 for you");
  assert.equal(openItemsLine({ human: 1, yours: 0, humanRules: ["[a]"], scope: ["!a"] }), "Open items on [a]: 1 for the human; none for you");
  assert.equal(openItemsLine({ human: 0, yours: 0, scope: ["src/items.js"] }), "Open items in src/items.js: none");
});

test("status opens with Map and code agree only when nothing waits; otherwise with the open items, the human's first", (t) => {
  const root = agreed(t);
  assert.equal(summary(run(root, "status", ".").stdout), "Map and code agree; no open items in this scope; 1 backlog item (not required, below)");
  // Only the agent's: a line that decides nothing, in a helper both rules reach.
  edit(root, "src/access.js", "  return user.admin;", "  console.log(\"privilege check\");\n  return user.admin;");
  const agent = run(root, "status", ".").stdout;
  assert.match(summary(agent), /^Open items: none for the human; \d+ for you; no map problems$/, agent);
  assert.doesNotMatch(agent.slice(agent.indexOf("Next step")), /Open items/, "the next step does not repeat the count");
  // The human's too: the helper's condition changed.
  edit(root, "src/access.js", "  return user.admin;", "  return user.admin || user.staff;");
  const both = run(root, "status", ".").stdout;
  assert.match(summary(both), /^Open items: 2 for the human, on intents \[owner_reads\] and \[owner_deletes\]; (?:\d+|none) for you; no map problems$/, both);
  assert.doesNotMatch(both, /Map and code agree/, both);
  // A one-rule view says its scope, so "none for you" there does not read against the workspace count.
  const one = run(root, "review", "!owner_reads").stdout;
  assert.match(summary(one), /^Open items on \[owner_reads\]: 1 for the human; (?:\d+|none) for you$/, one);
});

test("one edited range is named alone; the Git pointer names the path, and is absent without Git", (t) => {
  const root = agreed(t);
  // A line in the marked routine, outside the marked lines: the routine's range changed, the marker's did not.
  edit(root, "src/items.js", "  const owner = item.owner;\n", "  const owner = item.owner;\n  const seen = true;\n");
  const details = run(root, "review", "!owner_reads", "--details").stdout;
  const now = /changed since its last review, now ([^\n]*)/.exec(details)?.[1] ?? "";
  assert.match(now, /^src\/items\.js:\d+-\d+$/, details);
  assert.doesNotMatch(details, /git diff|Git holds/, "no Git here: no pointer");
  assert.doesNotMatch(run(root, "review", ".").stdout, /git diff/);
  // With Git (a .git at the root; PAL only looks for it, it never runs Git): the command to paste.
  mkdirSync(join(root, ".git"));
  assert.equal(gitDiff(root, ["src/items.js", "src/items.js"]), "git diff -- src/items.js");
  assert.match(run(root, "review", ".").stdout, /\(--details shows each item; git diff -- src\/items\.js shows what changed; a '!slug' target/);
  assert.match(run(root, "review", "!owner_reads", "--details").stdout, /The record keeps fingerprints, not code\. git diff -- src\/items\.js shows what changed\./);
});

test("status on code no rule maps says nothing was compared, not that map and code agree", (t) => {
  const root = agreed(t);
  write(root, { "src/other.js": "export function plain(x) {\n  return x + 1;\n}\n" });
  const unmapped = run(root, "status", "src/other.js").stdout;
  assert.equal(summary(unmapped), "No intent maps this code yet: nothing to compare", unmapped);
  assert.match(unmapped, /Nothing was compared: no PAL file covers this scope and no marker is in it/);
  assert.doesNotMatch(unmapped, /Map and code agree/);
  // A mapped file, a file holding a helper the rules reach (its fingerprint is compared), and the workspace still agree.
  assert.equal(summary(run(root, "status", "src/items.js").stdout), "Map and code agree; no open items in this scope; 1 backlog item (not required, below)");
  assert.equal(summary(run(root, "status", "src/access.js").stdout), "Map and code agree; no open items in this scope");
  assert.equal(summary(run(root, "status", ".").stdout), "Map and code agree; no open items in this scope; 1 backlog item (not required, below)");
});
