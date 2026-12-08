import assert from "node:assert/strict";
import { test } from "node:test";
import { impactFixture } from "../impact-fixture.js";
import { recordOnDisk, repository, write } from "../repository.js";
import { runPublic as cli, runRaw } from "./run.js";

const decision = "routine calc(x)\n  !! [add] increase the value\n  return x\nroutine halve(x)\n  !! [halve] halve the value\n  return x\n";
const code = "from util import step\n\n\ndef calc(x):\n    # pal-intent: add increase the value\n    return step(x)\n\n\ndef halve(x):\n    # pal-intent: halve halve the value\n    return x / 2\n";
const fixture = {
  "pal.toml": '[[sources]]\nalias = "app"\npath = "src"\npal = "pal/app"\nlanguages = ["python"]\n',
  "pal/app/calc.pal": decision,
  "src/calc.py": code,
  "src/util.py": "def step(x):\n    return x + 1\n",
};
const record = (root: string) => recordOnDisk(root);

test("an implementation cycle: status shows the plate, review groups by who closes, --all closes the agent group", (t) => {
  const root = repository(t, fixture);
  // Adoption: approving mapped wording also closes its current code as the agreed baseline.
  const preview = cli(root, "approve", "preview", ".", "--name", "adopt");
  assert.match(preview.stdout, /Agreeing also records [^\n]*governed lines[^\n]*, 1 helper its code calls as they are now \(\[add\], \[halve\], listed below\)[\s\S]*Also agrees its existing code: src\/calc\.py:\d+/);
  // The preview shows plain wording, not the stored JSON, and names the record step.
  assert.match(preview.stdout, /Intent \[add\] in calc · pal\/app\/calc\.pal:2\n    Intent \(new: not agreed yet\) “increase the value/);
  assert.doesNotMatch(preview.stdout, /"attachment"/);
  assert.match(preview.stdout, /pal-cli approve \. --record/);
  assert.match(cli(root, "approve", "record", "adopt").stdout, /Recorded \d+ code places? as (it is|they are) now: a later edit there is reviewed\./);
  assert.match(cli(root, "status").stdout, /Map and code agree; no open items in this scope/);

  // Three saves across two files. During the cycle status lists implementation findings and one review footer only.
  write(root, { "src/util.py": "def step(x):\n    return 1 + x\n" });
  let status = cli(root, "status").stdout;
  assert.doesNotMatch(status, /Needs human decision|Closes on verify|first assessment/);
  assert.match(status, /Open items[^:\n]*: (?:\d+|none) for the human[^\n]*\n(?:[\s\S]*\n)? *(?:Next: (?:pal-cli (?:verify \.(?: --run)?|review)|make the code and PAL agree)|For you: )/);
  write(root, { "pal/app/calc.pal": decision.replace("halve the value", "halve the value exactly") });
  status = cli(root, "status").stdout;
  assert.match(status, /Implementation required/);
  assert.match(status, /For the human: \d+ items?[^\n]*\n[\s\S]*See: pal-cli review/);
  // Design first: the changed wording is the human's now, while the marker still waits for the code.
  const designFirst = cli(root, "review", ".").stdout;
  assert.match(designFirst, /Needs human decision\n(?: {2}[^ \n][^\n]*\n)?  Intent \[halve\]/);
  assert.doesNotMatch(designFirst, /Blocked by implementation findings\n  Intent \[halve\]/);
  assert.doesNotMatch(status, /Needs human decision|Closes on verify/);
  write(root, { "src/calc.py": code.replace("# pal-intent: halve halve the value", "# pal-intent: halve halve the value exactly") });
  status = cli(root, "status").stdout;
  assert.doesNotMatch(status, /Implementation required/);

  // After the cycle, review groups the items. verify names the intents that no test proves; as a CI gate
  // (--require-agreed) it only reads, so the agent's items stay for the resolve checks below.
  assert.equal(cli(root, "verify", ".", "--require-agreed").code, 1);
  assert.match(cli(root, "verify", ".", "--require-agreed").stdout, /No proof case: \[add\], \[halve\] \(optional: proofs are representative\); their markers are checked/);
  const review = cli(root, "review", ".").stdout;
  assert.match(review, /Open items: 1 for the human/);
  assert.match(cli(root, "context", "src/calc.py", "--brief").stdout, /\[add\] marked, no proof case/);
  assert.match(review, /Needs human decision\n(?: {2}[^ \n][^\n]*\n)?  Intent \[halve\]/);
  // The human group names the intent on one line; its code rows are listed under Closes on verify.
  const human = review.slice(review.indexOf("Needs human decision\n"), review.indexOf("Closes on verify\n"));
  assert.match(human, /\n  Intent \[halve\] · pal\/[^\n]*\n/);
  assert.doesNotMatch(human, /Governed code/);
  assert.match(review, /Closes on verify/);
  assert.match(review, /Run \(yours close once the map agrees\): pal-cli verify \./);

  // A stale --all changes nothing.
  const before = record(root);
  write(root, { "src/util.py": "def step(x):\n    return x + 1 + 0\n" });
  const stale = cli(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "Inspected the helper.");
  assert.equal(stale.code, 2);
  assert.match(stale.stderr + stale.stdout, /changed since the last review/);
  assert.equal(record(root), before);

  // --select and --all are exclusive; --all never closes the human's wording.
  assert.equal(cli(root, "review", "resolve", ".", "--all", "--select", "c-0", "--disposition", "preserved", "--rationale", "x").code, 2);
  assert.match(cli(root, "review", ".").stdout, /Closes on verify/);
  const refused = cli(root, "review", "resolve", ".", "--all", "--disposition", "assessed", "--rationale", "x");
  assert.equal(refused.code, 2);
  assert.match(refused.stdout, /Close it with --disposition preserved or fixed/);
  // --except leaves the named items open and closes the rest; it needs --all and an id the review showed.
  assert.equal(cli(root, "review", "resolve", ".", "--select", "c-0", "--except", "c-0", "--disposition", "preserved", "--rationale", "x").code, 2);
  const unknown = cli(root, "review", "resolve", ".", "--all", "--except", "c-000000000000", "--disposition", "preserved", "--rationale", "x");
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /not an item the agent can close in this scope\. Nothing was closed/);
  const ids = (runRaw(root, "review", ".", "--json").json as { closable: { selectionId: string }[] }).closable.map(({ selectionId }) => selectionId);
  assert.ok(ids.length >= 2, "the fixture has more than one agent item");
  const kept = ids[0]!.slice(0, 14);
  const partial = cli(root, "review", "resolve", ".", "--all", "--except", kept, "--disposition", "preserved", "--rationale", "Inspected all but one.");
  assert.equal(partial.code, 0, partial.stderr);
  assert.match(partial.stdout, new RegExp(`Closed ${ids.length - 1} review items?:[\\s\\S]*Left open with --except: 1 item\\.`));
  assert.match(cli(root, "review", ".").stdout, /; 1 for you/);
  const closed = cli(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "Inspected the helper and the halving code.");
  assert.equal(closed.code, 0, closed.stderr);
  assert.match(closed.stdout, /Closed 1 review item:/);
  assert.match(closed.stdout, /Open items: 1 for the human/);
  const after = cli(root, "review", ".").stdout;
  assert.match(after, /none for you/);
  assert.match(after, /Needs human decision\n(?: {2}[^ \n][^\n]*\n)?  Intent \[halve\]/);
  // The review above shows an empty agent group, so a second --all closes nothing.
  const again = cli(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "again");
  assert.equal(again.code, 0);
  assert.match(again.stdout, /No items the agent can close/);

  // The human agrees; the scope is clean.
  assert.equal(cli(root, "approve", "preview", ".", "--name", "reword").code, 0);
  assert.equal(cli(root, "approve", "record", "reword").code, 0);
  // The agent checked the code against the new words before they were recorded: nothing reopens.
  const report = runRaw(root, "status", "--json").json as { counts: unknown };
  assert.deepEqual(report.counts, { implement: 0, review: 0, proposed: 0 });
});

test("--all with nothing to close and an escalation are refused or reported without writing", (t) => {
  const root = repository(t, fixture);
  assert.equal(cli(root, "review", ".").code, 0);
  const escalate = cli(root, "review", "resolve", ".", "--all", "--disposition", "needs-human-review", "--rationale", "x");
  assert.equal(escalate.code, 2);
  const unreviewed = repository(t, fixture);
  const missing = cli(unreviewed, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "x");
  assert.equal(missing.code, 2);
  assert.match(missing.stderr + missing.stdout, /Run pal-cli review \. first/);
});

test("dependency impact of a class-attached intent starts at its enforcement marker, not the whole class", (t) => {
  const root = repository(t, {
    "pal.toml": fixture["pal.toml"],
    "pal/app/store.pal": "class Store\n  !! [private_db] database files are owner-only\n",
    "src/store.py": [
      "def digest(value):", "    return value[::-1]", "", "", "def restrict(path):", "    return path", "", "",
      "class Store:", "    def __init__(self, path):", "        # pal-intent: private_db @Store database files are owner-only",
      "        self.path = restrict(path)", "", "    def session(self, token):", "        return digest(token)", "",
    ].join("\n"),
  });
  const review = runRaw(root, "review", "!private_db", "--details", "--json");
  assert.equal(review.code, 0, review.stderr);
  const labels = (review.json as { codeEvidence: { label: string; category: string }[] }).codeEvidence
    .filter(({ category }) => category === "Dependency impact").map(({ label }) => label).join("\n");
  assert.match(labels, /restrict/);
  assert.doesNotMatch(labels, /digest/);
});

test("approving a routine also agrees the code of its flow's stages", (t) => {
  const root = repository(t, {
    "pal.toml": fixture["pal.toml"],
    "pal/app/check.pal": "routine check(token)\n  !! [key_known] an unknown key is rejected\n  return ...|::key_for|...\n",
    "src/check.py": "from keys import key_for\n\n\ndef check(token):\n    # pal-intent: key_known an unknown key is rejected\n    return key_for(token)\n",
    "src/keys.py": "def key_for(token):\n    return token[::-1]\n",
  });
  assert.equal(cli(root, "approve", "preview", "pal/app/check.pal", "--name", "adopt").code, 0);
  assert.equal(cli(root, "approve", "record", "adopt").code, 0);
  assert.deepEqual((runRaw(root, "status", "--json").json as { counts: unknown }).counts, { implement: 0, review: 0, proposed: 0 });
});

test("a file-scoped review includes its intents' dependency impact from helpers in other files", (t) => {
  const root = repository(t, impactFixture());
  const keys = (scope: string) => (runRaw(root, "review", scope, "--json").json as { codeEvidence: { key: string }[] }).codeEvidence.map(({ key }) => key);
  const workspace = keys(".").filter((key) => key.startsWith("[\"impact\"") && key.includes("src/payload.js"));
  assert.ok(workspace.length, "the fixture has cross-file dependency impact");
  for (const key of workspace) assert.ok(keys("src/App.vue").includes(key), key);
});

test("approve preview shows an intent renamed on both sides as a rename with unchanged wording", (t) => {
  const root = repository(t, fixture);
  assert.equal(cli(root, "approve", "preview", ".", "--name", "adopt").code, 0);
  assert.equal(cli(root, "approve", "record", "adopt").code, 0);
  write(root, {
    "pal/app/calc.pal": decision.replace("[add]", "[increase]"),
    "src/calc.py": code.replace("pal-intent: add", "pal-intent: increase"),
  });
  const preview = cli(root, "approve", "preview", ".", "--name", "rename").stdout;
  assert.match(preview, /Intent \[add\] renamed to \[increase\] in calc · pal\/app\/calc\.pal: wording unchanged/);
  assert.match(preview, /Intent \[increase\], renamed from \[add\], in calc/);
  assert.match(cli(root, "approve", "record", "rename").stdout, /Recorded agreement for 2 intent/);
  // The approved removal of the old name also retires its code facts: nothing is left over.
  assert.match(cli(root, "review", ".").stdout, /No review items in this scope/);
});

test("status in a workspace with no registered source says how to register one", (t) => {
  const root = repository(t, { "pal.toml": '[project]\nname = "empty"\n' });
  assert.match(cli(root, "status").stdout, /No source is registered yet\.\n\s+How \(to register one\): pal-cli init --help/);
});

test("a changed intent text names the proof tests to re-check; review and resolve . share the workspace view", (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  const pal = Object.keys(fixture).find((path) => path.endsWith(".pal") && fixture[path]!.includes("[share_todo]"))!;
  write(root, { [pal]: fixture[pal]!.replace("sharing opens a native sheet", "sharing opens the native share sheet") });
  assert.match(cli(root, "status").stdout, /Re-check its proof tests: src\/share\.test\.js:\d+  sends title/);
  cli(root, "review");
  const resolved = cli(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "x");
  assert.doesNotMatch(resolved.stdout + resolved.stderr, /first\. --all closes exactly what that review showed/);
});
