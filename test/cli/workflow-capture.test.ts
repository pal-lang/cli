import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resultJson } from "../../src/cli/output.js";
import { capture } from "../../src/workflows/capture.js";
import { portableReview } from "../../src/workflows/portable-review.js";
import { BACKEND, commits, repository, toml, write } from "../repository.js";

const code = "def clamp(x):\n    # pal-intent: floor clamp to one\n    return max(1, x)\n";
const src = "backend/app/limits.py";
const pal = "pal/backend/limits.pal";
const fixture = { "pal.toml": toml(BACKEND), "pal/backend/_map.pal": "", [src]: code };
const result = (value: Awaited<ReturnType<typeof capture>>) => JSON.parse(resultJson(value));

test("capture previews, rejects stale source and destination, and writes only PAL proposals", async (t) => {
  const root = repository(t, {});
  commits(root, [fixture]);
  const options = { root, cwd: root };
  const preview = result(await capture([src], options));
  assert.equal(preview.preview, true);
  assert.match(preview.files[0].pal_diff, /clamp to one/);
  assert.equal(existsSync(join(root, pal)), false);
  write(root, { [src]: code.replace("clamp to one", "at least one") });
  assert.equal((await capture([src], { ...options, apply: true, snapshot: preview.snapshot })).exitCode, 2);
  write(root, { [src]: code, [pal]: "routine different()\n...\n" });
  assert.equal((await capture([src], { ...options, apply: true, snapshot: preview.snapshot })).exitCode, 2);
  write(root, { [pal]: null });
  const fresh = result(await capture([src], options));
  const applied = await capture([src], { ...options, apply: true, snapshot: fresh.snapshot });
  assert.equal(applied.exitCode, 0, applied.stderr.join("\n"));
  assert.deepEqual(result(applied).written, [pal]);
  assert.equal(readFileSync(join(root, src), "utf8"), code);
  assert.match(applied.text, /Read the captured PAL as a proposal, then check the map against the code \(no test runner here: pal-cli docs test-runner\)\.\n {2}Run \(check the map\): pal-cli verify /);
  const reviewed = await portableReview("review", [pal], { ...options, details: true });
  assert.match(reviewed.text, /clamp to one/);
  assert.equal(existsSync(join(root, ".pal/checkpoints")), false);
  const repeated = result(await capture([src], options));
  assert.deepEqual(repeated.files, []);
  assert.equal(repeated.snapshot, null);
});

test("capture reports marker conflicts without applying an otherwise valid draft", async (t) => {
  const root = repository(t, { ...fixture,
    "backend/app/conflict.py": "def a():\n    # pal-intent: disagree first wording\n    return 1\n\ndef b():\n    # pal-intent: disagree second wording\n    return 2\n",
  });
  const outside = repository(t, { "external.py": code });
  const options = { root, cwd: root };
  const preview = await capture(["backend/app"], options);
  const blocked = result(preview);
  assert.equal(preview.exitCode, 1);
  assert.equal(blocked.snapshot, null);
  assert.ok(blocked.files.some(({ pal: path }: { pal: string }) => path === pal));
  assert.match(blocked.skipped[0].detail, /first wording|second wording/);
  assert.equal((await capture(["backend/app"], { ...options, apply: true, snapshot: "wrong" })).exitCode, 2);
  assert.equal(existsSync(join(root, pal)), false);
  assert.equal((await capture([join(outside, "external.py")], options)).exitCode, 2);
});

test("capture keeps the existing flow and explains the skipped intent", async (t) => {
  const existing = "routine place(order)\n  return order|validate|...\n";
  const root = repository(t, { ...fixture,
    "pal/backend/orders.pal": existing,
    "backend/app/orders.py": "def place(order):\n    validate(order)\n    # pal-intent: fast_path the price is computed once\n    price(order)\n    return order\n\ndef validate(order): ...\ndef price(order): ...\n",
  });
  const preview = await capture(["backend/app/orders.py"], { root, cwd: root });
  assert.equal(preview.exitCode, 0, preview.stderr.join("\n"));
  const shown = result(preview);
  assert.equal(shown.skipped[0].reason, "existing_flow");
  assert.match(preview.text, /fast_path/);
  assert.equal(shown.snapshot, null);
  assert.equal(readFileSync(join(root, "pal/backend/orders.pal"), "utf8"), existing);
});

test("capture reports completed writes when a later destination cannot be written", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (t) => {
  const later = "backend/app/z/limits.py";
  const denied = "pal/backend/z";
  const root = repository(t, { ...fixture, [later]: code.replace("floor", "nested_floor"), [denied + "/"]: "" });
  const options = { root, cwd: root };
  const paths = [src, later];
  const preview = result(await capture(paths, options));
  assert.ok(preview.snapshot);
  chmodSync(join(root, denied), 0o555);
  try {
    const applied = await capture(paths, { ...options, apply: true, snapshot: preview.snapshot });
    assert.equal(applied.exitCode, 1, applied.stderr.join("\n"));
    assert.deepEqual(result(applied).written, [pal]);
    assert.match(result(applied).problem, /pal\/backend\/z\/limits.pal/);
  } finally {
    chmodSync(join(root, denied), 0o755);
  }
});
