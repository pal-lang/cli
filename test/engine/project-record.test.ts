import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agreementSnapshot, applyAgreement, changedDecisions, prepareAgreement, recordAgreement } from "../../src/workflows/agreement.js";
import { decodeLine, encodeLine, folderContext, readLines, RECORD_HEADER, RECORD_VERSION } from "../../src/workflows/record-lines.js";
import { useFactContext } from "../../src/workflows/code-facts.js";
import { againstOf, agreedValues, agreementEntry, changeReceipt, checkedAgainst, fingerprint, readProjectRecord, recordText, reducedEvidence, reducedWording, wasStated, updateAgreements, updateCodeEvidence, updateProjectRecord, type AgreementEntry } from "../../src/workflows/project-record.js";

/** An agreement as the record keeps it: its wording reduced to fingerprints, its digest that of the full wording. */
const asAgreed = (entry: AgreementEntry): AgreementEntry => ({ ...entry, wording: reducedWording(entry.wording) });

test("approval selection keeps independent wording and exposes deletions", () => {
  const kept = agreementEntry("kept", "Same decision");
  const removed = agreementEntry("removed", "Previous wording");
  const added = agreementEntry("added", "Proposed wording");
  const changes = changedDecisions([kept, added], [kept, removed]);
  assert.deepEqual(changes, [
    { key: "added", before: null, after: added },
    { key: "removed", before: removed, after: null },
  ]);
  assert.deepEqual(applyAgreement([kept, removed], changes), [kept, added]);
  assert.notEqual(
    agreementSnapshot(null, ["."], changes),
    agreementSnapshot(null, ["."], changedDecisions([kept, agreementEntry("added", "Edited")], [kept, removed])),
  );
});

test("record writes serialize and reject stale or conflicted state", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "pal-project-record-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const accepted = agreementEntry("id", "Exact wording");
  const pending = updateAgreements(root, null, async () => [accepted]);
  await assert.rejects(updateAgreements(root, null, async () => []), /busy/);
  await pending;
  assert.deepEqual(readProjectRecord(root).record.agreements, [asAgreed(accepted)]);
  await assert.rejects(updateAgreements(root, null, async () => []), /changed/);
  writeFileSync(join(root, "pal/.pal-record"), "<<<<<<< HEAD\n");
  assert.throws(() => readProjectRecord(root), /Cannot read \.pal-record/);
  writeFileSync(join(root, "pal/.pal-record"), "");
  writeFileSync(join(root, "pal-record.json"), "<<<<<<< HEAD\n");
  assert.throws(() => readProjectRecord(root), /Cannot read pal-record.json/);
});

test("guarded approval rechecks the displayed wording before recording", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "pal-prepared-agreement-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  let wording = "Reviewed wording";
  const read = async (agreed: Parameters<typeof changedDecisions>[1]) => ({
    scope: ["."],
    changes: changedDecisions([agreementEntry("id", wording)], agreed),
  });
  const prepared = await prepareAgreement(root, read);
  wording = "Edited wording";
  await assert.rejects(recordAgreement(root, prepared, read), /wording or scope changed/);
  assert.equal(readProjectRecord(root).revision, null);
  const refreshed = await prepareAgreement(root, read);
  await recordAgreement(root, refreshed, read);
  assert.deepEqual(readProjectRecord(root).record.agreements, [asAgreed(agreementEntry("id", wording))]);
});

test("portable agreement preserves unchanged sibling decisions without Git", async (context) => {
  const { mkdirSync } = await import("node:fs");
  const { scopedAgreementChanges } = await import("../../src/workflows/evidence.js");
  const root = mkdtempSync(join(tmpdir(), "pal-no-git-agreement-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "pal"));
  writeFileSync(join(root, "pal.toml"),
    '[[sources]]\nalias = "app"\npath = "src"\npal = "pal"\nlanguages = ["python"]\n');
  writeFileSync(join(root, "src/m.py"), "def calc(x):\n    return x\n");
  const file = join(root, "pal/m.pal");
  const original = "routine calc(x)\n  !! [kept] retain the value\n  ...\n";
  writeFileSync(file, original);
  const read = (agreed: Parameters<typeof changedDecisions>[1]) =>
    scopedAgreementChanges(["."], { root, cwd: root }, agreed);
  const prepared = await prepareAgreement(root, read);
  assert.equal(prepared.changes.length, 1);
  await recordAgreement(root, prepared, read);
  writeFileSync(file, original.replace("  ...", "  !! [added] return the input\n  ..."));
  const changed = await prepareAgreement(root, read);
  assert.equal(changed.changes.length, 1);
  assert.match(changed.changes[0]!.after!.wording, /return the input/);
});

test("agent assessment closes a group independently of agreement", async (context) => {
  const { closeCodeEvidence } = await import("../../src/workflows/portable-evidence.js");
  const root = mkdtempSync(join(tmpdir(), "pal-evidence-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const wording = agreementEntry("decision", "Reviewed wording");
  await updateAgreements(root, null, async () => [wording]);
  const { revision } = readProjectRecord(root);
  const original = agreementEntry("span", "Original code");
  const helper = agreementEntry("helper", "Helper code");
  let current = [original, helper];
  const read = async (accepted: Parameters<typeof changedDecisions>[1]) => ({
    scope: ["."],
    changes: changedDecisions(current, accepted),
  });
  const shown = await read([]);
  current = [agreementEntry("span", "Edited after inspection"), helper];
  await assert.rejects(closeCodeEvidence(root, revision, shown, read), /code or scope changed/);
  current = [original, helper];
  await closeCodeEvidence(root, revision, shown, read);
  const { record } = readProjectRecord(root);
  assert.deepEqual(record.agreements, [asAgreed(wording)]);
  assert.deepEqual((await read(record.evidence)).changes, []);
  current = [original];
  assert.equal((await read(record.evidence)).changes[0]?.after, null);
});

test("failed atomic replacement leaves both assessment sections unchanged", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "pal-project-atomic-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "pal", ".pal-record");
  await updateAgreements(root, null, async () => [agreementEntry("decision", "Reviewed wording")]);
  const bytes = readFileSync(target);
  const { revision } = readProjectRecord(root);
  const change = changeReceipt("transition", "a".repeat(64), ['["workspace"]']);
  const rename = fs.renameSync;
  const replacement = context.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (to === target) throw new Error("simulated atomic replacement failure");
    rename(from, to);
  });
  syncBuiltinESMExports();
  const update = () => updateProjectRecord(root, revision, async (record) => ({
    ...record, evidence: [agreementEntry("code", "Reviewed code")], changeAssessments: [change],
  }));
  try {
    await assert.rejects(update(), /simulated atomic replacement failure/);
    assert.deepEqual(readFileSync(target), bytes);
  } finally {
    replacement.mock.restore();
    syncBuiltinESMExports();
  }
  await update();
  const { record } = readProjectRecord(root);
  assert.deepEqual(record.changeAssessments, [change]);
  assert.deepEqual(record.evidence, [agreementEntry("code", "Reviewed code")]);
});

test("the record is plain sorted lines in pal/: an agreement keeps only fingerprints, an older file still reads", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "pal-record-layout-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const indented = agreementEntry(JSON.stringify(["web", "pal/web/a.pal", "@web/a.pal::f", "rule"]), JSON.stringify({ text: "a rule", cases: [] }, null, 2));
  const compact = agreementEntry("[\"impact\",\"src/a.js\",\"f\",\"rule\"]", JSON.stringify({ hash: "h", slugs: ["rule"] }));
  const plain = agreementEntry("code", "return total * 0.9;");
  await updateAgreements(root, null, async () => [indented, compact, plain]);
  assert.ok(!existsSync(join(root, "pal-record.json")));
  // A rule's line lives beside its PAL file; other entries in pal/.
  const rules = readFileSync(join(root, "pal/web/.pal-record"), "utf8");
  assert.equal(rules, `${RECORD_HEADER}\nversion ${RECORD_VERSION}\nrule web|pal/web/a.pal|^::f|rule ${indented.digest} text=${fingerprint("a rule")} cases=[] values=[]\n`);
  const other = readFileSync(join(root, "pal/.pal-record"), "utf8").split("\n");
  assert.equal(other[1], `version ${RECORD_VERSION}`, "the record's version, under the header");
  assert.deepEqual(other.slice(2, -1), [...other.slice(2, -1)].sort(), "sorted");
  // Any other agreed text (a structure entry's code) is one fingerprint, written whole.
  assert.ok(other.includes(`rule code ${plain.digest} :${fingerprint("return total * 0.9;")}`), other.join("\n"));
  assert.doesNotMatch(rules + other.join("\n"), /total|a rule|[^\x0a\x20-\x7e]/, "no words, ASCII only");
  const sorted = [indented, compact, plain].map(asAgreed).sort((a, b) => a.key < b.key ? -1 : 1);
  assert.deepEqual(readProjectRecord(root).record.agreements, sorted);
  assert.equal(readFileSync(join(root, "pal/.gitattributes"), "utf8"), ".pal-record merge=union\n");
  // An older pal-record.json (versions 1 and 2) still reads, its 64-character digests kept as their first 16.
  rmSync(join(root, "pal"), { recursive: true });
  const long = createHash("sha256").update(plain.wording).digest("hex");
  writeFileSync(join(root, "pal-record.json"), JSON.stringify({ version: 2, agreements: [{ key: "code", wording: plain.wording, digest: long }], evidence: [] }, null, 2));
  assert.deepEqual(readProjectRecord(root).record.agreements, [asAgreed(plain)]);
  writeFileSync(join(root, "pal-record.json"), JSON.stringify({ version: 1, agreements: [indented], evidence: [] }));
  assert.deepEqual(readProjectRecord(root).record.agreements, [asAgreed(indented)]);
  // The first write moves it into the line files and removes it.
  await updateAgreements(root, readProjectRecord(root).revision, async (current) => [...current]);
  assert.ok(!existsSync(join(root, "pal-record.json")));
  assert.deepEqual(readProjectRecord(root).record.agreements, [asAgreed(indented)]);
});

test("a line gives back exactly the entry it was written from, whatever its text holds", () => {
  const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  const ctx = folderContext("app/x");
  const entries: [Parameters<typeof encodeLine>[0], AgreementEntry][] = [
    ["evidence", agreementEntry('["impact","app/x/a b.py","f"]', JSON.stringify({ code: "#0123456789abcdef" }))],
    ["evidence", agreementEntry("intent:r", JSON.stringify({ hash: "12345678", slugs: ["r"], ranges: [{ file: "app/x/a.py", hash: "aa" }, { file: "app/x/a.py", hash: "bb" }, { file: "tests/t.py", hash: "cc" }],
      values: ["00000001", "00000001", "abc"], asserts: [2], conds: [], text: "a, b] * c: 100% \u00e9 =x" }))],
    ["evidence", { ...agreementEntry("stage:app/x/a.py#f", JSON.stringify({ hash: "h", slugs: [] })), against: "#00000000000000ff" }],
    ["evidence", agreementEntry("routines:app/x/a.py", JSON.stringify({ file: "app/x/a.py", routines: ["./x", "~y", "[z]", "true", ""], slugs: ["r"] }))],
    ["agreements", agreementEntry(JSON.stringify(["app", "pal/app/x/a.pal", "@app/x/a.pal::f", null]), JSON.stringify({ text: "#0123456789abcdef", prove: false, count: null, target: null,
      attachment: { kind: "owner" }, cases: [{ name: "a", text: "#1" }, { name: "b", text: "#2" }], values: [] }, null, 2))],
    ["wordingAssessments", agreementEntry("refer:intent:r", JSON.stringify({ id: "c", rationale: "Why?  Two spaces\nand a line." }))],
    ["changeAssessments", changeReceipt("transition", "a".repeat(64), ['["workspace"]'])],
  ];
  for (const [section, entry] of entries) {
    const line = encodeLine(section, entry, short, ctx);
    assert.doesNotMatch(line, /[^\x21-\x7e ]|  /, line);
    assert.deepEqual(decodeLine(line, short, ctx), { section, entry: { key: entry.key, wording: entry.wording, digest: entry.digest, ...(entry.against ? { against: entry.against } : {}) } }, line);
  }
  assert.equal(encodeLine("evidence", entries[0]![1], short, ctx), `fn ./a%20b.py f 0123456789abcdef`);
});

test("after a union merge a key written twice the same way counts once; written differently, its item opens again", () => {
  const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  const a = encodeLine("evidence", agreementEntry('["impact","a.py","f"]', JSON.stringify({ code: "#0000000000000001" })), short);
  const b = encodeLine("evidence", agreementEntry('["impact","a.py","f"]', JSON.stringify({ code: "#0000000000000002" })), short);
  const c = encodeLine("evidence", agreementEntry('["impact","a.py","g"]', JSON.stringify({ code: "#0000000000000003" })), short);
  assert.deepEqual(readLines([`${RECORD_HEADER}\n${a}\n${c}\n${a}\n`], short).evidence.map(({ key }) => key), ['["impact","a.py","f"]', '["impact","a.py","g"]']);
  assert.deepEqual(readLines([`${a}\n${c}\n`, `${b}\n`], short).evidence.map(({ key }) => key), ['["impact","a.py","g"]']);
});

test("version 4 keeps no code text, source lines or rationale: a span is its hash and the fingerprints of its deciding part", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "pal-record-v3-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const text = "function apply(total) {\n  if (total > 200) return total * 0.9;\n}";
  const ranged = (key: string, lines: number[]) => ({ ...agreementEntry(key, JSON.stringify({ hash: "h".repeat(64), slugs: ["rule"], ranges: [{ file: "src/a.js", hash: "r".repeat(64), text }] })),
    locations: [{ start: 1, end: 3, lines }] });
  const evidence = [ranged("intent:rule", [1, 2, 3]), ranged("routine:rule", [1, 2, 3])];
  // The code as a scan reads it (a mapping's facts): the condition written on line 2, of shape `gt`.
  useFactContext({ assertions: () => null, adapter: () => null, callsAt: () => [], queriesAt: () => [], ownedElsewhere: () => false, headerEnd: () => null, live: () => true,
    conditionsAt: (_file, line) => line === 2 ? [{ in: "apply", text: "if (total > 200)", test: "total > 200", line: 2, body: { start: { line: 2, col: 20 }, end: { line: 2, col: 38 } }, shape: ["gt"], names: ["total"] }] : [] });
  context.after(() => useFactContext(null));
  await updateCodeEvidence(root, null, async () => evidence);
  const raw = readFileSync(join(root, "pal/.pal-record"), "utf8");
  assert.doesNotMatch(raw, /total|locations|rationale|disposition/, raw);
  const lines = raw.split("\n").filter((line) => line.startsWith("code "));
  assert.equal(lines.length, 2, "one line per evidence entry");
  const intent = lines.find((line) => line.startsWith("code intent:rule "))!;
  // Hashes are 16 characters: enough to tell "same or not".
  assert.match(intent, / hash=h{16} /);
  assert.match(intent, / ranges=file:hash\(src\/a\.js:r{16}\) /);
  assert.match(intent, / code=#[0-9a-f]{16} /);
  assert.match(intent, / values=\[[0-9a-f]{8},[0-9a-f]{8}\] /, "200 with its comparison, and 0.9");
  assert.match(intent, / conds=\[[0-9a-f]{8}\] /);
  // Read back: the same keys and digests (the digest of the full facts it was reduced from), reduced wording.
  const read = readProjectRecord(root).record.evidence;
  assert.deepEqual(read.map(({ key, digest }) => [key, digest]), evidence.map(({ key, digest }) => [key, digest]));
  assert.ok(read.every(({ locations, wording }) => locations === undefined && !wording.includes("total")));
  // A second write of what was read is byte-identical.
  await updateCodeEvidence(root, readProjectRecord(root).revision, async (current) => [...current]);
  assert.equal(readFileSync(join(root, "pal/.pal-record"), "utf8"), raw);
});

test("closing one more item adds its own lines and moves no other line of the record", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "pal-record-churn-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = (key: string) => agreementEntry(key, JSON.stringify({ hash: key, slugs: ["rule"] }));
  const first = ["b", "c", "d", "e"].map((key) => entry(`intent:${key}`));
  await updateCodeEvidence(root, null, async () => first);
  const before = readFileSync(join(root, "pal/.pal-record"), "utf8").split("\n");
  const { revision } = readProjectRecord(root);
  await updateCodeEvidence(root, revision, async () => [entry("intent:a"), ...first]);
  const after = readFileSync(join(root, "pal/.pal-record"), "utf8").split("\n");
  const added = after.filter((line) => !before.includes(line));
  assert.ok(before.every((line) => after.includes(line)), "no earlier line changed");
  assert.ok(added.length <= 1, added.join("\n"));
});

test("an agreement keeps fingerprints and stated-value hashes, never its words, and a helper keeps no call path", () => {
  const wording = JSON.stringify({ text: "A title has at most 200 characters; a link expires after 7 days.", prove: false, count: null,
    target: null, attachment: { kind: "item" }, cases: [{ name: "long", text: "A 201-character title is refused." }] }, null, 2);
  const reduced = reducedWording(wording);
  assert.equal(reducedWording(reduced), reduced, "idempotent");
  assert.doesNotMatch(reduced, /title|characters|refused/);
  assert.match(reduced, /"name": "long"/, "case names are labels, kept");
  const values = agreedValues(reduced);
  assert.ok(wasStated(values, "200"));
  assert.ok(!wasStated(values, "300"));
  // A short value the wording followed with a word counts only on a line that holds the word.
  assert.ok(wasStated(values, "7", "EXPIRY_DAYS = 7  # days"));
  assert.ok(!wasStated(values, "7", "items[7]"));
  const impact = reducedEvidence('["impact","a.py","f","rule"]', JSON.stringify({ file: "a.py", hash: "h", slugs: ["rule"], path: [{ caller: "g", file: "a.py" }] }));
  assert.deepEqual(JSON.parse(impact), { file: "a.py", hash: "h", slugs: ["rule"] });
});

test("a helper is one line whichever rules reach it; an older record's per-rule helpers, signatures and rationales are not kept", (context) => {
  const root = mkdtempSync(join(tmpdir(), "pal-record-helpers-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const helper = (slug: string) => ({ key: ["impact", "src/a.py", "owns", slug], data: { file: "src/a.py", hash: "h1", codeHash: "c1", slugs: [slug],
    path: [{ caller: "g", file: "src/a.py" }] }, assessment: { disposition: "preserved", rationale: "#r1" } });
  writeFileSync(join(root, "pal-record.json"), JSON.stringify({ version: 3, impactScope: "own-routines", agreements: [], evidence: [
    helper("read_rule"), helper("update_rule"),
    { key: "signature:@a.pal::owns", data: { file: "src/a.py", signature: "#6a8c9537b0099c79", slugs: [] }, assessment: { disposition: "preserved", rationale: "#r1" } },
    { key: "intent:read_rule", data: { hash: "s", slugs: ["read_rule"], ranges: [] }, assessment: { disposition: "preserved", rationale: "#r1", wording: "d".repeat(64) } },
  ], rationales: { "#r1": "Agreed as existing behavior." } }));
  const { record } = readProjectRecord(root);
  assert.equal(record.impactScope, "own-routines");
  assert.deepEqual(record.evidence.map(({ key }) => key), ['["impact","src/a.py","owns"]', "intent:read_rule"]);
  assert.deepEqual(JSON.parse(record.evidence[0]!.wording), { code: fingerprint("c1") });
  // The words a reworded rule's code was checked against are kept as their fingerprint, until they are agreed.
  assert.ok(checkedAgainst(record.evidence[1]!, "d".repeat(64)));
  const written = recordText(record);
  assert.match(written, /^fn src\/a\.py owns [0-9a-f]{16}$/m);
  assert.doesNotMatch(written, /rationale|disposition|impactScope|signature|"path"/);
  assert.match(written, /^code intent:read_rule [0-9a-f]{16} @against=#[0-9a-f]{16} /m);
  const agreed = recordText({ ...record, agreements: [{ ...agreementEntry("rule", "{}"), digest: "d".repeat(16), full: "d".repeat(64) }] });
  assert.doesNotMatch(agreed, /against/, "dropped once those words are agreed");
  // A check written now is kept as the words' own 16-character digest, and dropped the same way.
  const now = { ...record.evidence[1]!, against: againstOf("e".repeat(64)) };
  assert.ok(checkedAgainst(now, "e".repeat(64)));
  assert.doesNotMatch(recordText({ ...record, evidence: [now], agreements: [{ ...agreementEntry("rule", "{}"), digest: "e".repeat(16) }] }), /against/);
});
