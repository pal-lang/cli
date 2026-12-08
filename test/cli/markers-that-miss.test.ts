import assert from "node:assert/strict";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run } from "./run.js";

const python = '[[sources]]\nalias = "app"\npal = "pal/app"\npath = "app"\nlanguages = ["python"]\n';
const typescript = '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["typescript"]\n';

// The fastapi-template walk: the rule marked above the counting query, the raise a few lines below.
const limit = {
  "pal.toml": python,
  "pal/app/.keep": "",
  "app/items.py": "def create_item(owner, held):\n" +
    "    # pal-intent: item_owner_is_caller A new item always belongs to the user who creates it.\n" +
    "    # pal-intent: item_limit_refused A create beyond the limit is refused with 400.\n" +
    "    count = held.count(owner)\n" +
    "    if count >= 50:\n" +
    "        raise ValueError(\"Item limit reached\")\n" +
    "    return {\"owner\": owner}\n",
};

test("a marker just above a refusal it does not govern is named in capture, status and context", (t) => {
  const root = repository(t, limit);
  const line = /\[item_limit_refused\], \[item_owner_is_caller\] are marked at app\/items\.py:4; the refusal at line 6, just below, is outside them and no intent's marker governs it: a marker alone covers the next statement only\. If the refusal belongs to one of them, write # \/pal-intent: item_limit_refused \(or the slug of the intent it belongs to\) after that check, at the marker's own indentation, or move that marker onto the check\.\s+How: pal-cli docs writing\/markers/;
  const preview = run(root, "capture", "app/items.py", "--json");
  assert.match(preview.stdout, line);
  const snapshot = (preview.json as { snapshot: string }).snapshot;
  const applied = run(root, "capture", "app/items.py", "--apply", "--snapshot", snapshot);
  assert.equal(applied.code, 0, applied.stdout + applied.stderr);
  assert.match(applied.stdout, line, "the apply says it too: it is a notice, never a refusal to capture");
  assert.match(run(root, "status").stdout, line);
  // Context reads the refusal's guard from the scan's conditions (Python's too): it reads `count`, set on the line the
  // markers govern, which says where the marker belongs in place of "just below".
  const context = run(root, "context", "app/items.py:4").stdout;
  assert.match(context, /REFUSES 1 place here[^\n]*\n\s+app\/items\.py:6 {2}raise ValueError\("Item limit reached"\)\s+\(when count >= 50\) \(reads\s+count, set under \[item_owner_is_caller\] at app\/items\.py:4: move the marker\s+above the check, or widen it, if the intent decides here\)/);

  // Closing a region after the refusal: the rule governs it, and the line is gone.
  write(root, { "app/items.py": limit["app/items.py"].replace("    # pal-intent: item_limit_refused A create beyond the limit is refused with 400.\n    count = held.count(owner)\n    if count >= 50:\n        raise ValueError(\"Item limit reached\")\n",
    "    count = held.count(owner)\n    # pal-intent: item_limit_refused A create beyond the limit is refused with 400.\n    if count >= 50:\n        raise ValueError(\"Item limit reached\")\n") });
  assert.doesNotMatch(run(root, "capture", "app/items.py").stdout, /just below/);
  assert.doesNotMatch(run(root, "status").stdout, /just below/);
});

test("a marker on the check, or a refusal far below or behind another marker, is not named", (t) => {
  const root = repository(t, {
    "pal.toml": typescript,
    "pal/web/.keep": "",
    "src/items.ts": "export function create(count: number, name: string) {\n" +
      "  // pal-intent: limit A create beyond the limit is refused.\n" +
      "  if (count >= 50) {\n    throw new Error(\"Item limit reached\");\n  }\n" +
      "  // pal-intent: named An item has a name.\n" +
      "  const trimmed = name.trim();\n" +
      "  // pal-intent: short A name is short.\n" +
      "  if (trimmed.length > 80) {\n    throw new Error(\"too long\");\n  }\n" +
      "  // pal-intent: logged A create is logged.\n" +
      "  console.log(trimmed);\n  const a = 1;\n  const b = 2;\n  const c = 3;\n  const d = 4;\n" +
      "  if (!trimmed) throw new Error(\"empty\");\n" +
      "  return { name: trimmed, a, b, c, d };\n}\n",
  });
  const out = run(root, "capture", "src/items.ts").stdout;
  assert.match(out, /PAL files: 1 proposed/);
  assert.doesNotMatch(out, /just below/);
});

test("a rule whose last marker is gone is named by capture with its PAL line", (t) => {
  const root = repository(t, limit);
  const preview = run(root, "capture", "app/items.py", "--json");
  assert.equal(run(root, "capture", "app/items.py", "--apply", "--snapshot", (preview.json as { snapshot: string }).snapshot).code, 0);
  // The task replaced the rule: a new marker, the old one gone.
  write(root, { "app/items.py": limit["app/items.py"].replace("item_owner_is_caller A new item always belongs to the user who creates it.", "item_owner_is_signed_in A new item is owned by the signed-in user.") });
  const out = run(root, "capture", "app/items.py", "--json");
  assert.match(out.stdout, /\[item_owner_is_caller\] has no marker left in the code: if the task removed the intent, delete its line at pal\/app\/items(?:\.py)?\.pal:\d+; if not, put its marker back \(pal-intent: item_owner_is_caller \.\.\.\)\./);
  assert.deepEqual((out.json as { markerless: string[] }).markerless.length, 1);
  assert.match(out.stdout, /\+\s+!! \[item_owner_is_signed_in\]/);
});
