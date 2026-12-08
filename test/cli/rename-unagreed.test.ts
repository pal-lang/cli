import assert from "node:assert/strict";
import { test } from "node:test";
import { repository, write } from "../repository.js";
import { run } from "./run.js";

type Json = Record<string, any>;
const pal = (slug: string) => `routine apply(total, code)\n  !! [${slug}] the code SAVE10 takes 10% off the total\n`;
const code = (slug: string) => `export function apply(total, code) {\n  // pal-intent: ${slug} the code SAVE10 takes 10% off the total\n  return code === "SAVE10" ? total * 0.9 : total;\n}\n`;

test("renaming a never-agreed intent leaves no item under the old slug once the new one is agreed", (t) => {
  const root = repository(t, {
    "pal.toml": '[[sources]]\nalias = "web"\npal = "pal/web"\npath = "src"\nlanguages = ["javascript"]\ntests = ["src/*.test.js"]\n',
    "pal/web/discount.js.pal": pal("old_name"),
    "src/discount.js": code("old_name"),
  });
  // An earlier agent assessed the code, but nobody agreed the wording.
  assert.equal(run(root, "review").code, 0);
  assert.equal(run(root, "review", "resolve", ".", "--all", "--disposition", "preserved", "--rationale", "code keeps it").code, 0);
  write(root, { "pal/web/discount.js.pal": pal("new_name"), "src/discount.js": code("new_name") });
  const preview = run(root, "approve", "preview", ".", "--json");
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(run(root, "approve", "record", (preview.json as Json).reviewName).code, 0);
  const review = run(root, "review").stdout;
  assert.doesNotMatch(review, /old_name/, review);
  assert.match(review, /No review items in this scope/);
});
