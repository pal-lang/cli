import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKEND, repository, toml, WEB } from "../repository.js";
import { run } from "./run.js";

// A PAL file whose code is not written yet: no language plugin reads it, so the hint takes the comment token of the
// first language of the source whose PAL folder holds it, and none when no source holds it.
const FILES = {
  "pal.toml": toml(BACKEND, WEB),
  "backend/app/": "",
  "frontend/src/": "",
  "pal/backend/_map.pal": "",
  "pal/backend/orders.pal": "routine place(order)\n",
  "pal/web/cart.pal": "routine total(items)\n",
  "pal/loose.pal": "routine note(text)\n",
};

const hint = (root: string, target: string): string | undefined =>
  run(root, "context", target).stdout.split("\n").find((line) => line.includes("to add an intent:"))?.trim();

test("the hint to add an intent writes the marker in the comment of the language its code will be in", (t) => {
  const root = repository(t, FILES);
  // A Python source: as before, `#`.
  assert.equal(hint(root, "pal/backend/orders.pal"), "to add an intent: write # pal-intent: a_slug the intent in words, above the line that enforces it, then capture");
  // A TypeScript source: its own `//`.
  assert.equal(hint(root, "pal/web/cart.pal"), "to add an intent: write // pal-intent: a_slug the intent in words, above the line that enforces it, then capture");
  // No source holds it: the marker alone.
  assert.equal(hint(root, "pal/loose.pal"), "to add an intent: write pal-intent: a_slug the intent in words, above the line that enforces it, then capture");
});
