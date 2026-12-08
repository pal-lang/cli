import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run as runCli } from "./run.js";

// A function an agreed rule's code reaches (a helper): a changed condition or a changed value the rule states is the
// human's item, as in the rule's own code; any other edit there stays the agent's and closes on verify.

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
const recordText = (root: string) => readFileSync(join(root, "pal/web/.pal-record"), "utf8");

test("a helper two rules reach gains `|| <other check>`: one human item per rule, named with the helper and its condition; verify leaves them open", (t) => {
  const root = agreed(t);
  assert.match(recordText(root), /^fn \.\/access\.js isPrivileged [0-9a-f]{16} conds=\[\]$/m);
  edit(root, "  return user.admin;", "  return user.admin || user.email.endsWith(\"@example.com\");");
  const status = run(root, "status", ".").stdout;
  assert.match(status, /Open items: 2 for the human, on intents \[owner_reads\][^;\n]* and \[owner_deletes\]/, status);
  const review = run(root, "review", ".").stdout;
  const human = review.slice(review.indexOf("Needs human decision"), review.indexOf("Closes on verify") >= 0 ? review.indexOf("Closes on verify") : undefined);
  for (const slug of ["owner_reads", "owner_deletes"]) {
    assert.match(human, new RegExp(`Dependency impact · \\[${slug}\\] isPrivileged · its conditions changed since its last review, now \`user\\.admin \\|\\| user\\.email\\.endsWith\\("@example\\.com"\\)\`: what \\[${slug}\\] allows may have changed \\(the human's to judge\\)\\n\\s+Location: src/access\\.js:1`), review);
  }
  const verify = run(root, "verify", ".").stdout;
  assert.match(verify, /Open items: 2 for the human, on [^;]*; none for you\n *See \(the code items? to ask the human about, in business terms\): pal-cli review/, verify);
  assert.match(run(root, "status", ".").stdout, /Open items: 2 for the human/);
});

test("a helper's changed value the rule states is the human's; a log line or a rename in a helper stays the agent's", (t) => {
  const root = agreed(t);
  edit(root, "403 refused", "401 refused");
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Needs human decision[\s\S]*Dependency impact · \[owner_reads\] refuse · changes 403, a value \[owner_reads\] states \(refuse no longer holds 403; its one line with a number now: `throw new Error\("401 refused"\);` at src\/access\.js:14\): what \[owner_reads\] allows may have changed/, review);
  assert.match(run(root, "verify", ".").stdout, /Open items: 2 for the human/);

  const noise = agreed(t);
  edit(noise, "  return user.admin;", "  console.log(\"privilege check\");\n  return user.admin;");
  edit(noise, "export function sameOwner(item, user) {\n  return item.owner === user.id;", "export function sameOwner(thing, user) {\n  return thing.owner === user.id;");
  const quiet = run(noise, "review", ".").stdout;
  assert.doesNotMatch(quiet, /Needs human decision/, quiet);
  assert.match(quiet, /Closes on verify[\s\S]*Dependency impact · \[owner_reads\] isPrivileged/);
  const verify = run(noise, "verify", ".").stdout;
  assert.match(verify, /Closed \d+ open items? of yours[\s\S]*Open items: none/, verify);
});

test("a helper two calls away: the rule's item names the helper, and --details gives the call path", (t) => {
  const root = agreed(t);
  edit(root, "  return item.owner === user.id;", "  return item.owner === user.id || user.admin;");
  const review = run(root, "review", ".", "--details").stdout;
  assert.match(review, /Needs human decision[\s\S]*Dependency impact · \[owner_reads\] sameOwner · its conditions changed[^\n]*now `item\.owner === user\.id \|\| user\.admin`/, review);
  assert.match(review, /Call path: [^\n]*readItem[\s\S]*Call path: [^\n]*owns/);
  assert.doesNotMatch(review, /\[owner_deletes\] sameOwner/);
});

test("the human's answer closes a helper item: review resolve after a passing run, then the helper is recorded with its new condition", (t) => {
  const root = agreed(t, toml + runner);
  edit(root, "  return user.admin;", "  return user.admin || user.staff;");
  const ran = run(root, "verify", ".", "--run");
  assert.match(ran.stdout, /Open items: 2 for the human/, ran.stdout);
  const ids = [...new Set([...run(root, "review", ".", "--details").stdout.matchAll(/Select: (c-[0-9a-f]+)/g)].map((match) => match[1]!))];
  assert.equal(ids.length, 2);
  const resolved = run(root, "review", "resolve", ".", ...ids.flatMap((id) => ["--select", id]), "--disposition", "preserved", "--rationale", "the human agreed: staff are admins");
  assert.equal(resolved.code, 0, resolved.stderr + resolved.stdout);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  assert.match(recordText(root), /^fn \.\/access\.js isPrivileged [0-9a-f]{16} conds=\[[0-9a-f]{8}\.[0-9a-f]{4}\]$/m);
});

test("a helper line from before conditions were kept opens nothing on its first read and gains them on the next write", (t) => {
  const root = agreed(t);
  const text = recordText(root);
  writeFileSync(join(root, "pal/web/.pal-record"), text.replace(/^(fn \S+ \S+ [0-9a-f]{16}) conds=\S+(?: values=\S+)?$/gm, "$1"));
  assert.doesNotMatch(recordText(root), /^fn .*conds=/m);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  // Any record write adds them quietly while the helper's code is as recorded.
  write(root, { "src/items.js": items.replace("return item;", "return { ...item };") });
  assert.match(run(root, "verify", ".").stdout, /Closed/);
  assert.match(recordText(root), /^fn \.\/access\.js refuse [0-9a-f]{16} conds=\[[0-9a-f,*.]*\] values=\[[0-9a-f]{8}\]$/m);
});

// A record written before helpers' conditions were kept: their lines have the code fingerprint only.
const older = (t: Parameters<typeof repository>[0], config = toml) => {
  const root = agreed(t, config);
  writeFileSync(join(root, "pal/web/.pal-record"), recordText(root).replace(/^(fn \S+ \S+ [0-9a-f]{16}) conds=\S+(?: values=\S+)?$/gm, "$1"));
  assert.doesNotMatch(recordText(root), /^fn .*conds=/m);
  return root;
};

test("an older helper line whose helper changed and holds a condition is the human's, worded as not comparable; verify leaves it open", (t) => {
  const root = older(t);
  edit(root, "  return user.admin;", "  return user.admin || user.staff;");
  assert.match(run(root, "status", ".").stdout, /Open items: 2 for the human, on intents \[owner_reads\][^;\n]* and \[owner_deletes\]/);
  const review = run(root, "review", ".").stdout;
  for (const slug of ["owner_reads", "owner_deletes"]) {
    assert.match(review, new RegExp(`Needs human decision[\\s\\S]*Dependency impact · \\[${slug}\\] isPrivileged · its conditions cannot be compared with its last review \\(recorded before PAL kept them\\), now \`user\\.admin \\|\\| user\\.staff\`: what \\[${slug}\\] allows may have changed \\(the human's to judge\\)`), review);
  }
  assert.match(run(root, "verify", ".").stdout, /Open items: 2 for the human, on [^;]*; none for you/);
  assert.match(run(root, "status", ".").stdout, /Open items: 2 for the human/);
});

test("an older helper line: a number held now where the rule states one is the human's; a log line in a helper with neither stays the agent's", (t) => {
  const root = older(t);
  edit(root, "403 refused", "401 refused");
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Needs human decision[\s\S]*Dependency impact · \[owner_reads\] refuse · its values cannot be compared with its last review \(recorded before PAL kept them\); it holds 401 now, where \[owner_reads\] states 403: what \[owner_reads\] allows/, review);
  assert.match(run(root, "verify", ".").stdout, /Open items: 2 for the human/);

  const quiet = older(t);
  edit(quiet, "  return sameOwner(item, user);", "  console.log(\"owner check\");\n  return sameOwner(item, user);");
  const listed = run(quiet, "review", ".").stdout;
  assert.doesNotMatch(listed, /Needs human decision/, listed);
  assert.match(listed, /Closes on verify[\s\S]*Dependency impact · \[owner_reads\] owns/, listed);
  assert.match(run(quiet, "verify", ".").stdout, /Open items: none/);
  assert.match(recordText(quiet), /^fn \.\/access\.js owns [0-9a-f]{16} conds=\[[0-9a-f,*.]*\]$/m);
});

test("the human's answer closes an older helper item, and its line gains its conditions", (t) => {
  const root = older(t, toml + runner);
  edit(root, "  return user.admin;", "  return user.admin || user.staff;");
  assert.match(run(root, "verify", ".", "--run").stdout, /Open items: 2 for the human/);
  const ids = [...new Set([...run(root, "review", ".", "--details").stdout.matchAll(/Select: (c-[0-9a-f]+)/g)].map((match) => match[1]!))];
  assert.equal(ids.length, 2);
  const resolved = run(root, "review", "resolve", ".", ...ids.flatMap((id) => ["--select", id]), "--disposition", "preserved", "--rationale", "the human agreed: staff are admins");
  assert.equal(resolved.code, 0, resolved.stderr + resolved.stdout);
  assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
  assert.match(recordText(root), /^fn \.\/access\.js isPrivileged [0-9a-f]{16} conds=\[[0-9a-f]{8}\.[0-9a-f]{4}\]$/m);
});

test("a helper many rules reach does not flood the human: one block names it, its new condition and the rules", (t) => {
  const names = ["a", "b", "c", "d", "e"];
  const ops = 'import { isPrivileged } from "./access.js";\n' + names.map((n) => `\nexport function op_${n}(user) {\n  // pal-intent: rule_${n} only an admin may do ${n}; anyone else gets 403\n` +
    `  if (!isPrivileged(user)) throw new Error("403");\n  // /pal-intent: rule_${n}\n  return 1;\n}\n`).join("");
  const root = repository(t, { "pal.toml": toml, "src/access.js": "export function isPrivileged(user) {\n  return user.admin;\n}\n", "src/ops.js": ops,
    "pal/web/ops.js.pal": names.map((n) => `routine op_${n}(user)\n  !! [rule_${n}] only an admin may do ${n}; anyone else gets 403\n`).join("\n") });
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  run(root, "status");
  edit(root, "  return user.admin;", "  return user.admin || user.staff;");
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Needs human decision\n  Dependency impact · isPrivileged \(src\/access\.js:1\) · 5 intents reach it: \[rule_a\], \[rule_b\], \[rule_c\], \[rule_d\], \[rule_e\]\n    its conditions changed since its last review, now `user\.admin \|\| user\.staff`: what each allows may have changed \(the human's to judge\)\n    one item per intent/, review);
  assert.equal(review.match(/isPrivileged/g)!.length, 1, review);
  assert.equal(run(root, "review", ".", "--details").stdout.match(/Dependency impact · \[rule_\w\] isPrivileged · its conditions changed/g)!.length, 5);
});

test("decisions names a rule whose code or helper condition changed since it was agreed, and only that rule", (t) => {
  const root = agreed(t);
  const before = run(root, "decisions").stdout;
  assert.match(before, /2 intents in 1 file: 0 proposed, 0 with no proof case, 0 with a doubt beside them\n/, before);
  assert.doesNotMatch(before, /code changed/, before);
  // A helper only [owner_reads] reaches gains another check: the human's item, and decisions says so.
  const text = readFileSync(join(root, "src/access.js"), "utf8");
  write(root, { "src/access.js": text.replace("  return item.owner === user.id;", "  return item.owner === user.id || user.support;") });
  const glance = run(root, "decisions").stdout;
  assert.match(glance, /0 with a doubt beside them, 1 with code changed since it was agreed\n/, glance);
  assert.match(glance, /tested, code changed\n +“only the owner or an admin reads an item/, glance);
  assert.doesNotMatch(glance, /deletes an item.*code changed/, glance);
  const full = run(root, "decisions", "src/items.js").stdout;
  assert.match(full, /\[owner_reads\]  agreed · its code changed since it was agreed\n[\s\S]*See \(what changed\): pal-cli review '!owner_reads'\n/, full);
  assert.match(full, /\[owner_deletes\]  agreed\n/, full);
});

test("a reworded rule whose helper's condition changed lists the helper item with the human's, not under the agent's heading", (t) => {
  const root = agreed(t);
  edit(root, "return user.admin;", "return user.admin || user.staff;");
  write(root, {
    "pal/web/items.js.pal": pal.replace("only the owner or an admin reads an item", "only the owner or an admin may read an item"),
    "src/items.js": items.replace("only the owner or an admin reads an item", "only the owner or an admin may read an item"),
  });
  const review = run(root, "review", "!owner_reads").stdout;
  const human = review.slice(review.indexOf("Needs human decision"));
  assert.match(human, /isPrivileged · its conditions changed since its last review/, review);
  const heading = human.indexOf("Your work for it first");
  if (heading >= 0) assert.ok(human.indexOf("isPrivileged · its conditions changed") < heading, review);
});

test("status names each changed condition the human decides, in the rule's own code and in a helper, once each", (t) => {
  const root = agreed(t);
  edit(root, "  return user.admin;", "  return user.admin || user.email.endsWith(\"@example.com\");");
  const items = readFileSync(join(root, "src/items.js"), "utf8");
  write(root, { "src/items.js": items.replace("item.owner !== user.id) refuse();", "item.owner !== user.id && !user.guest) refuse();") });
  const status = run(root, "status", ".").stdout;
  const changed = status.slice(status.indexOf("Changed since the last agreement"), status.indexOf("Worklist"));
  assert.match(changed, /Changes a condition an intent decides with: \[owner_deletes\] now `!isPrivileged\(user\) && item\.owner !== user\.id && !user\.guest` at src\/items\.js:\d+; isPrivileged \([^)]*access\.js\), which the code of \[owner_\w+\], \[owner_\w+\] calls, now `user\.admin \|\| user\.email\.endsWith\("@example\.com"\)`\. It is the human's/, status);
  // Nothing changed: no such line.
  assert.doesNotMatch(run(agreed(t), "status", ".").stdout, /Changes a condition/);
});

test("a rule marked in a helper other rules call: its own item is the human's when the helper's condition changed, the agent's for any other edit", (t) => {
  const marked = (root: string) => {
    const text = readFileSync(join(root, "src/access.js"), "utf8");
    write(root, { "src/access.js": text.replace("  return user.admin;", "  // pal-intent: admin_privileged only an admin counts as privileged\n  return user.admin;") });
    const preview = run(root, "capture", "src/access.js").stdout;
    const token = /--snapshot ([0-9a-f]+)/.exec(preview)?.[1];
    assert.ok(token, preview);
    assert.equal(run(root, "capture", "src/access.js", "--apply", "--snapshot", token!).code, 0);
    const recorded = run(root, "approve", ".", "--record");
    assert.equal(recorded.code, 0, recorded.stderr);
    run(root, "status");
    assert.match(run(root, "status", ".").stdout, /no open items in this scope/);
    return root;
  };
  // `return a` became `return a || b`: no guard line changed, the helper's condition did.
  const root = marked(agreed(t));
  edit(root, "  return user.admin;", "  return user.admin || user.staff;");
  const review = run(root, "review", ".").stdout;
  const closes = review.indexOf("Closes on verify");
  const human = review.slice(review.indexOf("Needs human decision"), closes >= 0 ? closes : undefined);
  assert.match(human, /Intent \[admin_privileged\][\s\S]*condition changed since its last review, now `user\.admin \|\| user\.staff` \(the human's to judge\)/, review);
  if (closes >= 0) assert.doesNotMatch(review.slice(closes), /\[admin_privileged\]/, review);
  assert.match(run(root, "status", ".").stdout, /Changes a condition an intent decides with: \[admin_privileged\] now `user\.admin \|\| user\.staff` at src\/access\.js:\d+;/);
  assert.match(run(root, "verify", ".").stdout, /for the human, on intents? \[admin_privileged\]/);
  // A log line in the same helper decides nothing: the rule's own item stays the agent's.
  const other = marked(agreed(t));
  edit(other, "  return user.admin;", "  console.log(\"checked\");\n  return user.admin;");
  const plain = run(other, "review", ".").stdout;
  assert.doesNotMatch(plain, /Needs human decision/, plain);
  assert.match(plain, /\[admin_privileged\]/, plain);
});
