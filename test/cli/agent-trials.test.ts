import assert from "node:assert/strict";
import { test } from "node:test";
import { resultJson } from "../../src/cli/output.js";
import { capture } from "../../src/workflows/capture.js";
import { repository, toml } from "../repository.js";
import { run } from "./run.js";

// What trial agents on mid-level models tripped over: two outputs that disagreed on who records a rule, a clean
// preview beside an open review, hints repeated on every call, and errors with no next step.

const APP = { alias: "app", pal: "pal", path: "app", language: "python", tests: ["tests/**/*.py"] };
const FILES = {
  "pal.toml": toml(APP), "pal/": "",
  "app/pricing.py": "def line_total(price_cents, quantity):\n    total = price_cents * quantity\n    # pal-intent: bulk_line ten or more units on one line get 5% off that line\n    if quantity >= 10:\n        total = total - total * 5 // 100\n    return total\n",
  "tests/test_pricing.py": "from app.pricing import line_total\n\n\n# pal-proof: bulk_line/ten ten units at 100 cents cost 950 cents\ndef test_ten():\n    assert line_total(100, 10) == 950\n",
};
const apply = async (root: string, paths: string[]) => {
  const preview = JSON.parse(resultJson(await capture(paths, { root, cwd: root })));
  const applied = await capture(paths, { root, cwd: root, apply: true, snapshot: preview.snapshot });
  assert.equal(applied.exitCode, 0, applied.text + applied.stderr.join("\n"));
};

test("approve preview says who records, the same way the guide does, and a clean preview points at review", async (t) => {
  const root = repository(t, FILES);
  await apply(root, ["app/pricing.py", "tests/test_pricing.py"]);
  const preview = run(root, "approve", "preview", ".").stdout;
  assert.match(preview, /See \(the wording to show the human; ask once, in business terms\): pal-cli approve \. --wording\n {2}Run \(after their yes, or now if the human's own request asked for (?:this|these) (?:intents?|cases?); if unsure, ask\): pal-cli approve \. --record\n(?:[^\n]*\n)*? {2}How \(agreeing works\): pal-cli docs workflow\/feature/, preview);
  assert.doesNotMatch(preview, /is yours until they read it/, preview);
  // The places an agreement records are review's to count (review --details lists them), not status's.
  const status = run(root, "status", "app/pricing.py", "tests/test_pricing.py").stdout;
  assert.doesNotMatch(status, /Closes with the human's|places of code/, status);
  assert.doesNotMatch(status, /Scope holds test files/, status);
  assert.equal(run(root, "approve", "preview", ".", "--record").code, 0);
  const clean = run(root, "approve", "preview", ".").stdout;
  assert.match(clean, /^Nothing to prepare: every intent in this scope is agreed as worded\.\n {2}Code changed under an agreed intent is not listed here; an item there under Needs human decision is a question for the human, with nothing to record until they answer\.\n {2}Next \(the list\): pal-cli review \./, clean);
});

test("a folder given to context, and a path survey does not know, name the next command", (t) => {
  const root = repository(t, FILES);
  const folder = run(root, "context", "app");
  assert.match(folder.stdout + folder.stderr, /a directory, so no spot to brief on: give a real-code file[^\n]*\n {2}List \(the folder's intents\): pal-cli decisions \S+\n {2}List \(its files\): pal-cli survey \S+/);
  const bare = run(root, "context");
  assert.match(bare.stdout + bare.stderr, /missing required argument 'target'[\s\S]*More \(its arguments and an example\): pal-cli \w+ --help/);
  const word = run(root, "decisions", "discount");
  assert.match(word.stdout + word.stderr, /not a search word\.\n  See \(intents by their words\): pal-cli decisions --match 'discount'/);
  const nowhere = run(root, "survey", "app/nowhere");
  assert.match(nowhere.stdout + nowhere.stderr, /no catalogued real-code file is at or under this path\. Bare pal-cli survey shows each source's folders\./);
});
