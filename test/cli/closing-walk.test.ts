import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resultJson } from "../../src/cli/output.js";
import { capture } from "../../src/workflows/capture.js";
import { recordPaths, repository, toml } from "../repository.js";
import { run } from "./run.js";

// The executor's walk of a code-first change (a new rule, a message fix under agreed rules) on a project with no
// test runner: what each output said between the marker and the human's agreement.

const APP = { alias: "app", pal: "pal", path: "app", language: "python", tests: ["tests/**/*.py"] };
const ITEMS = [
  "def create_item(owner, count, items):",
  "    # pal-intent: items_named every item has a name",
  "    if not items:",
  "        raise ValueError(\"Item has no name\")",
  "    return items",
  "",
  "",
  "def delete_item(user, item):",
  "    # pal-intent: delete_owner only the owner deletes an item",
  "    # pal-intent: delete_audited a deleted item is written to the audit log",
  "    # pal-intent: delete_active only an active user deletes an item",
  "    found = item",
  "    if user != found:",
  "        raise PermissionError(\"Not enough permissions\")",
  "    return True",
  "",
].join("\n");
const FILES = {
  "pal.toml": toml(APP), "pal/": "",
  "app/items.py": ITEMS,
  "tests/test_items.py": "from app.items import delete_item\n\n\n# pal-proof: delete_owner/other other users are refused\ndef test_other():\n    assert delete_item(1, 1)\n",
};
const apply = async (root: string, paths: string[]) => {
  const preview = JSON.parse(resultJson(await capture(paths, { root, cwd: root })));
  const applied = await capture(paths, { root, cwd: root, apply: true, snapshot: preview.snapshot });
  assert.equal(applied.exitCode, 0, applied.text + applied.stderr.join("\n"));
  return applied.text;
};
const agreed = async (t: Parameters<typeof repository>[0]) => {
  const root = repository(t, FILES);
  await apply(root, ["app/items.py", "tests/test_items.py"]);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  return root;
};
const edit = (root: string, from: string, to: string) => {
  const path = join(root, "app/items.py");
  const text = readFileSync(path, "utf8");
  assert.ok(text.includes(from), from);
  writeFileSync(path, text.replace(from, to));
};
const LIMIT = "    # pal-intent: item_limit_refused a user may hold at most 20 items; creating one more is refused\n"
  + "    total = count + 1\n    if total > 20:\n        raise ValueError(\"Item limit reached\")\n";

test("a new rule's marker before capture reads as a step, not an error (W2)", async (t) => {
  const root = await agreed(t);
  edit(root, "    # pal-intent: items_named", `${LIMIT}    # pal-intent: items_named`);
  const status = run(root, "status").stdout;
  assert.match(status, /1 new intent marked in the code, not in PAL yet: \[item_limit_refused\] at app\/items\.py:2/, status);
  assert.match(status, /Next \(write it into PAL\): pal-cli capture app\/items\.py\n +Then: pal-cli verify \.\n/, status);
  assert.doesNotMatch(status, /implementation group|Implementation required|make the code and PAL agree/, status);
  assert.match(run(root, "status", "--details").stdout, /PAL has no intent `\[item_limit_refused\]` yet: a new intent\.\n\s+See \(capture writes it into PAL\): pal-cli capture app\/items\.py/);
  // A slug near a known one is a rename or a typo: E402 and its rename hint stay.
  const typo = await agreed(t);
  edit(typo, "# pal-intent: items_named every", "# pal-intent: items_nmed every");
  const typoStatus = run(typo, "status").stdout;
  assert.match(typoStatus, /Renaming it\? Write the new slug in this marker/, typoStatus);
  assert.doesNotMatch(typoStatus, /new intent marked/, typoStatus);
});

test("capture with no runner points at verify without --run; one line per missed marker (W5, W6)", async (t) => {
  const root = await agreed(t);
  edit(root, "    # pal-intent: items_named", `${LIMIT}    # pal-intent: items_named`);
  const applied = await apply(root, ["app/items.py"]);
  assert.match(applied, /check the map against the code \(no test runner here: pal-cli docs test-runner\)\.\n {2}Run \(check the map\): pal-cli verify app\/items\.py\n/, applied);
  const status = run(root, "status").stdout;
  assert.match(status, /\[item_limit_refused\] is marked at app\/items\.py:3; the refusal at line 5/, status);
  assert.doesNotMatch(status, /\[item_limit_refused\] states 20/, status);
  // Three stacked rules above one refusal: the first and a count.
  assert.match(status, /\[delete_active\] and 2 more are marked at app\/items\.py:16; the refusal at line 18/, status);
  const verify = run(root, "verify", ".");
  assert.match(verify.stdout, /Open items: 1 for the human, on [^;]*; none for you/, verify.stdout);
  // Only the human's wording is open: status sends the agent to approve, not to review.
  assert.match(run(root, "status").stdout, /For the human: 1 item on intent \[\w+\] \(new intent\)\n {17}See: pal-cli review \./);
  // One place recorded: said in the singular.
  assert.match(run(root, "approve", ".").stdout, /Agreeing also records 1 code place as it is now/);
});

test("review lists the agent's own items one line each; verify with no runner names the changed rules' tests (W3, W4)", async (t) => {
  const root = await agreed(t);
  edit(root, "Not enough permissions", "Not allowed");
  const review = run(root, "review", ".").stdout;
  assert.match(review, /Closes on verify\n {2}\[delete_\w+\] {2}app\/items\.py:\d+ {2}changed since its last review\n/, review);
  assert.match(review, /\(--details shows each item; a '!slug' target shows one intent in full\)/, review);
  assert.doesNotMatch(review, /edited, markers aligned|Governed code/, review);
  assert.match(run(root, "review", "!delete_owner").stdout, /Governed code/);
  const verify = run(root, "verify", ".").stdout;
  assert.match(verify, /^ *verify: \.\n */, verify);
  assert.match(verify, /unverified: 1 test\n {4}tests\/test_items\.py:\d+  test_other\n {6}delete_owner\/other/, verify);
  // An edit elsewhere: the test of a rule whose code did not change is counted, not listed.
  const other = await agreed(t);
  edit(other, "Item has no name", "An item needs a name");
  const quiet = run(other, "verify", ".").stdout;
  assert.match(quiet, /… 1 proof test of intents whose code did not change, not run here\.\n\s+List: pal-cli verify \. --details/, quiet);
  assert.doesNotMatch(quiet, /test_other/, quiet);
  assert.match(run(other, "verify", ".", "--details").stdout, /test_other/);
});

test("the decisions glance cuts a sentence to one line at a word; the file view keeps it whole; init says what it noted in plain words (W7)", async (t) => {
  const long = "a user may hold at most twenty items at any one time, and creating one more item beyond that is refused";
  assert.ok(long.length > 80 && long.length <= 110);
  const root = repository(t, { ...FILES, "app/items.py": ITEMS.replace("every item has a name", long) });
  await apply(root, ["app/items.py", "tests/test_items.py"]);
  // One line of 100 columns in the glance, cut at a word with … before the closing quote; whole in the full view.
  assert.match(run(root, "decisions").raw, /“a user may hold at most twenty items at any one time, and creating one more item[^”\n]*…”\n/);
  assert.match(run(root, "decisions", "app/items.py").stdout, new RegExp(`${long}”`));
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  // A record from before routine code baselines: init notes the code as it is now.
  for (const path of recordPaths(root)) {
    const at = join(root, path);
    writeFileSync(at, readFileSync(at, "utf8").split("\n").filter((line) => !line.startsWith("code routines:")).join("\n"));
  }
  const init = run(root, "init");
  assert.match(init.stdout, /Noted the current code of \d+ places? in the record \(pal\/\*\*\/\.pal-record\): a later edit there is listed for review\./, init.stdout + init.stderr);
  assert.doesNotMatch(init.stdout, /baseline\(s\)/);
});

// Turn 1 of the closing trials (todo app, tests run locally): what the agents met.

const STORE = {
  "pal.toml": toml(APP), "pal/": "",
  "app/store.py": [
    "def delete(db, user_id, todo_id):",
    "    # pal-intent: owner_only every task write is scoped to its owner",
    "    cursor = db.execute(\"DELETE FROM todos WHERE id = ? AND owner_id = ?\", (todo_id, user_id))",
    "    return cursor.rowcount > 0",
    "",
    "",
    "def login(user):",
    "    # pal-intent: generic_login a failed sign-in gets one generic message",
    "    if user is None:",
    "        raise ValueError(\"Invalid email or password\")",
    "    return user",
    "",
  ].join("\n"),
};
const editStore = (root: string, from: string, to: string) => {
  const path = join(root, "app/store.py");
  const text = readFileSync(path, "utf8");
  assert.ok(text.includes(from), from);
  writeFileSync(path, text.replace(from, to));
};

test("a query's condition changed in a string is a code change, no condition (no bundled plugin reads one), which the agent can refer to the human; a message changed in a string is the agent's (turn 1)", async (t) => {
  const root = repository(t, STORE);
  await apply(root, ["app/store.py"]);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  editStore(root, "AND owner_id = ?\"", "AND (owner_id = ? OR owner_id IS NULL)\"");
  const review = run(root, "review", ".").stdout;
  // The query is a string to the Python plugin, which reports no condition written in one: an edit of its code.
  assert.doesNotMatch(review, /condition changed/, review);
  assert.match(review, /Closes on verify\n {2}\[owner_only\]/, review);
  // Referred to the human: review says the question is asked, not to ask it again.
  const select = /Select: (c-[0-9a-f]+)/.exec(run(root, "review", ".", "--details").stdout)?.[1];
  assert.ok(select);
  const referred = run(root, "review", "resolve", ".", "--select", select!, "--disposition", "needs-human-review", "--rationale", "May anyone delete ownerless tasks?");
  assert.equal(referred.code, 0, referred.stdout + referred.stderr);
  assert.match(run(root, "review", ".").stdout, /It is referred, waiting for their answer\.\n\s+See \(the question\): pal-cli approve \./);
  const message = repository(t, STORE);
  await apply(message, ["app/store.py"]);
  assert.equal(run(message, "approve", ".", "--record").code, 0);
  editStore(message, "Invalid email or password", "Wrong email or password");
  const fix = run(message, "review", ".").stdout;
  assert.doesNotMatch(fix, /Needs human decision|condition changed/, fix);
  assert.match(fix, /Closes on verify\n {2}\[generic_login\]/, fix);
  // status says agreed code changed, not only that the map agrees.
  assert.match(run(message, "status").stdout, /Summary\n *Open items: none for the human; 1 for you; no map problems/);
});

test("a referred item waits for the answer; an old missed marker is backlog; approve names copies and one rule's scope (turn 1)", async (t) => {
  const root = await agreed(t);
  // The agreed baseline's missed marker, in a file nobody edited: backlog, not the summary.
  const status = run(root, "status").stdout;
  assert.match(status, /Mapping backlog \(not required for your change\)\n[\s\S]*\[delete_active\] and 2 more are marked at app\/items\.py:\d+/, status);
  assert.doesNotMatch(status.slice(0, status.indexOf("Mapping backlog")), /\[delete_active\] and 2 more/, status);
  // A stated value changed: approve lists where the old value still appears before the human agrees.
  writeFileSync(join(root, "README.md"), "A user holds at most 20 items.\n");
  edit(root, "    # pal-intent: items_named", `${LIMIT}    # pal-intent: items_named`);
  await apply(root, ["app/items.py"]);
  assert.equal(run(root, "approve", ".", "--record").code, 0);
  edit(root, "at most 20 items", "at most 30 items");
  edit(root, "if total > 20:", "if total > 30:");
  await apply(root, ["app/items.py"]);
  edit(root, "every item has a name", "every item has a title");
  await apply(root, ["app/items.py"]);
  const approve = run(root, "approve", ".").stdout;
  assert.match(approve, /Check first: \[item_limit_refused\] changed 20 to 30: the old value still appears at [^\n]*README\.md:1/, approve);
  assert.match(approve, /Run \(one intent alone; --record agrees all 2 intents of this scope\): pal-cli approve '![a-z_]+' --record/, approve);
  // A typo in a path, and an unknown file:line, say what to do next.
  assert.match(run(root, "verify", "app/itemz.py").stdout + run(root, "verify", "app/itemz.py").stderr, /app\/itemz\.py: no such file or directory\. Did you mean `app\/items\.py`\?/);
  const context = run(root, "context", "app/nope.py:3");
  assert.match(context.stdout + context.stderr, /no such file `app\/nope\.py`\.\n  See \(an overview of the code PAL reads\): pal-cli survey/);
});

// Turn 2 of the closing trials: what the agents met on revision 1.

test("verify names one rule's scope when several wait; status names the human's rules; note lists its tags (turn 2)", async (t) => {
  const root = await agreed(t);
  edit(root, "    # pal-intent: items_named", `    # pal-note: [doubt] is twenty enough?\n${LIMIT}    # pal-intent: items_named`);
  edit(root, "every item has a name", "every item has a title");
  await apply(root, ["app/items.py"]);
  const verify = run(root, "verify", ".").stdout;
  assert.match(verify, /Wait: 2 intents wait for the human \(\[[a-z_]+\], \[[a-z_]+\]\)\n *Run \(only the one the human asked for, alone; if unsure, ask them\): pal-cli approve '![a-z_]+' --record\n *See \(the rest: the wording to show them; ask once, in business terms\): pal-cli approve \. --wording/, verify);
  assert.match(run(root, "status").stdout, /Summary\n *Open items: 2 for the human, on intents \[[a-z_]+\][^\n]* and \[[a-z_]+\][^\n]*; [^\n]*; no map problems/);
  const note = run(root, "note");
  assert.match(note.stdout + note.stderr, /Give a tag, or --category\. The tags in the code:\n {2}List \(doubt, 1\): pal-cli note doubt/);
  // Code changed under an agreed rule, the human's: approve says there is a question, nothing to record.
  const store = repository(t, STORE);
  await apply(store, ["app/store.py"]);
  assert.equal(run(store, "approve", ".", "--record").code, 0);
  editStore(store, "AND owner_id = ?\"", "AND (owner_id = ? OR owner_id IS NULL)\"");
  assert.match(run(store, "approve", ".").stdout, /an item there under Needs human decision is a question for the human, with nothing to record until they answer/);
});
