import { test } from "node:test";
import assert from "node:assert/strict";
import { PACKAGE_NAME } from "../src/index.js";

test("package identifies itself", () => {
  assert.equal(PACKAGE_NAME, "@pal-lang/cli");
});
