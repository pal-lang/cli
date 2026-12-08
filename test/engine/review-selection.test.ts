import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewSelections } from "../../src/workflows/review-selection.js";

test("typed selections extend colliding prefixes across the workspace", () => {
  const prefix = "a".repeat(12);
  const a = prefix + "b".repeat(52);
  const b = prefix + "c".repeat(52);
  const index = reviewSelections([{ kind: "c", digest: a }, { kind: "c", digest: b }, { kind: "w", digest: a }]);
  assert.deepEqual(index.display("c", a), { selectionId: `c-${a}`, select: `c-${prefix}bbbb` });
  assert.equal(index.display("w", a).select, `w-${prefix}`);
  assert.throws(() => index.resolve(`c-${prefix}`, ["c"]), /Ambiguous.*bbbb.*cccc/);
  assert.throws(() => index.resolve(`c-${prefix}b`, ["c"]), /stale/);
  assert.throws(() => index.resolve(`w-${prefix}`, ["c"]), /is a wording: the human agrees to it/);
  assert.equal(index.resolve(index.display("c", a).select, ["c"]), a);
  assert.equal(index.resolve(index.display("c", a).selectionId, ["c"]), a);
  assert.equal(index.resolve(a, ["c"]), a);
});
