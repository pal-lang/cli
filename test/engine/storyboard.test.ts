import { test } from "node:test";
import assert from "node:assert/strict";
import { storyFields, storyLevels } from "../../src/engine/filing.js";
import { buildMapping } from "../../src/engine/mapping.js";
import { loadWorkspace } from "../../src/engine/workspace.js";
import { STORYBOARD } from "../storyboard-fixture.js";
import { offline, repository } from "../repository.js";

type Files = Record<string, string>;

async function levels(t: Parameters<typeof repository>[0], files: Files) {
  const mapping = buildMapping(await loadWorkspace(repository(t, files), { install: offline }));
  // Only the story nothing serves yet has no marker (E401: status says to break it down).
  assert.deepEqual(mapping.diagnostics.filter((one) => one.code.startsWith("E") && one.code !== "E401").map((one) => `${one.code} ${one.message}`), []);
  return { mapping, levels: Object.fromEntries([...storyLevels(mapping)].map(([slug, place]) => [slug, place])) };
}

const EXPECTED = {
  // Written in the workspace map and served: a story; nothing under it and no marker: a story not broken down.
  buy_what_i_need: { storyLevel: "story", inStory: true, stories: [] },
  keep_my_account: { storyLevel: "story", inStory: true, stories: [] },
  // In the workspace map, with a marker, nothing above or below: a decision that stands alone.
  site_up: { storyLevel: "decision", inStory: false, stories: [] },
  // Features in two files of one story.
  checkout: { storyLevel: "feature", inStory: true, stories: ["buy_what_i_need"] },
  cart_kept: { storyLevel: "feature", inStory: true, stories: ["buy_what_i_need"] },
  // Served, serving nothing, written beside its code: a feature in no story.
  refunds_handled: { storyLevel: "feature", inStory: false, stories: [] },
  cart_item_once: { storyLevel: "decision", inStory: true, stories: ["buy_what_i_need"] },
  // A diamond: two features of one story; the story is named once.
  paid_once: { storyLevel: "decision", inStory: true, stories: ["buy_what_i_need"] },
  refund_logged: { storyLevel: "decision", inStory: false, stories: [] },
};

test("story levels: a story, a story not broken down, features in two files, a diamond, a feature in no story, a decision that stands alone", async (t) => {
  const { mapping, levels: got } = await levels(t, STORYBOARD);
  assert.deepEqual(got, EXPECTED);
  // The same instance each time: derived once per mapping.
  assert.equal(storyLevels(mapping), storyLevels(mapping));
  assert.deepEqual(storyFields(mapping, "paid_once"), { storyLevel: "decision", inStory: true, stories: ["buy_what_i_need"] });
});

test("story levels: the workspace map under its older name gives the same levels", async (t) => {
  const { "pal/_map.pal": map, ...rest } = STORYBOARD;
  const { levels: got } = await levels(t, { ...rest, "pal/__init__.pal": map });
  assert.deepEqual(got, EXPECTED);
});

test("story levels: a feature serving two stories puts it and what serves it in both, in written order; no serves link gives no fields", async (t) => {
  const files = {
    ...STORYBOARD,
    "pal/backend/billing/_map.pal": "!! [refunds_handled]\n   A refund is given back and recorded.\n   ^^ [keep_my_account, buy_what_i_need]\n",
  };
  const { levels: got } = await levels(t, files);
  assert.deepEqual(got["refund_logged"], { storyLevel: "decision", inStory: true, stories: ["keep_my_account", "buy_what_i_need"] });
  assert.deepEqual(got["refunds_handled"], { storyLevel: "feature", inStory: true, stories: ["keep_my_account", "buy_what_i_need"] });
  // With no ^^ line anywhere, every intent is a decision or a story not broken down, and decisions --json adds nothing.
  const bare: Files = Object.fromEntries(Object.entries(STORYBOARD).map(([path, text]) => [path, text.split("\n").filter((line) => !line.includes("^^")).join("\n")]));
  const { mapping, levels: none } = await levels(t, bare);
  assert.deepEqual(Object.values(none).map((one) => one.storyLevel).sort(), ["decision", "decision", "decision", "decision", "decision", "decision", "decision", "story", "story"]);
  assert.deepEqual(storyFields(mapping, "paid_once"), {});
});
