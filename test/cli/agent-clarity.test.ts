import assert from "node:assert/strict";
import { test } from "node:test";
import { resultJson } from "../../src/cli/output.js";
import { context } from "../../src/cli/context.js";
import { capture } from "../../src/workflows/capture.js";
import { repository, toml, write } from "../repository.js";
import { run } from "./run.js";

// What an agent reads: status in labelled blocks, one line per owner of the waiting items, the code-first route
// (markers, capture, record what the task stated), and where PAL's picture ends.

const APP = { alias: "app", pal: "pal", path: "app", language: "python", tests: ["tests/**/*.py"] };
const apply = async (root: string, paths: string[]) => {
  const preview = JSON.parse(resultJson(await capture(paths, { root, cwd: root })));
  const applied = await capture(paths, { root, cwd: root, apply: true, snapshot: preview.snapshot });
  assert.equal(applied.exitCode, 0, applied.text + applied.stderr.join("\n"));
};

test("code first: markers and a proof test, capture, then the rule the task stated is recorded without asking", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/pricing.py": "def line_total(price_cents, quantity):\n    total = price_cents * quantity\n    # pal-intent: bulk_line ten or more units on one line get 5% off that line\n    if quantity >= 10:\n        total = total - total * 5 // 100\n    return total\n",
    "tests/test_pricing.py": "from app.pricing import line_total\n\n\n# pal-proof: bulk_line/ten ten units at 100 cents cost 950 cents\ndef test_ten():\n    assert line_total(100, 10) == 950\n",
  });
  const unknown = run(root, "status", "app/pricing.py").stdout;
  assert.match(unknown, /1 new intent marked in the code, not in PAL yet: \[bulk_line\] at app\/pricing\.py:3[\s\S]*Next \(write it into PAL\): pal-cli capture app\/pricing\.py/, unknown);
  await apply(root, ["app/pricing.py", "tests/test_pricing.py"]);
  const status = run(root, "status", "app/pricing.py").stdout;
  // The open items head the summary (the human's first); the next step does not repeat them.
  assert.match(status, /Summary\n *Open items in app\/pricing\.py: 1 for the human, on [^;]*; none for you; no map problems\n */, status);
  assert.match(status, /Next step\n(?: *.*\n)*? *For the human: 1 item on intent \[bulk_line\][^\n]*\n *See: pal-cli review app\/pricing\.py/, status);
  const review = run(root, "review", "app/pricing.py").stdout;
  assert.match(review, /See \(the wording to show the human; ask once, in business terms\): pal-cli approve '!bulk_line' --wording\n *Run \(after their yes, or now if the human's own request asked for this intent; if unsure, ask\): pal-cli approve '!bulk_line' --record/, review);
  const recorded = run(root, "approve", "preview", "!bulk_line", "--record");
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.match(run(root, "status").stdout, /All 1 intent agreed\./);
  // The task changes the rule: the marker carries the new words, and status names both ways to settle the difference.
  write(root, { "app/pricing.py": "def line_total(price_cents, quantity):\n    total = price_cents * quantity\n    # pal-intent: bulk_line twelve or more units on one line get 5% off that line\n    if quantity >= 12:\n        total = total - total * 5 // 100\n    return total\n" });
  const differs = run(root, "status", "app/pricing.py").stdout;
  assert.match(differs, /which side is right\? PAL \(an agreed intent the task did not change\): update the marker\. The code's words \(the task changed the intent\): capture rewords PAL, by:\n +pal-cli capture app\/pricing\.py/, differs);
});

test("status groups what it says: the verdict, what changed, questions for the human, and the mapping backlog", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/base.py": "def check(item):\n    # pal-note: [doubt] an empty item passes here: intended?\n    # pal-intent: owner_only only the owner passes\n    if not item.owner:\n        raise PermissionError(403)\n",
    "app/other.py": "def unmapped(x):\n    return x\n",
  });
  await apply(root, ["app/base.py"]);
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(run(root, "approve", "record", (preview.json as { reviewName: string }).reviewName).code, 0);
  run(root, "status");
  write(root, { "app/base.py": "def check(item):\n    # pal-note: [doubt] an empty item passes here: intended?\n    # pal-intent: owner_only only the owner passes\n    if not item.owner:\n        raise PermissionError(403)\n\n\ndef extra(item):\n    return item\n" });
  const status = run(root, "status").stdout;
  const blocks = ["Summary", "Changed since the last agreement", "For the human", "Mapping backlog (not required for your change)"];
  const at = blocks.map((title) => status.indexOf(`\n${title}\n`));
  assert.ok(at.every((index) => index >= 0) && at.every((index, i) => i === 0 || index > at[i - 1]!), status);
  assert.match(status, /Changed since the last agreement\n *New: new routine in app\/base\.py/, status);
  assert.match(status, /For the human\n *Doubt \(1\): questions noted in the code/, status);
  assert.match(status, /Mapping backlog \(not required for your change\)\n *PAL maps 1 of 2 code files: its checks speak only for those, the rest is yours to read/, status);
});

test("capture names a rule declared wider than it is marked, and context ends by saying what is left to the reader", async (t) => {
  const root = repository(t, {
    "pal.toml": toml(APP), "pal/": "",
    "app/auth/login.py": "def login(user):\n    # pal-intent: active_only @source only an active user signs in\n    if not user.active:\n        raise PermissionError(403)\n    return user\n",
    "app/auth/token.py": "def refresh(user):\n    # pal-intent: active_only @source only an active user signs in\n    if not user.active:\n        raise PermissionError(403)\n    return user\n",
    "app/billing.py": "def charge(user):\n    # pal-intent: paid_only @source only a paying user is charged\n    if not user.paid:\n        raise PermissionError(402)\n    return user\n",
  });
  const preview = await capture(["app"], { root, cwd: root });
  assert.match(preview.text, /Declared wider than marked[^\n]*\[active_only\] is marked only in app\/auth\/: @package keeps it in that folder's PAL/, preview.text);
  assert.match(preview.text, /\[paid_only\] is marked in one file \(app\/billing\.py\): @module, or no owner inside one routine/, preview.text);
  await apply(root, ["app"]);
  const out = await context("app/billing.py::charge", { root, cwd: root, brief: false });
  assert.match(out.text, /\nYOURS {3}the facts PAL can trace, not the whole picture[^\n]*\n {8}More \(what PAL does not see\): pal-cli docs workflow\/boundaries\n$/, out.text);
});
