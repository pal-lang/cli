import assert from "node:assert/strict";
import { test } from "node:test";
import { compactWorklistReport, worklistLines, worklistReport, type FindingRoot } from "../../src/workflows/worklist-report.js";

test("workspace encoding retains overflow roots, locations and executable actions", () => {
  const source: FindingRoot[] = Array.from({ length: 12 }, (_, i) => {
    const path = `src/group ${i}/Unicode π's file.py`;
    const place = { path, line: 5, column: 3 };
    return { key: path, primitive: { kind: "flow", label: path }, case: "initial", trigger: "Open code evidence",
      target: path, location: place, findings: [{
        key: path, kind: "code", label: "Code", category: "Governed code", reason: "Initial", count: "review",
        current: { pal: null, code: place }, previous: { pal: null, code: null },
        selectionId: `c-${"b".repeat(64)}`, select: "c-bbbbbbbbbbbb",
      }] };
  });
  const report = worklistReport(source, 0, true);
  const lines = worklistLines(report, false);
  assert.equal(report.activeCounts.review, 12);
  assert.equal(report.omitted.terminalRoots, 2);
  assert.equal(lines.filter((line) => line.startsWith("    Location ·")).length, 10);
  assert.ok(lines.includes("Showing 10 of 12 starting points"));
  const wire = compactWorklistReport(report);
  assert.equal(wire.encoding, "string-table");
  assert.equal(wire.roots.length, report.roots.length);
  assert.equal(wire.items.length, report.items.length);
  const [id, , , , primary, , location, actions] = wire.roots[0]! as [
    number, number[], number, number, number[], number[], number[], [number, number[], number][],
  ];
  const root = report.roots[0]!;
  assert.equal(wire.strings[id], root.id);
  assert.deepEqual(primary.map((part) => wire.strings[part]), root.primary);
  assert.equal(wire.strings[location[0]!], root.location?.path);
  assert.equal(location[1], 5);
  assert.deepEqual(actions[0]![1].map((part) => wire.strings[part]), root.nextActions[0]?.argv);
  assert.equal(wire.strings[actions[0]![2]], root.nextActions[0]?.display);
});

test("a rule's root carries its slug and wording in both encodings; other roots carry neither", () => {
  const place = { path: "pal/app/calc.pal", line: 2, column: 3 };
  const finding = (key: string) => ({ key, kind: "code", label: "Code", category: "Governed code", reason: "Initial", count: "review" as const,
    current: { pal: place, code: null }, previous: { pal: null, code: null }, selectionId: null, select: null });
  const report = worklistReport([
    { key: "rule", primitive: { kind: "intent", label: "Intent [add] · edited, markers aligned" }, case: "aligned-change", trigger: "Edited",
      target: "!add", location: place, slug: "add", text: "increase the value", findings: [finding("a")] },
    { key: "file", primitive: { kind: "related", label: "pal/app/calc.pal" }, case: "related", trigger: "Diagnostics",
      target: "pal/app/calc.pal", location: place, findings: [finding("b")] },
  ], 0, true);
  const rule = report.roots.find(({ primitive }) => primitive.kind === "intent")!;
  const other = report.roots.find(({ primitive }) => primitive.kind === "related")!;
  assert.deepEqual([rule.slug, rule.text], ["add", "increase the value"]);
  assert.equal("slug" in other, false);
  const wire = compactWorklistReport(report);
  const packed = wire.roots[report.roots.indexOf(rule)]! as unknown[];
  assert.equal(packed[8], null, "no navigation: null before the rule's fields");
  assert.deepEqual((packed[9] as number[]).map((at) => wire.strings[at]), ["add", "increase the value"]);
  assert.equal((wire.roots[report.roots.indexOf(other)]! as unknown[]).length, 8);
});

test("a human's item names what one answer on it also closes and leaves to the agent, in both encodings; other items name neither", () => {
  const place = { path: "app/users.py", line: 12, column: 1 };
  const finding = (key: string, extra: { closesWith?: string[]; toAgent?: string[] } = {}) => ({ key, kind: "code", label: "Code", category: "Dependency impact", reason: "Changed",
    count: "humanReview" as const, current: { pal: null, code: place }, previous: { pal: null, code: null }, selectionId: `c-${key}`, select: `c-${key}`, ...extra });
  const report = worklistReport([{ key: "rule", primitive: { kind: "intent", label: "Intent [a]" }, case: "related", trigger: "Changed", target: "!a", location: place,
    findings: [finding("a", { closesWith: ["c-b"], toAgent: ["c-c"] }), finding("b", { closesWith: ["c-a"] }), finding("d")] }], 0, true);
  assert.deepEqual(report.items.map(({ closesWith, toAgent }) => [closesWith, toAgent]), [[["c-b"], ["c-c"]], [["c-a"], undefined], [undefined, undefined]]);
  const wire = compactWorklistReport(report);
  assert.match(wire.layout.items, /closableBy, \[closesWith:s\[\], toAgent:s\[\]\]\?\]$/);
  const packed = wire.items.map((item) => (item as unknown[])[13] as [number[], number[]] | undefined);
  assert.deepEqual(packed.map((together) => together && together.map((ids) => ids.map((at) => wire.strings[at]))), [[["c-b"], ["c-c"]], [["c-a"], []], undefined]);
  assert.equal((wire.items[2] as unknown[]).length, 13, "an item that closes alone keeps the older tuple");
});
