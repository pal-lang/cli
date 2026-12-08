import { test } from "node:test";
import assert from "node:assert/strict";
import { locatorRank, match, type Locator } from "../../src/engine/bindings.js";

test("an exact occurrence survives a coordinate shift; a fingerprint can identify a unique move", () => {
  const original: Locator = { source: "web", file: "src/a.js", owner: "a", slot: "a", left: null, right: null, fingerprint: "body", line: 1, column: 1 };
  assert.equal(locatorRank(original, { ...original, line: 8 }), 4);
  const moved = { ...original, file: "src/b.js" };
  assert.equal(match([original], [moved], locatorRank).get(original), moved);
  assert.equal(match([original], [moved, { ...moved }], locatorRank).size, 0);
  assert.equal(match([original, { ...original }], [moved], locatorRank).size, 0);
  assert.equal(locatorRank(original, { ...original, source: "other" }), 0);
});

import { impactFixture } from "../impact-fixture.js";
import { repository, write } from "../repository.js";
import { loadMapping } from "../../src/cli/load.js";
import { intentBindings } from "../../src/engine/binding-intents.js";
import { reconcile } from "../../src/engine/bindings.js";

test("intent rename preserves the marker and proof sites that still carry the old slug", async (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  const load = async () => {
    const result = await loadMapping({ root, cwd: root });
    assert.ok("mapping" in result);
    return intentBindings(result.mapping);
  };
  const original = await load();
  const baseline = reconcile([], original.candidates, original.sites).observations;
  const previous = baseline.find(({ contract }) => contract.slug === "share_todo");
  assert.ok(previous && previous.edges.some(({ role }) => role === "proof"));
  write(root, { "pal/web/App.vue.pal": fixture["pal/web/App.vue.pal"]!.replace("share_todo", "share_task") });
  const edited = await load();
  const view = reconcile(baseline, edited.candidates, edited.sites).associations.find(({ before }) => before === previous);
  assert.equal(view?.current?.label, "share_task");
  assert.ok(view.edges.length);
  assert.ok(view.edges.every(({ current }) => current?.facts.slug === "share_todo"));
  write(root, { "pal/web/App.vue.pal": fixture["pal/web/App.vue.pal"]!
    .replace("share_todo", "share_task").replace("sharing opens a native sheet", "sharing opens the platform sheet") });
  const renamedAndReworded = await load();
  const related = reconcile(baseline, renamedAndReworded.candidates, renamedAndReworded.sites);
  assert.equal(related.associations.find(({ before }) => before === previous)?.current?.label, "share_task");
});

test("without history, an unplaced intent pairs with the identical marker and proof tag left under the old slug", async (t) => {
  const fixture = impactFixture();
  const root = repository(t, fixture);
  const load = async () => {
    const result = await loadMapping({ root, cwd: root });
    assert.ok("mapping" in result);
    return intentBindings(result.mapping);
  };
  write(root, { "pal/web/App.vue.pal": fixture["pal/web/App.vue.pal"]!.replace("share_todo", "share_task") });
  const renamed = await load();
  const view = reconcile([], renamed.candidates, renamed.sites).associations;
  assert.equal(view.length, 1);
  assert.equal(view[0]!.before.contract.slug, "share_todo");
  assert.equal(view[0]!.current?.label, "share_task");
  assert.deepEqual(view[0]!.edges.map(({ before, current }) => [before.role, current?.facts.slug]).sort(), [["enforcement", "share_todo"], ["proof", "share_todo"]]);
  // Different wording is not the same decision: nothing pairs without history.
  write(root, { "pal/web/App.vue.pal": fixture["pal/web/App.vue.pal"]!
    .replace("share_todo", "share_task").replace("sharing opens a native sheet", "sharing opens the platform sheet") });
  const reworded = await load();
  assert.deepEqual(reconcile([], reworded.candidates, reworded.sites).associations, []);
});

test("a series of endpoint moves retains the original location until exact reversion", () => {
  const endpoint = (file: string) => ({
    source: "app", file, owner: "add", slot: "add", left: null, right: null,
    fingerprint: "same-code", line: 1, column: 1,
  });
  const candidate = (file: string) => ({
    kind: "intent" as const, label: "add", pal: endpoint("pal/app/add.pal"),
    contract: { slug: "add" },
    sites: [{ role: "enforcement" as const, locator: endpoint(file), facts: { slug: "add" } }],
  });
  const original = candidate("src/a.py");
  let state = reconcile([], [original], original.sites).observations;
  for (const file of ["src/b.py", "src/c.py"]) {
    const moved = candidate(file);
    state = reconcile(state, [moved], moved.sites).observations;
    assert.equal(state[0]!.edges[0]!.previous?.file, "src/a.py");
    assert.equal(state[0]!.edges[0]!.locator.file, file);
  }
  state = reconcile(state, [original], original.sites).observations;
  assert.equal(state[0]!.edges[0]!.locator.file, "src/a.py");
  assert.equal(state[0]!.edges[0]!.previous, null);
});
